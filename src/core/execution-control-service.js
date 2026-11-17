import { AuditLog } from './audit-log.js';
import { isBootGateOpen } from './boot-gate.js';
import { runInTransaction } from './transaction.js';

export class ExecutionControlError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ExecutionControlError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new ExecutionControlError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('CONTROL_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function optionalString(value, label) {
  if (value != null && (typeof value !== 'string' || !value.trim())) {
    fail('CONTROL_ARGUMENT_INVALID', `${label} 必须是非空字符串或 null。`, { field: label });
  }
  return value == null ? null : value;
}

function detailList(value, label) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => {
    if (typeof item === 'string') return !item.trim();
    return !item || typeof item !== 'object' || Array.isArray(item);
  })) {
    fail('CONTROL_ARGUMENT_INVALID', `${label} 必须是字符串或对象数组。`, { field: label });
  }
  return [...value];
}

/**
 * B4.1 project execution fence.
 *
 * The blocked flag and generation are written in the same IMMEDIATE
 * transaction as approval revocation. There is no window where a new
 * generation is durable but old approvals are still consumable, or the
 * reverse. This service owns project_execution_controls writes.
 */
export class ExecutionControlService {
  constructor({
    db,
    projectId,
    approvalService,
    sessionLifecycle = null,
    audit = null,
    now = () => Date.now(),
  }) {
    if (!db) throw new Error('ExecutionControlService 需要数据库连接。');
    if (!projectId) throw new Error('ExecutionControlService 需要 projectId。');
    if (!approvalService
      || typeof approvalService.revokeAllForProject !== 'function') {
      throw new Error('ExecutionControlService 需要支持 revokeAllForProject 的 Approval 服务。');
    }
    if (sessionLifecycle != null
      && typeof sessionLifecycle.closeForKill !== 'function') {
      throw new Error('sessionLifecycle 必须支持 closeForKill。');
    }
    this.db = db;
    this.projectId = projectId;
    this.approvalService = approvalService;
    this.sessionLifecycle = sessionLifecycle;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
  }

  get() {
    const row = this.db.prepare(`
      SELECT * FROM project_execution_controls WHERE project_id = ?
    `).get(this.projectId);
    if (!row) {
      return {
        projectId: this.projectId,
        blocked: false,
        generation: 0,
        reason: null,
        killStartedAt: null,
        killCompletedAt: null,
        changedAt: null,
        changedBy: null,
      };
    }
    return this._view(row);
  }

  currentGeneration() {
    return this.get().generation;
  }

  beginBootRecovery({ processInstanceId } = {}) {
    requiredString(processInstanceId, 'processInstanceId');
    const at = this.now();
    return runInTransaction(this.db, () => {
      this._ensureRow('startup', at);
      this.db.prepare(`
        UPDATE project_execution_controls
        SET boot_recovery_status = 'running',
            boot_recovery_started_at = ?,
            boot_recovery_finished_at = NULL,
            boot_recovery_process_id = ?,
            boot_recovery_failures = NULL
        WHERE project_id = ?
      `).run(at, processInstanceId, this.projectId);
      return this.getBootState();
    });
  }

  finishBootRecovery({ status, failures = [], processInstanceId = null } = {}) {
    if (!['ok', 'failed'].includes(status)) {
      fail('CONTROL_ARGUMENT_INVALID', 'boot status 必须是 ok 或 failed。');
    }
    detailList(failures, 'failures');
    const at = this.now();
    return runInTransaction(this.db, () => {
      this.db.prepare(`
        UPDATE project_execution_controls
        SET boot_recovery_status = ?,
            boot_recovery_finished_at = ?,
            boot_recovery_failures = ?,
            boot_recovery_process_id = COALESCE(?, boot_recovery_process_id)
        WHERE project_id = ?
      `).run(
        status,
        at,
        failures.length ? JSON.stringify(failures) : null,
        processInstanceId,
        this.projectId,
      );
      return this.getBootState();
    });
  }

