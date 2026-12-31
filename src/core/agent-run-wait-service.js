import { randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';

import { assertTransition } from './state-machine.js';
import { runInTransaction } from './transaction.js';

const WAIT_STATUSES = new Set(['pending', 'approved', 'denied', 'canceled', 'expired']);
const APPROVAL_KINDS = new Set(['apply', 'save', 'exec']);
const RESOLUTIONS = new Set(['approved', 'denied', 'canceled', 'expired']);
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;

export class AgentRunWaitError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AgentRunWaitError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new AgentRunWaitError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('WAIT_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function optionalString(value, label) {
  if (value != null && (typeof value !== 'string' || !value.trim())) {
    fail('WAIT_ARGUMENT_INVALID', `${label} 必须是非空字符串或 null。`, { field: label });
  }
  return value == null ? null : value;
}

function plainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('WAIT_ARGUMENT_INVALID', `${label} 必须是对象。`, { field: label });
  }
  return value;
}

function assertNoToken(value, path = 'checkpoint') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'approvalToken' || key === 'approval_token') {
      fail('WAIT_TOKEN_PERSISTED', `Checkpoint 不能包含 Approval token：${path}.${key}`);
    }
    assertNoToken(child, `${path}.${key}`);
  }
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export class AgentRunWaitService {
  constructor({
    db,
    projectId,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
    maxCheckpointBytes = 1024 * 1024,
    audit = null,
    executionControl = null,
    sessionLifecycle = null,
  }) {
    if (!db) throw new Error('AgentRunWaitService 需要数据库连接。');
    if (!projectId) throw new Error('AgentRunWaitService 需要 projectId。');
    if (executionControl != null
      && typeof executionControl.assertExecutionAllowed !== 'function') {
      throw new Error('executionControl 必须支持 assertExecutionAllowed。');
    }
    if (sessionLifecycle != null
      && typeof sessionLifecycle.registerForWait !== 'function') {
      throw new Error('sessionLifecycle 必须支持 registerForWait。');
    }
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
    this.maxCheckpointBytes = Math.max(1, Number(maxCheckpointBytes) || 1);
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.executionControl = executionControl;
    this.sessionLifecycle = sessionLifecycle;
  }

  createPending({
    runId,
    tool,
    toolVersion = null,
    modelCallId,
    argsHash,
    approval,
    conversation,
    counters,
    identity,
    deviceId = null,
    processInstanceId,
    ttlMs = DEFAULT_TTL_MS,
    controlGeneration = null,
  } = {}) {
    requiredString(runId, 'runId');
    requiredString(tool, 'tool');
    requiredString(modelCallId, 'modelCallId');
    requiredString(argsHash, 'argsHash');
    requiredString(identity, 'identity');
    requiredString(processInstanceId, 'processInstanceId');
    optionalString(toolVersion, 'toolVersion');
    optionalString(deviceId, 'deviceId');
    if (!approval || typeof approval !== 'object' || Array.isArray(approval)) {
      fail('WAIT_ARGUMENT_INVALID', 'approval 必须是对象。', { field: 'approval' });
    }
    if (!APPROVAL_KINDS.has(approval.kind)) {
      fail('WAIT_APPROVAL_KIND', 'approval.kind 必须是 apply、save 或 exec。');
    }
    if (approval.kind === 'apply') requiredString(approval.proposalId, 'approval.proposalId');
    if (approval.kind === 'save') requiredString(approval.transactionId, 'approval.transactionId');
    if (approval.kind === 'exec') requiredString(approval.commandHash, 'approval.commandHash');
    const commandSummary = approval.kind === 'exec'
      ? optionalString(approval.commandSummary ?? null, 'approval.commandSummary')
      : null;
    plainObject(conversation, 'conversation');
    plainObject(counters, 'counters');
    assertNoToken(conversation);
    assertNoToken(counters);

    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
      fail('WAIT_TTL_INVALID', `ttlMs 必须在 1..${MAX_TTL_MS} 之间。`);
    }
    if (controlGeneration != null
      && (!Number.isInteger(controlGeneration) || controlGeneration < 0)) {
      fail('WAIT_ARGUMENT_INVALID', 'controlGeneration 必须是非负整数或 null。');
    }

    const conversationJson = JSON.stringify(conversation);
    const countersJson = JSON.stringify(counters);
    const bytes = Buffer.byteLength(conversationJson, 'utf8')
      + Buffer.byteLength(countersJson, 'utf8');
    if (bytes > this.maxCheckpointBytes) {
      fail('WAIT_CHECKPOINT_TOO_LARGE', `Checkpoint ${bytes} 字节，超过上限 ${this.maxCheckpointBytes}。`);
    }

    const id = this.idFactory();
    const createdAt = this.now();
    const expiresAt = createdAt + ttlMs;

    const result = runInTransaction(this.db, () => {
      let boundGeneration = controlGeneration ?? 0;
      if (this.executionControl) {
        boundGeneration = this.executionControl.assertExecutionAllowed({
          generation: controlGeneration,
          action: 'wait.create',
        }).generation;
      }
      const existing = this.db.prepare(`
        SELECT id FROM agent_run_waits
        WHERE project_id = ? AND run_id = ? AND status = 'pending'
      `).get(this.projectId, runId);
      if (existing) {
        fail('WAIT_ALREADY_PENDING', '该 Run 已有 pending Wait。', {
          waitId: existing.id,
        });
      }
      assertTransition('agent_run', 'running', 'waiting_approval');
      const updated = this.db.prepare(`
        UPDATE agent_runs
        SET status = 'waiting_approval',
            used = ?,
            process_instance_id = ?
        WHERE id = ? AND project_id = ? AND status = 'running'
      `).run(countersJson, processInstanceId, runId, this.projectId);
      if (Number(updated.changes) !== 1) {
        fail('WAIT_RUN_STATE', 'Run 不在 running 状态，不能进入 waiting_approval。');
      }
      this.db.prepare(`
        INSERT INTO agent_run_waits
          (id, project_id, run_id, status, tool, tool_version, model_call_id,
           args_hash, approval_kind, proposal_id, transaction_id, command_hash,
           command_summary, review_acceptance_id, approval_id, identity, device_id,
           conversation_json, counters_json, control_generation,
           created_at, expires_at, resolved_at, resolution, resolved_by, error,
           process_instance_id)
        VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)
      `).run(
        id,
        this.projectId,
        runId,
        tool,
        toolVersion,
        modelCallId,
        argsHash,
        approval.kind,
        approval.proposalId ?? null,
        approval.transactionId ?? null,
        approval.commandHash ?? null,
        commandSummary,
        approval.reviewAcceptanceId ?? null,
        identity,
        deviceId,
        conversationJson,
        countersJson,
        boundGeneration,
        createdAt,
        expiresAt,
        processInstanceId,
      );
      return this.get(id);
    });
    return result;
  }

  /**
   * P0: settle a resumed run after its pending call executes. This stays in
   * the Wait service because it is the allowed authority for agent_runs state.
   */
  settleRun({
    runId,
    status,
    outcome = null,
    technical = null,
    verification = null,
  } = {}) {
    requiredString(runId, 'runId');
    if (!['done', 'partial', 'failed', 'canceled'].includes(status)) {
      fail('WAIT_RUN_STATUS_INVALID', `未知 Agent Run 状态：${String(status)}`);
    }
    assertTransition('agent_run', 'running', status);
    const at = this.now();
    const updated = this.db.prepare(`
      UPDATE agent_runs
      SET status = ?, outcome = ?, technical_verification = ?, verification = ?, finished_at = ?
      WHERE id = ? AND project_id = ? AND status = 'running'
    `).run(
      status,
      outcome,
      technical == null ? null : JSON.stringify(technical),
      verification == null ? null : JSON.stringify(verification),
      at,
      runId,
      this.projectId,
    );
    if (Number(updated.changes) !== 1) {
      fail('WAIT_RUN_STATE', 'Run 不在 running 状态，不能结算。');
    }
    return { runId, status, outcome };
  }

  /** P0: persist technical verification without touching user acceptance. */
  setTechnicalVerification({ runId, technical } = {}) {
    requiredString(runId, 'runId');
    if (!technical || typeof technical !== 'object') {
      fail('WAIT_RUN_TECHNICAL_INVALID', 'technical verification 必须是对象。');
    }
    const updated = this.db.prepare(`
      UPDATE agent_runs
      SET technical_verification = ?
      WHERE id = ? AND project_id = ?
    `).run(JSON.stringify(technical), runId, this.projectId);
    if (Number(updated.changes) !== 1) {
      fail('WAIT_RUN_NOT_FOUND', 'Agent Run 不存在。');
    }
    return { runId, technical };
  }

  /** P0: update only the task-level outcome after a terminal run is accepted. */
  updateOutcome({ runId, outcome, verification = null } = {}) {
    requiredString(runId, 'runId');
    if (typeof outcome !== 'string' || !outcome) {
      fail('WAIT_RUN_OUTCOME_INVALID', 'Agent Run outcome 必须是非空字符串。');
    }
    const updated = this.db.prepare(`
      UPDATE agent_runs
      SET outcome = ?, verification = ?
      WHERE id = ? AND project_id = ?
    `).run(
      outcome,
      verification == null ? null : JSON.stringify(verification),
      runId,
      this.projectId,
    );
    if (Number(updated.changes) !== 1) {
      fail('WAIT_RUN_NOT_FOUND', 'Agent Run 不存在。');
    }
    return { runId, outcome };
  }

  get(waitId) {
    requiredString(waitId, 'waitId');
    const row = this.db.prepare(`
      SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?
    `).get(waitId, this.projectId);
    if (!row) fail('WAIT_NOT_FOUND', 'Wait 不存在。');
    return this._view(row);
  }

  getPendingForRun(runId) {
    requiredString(runId, 'runId');
    const row = this.db.prepare(`
      SELECT * FROM agent_run_waits
      WHERE project_id = ? AND run_id = ? AND status = 'pending'
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(this.projectId, runId);
    return row ? this._view(row) : null;
  }

  listForRun(runId) {
    requiredString(runId, 'runId');
    return this.db.prepare(`
      SELECT * FROM agent_run_waits
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, runId).map((row) => this._view(row));
  }

  listPending(limit = 50) {
    return this.db.prepare(`
      SELECT * FROM agent_run_waits
      WHERE project_id = ? AND status = 'pending'
      ORDER BY created_at ASC, rowid ASC
      LIMIT ?
    `).all(this.projectId, limit).map((row) => this._view(row));
  }

  bindApproval({
    waitId,
    approvalId,
    reviewAcceptanceId = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(approvalId, 'approvalId');
    optionalString(reviewAcceptanceId, 'reviewAcceptanceId');
    return runInTransaction(this.db, () => {
      const row = this.db.prepare(`
        SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?
      `).get(waitId, this.projectId);
      if (!row) fail('WAIT_NOT_FOUND', 'Wait 不存在。');
      if (row.status !== 'pending') {
        fail('WAIT_NOT_PENDING', `Wait 状态是 ${row.status}，不能绑定 Approval。`);
      }
      if (row.approval_id) {
        fail('WAIT_ALREADY_APPROVED', 'Wait 已绑定 Approval。', {
          approvalId: row.approval_id,
        });
      }
      const updated = this.db.prepare(`
        UPDATE agent_run_waits
        SET approval_id = ?, review_acceptance_id = COALESCE(?, review_acceptance_id)
        WHERE id = ? AND project_id = ? AND status = 'pending' AND approval_id IS NULL
      `).run(approvalId, reviewAcceptanceId, waitId, this.projectId);
      if (Number(updated.changes) !== 1) {
        fail('WAIT_BIND_FAILED', 'Approval 绑定失败。');
      }
      return this.get(waitId);
    });
  }

  resolve({
    waitId,
    resolution,
    approvalId = null,
    resolvedBy = 'host',
    error = null,
    controlGeneration = null,
  } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(resolvedBy, 'resolvedBy');
    if (!RESOLUTIONS.has(resolution)) {
      fail('WAIT_RESOLUTION_INVALID', 'resolution 必须是 approved/denied/canceled/expired。');
    }
    optionalString(approvalId, 'approvalId');
    optionalString(error, 'error');
    const targetRunStatus = {
      approved: 'running',
      denied: 'running',
      canceled: 'canceled',
      expired: 'expired',
    }[resolution];

    return runInTransaction(this.db, () => {
      const row = this.db.prepare(`
        SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?
      `).get(waitId, this.projectId);
      if (!row) fail('WAIT_NOT_FOUND', 'Wait 不存在。');
      if (row.status !== 'pending') {
        fail('WAIT_NOT_PENDING', `Wait 状态是 ${row.status}，不能再次结算。`);
      }
      if (controlGeneration != null
        && Number(controlGeneration) !== Number(row.control_generation)) {
        fail('WAIT_GENERATION_MISMATCH', 'Wait generation 已变化。');
      }
      assertTransition('agent_run', 'waiting_approval', targetRunStatus);
      const at = this.now();
      const updated = this.db.prepare(`
        UPDATE agent_run_waits
        SET status = ?, resolved_at = ?, resolution = ?, resolved_by = ?,
            approval_id = COALESCE(?, approval_id),
            error = ?
        WHERE id = ? AND project_id = ? AND status = 'pending'
      `).run(
        resolution,
        at,
        resolution,
        resolvedBy,
        approvalId,
        error,
        waitId,
        this.projectId,
      );
      if (Number(updated.changes) !== 1) {
        fail('WAIT_RESOLVE_FAILED', 'Wait 结算失败。');
      }
      const run = this.db.prepare(`
        UPDATE agent_runs
        SET status = ?, finished_at = ?
        WHERE id = ? AND project_id = ? AND status = 'waiting_approval'
      `).run(
        targetRunStatus,
        targetRunStatus === 'running' ? null : at,
        row.run_id,
        this.projectId,
      );
      if (Number(run.changes) !== 1) {
        fail('WAIT_RUN_STATE', 'Run 不在 waiting_approval 状态。');
      }
      if (this.sessionLifecycle
        && (resolution === 'canceled' || resolution === 'expired')) {
        // Register inside the same transaction. Actual close happens later,
        // outside the Wait settlement transaction.
        this.sessionLifecycle.registerForWait({
          waitId,
          reason: `wait_${resolution}`,
          actor: resolvedBy,
        });
      }
      return this.get(waitId);
    });
  }

  /**
   * B2 lifecycle: expire waiting_approval Run/Wait pairs owned by an older
   * process instance. Never touches other Run states, never revokes unused
   * Approvals, and refuses to clean a pair whose Wait/Run process IDs disagree.
   */
  expireStaleProcess({ processInstanceId } = {}) {
    requiredString(processInstanceId, 'processInstanceId');
    const rows = this.db.prepare(`
      SELECT w.id AS wait_id, w.status AS wait_status,
             w.process_instance_id AS wait_process,
             r.id AS run_id, r.process_instance_id AS run_process,
             r.status AS run_status
      FROM agent_run_waits w
      JOIN agent_runs r ON r.id = w.run_id
      WHERE w.project_id = ?
        AND r.status = 'waiting_approval'
        AND r.process_instance_id != ?
      ORDER BY w.created_at ASC
    `).all(this.projectId, processInstanceId);
    const skipped = [];
    const errors = [];
    let expired = 0;
    for (const row of rows) {
      if (row.wait_status !== 'pending') {
        const detail = {
          waitId: row.wait_id,
          runId: row.run_id,
          waitStatus: row.wait_status,
          reason: 'WAIT_STATE_INCONSISTENT',
        };
        try {
          this.audit.append('agent.run.stale-skip', detail);
        } catch (error) {
          errors.push({ ...detail, code: 'AUDIT_FAILED', message: error.message });
        }
        skipped.push(detail);
        continue;
      }
      if (row.wait_process !== row.run_process) {
        const detail = {
          waitId: row.wait_id,
          runId: row.run_id,
          waitProcess: row.wait_process,
          runProcess: row.run_process,
          reason: 'PROCESS_INSTANCE_MISMATCH',
        };
        try {
          this.audit.append('agent.run.stale-skip', detail);
        } catch (error) {
          errors.push({ ...detail, code: 'AUDIT_FAILED', message: error.message });
        }
        skipped.push(detail);
        continue;
      }
      try {
        this.resolve({
          waitId: row.wait_id,
          resolution: 'expired',
          resolvedBy: 'system',
          error: 'PROCESS_EXITED',
        });
        this.audit.append('agent.run.stale-expired', {
          waitId: row.wait_id,
          runId: row.run_id,
          processInstanceId: row.run_process,
        });
        expired += 1;
      } catch (error) {
        errors.push({
          waitId: row.wait_id,
          runId: row.run_id,
          code: error.code ?? 'STALE_EXPIRE_FAILED',
          message: error.message,
        });
      }
    }
    if (errors.length) {
      const failure = new AgentRunWaitError(
        'STALE_CLEANUP_FAILED',
        '旧进程 Wait/Run 清理失败，启动必须失败关闭。',
      );
      failure.errors = errors;
      failure.skipped = skipped;
      throw failure;
    }
    return { expired, skipped, errors };
  }

  /**
   * B4.4 startup recovery for waits owned by an older process.
   * pending waits use the normal one-time resolve path; approved waits are
   * closed here because resume already moved the Run out of waiting_approval.
   * The caller owns the surrounding transaction so Wait/Run recovery is atomic.
   */
  recoverStaleForProcess({ processInstanceId, resolution = 'expired' } = {}) {
    requiredString(processInstanceId, 'processInstanceId');
    if (!['canceled', 'expired'].includes(resolution)) {
      fail('WAIT_RESOLUTION_INVALID', '启动恢复 resolution 必须是 canceled 或 expired。');
    }
    const rows = this.db.prepare(`
      SELECT w.*, r.process_instance_id AS run_process,
             r.status AS run_status
      FROM agent_run_waits w
      JOIN agent_runs r ON r.id = w.run_id
      WHERE w.project_id = ?
        AND w.status IN ('pending', 'approved')
        AND w.process_instance_id != ?
      ORDER BY w.created_at ASC
    `).all(this.projectId, processInstanceId);
    const skipped = [];
    const errors = [];
    let recovered = 0;
    for (const row of rows) {
      if (row.run_process !== row.process_instance_id) {
        const detail = {
          waitId: row.id,
          runId: row.run_id,
          waitProcess: row.process_instance_id,
          runProcess: row.run_process,
          reason: 'PROCESS_INSTANCE_MISMATCH',
        };
        this.audit.append('agent.run.stale-skip', detail);
        skipped.push(detail);
        continue;
      }
      try {
        if (row.status === 'pending') {
          this.resolve({
            waitId: row.id,
            resolution,
            resolvedBy: 'startup',
            error: resolution === 'canceled' ? 'KILL_RECOVERY' : 'PROCESS_EXITED',
          });
        } else {
          this._recoverApprovedWait(row, resolution);
        }
        this.audit.append('agent.run.stale-recovered', {
          waitId: row.id,
          runId: row.run_id,
          previousStatus: row.status,
          resolution,
          processInstanceId: row.process_instance_id,
        });
        recovered += 1;
      } catch (error) {
        if (error?.code === 'WAIT_RUN_STATE' || error?.code === 'WAIT_NOT_PENDING') {
          skipped.push({
            waitId: row.id,
            runId: row.run_id,
            reason: error.code,
          });
          continue;
        }
        errors.push({
          waitId: row.id,
          runId: row.run_id,
          code: error.code ?? 'STALE_RECOVERY_FAILED',
          message: error.message,
        });
      }
    }
    if (errors.length) {
      const failure = new AgentRunWaitError(
        'STALE_CLEANUP_FAILED',
        '旧进程 Wait 恢复失败，启动恢复不能完成。',
      );
      failure.errors = errors;
      failure.skipped = skipped;
      throw failure;
    }
    return { recovered, skipped, errors };
  }

  /**
   * Host project-level Kill: cancel pending/approved Wait and the associated
   * waiting/running Agent Run in the same transaction. Never consumes or
   * rewrites an Approval.
   */
  cancelForKill({ processInstanceId = null, resolvedBy = 'kill' } = {}) {
    const rows = this.db.prepare(`
      SELECT * FROM agent_run_waits
      WHERE project_id = ?
        AND status IN ('pending', 'approved')
        ${processInstanceId ? 'AND process_instance_id != ?' : ''}
      ORDER BY created_at ASC
    `).all(...(processInstanceId ? [this.projectId, processInstanceId] : [this.projectId]));
    const errors = [];
    let canceledWaits = 0;
    let canceledRuns = 0;
    for (const row of rows) {
      try {
        if (row.status === 'pending') {
          this.resolve({
            waitId: row.id,
            resolution: 'canceled',
            resolvedBy,
            error: 'KILL_SWITCH',
          });
        } else {
          this._recoverApprovedWait(row, 'canceled');
        }
        canceledWaits += 1;
        const run = this.db.prepare(
          'SELECT status FROM agent_runs WHERE id = ? AND project_id = ?',
        ).get(row.run_id, this.projectId);
        if (run?.status === 'canceled') canceledRuns += 1;
        this.audit.append('agent.run.kill-canceled', {
          waitId: row.id,
          runId: row.run_id,
          previousStatus: row.status,
        });
      } catch (error) {
        errors.push({
          waitId: row.id,
          runId: row.run_id,
          code: error.code ?? 'KILL_CANCEL_FAILED',
          message: error.message,
        });
      }
    }
    return { canceledWaits, canceledRuns, errors };
  }

  _recoverApprovedWait(row, resolution) {
    const current = this.db.prepare(`
      SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?
    `).get(row.id, this.projectId);
    if (!current || current.status !== 'approved') {
      fail('WAIT_NOT_PENDING', 'Wait 已不是 approved 状态。');
    }
    const at = this.now();
    const error = resolution === 'canceled' ? 'KILL_RECOVERY' : 'PROCESS_EXITED_AFTER_RESUME';
    const updated = this.db.prepare(`
      UPDATE agent_run_waits
      SET status = ?, resolved_at = ?, resolution = ?, resolved_by = 'startup', error = ?
      WHERE id = ? AND project_id = ? AND status = 'approved'
    `).run(resolution, at, resolution, error, row.id, this.projectId);
    if (Number(updated.changes) !== 1) {
      fail('WAIT_STARTUP_RECOVERY_FAILED', 'approved Wait 恢复失败。');
    }
    const runStatus = resolution === 'canceled' ? 'canceled' : 'failed';
    this.db.prepare(`
      UPDATE agent_runs
      SET status = ?, finished_at = ?
      WHERE id = ? AND project_id = ? AND status IN ('running', 'waiting_approval')
    `).run(runStatus, at, row.run_id, this.projectId);
    if (this.sessionLifecycle) {
      this.sessionLifecycle.registerForWait({
        waitId: row.id,
        reason: `wait_${resolution}`,
        actor: 'startup',
      });
    }
    return this.get(row.id);
  }

  expireDue({ now = this.now() } = {}) {
    const rows = this.db.prepare(`
      SELECT id FROM agent_run_waits
      WHERE project_id = ? AND status = 'pending' AND expires_at <= ?
      ORDER BY expires_at ASC
    `).all(this.projectId, now);
    const errors = [];
    let expired = 0;
    for (const row of rows) {
      try {
        this.resolve({
          waitId: row.id,
          resolution: 'expired',
          resolvedBy: 'system',
          error: 'WAIT_EXPIRED',
        });
        expired += 1;
      } catch (error) {
        errors.push({ waitId: row.id, code: error.code ?? 'WAIT_EXPIRE_FAILED', message: error.message });
      }
    }
    return { expired, errors };
  }

  _view(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      runId: row.run_id,
      status: row.status,
      tool: row.tool,
      toolVersion: row.tool_version ?? null,
      modelCallId: row.model_call_id,
      argsHash: row.args_hash,
      approvalKind: row.approval_kind,
      proposalId: row.proposal_id ?? null,
      transactionId: row.transaction_id ?? null,
      commandHash: row.command_hash ?? null,
      commandSummary: row.command_summary ?? null,
      reviewAcceptanceId: row.review_acceptance_id ?? null,
      approvalId: row.approval_id ?? null,
      identity: row.identity,
      deviceId: row.device_id ?? null,
      conversation: parseJson(row.conversation_json, null),
      counters: parseJson(row.counters_json, null),
      controlGeneration: Number(row.control_generation ?? 0),
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      resolvedAt: row.resolved_at ?? null,
      resolution: row.resolution ?? null,
      resolvedBy: row.resolved_by ?? null,
      error: row.error ?? null,
      processInstanceId: row.process_instance_id,
    };
  }
}

export function createAgentRunWaitService(options) {
  return new AgentRunWaitService(options);
}
