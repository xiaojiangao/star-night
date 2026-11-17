/**
 * M5.3-B B2.2.4: execution claim and crash-window classification.
 *
 * This service never executes a Handler, never consumes an Approval and never
 * retries a write. It only records one execution claim per resumed original
 * call and classifies persisted evidence into:
 *   execute | in_progress | already_settled | unknown | recovery_required
 */

import { randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';

const EXECUTION_STATUSES = new Set([
  'claimed', 'started', 'settled', 'unknown', 'recovery_required', 'canceled',
]);
const SETTLE_STATUSES = new Set(['settled', 'unknown', 'recovery_required', 'canceled']);

export class AgentRunExecutionError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentRunExecutionError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new AgentRunExecutionError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('EXECUTION_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export class AgentRunExecutionService {
  constructor({
    db,
    projectId,
    waitService,
    approvalService,
    executionControl = null,
    audit = null,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
  }) {
    if (!db) throw new Error('AgentRunExecutionService 需要数据库连接。');
    if (!projectId) throw new Error('AgentRunExecutionService 需要 projectId。');
    if (!waitService) throw new Error('AgentRunExecutionService 需要 AgentRunWaitService。');
    if (!approvalService || typeof approvalService.get !== 'function') {
      throw new Error('AgentRunExecutionService 需要 ExecutionApprovalService。');
    }
    if (executionControl != null
      && typeof executionControl.assertExecutionAllowed !== 'function') {
      throw new Error('executionControl 必须支持 assertExecutionAllowed。');
    }
    this.db = db;
    this.projectId = projectId;
    this.waitService = waitService;
    this.approvalService = approvalService;
    this.executionControl = executionControl;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
    this.idFactory = idFactory;
  }

  prepareExecution({
    waitId,
    runId,
    modelCallId,
    tool,
    argsHash,
    approvalId,
    processInstanceId,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(runId, 'runId');
    requiredString(modelCallId, 'modelCallId');
    requiredString(tool, 'tool');
    requiredString(argsHash, 'argsHash');
    requiredString(approvalId, 'approvalId');
    requiredString(processInstanceId, 'processInstanceId');

    return runInTransaction(this.db, () => {
      const wait = this.waitService.get(waitId);
      // This read happens inside the same IMMEDIATE transaction that inserts
      // the claim. If Kill committed first, the claim cannot be created; if
      // this claim commits first, it is already in the executing boundary.
      if (this.executionControl) {
        this.executionControl.assertExecutionAllowed({
          generation: Number(wait.controlGeneration ?? 0),
          action: 'execution.claim',
        });
      }
      if (wait.status === 'denied') {
        return { action: 'denied', execution: null, wait, evidence: null };
      }
      if (wait.status !== 'approved') {
        return { action: 'not_resumed', execution: null, wait, evidence: null };
      }
      if (wait.runId !== runId) fail('EXECUTION_RUN_MISMATCH', 'Wait 不属于该 Run。');
      if (wait.processInstanceId !== processInstanceId) {
        fail('EXECUTION_PROCESS_MISMATCH', 'Wait 属于其他进程实例。');
      }
      if (wait.approvalId !== approvalId) {
        fail('EXECUTION_APPROVAL_MISMATCH', 'Approval 与 Wait 绑定不一致。');
      }
      if (wait.modelCallId !== modelCallId) {
        fail('EXECUTION_CALL_MISMATCH', 'modelCallId 与原始调用不一致。');
      }

      const existing = this._findExecution(runId, modelCallId, waitId);
      if (existing) {
        if (existing.tool !== tool || existing.args_hash !== argsHash) {
          fail('CALL_ID_REUSE_WRITE', '同一 callId 使用了不同参数。', {
            executionId: existing.id,
          });
        }
        return this._refreshExisting(existing, wait, processInstanceId);
      }
      if (wait.tool !== tool || wait.argsHash !== argsHash) {
        fail('EXECUTION_CALL_MISMATCH', '执行请求与恢复的原始调用不一致。');
      }

      const approval = this.approvalService.get(approvalId);
      const evidence = this._evidenceFor(wait);
      const classified = this._classify(approval, evidence, wait);
      const execution = this._insertExecution({
        wait,
        approvalId,
        processInstanceId,
        status: classified.status,
        transactionId: classified.transactionId ?? null,
        evidence: classified.evidence,
        error: classified.error ?? null,
      });
      return {
        action: classified.action,
        execution,
        wait,
        evidence: classified.evidence,
      };
    });
  }

  /**
   * B4.4 startup reconciliation for claims owned by an older process.
   * Evidence wins over process exit: Receipt/Intent/recovery_required are
   * classified with the existing B2/B3 rules; a claim without evidence is
   * never re-executed, it becomes unknown.
   */
  recoverOldProcess({ processInstanceId } = {}) {
    requiredString(processInstanceId, 'processInstanceId');
    const rows = this.db.prepare(`
      SELECT * FROM agent_run_executions
      WHERE project_id = ?
        AND process_instance_id != ?
        AND status IN ('claimed', 'started')
      ORDER BY created_at ASC
    `).all(this.projectId, processInstanceId);
    const errors = [];
    const recovered = [];
    for (const row of rows) {
      try {
        const wait = this.waitService.get(row.wait_id);
        const approval = this.approvalService.get(row.approval_id);
        const evidence = this._evidenceFor(wait);
        const classified = this._classify(approval, evidence, wait);
        let status = classified.status;
        let error = classified.error ?? null;
        let transactionId = classified.transactionId ?? null;
        let evidenceOut = classified.evidence;
        if (classified.action === 'execute') {
          status = 'unknown';
          transactionId = null;
          error = row.status === 'claimed'
            ? 'PROCESS_EXITED_BEFORE_START'
            : 'PROCESS_EXITED';
          evidenceOut = { reason: error };
        }
        const updated = this._setExecution(
          row.id,
          status,
          transactionId,
          evidenceOut,
          error,
        );
        this.audit.append('agent.execution.recovered', {
          executionId: row.id,
          runId: row.run_id,
          waitId: row.wait_id,
          previousStatus: row.status,
          status,
          reason: error,
        });
        recovered.push({
          executionId: row.id,
          previousStatus: row.status,
          status: updated.status,
          reason: error,
        });
      } catch (error) {
        errors.push({
          executionId: row.id,
          runId: row.run_id,
          waitId: row.wait_id,
          code: error.code ?? 'EXECUTION_STALE_RECOVERY_FAILED',
          message: error.message,
        });
      }
    }
    if (errors.length) {
      const failure = new AgentRunExecutionError(
        'EXECUTION_STALE_RECOVERY_FAILED',
        '旧进程 Execution Claim 恢复失败，启动恢复不能完成。',
      );
      failure.errors = errors;
      throw failure;
    }
    return { recovered: recovered.length, executions: recovered };
  }

  markStarted({ executionId, processInstanceId }) {
    requiredString(executionId, 'executionId');
    requiredString(processInstanceId, 'processInstanceId');
    return runInTransaction(this.db, () => {
      const row = this._row(executionId);
      if (!row) fail('EXECUTION_NOT_FOUND', '执行记录不存在。');
      if (row.process_instance_id !== processInstanceId) {
        fail('EXECUTION_PROCESS_MISMATCH', '执行记录属于其他进程实例。');
      }
      if (row.status !== 'claimed') {
        fail('EXECUTION_STATE', `执行记录状态是 ${row.status}，不能标记为 started。`);
      }
      this.db.prepare(`
        UPDATE agent_run_executions
        SET status = 'started', updated_at = ?
        WHERE id = ? AND project_id = ? AND status = 'claimed'
      `).run(this.now(), executionId, this.projectId);
      return this.get(executionId);
    });
  }

  settle({
    executionId,
    status,
    transactionId = null,
    evidence = null,
    error = null,
    processInstanceId = null,
  }) {
    requiredString(executionId, 'executionId');
    if (!SETTLE_STATUSES.has(status)) {
      fail('EXECUTION_STATUS_INVALID', 'settle 状态必须是 settled/unknown/recovery_required/canceled。');
    }
    return runInTransaction(this.db, () => {
      const row = this._row(executionId);
      if (!row) fail('EXECUTION_NOT_FOUND', '执行记录不存在。');
      if (processInstanceId != null && row.process_instance_id !== processInstanceId) {
        fail('EXECUTION_PROCESS_MISMATCH', '执行记录属于其他进程实例。');
      }
      if (row.status === 'settled') {
        return this.get(executionId);
      }
      const updated = this.db.prepare(`
        UPDATE agent_run_executions
        SET status = ?, transaction_id = COALESCE(?, transaction_id),
            evidence_json = COALESCE(?, evidence_json), error = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND status IN ('claimed','started')
      `).run(
        status,
        transactionId,
        evidence == null ? null : JSON.stringify(evidence),
        error,
        this.now(),
        executionId,
        this.projectId,
      );
      if (Number(updated.changes) !== 1) {
        fail('EXECUTION_STATE', '执行记录已结算或状态不再可结算。');
      }
      return this.get(executionId);
    });
  }

  get(executionId) {
    requiredString(executionId, 'executionId');
    const row = this.db.prepare(`
      SELECT * FROM agent_run_executions WHERE id = ? AND project_id = ?
    `).get(executionId, this.projectId);
    if (!row) fail('EXECUTION_NOT_FOUND', '执行记录不存在。');
    return this._view(row);
  }

  getByCall(runId, modelCallId) {
    requiredString(runId, 'runId');
    requiredString(modelCallId, 'modelCallId');
    const row = this.db.prepare(`
      SELECT * FROM agent_run_executions
      WHERE project_id = ? AND run_id = ? AND model_call_id = ?
    `).get(this.projectId, runId, modelCallId);
    return row ? this._view(row) : null;
  }

  _findExecution(runId, modelCallId, waitId) {
    return this.db.prepare(`
      SELECT * FROM agent_run_executions
      WHERE project_id = ? AND (run_id = ? AND model_call_id = ? OR wait_id = ?)
      ORDER BY created_at ASC
      LIMIT 1
    `).get(this.projectId, runId, modelCallId, waitId);
  }

  _refreshExisting(existing, wait, processInstanceId) {
    if (existing.status === 'settled') {
      return { action: 'already_settled', execution: this._view(existing), wait, evidence: null };
    }
    if (existing.status === 'unknown') {
      return { action: 'unknown', execution: this._view(existing), wait, evidence: null };
    }
    if (existing.status === 'recovery_required') {
      return {
        action: 'recovery_required',
        execution: this._view(existing),
        wait,
        evidence: null,
      };
    }
    if (existing.process_instance_id !== processInstanceId) {
      const updated = this._setExecution(existing.id, 'unknown', null, {
        reason: 'PROCESS_EXITED',
      }, 'EXECUTION_PROCESS_EXITED');
      return { action: 'unknown', execution: updated, wait, evidence: null };
    }
    const approval = this.approvalService.get(wait.approvalId);
    const evidence = this._evidenceFor(wait);
    const classified = this._classify(approval, evidence, wait);
    if (classified.action === 'execute') {
      return { action: 'in_progress', execution: this._view(existing), wait, evidence };
    }
    const status = classified.status;
    const updated = this._setExecution(
      existing.id,
      status,
      classified.transactionId ?? null,
      classified.evidence,
      classified.error ?? null,
    );
    return { action: classified.action, execution: updated, wait, evidence };
  }

  _setExecution(executionId, status, transactionId, evidence, error) {
    this.db.prepare(`
      UPDATE agent_run_executions
      SET status = ?, transaction_id = COALESCE(?, transaction_id),
          evidence_json = ?, error = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(
      status,
      transactionId,
      evidence == null ? null : JSON.stringify(evidence),
      error,
      this.now(),
      executionId,
      this.projectId,
    );
    return this.get(executionId);
  }

  _insertExecution({
    wait,
    approvalId,
    processInstanceId,
    status,
    transactionId,
    evidence,
    error,
  }) {
    const id = this.idFactory();
    const at = this.now();
    this.db.prepare(`
      INSERT INTO agent_run_executions
        (id, project_id, run_id, wait_id, model_call_id, tool, args_hash,
         approval_id, status, transaction_id, evidence_json,
         process_instance_id, created_at, updated_at, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      wait.runId,
      wait.id,
      wait.modelCallId,
      wait.tool,
      wait.argsHash,
      approvalId,
      status,
      transactionId,
      evidence == null ? null : JSON.stringify(evidence),
      processInstanceId,
      at,
      at,
      error,
    );
    return this.get(id);
  }

  _evidenceFor(wait) {
    let transaction = null;
    if (wait.approvalKind === 'apply') {
      transaction = this.db.prepare(`
        SELECT * FROM edit_transactions
        WHERE proposal_id = ? ORDER BY created_at DESC LIMIT 1
      `).get(wait.proposalId);
    } else if (wait.transactionId) {
      transaction = this.db.prepare(
        'SELECT * FROM edit_transactions WHERE id = ?',
      ).get(wait.transactionId);
    }
    let receipt = null;
    if (transaction) {
      receipt = this.db.prepare(`
        SELECT * FROM document_save_receipts
        WHERE transaction_id = ? AND status = 'saved'
        ORDER BY created_at DESC LIMIT 1
      `).get(transaction.id);
    }
    let toolCall = null;
    if (transaction) {
      const callId = wait.approvalKind === 'apply'
        ? transaction.apply_tool_call_id
        : transaction.save_tool_call_id;
      if (callId) {
        toolCall = this.db.prepare('SELECT * FROM tool_calls WHERE id = ?').get(callId);
      }
    }
    return {
      transaction,
      receipt,
      toolCall,
    };
  }

  _classify(approval, evidence, wait) {
    const { transaction, receipt, toolCall } = evidence;
    if (!transaction) {
      if (approval.usedAt != null) {
        return {
          action: 'unknown',
          status: 'unknown',
          error: 'APPROVAL_CONSUMED_NO_INTENT',
          evidence: { reason: 'APPROVAL_CONSUMED_NO_INTENT' },
        };
      }
      if (wait.approvalKind === 'save') {
        return {
          action: 'recovery_required',
          status: 'recovery_required',
          error: 'SAVE_TRANSACTION_MISSING',
          evidence: { reason: 'SAVE_TRANSACTION_MISSING' },
        };
      }
      return {
        action: 'execute',
        status: 'claimed',
        evidence: { reason: 'APPROVAL_UNUSED_NO_INTENT' },
      };
    }

    const evidenceView = {
      transactionId: transaction.id,
      transactionStatus: transaction.status,
      toolCallStatus: toolCall?.status ?? null,
      receiptId: receipt?.id ?? null,
    };

    if (wait.approvalKind === 'apply') {
      if (['applied', 'verified', 'saved'].includes(transaction.status)) {
        return {
          action: 'already_settled',
          status: 'settled',
          transactionId: transaction.id,
          evidence: evidenceView,
        };
      }
      if (transaction.status === 'preparing') {
        return {
          action: 'recovery_required',
          status: 'recovery_required',
          transactionId: transaction.id,
          error: 'INTENT_PREPARING',
          evidence: { ...evidenceView, recommendedRecovery: 'recoverApply' },
        };
      }
      return {
        action: 'recovery_required',
        status: 'recovery_required',
        transactionId: transaction.id,
        error: `TRANSACTION_${String(transaction.status).toUpperCase()}`,
        evidence: { ...evidenceView, recommendedRecovery: 'recoverFile' },
      };
    }

    if (transaction.status === 'saved') {
      if (receipt) {
        return {
          action: 'already_settled',
          status: 'settled',
          transactionId: transaction.id,
          evidence: evidenceView,
        };
      }
      return {
        action: 'recovery_required',
        status: 'recovery_required',
        transactionId: transaction.id,
        error: 'RECEIPT_MISSING',
        evidence: evidenceView,
      };
    }
    if (transaction.status === 'verified' && approval.usedAt == null) {
      return {
        action: 'execute',
        status: 'claimed',
        transactionId: transaction.id,
        evidence: { ...evidenceView, reason: 'VERIFIED_NOT_STARTED' },
      };
    }
    if (transaction.status === 'verified' && approval.usedAt != null) {
      return {
        action: 'unknown',
        status: 'unknown',
        transactionId: transaction.id,
        error: 'APPROVAL_CONSUMED_BEFORE_SAVING',
        evidence: evidenceView,
      };
    }
    return {
      action: 'recovery_required',
      status: 'recovery_required',
      transactionId: transaction.id,
      error: `TRANSACTION_${String(transaction.status).toUpperCase()}`,
      evidence: { ...evidenceView, recommendedRecovery: 'recoverFile' },
    };
  }

  _row(executionId) {
    return this.db.prepare(`
      SELECT * FROM agent_run_executions WHERE id = ? AND project_id = ?
    `).get(executionId, this.projectId);
  }

  _view(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      runId: row.run_id,
      waitId: row.wait_id,
      modelCallId: row.model_call_id,
      tool: row.tool,
      argsHash: row.args_hash,
      approvalId: row.approval_id ?? null,
      status: row.status,
      transactionId: row.transaction_id ?? null,
      evidence: parseJson(row.evidence_json, null),
      processInstanceId: row.process_instance_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      error: row.error ?? null,
    };
  }
}

export function createAgentRunExecutionService(options) {
  return new AgentRunExecutionService(options);
}