  getBootState() {
    const row = this.db.prepare(`
      SELECT boot_recovery_status, boot_recovery_started_at,
             boot_recovery_finished_at, boot_recovery_process_id,
             boot_recovery_failures
      FROM project_execution_controls WHERE project_id = ?
    `).get(this.projectId);
    let failures = [];
    if (row?.boot_recovery_failures) {
      try {
        failures = JSON.parse(row.boot_recovery_failures);
      } catch {
        failures = [{ code: 'BOOT_FAILURES_INVALID', message: 'Boot 失败记录不可解析。' }];
      }
    }
    return {
      status: row?.boot_recovery_status ?? 'idle',
      startedAt: row?.boot_recovery_started_at ?? null,
      finishedAt: row?.boot_recovery_finished_at ?? null,
      processInstanceId: row?.boot_recovery_process_id ?? null,
      failures,
    };
  }

  /**
   * Enter blocked state and revoke all unused approvals atomically.
   *
   * A repeat call while a kill is still in progress resumes cleanup without
   * advancing generation again. Starting a new kill after an explicit unblock
   * advances generation. Already-consumed approvals are reported separately
   * and are never rewritten as revoked.
   */
  block({
    reason = null,
    updatedBy = 'host',
    deferredSessions = [],
    failures = [],
  } = {}) {
    requiredString(updatedBy, 'updatedBy');
    optionalString(reason, 'reason');
    detailList(deferredSessions, 'deferredSessions');
    detailList(failures, 'failures');
    const at = this.now();

    const result = runInTransaction(this.db, () => {
      this._ensureRow(updatedBy, at);
      const current = this._row();
      const alreadyBlocked = Number(current.blocked) === 1;
      const previousGeneration = Number(current.generation);
      const generation = alreadyBlocked ? previousGeneration : previousGeneration + 1;

      if (alreadyBlocked) {
        this.db.prepare(`
          UPDATE project_execution_controls
          SET reason = COALESCE(?, reason),
              changed_at = ?,
              changed_by = ?
          WHERE project_id = ?
        `).run(reason, at, updatedBy, this.projectId);
      } else {
        this.db.prepare(`
          UPDATE project_execution_controls
          SET blocked = 1,
              generation = ?,
              reason = ?,
              changed_at = ?,
              changed_by = ?,
              kill_started_at = ?,
              kill_completed_at = NULL
          WHERE project_id = ?
        `).run(generation, reason, at, updatedBy, at, this.projectId);
      }

      // Joins this transaction through runInTransaction(). Any failure rolls
      // back the generation fence together with revocation.
      const revocation = this.approvalService.revokeAllForProject({
        reason,
        actor: updatedBy,
      });

      // A repeat Kill is idempotent for generation, but cleanup may discover
      // new work (for example an approval issued by a not-yet-gated legacy
      // entry point). In that case the previous completion marker is no
      // longer truthful and must be cleared.
      const reopened = alreadyBlocked
        && current.kill_completed_at != null
        && (revocation.revoked > 0 || failures.length > 0);
      if (reopened) {
        this.db.prepare(`
          UPDATE project_execution_controls
          SET kill_completed_at = NULL,
              changed_at = ?,
              changed_by = ?
          WHERE project_id = ?
        `).run(at, updatedBy, this.projectId);
      }
      const next = this._row();

      this._audit('execution.kill.blocked', {
        reason,
        actor: updatedBy,
        alreadyBlocked,
        previousGeneration,
        generation,
        revokedApprovals: revocation.revoked,
        alreadyConsumed: revocation.alreadyConsumed,
        reopened,
        deferredSessions,
        failures,
      });

      return {
        projectId: this.projectId,
        blocked: true,
        alreadyBlocked,
        reopened,
        previousGeneration,
        generation,
        killStartedAt: next.kill_started_at,
        killCompletedAt: next.kill_completed_at,
        revokedApprovals: revocation.revoked,
        revokedApprovalIds: revocation.approvalIds,
        alreadyConsumed: revocation.alreadyConsumed,
        deferredSessions,
        failures,
      };
    });

    if (this.sessionLifecycle) {
      try {
        const cleanup = this.sessionLifecycle.closeForKill({
          reason: reason ?? 'kill',
          actor: updatedBy,
        });
        result.registeredSessions = cleanup.registered;
        result.closedSessions = cleanup.closedSessions;
        result.deferredSessions = cleanup.deferredSessions;
        result.failures = [...result.failures, ...cleanup.failures];
      } catch (error) {
        result.failures = [...result.failures, {
          code: error?.code ?? 'SESSION_CLEANUP_FAILED',
          message: error?.message ?? String(error),
        }];
      }
      if (result.failures.length > 0 && result.killCompletedAt != null) {
        this._clearCompletion(updatedBy);
        result.killCompletedAt = null;
        result.reopened = true;
      }
    }
    return result;
  }

