import { randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';

const TERMINAL_SUCCESS = new Set(['applied', 'saved']);
const TERMINAL_FAILURE = new Set(['failed', 'verify_failed', 'recovery_required']);
const DEFAULT_LEASE_MS = 30_000;

export class RecoveryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RecoveryError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new RecoveryError(code, message, details);
}

/**
 * C3.0: cross-process recovery ownership.
 *
 * Two layers:
 *  - project lease: only one process recovers a project at a time;
 *  - per-transaction claim with a monotonic fencing token: a stale owner that
 *    resumes after another process took over cannot commit its old result.
 *
 * Every recovery write runs its guard inside the same SQLite transaction as
 * the state change, so claim/lease checks and updates are atomic.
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
    ownerId = null,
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
    this.ownerId = ownerId ?? `recovery-${process.pid}-${randomUUID().slice(0, 8)}`;
  }

  /**
   * Reconcile every unfinished transaction, then any ToolCall left in
   * `executing` state whose transaction is already terminal.
   *
   * If another process holds a live lease this returns `{ skipped: true }`
   * instead of running twice.
   */
  recover({ ttlMs = DEFAULT_LEASE_MS, afterClaim = null } = {}) {
    let lease;
    try {
      lease = this.claimProject(ttlMs);
    } catch (error) {
      if (error instanceof RecoveryError && error.code === 'RECOVERY_LEASE_HELD') {
        return {
          skipped: true,
          reason: 'lease-held',
          holder: error.holder ?? null,
          scanned: 0,
          actions: [],
          toolCalls: [],
        };
      }
      throw this._mapBusy(error);
    }

    const projectGuard = this._projectGuard(lease);
    try {
      if (typeof afterClaim === 'function') afterClaim({ lease });

      const rows = this.db.prepare(`
        SELECT id, status FROM edit_transactions
        WHERE status IN ('preparing', 'saving', 'save_failed')
        ORDER BY created_at ASC
        LIMIT 200
      `).all();

      const actions = [];
      const auditErrors = [];
      let leaseLost = false;
      for (const row of rows) {
        try {
          this._touchProject(lease, ttlMs);
        } catch (error) {
          if (this._isOwnershipError(error)) {
            this._safeAudit('recovery.owner-lost', {
              transactionId: null,
              code: error.code,
              phase: 'touch-lease',
            });
            actions.push({ transactionId: null, action: 'owner-lost', code: error.code });
            leaseLost = true;
            break;
          }
          throw error;
        }
        let claim;
        try {
          claim = this.claimTransaction(row.id, ttlMs, lease);
        } catch (error) {
          throw this._mapBusy(error);
        }
        if (!claim) {
          actions.push({
            transactionId: row.id,
            before: row.status,
            action: 'skipped',
            reason: 'claim-held',
          });
          continue;
        }
        const guard = this._guardFor(row.id, claim, lease);
        const before = row.status;
        let outcome;
        try {
          if (before === 'preparing') {
            outcome = this.editService.recoverApply(row.id, { guard });
          } else if (before === 'saving' || before === 'save_failed') {
            outcome = this.editService.recoverFile(row.id, { guard });
          } else {
            outcome = this.editService.recover(row.id, { guard });
          }
        } catch (error) {
          if (this._isOwnershipError(error)) {
            this._safeAudit('recovery.owner-lost', {
              transactionId: row.id,
              code: error.code,
            });
            actions.push({ transactionId: row.id, before, action: 'owner-lost', code: error.code });
            leaseLost = true;
            break;
          }
          this._safeAudit('recovery.transaction.error', {
            transactionId: row.id,
            before,
            error: error.message,
          });
          actions.push({ transactionId: row.id, before, action: 'error', status: null });
          continue;
        }
        const after = outcome.transaction?.status ?? null;
        actions.push({ transactionId: row.id, before, action: outcome.action, status: after });
        try {
          this._auditGuarded(guard, 'recovery.transaction', {
            transactionId: row.id,
            before,
            action: outcome.action,
            after,
            ownerId: claim.ownerId,
            fencingToken: claim.fencingToken,
          });
        } catch (error) {
          if (this._isOwnershipError(error)) {
            this._safeAudit('recovery.owner-lost', { transactionId: row.id, code: error.code });
            actions.push({ transactionId: row.id, before, action: 'owner-lost', code: error.code });
            leaseLost = true;
            break;
          }
          auditErrors.push({
            action: 'recovery.transaction',
            transactionId: row.id,
            error: error.message,
          });
        }
        try {
          this._reconcileTransactionToolCall(row.id, guard);
        } catch (error) {
          if (this._isOwnershipError(error)) {
            this._safeAudit('recovery.owner-lost', { transactionId: row.id, code: error.code });
            actions.push({ transactionId: row.id, before, action: 'owner-lost', code: error.code });
            leaseLost = true;
            break;
          }
          auditErrors.push({
            action: 'recovery.toolcall',
            transactionId: row.id,
            error: error.message,
          });
        }
      }

      const toolCalls = leaseLost ? [] : this._reconcileOrphanCalls(projectGuard, auditErrors);
      const summary = {
        scanned: rows.length,
        actions,
        toolCalls,
        ownerId: lease.ownerId,
        fencingToken: lease.fencingToken,
        leaseLost,
        auditErrors,
        auditDegraded: auditErrors.length > 0,
      };
      try {
        this._auditGuarded(projectGuard, 'recovery.run', {
          scanned: summary.scanned,
          actions: summary.actions.length,
          toolCalls: summary.toolCalls.length,
          ownerId: lease.ownerId,
          fencingToken: lease.fencingToken,
          leaseLost,
          at: this.now(),
        });
      } catch (error) {
        if (this._isOwnershipError(error)) {
          this._safeAudit('recovery.run.owner-lost', {
            ownerId: lease.ownerId,
            fencingToken: lease.fencingToken,
          });
          summary.leaseLost = true;
        } else {
          auditErrors.push({ action: 'recovery.run', error: error.message });
          summary.auditErrors = auditErrors;
          summary.auditDegraded = true;
        }
      }
      return summary;
    } catch (error) {
      throw this._mapBusy(error);
    } finally {
      this.releaseProject(lease);
    }
  }

  claimProject(ttlMs = DEFAULT_LEASE_MS) {
    return runInTransaction(this.db, () => {
      const at = this.now();
      const row = this.db.prepare(
        'SELECT * FROM recovery_leases WHERE project_id = ?',
      ).get(this.projectId);
      if (row && row.owner_id !== this.ownerId && Number(row.expires_at) > at) {
        fail('RECOVERY_LEASE_HELD', '另一个进程正在执行恢复。', {
          holder: { ownerId: row.owner_id, expiresAt: row.expires_at, fencingToken: row.fencing_token },
        });
      }
      const fencingToken = Number(row?.fencing_token ?? 0) + 1;
      const expiresAt = at + ttlMs;
      this.db.prepare(`
        INSERT INTO recovery_leases
          (project_id, owner_id, fencing_token, acquired_at, expires_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          fencing_token = excluded.fencing_token,
          acquired_at = excluded.acquired_at,
          expires_at = excluded.expires_at
      `).run(this.projectId, this.ownerId, fencingToken, at, expiresAt);
      return { ownerId: this.ownerId, fencingToken, expiresAt };
    });
  }

  claimTransaction(transactionId, ttlMs = DEFAULT_LEASE_MS, lease = null) {
    return runInTransaction(this.db, () => {
      // A transaction claim must never be created or renewed by an owner whose
      // project lease has already expired or been taken over.
      if (lease) this._assertProjectLease(lease);
      const at = this.now();
      const row = this.db.prepare(
        'SELECT * FROM recovery_claims WHERE transaction_id = ?',
      ).get(transactionId);
      if (row && row.owner_id !== this.ownerId && Number(row.expires_at) > at) {
        return null;
      }
      const fencingToken = Number(row?.fencing_token ?? 0) + 1;
      const expiresAt = at + ttlMs;
      this.db.prepare(`
        INSERT INTO recovery_claims
          (transaction_id, owner_id, fencing_token, expires_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(transaction_id) DO UPDATE SET
          owner_id = excluded.owner_id,
          fencing_token = excluded.fencing_token,
          expires_at = excluded.expires_at
      `).run(transactionId, this.ownerId, fencingToken, expiresAt);
      return { transactionId, ownerId: this.ownerId, fencingToken, expiresAt };
    });
  }

  releaseProject(lease) {
    if (!lease) return;
    this.db.prepare(`
      DELETE FROM recovery_leases
      WHERE project_id = ? AND owner_id = ? AND fencing_token = ?
    `).run(this.projectId, lease.ownerId, lease.fencingToken);
  }

  _touchProject(lease, ttlMs) {
    const result = this.db.prepare(`
      UPDATE recovery_leases SET expires_at = ?
      WHERE project_id = ? AND owner_id = ? AND fencing_token = ?
    `).run(this.now() + ttlMs, this.projectId, lease.ownerId, lease.fencingToken);
    if (Number(result.changes) !== 1) {
      fail('RECOVERY_LEASE_LOST', '恢复租约已失效。');
    }
  }

  _assertProjectLease(lease) {
    const at = this.now();
    const row = this.db.prepare(
      'SELECT owner_id, fencing_token, expires_at FROM recovery_leases WHERE project_id = ?',
    ).get(this.projectId);
    if (!row
      || row.owner_id !== lease.ownerId
      || Number(row.fencing_token) !== lease.fencingToken
      || Number(row.expires_at) <= at) {
      fail('RECOVERY_LEASE_LOST', '恢复租约已被其他进程接管。');
    }
  }

  _projectGuard(lease) {
    return () => this._assertProjectLease(lease);
  }

  _guardFor(transactionId, claim, lease) {
    const projectGuard = this._projectGuard(lease);
    return () => {
      projectGuard();
      const at = this.now();
      const row = this.db.prepare(`
        SELECT owner_id, fencing_token, expires_at
        FROM recovery_claims WHERE transaction_id = ?
      `).get(transactionId);
      if (!row
        || row.owner_id !== claim.ownerId
        || Number(row.fencing_token) !== claim.fencingToken
        || Number(row.expires_at) <= at) {
        fail('RECOVERY_CLAIM_LOST', '恢复声明已被其他进程接管。');
      }
    };
  }

  _reconcileTransactionToolCall(transactionId, guard) {
    const row = this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(transactionId);
    if (!row) return null;
    const callId = row.save_tool_call_id ?? row.apply_tool_call_id ?? null;
    if (!callId) return null;
    const role = row.apply_tool_call_id === callId ? 'apply' : 'save';
    return this._reconcileCall(callId, row, guard, role);
  }

  _reconcileOrphanCalls(projectGuard, auditErrors = []) {
    const calls = this.db.prepare(`
      SELECT id FROM tool_calls
      WHERE status IN ('executing', 'unknown')
        AND tool IN ('document.apply_edit', 'document.save')
      ORDER BY created_at ASC
    `).all();
    const reconciled = [];
    for (const call of calls) {
      try {
        const row = this.db.prepare(`
          SELECT * FROM edit_transactions
          WHERE apply_tool_call_id = ? OR save_tool_call_id = ?
          LIMIT 1
        `).get(call.id, call.id);
        if (!row) {
          // No transaction evidence: do not guess. Leave `unknown` alone and
          // only move a stuck `executing` call to `unknown`.
          const deferred = this._deferOrphan(call.id, projectGuard);
          if (deferred) reconciled.push(deferred);
          continue;
        }
        if (TERMINAL_SUCCESS.has(row.status)
          || TERMINAL_FAILURE.has(row.status)
          || row.status === 'verified') {
          const role = row.apply_tool_call_id === call.id ? 'apply' : 'save';
          const result = this._reconcileCall(call.id, row, projectGuard, role);
          if (result) reconciled.push(result);
        }
      } catch (error) {
        if (this._isOwnershipError(error)) throw error;
        auditErrors.push({ action: 'recovery.toolcall', callId: call.id, error: error.message });
      }
    }
    return reconciled;
  }

  _reconcileCall(callId, transactionRow, guard, role = 'save') {
    if (TERMINAL_SUCCESS.has(transactionRow.status)) {
      // `saved` must have a transaction-bound success Receipt. A transaction
      // status alone is not enough evidence.
      if (transactionRow.status === 'saved') {
        const receipt = this.db.prepare(`
          SELECT 1 FROM document_save_receipts
          WHERE transaction_id = ? AND status = 'saved' AND content_hash = ?
        `).get(transactionRow.id, transactionRow.working_content_hash);
        if (!receipt) return this._deferCall(callId, guard, 'missing-receipt');
      }
      if (!transactionRow.working_content_hash) {
        return this._deferCall(callId, guard, 'missing-content-hash');
      }
      const ok = this._finishIfExecuting(callId, {
        status: 'succeeded',
        resultHash: transactionRow.working_content_hash,
        reason: 'transaction-succeeded',
      }, guard);
      return ok ? { callId, action: 'succeeded', reason: 'transaction-succeeded' } : null;
    }
    if (TERMINAL_FAILURE.has(transactionRow.status)) {
      const ok = this._finishIfExecuting(callId, {
        status: 'failed',
        error: `恢复判定：事务状态为 ${transactionRow.status}。`,
        reason: 'transaction-failed',
      }, guard);
      return ok ? { callId, action: 'failed', reason: 'transaction-failed' } : null;
    }
    if (transactionRow.status === 'verified') {
      // A verified transaction means Apply completed, but Save did not finish.
      // The Apply call is successful; the Save attempt is a failed attempt that
      // needs a new Save Approval.
      if (role === 'apply') {
        const ok = this._finishIfExecuting(callId, {
          status: 'succeeded',
          resultHash: transactionRow.working_content_hash ?? null,
          reason: 'apply-completed',
        }, guard);
        return ok ? { callId, action: 'succeeded', reason: 'apply-completed' } : null;
      }
      const ok = this._finishIfExecuting(callId, {
        status: 'failed',
        error: '保存尝试中断；重试需要新的 Save Approval。',
        reason: 'retry-requires-approval',
      }, guard);
      return ok ? { callId, action: 'failed', reason: 'retry-requires-approval' } : null;
    }
    return null;
  }

  _deferCall(callId, guard, reason) {
    return runInTransaction(this.db, () => {
      guard();
      const call = this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
      if (!call || !['executing', 'unknown'].includes(call.status)) return null;
      if (call.status === 'executing') {
        this.toolGateway.markUnknown(callId, `证据不足：${reason}`);
      }
      this.audit.append('recovery.toolcall.deferred', { callId, reason });
      return { callId, action: 'deferred', reason };
    });
  }

  _deferOrphan(callId, guard) {
    return runInTransaction(this.db, () => {
      guard();
      const call = this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
      if (!call) return null;
      if (call.status === 'executing') {
        const result = this.toolGateway.markUnknown(callId, '孤儿 ToolCall：没有对应事务，结果未知。');
        if (result.marked) {
          this.audit.append('recovery.toolcall.deferred', {
            callId,
            reason: 'no-transaction',
            from: 'executing',
            to: 'unknown',
          });
          return { callId, action: 'deferred', reason: 'no-transaction' };
        }
        return null;
      }
      if (call.status === 'unknown') {
        this.audit.append('recovery.toolcall.deferred', {
          callId,
          reason: 'insufficient-evidence',
        });
        return { callId, action: 'deferred', reason: 'insufficient-evidence' };
      }
      return null;
    });
  }

  _finishIfExecuting(callId, { status, resultHash = null, error = null, reason }, guard) {
    return runInTransaction(this.db, () => {
      guard();
      const call = this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
      // `unknown` is what startup recovery leaves behind for a crashed
      // executing call; both states are reconciled from transaction evidence.
      if (!call || !['executing', 'unknown'].includes(call.status)) return false;
      const result = this.toolGateway.reconcileByEvidence(callId, { status, resultHash, error });
      if (!result.reconciled) return false;
      this.audit.append('recovery.toolcall', { callId, status, error, reason });
      return true;
    });
  }

  _safeAudit(action, payload) {
    try {
      this.audit.append(action, payload);
    } catch {
      // Audit is evidence, not a reason to crash the recovery loop.
    }
  }

  _auditGuarded(guard, action, payload) {
    runInTransaction(this.db, () => {
      guard();
      this.audit.append(action, payload);
    });
  }

  _isOwnershipError(error) {
    return error instanceof RecoveryError
      || String(error?.code || '').startsWith('RECOVERY_');
  }

  _mapBusy(error) {
    if (/SQLITE_BUSY|database (?:table )?is locked/i.test(String(error?.message || ''))) {
      return new RecoveryError('RECOVERY_BUSY', '数据库繁忙，恢复未获得写锁，请重试。');
    }
    return error;
  }
}

export function createRecoveryService(options) {
  return new RecoveryService(options);
}

export function isRecoverableStatus(status) {
  return status === 'preparing' || status === 'saving' || status === 'save_failed';
}

export { TERMINAL_SUCCESS, TERMINAL_FAILURE };
