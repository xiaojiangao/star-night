import { AuditLog } from './audit-log.js';

const TERMINAL_SUCCESS = new Set(['applied', 'saved']);
const TERMINAL_FAILURE = new Set(['failed', 'verify_failed', 'recovery_required']);

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * C2.4: cross-check unfinished edit transactions against the file system,
 * Version/Receipt evidence and ToolCall state.
 *
 * Principles:
 *  - never re-execute a completed operation;
 *  - never re-consume an Approval;
 *  - never fabricate Version/Receipt evidence;
 *  - uncertain outcomes become `recovery_required`;
 *  - every decision is written to the hash-chained audit log;
 *  - running twice is a no-op for already resolved rows.
 */
export class RecoveryService {
  constructor({
    db,
    projectId,
    root,
    editService,
    toolGateway,
    audit = null,
    now = () => Date.now(),
  }) {
    if (!db) throw new Error('RecoveryService 需要数据库连接。');
    if (!editService) throw new Error('RecoveryService 需要 EditService。');
    if (!toolGateway) throw new Error('RecoveryService 需要 ToolGateway。');
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.editService = editService;
    this.toolGateway = toolGateway;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
  }

  /**
   * Reconcile every unfinished transaction, then any ToolCall left in
   * `executing` state whose transaction is already terminal.
   */
  recover({ limit = 200 } = {}) {
    const rows = this.db.prepare(`
      SELECT id, status FROM edit_transactions
      WHERE status IN ('preparing', 'saving', 'save_failed')
      ORDER BY created_at ASC
      LIMIT ?
    `).all(limit);

    const actions = [];
    for (const row of rows) {
      const before = row.status;
      let outcome;
      try {
        outcome = before === 'preparing'
          ? this.editService.recoverApply(row.id)
          : this.editService.recover(row.id);
      } catch (error) {
        this._audit('recovery.transaction.error', {
          transactionId: row.id,
          before,
          error: error.message,
        });
        actions.push({ transactionId: row.id, before, action: 'error', status: null });
        continue;
      }
      const after = outcome.transaction?.status ?? null;
      actions.push({ transactionId: row.id, before, action: outcome.action, status: after });
      this._audit('recovery.transaction', {
        transactionId: row.id,
        before,
        action: outcome.action,
        after,
      });
      this._reconcileTransactionToolCall(row.id);
    }

    const toolCalls = this._reconcileOrphanCalls();
    this._audit('recovery.run', {
      scanned: rows.length,
      actions: actions.length,
      toolCalls: toolCalls.length,
      at: this.now(),
    });
    return { scanned: rows.length, actions, toolCalls };
  }

  _reconcileTransactionToolCall(transactionId) {
    const row = this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(transactionId);
    if (!row) return null;
    const callId = row.save_tool_call_id ?? row.apply_tool_call_id ?? null;
    if (!callId) return null;
    return this._reconcileCall(callId, row);
  }

  _reconcileOrphanCalls() {
    const calls = this.db.prepare(`
      SELECT id FROM tool_calls
      WHERE status = 'executing'
        AND tool IN ('document.apply_edit', 'document.save')
      ORDER BY created_at ASC
    `).all();
    const reconciled = [];
    for (const call of calls) {
      const row = this.db.prepare(`
        SELECT * FROM edit_transactions
        WHERE apply_tool_call_id = ? OR save_tool_call_id = ?
        LIMIT 1
      `).get(call.id, call.id);
      if (!row) {
        // No transaction owns this call: it cannot be proven successful.
        if (this._finishIfExecuting(call.id, {
          status: 'failed',
          error: '孤儿 ToolCall：没有对应的编辑事务。',
          reason: 'orphan',
        })) {
          reconciled.push({ callId: call.id, action: 'failed', reason: 'orphan' });
        }
        continue;
      }
      if (TERMINAL_SUCCESS.has(row.status) || TERMINAL_FAILURE.has(row.status)) {
        const result = this._reconcileCall(call.id, row);
        if (result) reconciled.push(result);
      }
      // preparing/saving are handled by the transaction scan above.
    }
    return reconciled;
  }

  _reconcileCall(callId, transactionRow) {
    const call = this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
    if (!call || call.status !== 'executing') return null;

    if (TERMINAL_SUCCESS.has(transactionRow.status)) {
      const ok = this._finishIfExecuting(callId, {
        status: 'succeeded',
        resultHash: transactionRow.working_content_hash ?? null,
        reason: 'transaction-succeeded',
      });
      return ok ? { callId, action: 'succeeded', reason: 'transaction-succeeded' } : null;
    }
    if (TERMINAL_FAILURE.has(transactionRow.status)) {
      const ok = this._finishIfExecuting(callId, {
        status: 'failed',
        error: `恢复判定：事务状态为 ${transactionRow.status}。`,
        reason: 'transaction-failed',
      });
      return ok ? { callId, action: 'failed', reason: 'transaction-failed' } : null;
    }
    // `verified` after recovery means the previous attempt did not complete;
    // the retry needs a new Approval, so the old call is a failed attempt.
    if (transactionRow.status === 'verified') {
      const ok = this._finishIfExecuting(callId, {
        status: 'failed',
        error: '保存尝试中断；重试需要新的 Save Approval。',
        reason: 'retry-requires-approval',
      });
      return ok ? { callId, action: 'failed', reason: 'retry-requires-approval' } : null;
    }
    return null;
  }

  _finishIfExecuting(callId, { status, resultHash = null, error = null, reason }) {
    const call = this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
    if (!call || call.status !== 'executing') return false;
    this.toolGateway.finishCall(callId, { status, resultHash, error });
    this._audit('recovery.toolcall', {
      callId,
      status,
      error,
      reason,
    });
    return true;
  }

  _audit(action, payload) {
    this.audit.append(action, payload);
  }
}

export function createRecoveryService(options) {
  return new RecoveryService(options);
}

export function isRecoverableStatus(status) {
  return status === 'preparing' || status === 'saving' || status === 'save_failed';
}

export { TERMINAL_SUCCESS, TERMINAL_FAILURE };