  /**
   * Mark blocking/cleanup complete. A kill with unresolved failures stays
   * incomplete by design, even if every callable cleanup action has run.
   */
  completeKill({
    updatedBy = 'host',
    deferredSessions = [],
    failures = [],
  } = {}) {
    requiredString(updatedBy, 'updatedBy');
    detailList(deferredSessions, 'deferredSessions');
    detailList(failures, 'failures');
    const at = this.now();

    return runInTransaction(this.db, () => {
      const current = this._row();
      if (!current || Number(current.blocked) !== 1) {
        fail('PROJECT_NOT_BLOCKED', '项目未处于 blocked 状态。');
      }
      if (failures.length > 0) {
        if (current.kill_completed_at != null) {
          this.db.prepare(`
            UPDATE project_execution_controls
            SET kill_completed_at = NULL,
                changed_at = ?,
                changed_by = ?
            WHERE project_id = ?
          `).run(at, updatedBy, this.projectId);
        }
        this._audit('execution.kill.incomplete', {
          actor: updatedBy,
          deferredSessions,
          failures,
        });
        return {
          completed: false,
          alreadyCompleted: false,
          killCompletedAt: null,
          deferredSessions,
          failures,
        };
      }
      if (current.kill_completed_at != null) {
        return {
          completed: true,
          alreadyCompleted: true,
          killCompletedAt: current.kill_completed_at,
          failures,
        };
      }

      this.db.prepare(`
        UPDATE project_execution_controls
        SET kill_completed_at = ?,
            changed_at = ?,
            changed_by = ?
        WHERE project_id = ?
      `).run(at, at, updatedBy, this.projectId);
      this._audit('execution.kill.completed', {
        actor: updatedBy,
        generation: Number(current.generation),
        deferredSessions,
      });
      return {
        completed: true,
        alreadyCompleted: false,
        killCompletedAt: at,
        deferredSessions,
        failures: [],
      };
    });
  }

  /**
   * Explicit unblock only. Requires a completed kill, advances generation, and
   * never restores old waits, approvals, resumes, or claims.
   */
  unblock({ updatedBy, reason = null } = {}) {
    requiredString(updatedBy, 'updatedBy');
    optionalString(reason, 'reason');
    const at = this.now();

    return runInTransaction(this.db, () => {
      const boot = this.getBootState();
      if (!isBootGateOpen(this.db) || boot.status === 'failed' || boot.status === 'running') {
        fail('PROJECT_BOOT_RECOVERY_FAILED', '项目启动恢复尚未成功，不能解除 blocked。', {
          bootStatus: boot.status,
          failures: boot.failures,
        });
      }
      const current = this._row();
      if (!current || Number(current.blocked) !== 1) {
        fail('PROJECT_NOT_BLOCKED', '项目未处于 blocked 状态。');
      }
      if (current.kill_completed_at == null) {
        fail('PROJECT_KILL_INCOMPLETE', 'Kill 清理尚未完成，不能解除 blocked。');
      }
      const previousGeneration = Number(current.generation);
      const generation = previousGeneration + 1;
      this.db.prepare(`
        UPDATE project_execution_controls
        SET blocked = 0,
            generation = ?,
            reason = ?,
            changed_at = ?,
            changed_by = ?
        WHERE project_id = ?
      `).run(generation, reason, at, updatedBy, this.projectId);
      this._audit('execution.unblocked', {
        actor: updatedBy,
        reason,
        previousGeneration,
        generation,
        killStartedAt: current.kill_started_at,
        killCompletedAt: current.kill_completed_at,
      });
      return {
        projectId: this.projectId,
        blocked: false,
        previousGeneration,
        generation,
      };
    });
  }

  /**
   * Fencing check for Wait creation, approval issuance, resume, claim, and
   * handler entry (wired in B4.2). A caller passing an old generation is
   * rejected even if the project is currently unblocked.
   */
  assertExecutionAllowed({ generation = null, action = 'execution' } = {}) {
    if (generation != null && (!Number.isInteger(generation) || generation < 0)) {
      fail('CONTROL_ARGUMENT_INVALID', 'generation 必须是非负整数。', { field: 'generation' });
    }
    const boot = this.getBootState();
    if (!isBootGateOpen(this.db) || boot.status === 'failed' || boot.status === 'running') {
      fail('PROJECT_BOOT_RECOVERY_FAILED', '项目启动恢复尚未成功，执行被阻断。', {
        action,
        bootStatus: boot.status,
        failures: boot.failures,
      });
    }
    const state = this.get();
    if (state.blocked) {
      fail('PROJECT_EXECUTION_BLOCKED', '项目执行已被 Kill Switch 阻断。', {
        action,
        generation: state.generation,
        killStartedAt: state.killStartedAt,
      });
    }
    if (generation != null && generation !== state.generation) {
      fail('STALE_EXECUTION_GENERATION', '执行 generation 已过期。', {
        action,
        expectedGeneration: state.generation,
        actualGeneration: generation,
      });
    }
    return state;
  }

  _clearCompletion(updatedBy) {
    const at = this.now();
    runInTransaction(this.db, () => {
      this.db.prepare(`
        UPDATE project_execution_controls
        SET kill_completed_at = NULL,
            changed_at = ?,
            changed_by = ?
        WHERE project_id = ?
      `).run(at, updatedBy, this.projectId);
      this._audit('execution.kill.reopened', {
        actor: updatedBy,
        reason: 'session_cleanup_failed',
      });
    });
  }

  _ensureRow(updatedBy, at) {
    this.db.prepare(`
      INSERT OR IGNORE INTO project_execution_controls
        (project_id, blocked, reason, generation, changed_at, changed_by,
         kill_started_at, kill_completed_at)
      VALUES (?, 0, NULL, 0, ?, ?, NULL, NULL)
    `).run(this.projectId, at, updatedBy);
  }

  _row() {
    return this.db.prepare(`
      SELECT * FROM project_execution_controls WHERE project_id = ?
    `).get(this.projectId);
  }

  _view(row) {
    return {
      projectId: row.project_id,
      blocked: Number(row.blocked) === 1,
      generation: Number(row.generation),
      reason: row.reason ?? null,
      killStartedAt: row.kill_started_at ?? null,
      killCompletedAt: row.kill_completed_at ?? null,
      changedAt: row.changed_at ?? null,
      changedBy: row.changed_by ?? null,
    };
  }

  _audit(action, payload) {
    try {
      this.audit.append(action, payload);
    } catch {
      throw new ExecutionControlError('CONTROL_AUDIT_FAILED', '执行控制审计写入失败。');
    }
  }
}

export function createExecutionControlService(options) {
  return new ExecutionControlService(options);
}
