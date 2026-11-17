import { AuditLog } from './audit-log.js';
import { createAgentRunExecutionService } from './agent-run-execution-service.js';
import { createAgentRunWaitService } from './agent-run-wait-service.js';
import { reconcileAgentToolState } from './agent-tool-service.js';
import { createApprovalIssuer } from './approval-issuer.js';
import { ensureBootGate, setBootGate } from './boot-gate.js';
import { createDocumentService } from './document-service.js';
import { createExecutionControlService } from './execution-control-service.js';
import { createSessionLifecycleService } from './session-lifecycle-service.js';
import { runInTransaction } from './transaction.js';

/**
 * A process that starts against a database with "running" rows knows those
 * rows have no live worker behind them. Mark them interrupted so the UI does
 * not show ghost progress. Agent runs use canceled when the last durable state
 * was an explicit project Kill, otherwise failed.
 */
export function recoverInterruptedState(db, projectId, { agentRunStatus = 'failed' } = {}) {
  if (!['failed', 'canceled'].includes(agentRunStatus)) {
    throw new Error('agentRunStatus 必须是 failed 或 canceled。');
  }
  const now = Date.now();
  const runResult = db.prepare(`
    UPDATE runs
    SET status = 'interrupted', finished_at = ?, verification = ?
    WHERE project_id = ? AND status = 'running'
  `).run(
    now,
    JSON.stringify({ status: 'failed', reasons: ['服务重启，运行被中断'] }),
    projectId,
  );
  const agentResult = db.prepare(`
    UPDATE agent_runs
    SET status = ?, finished_at = ?
    WHERE project_id = ? AND status = 'running'
  `).run(agentRunStatus, now, projectId);
  const jobResult = db.prepare(`
    UPDATE jobs
    SET status = 'interrupted', error = ?, finished_at = ?, updated_at = ?
    WHERE project_id = ? AND status IN ('running', 'verifying')
  `).run('服务重启，任务未完成', now, now, projectId);
  const toolResult = db.prepare(`
    UPDATE tool_calls
    SET status = 'unknown', error = ?, finished_at = ?
    WHERE project_id = ? AND status = 'executing'
  `).run('服务重启，工具执行结果未知，需对账', now, projectId);
  return {
    runs: Number(runResult.changes || 0),
    agentRuns: Number(agentResult.changes || 0),
    jobs: Number(jobResult.changes || 0),
    toolCalls: Number(toolResult.changes || 0),
  };
}

function isFatalStartupError(error) {
  return error?.code === 'SQLITE_CORRUPT'
    || /no such table|database disk image is malformed/i.test(String(error?.message ?? ''));
}

/**
 * B4.4 startup recovery. Caller must already own the single-instance lock and
 * must have opened/migrated the database.
 *
 * The process-local gate starts closed and only opens after every recovery
 * step succeeds. Persisted boot status is diagnostic/fencing evidence, not a
 * permission shortcut.
 */
const activeRecoveries = new Set();

export async function withStartupRecoveryLock(projectId, fn) {
  if (!projectId) throw new Error('startup recovery 需要 projectId。');
  if (activeRecoveries.has(projectId)) {
    const error = new Error('该项目已有启动恢复在执行。');
    error.code = 'PROJECT_BOOT_RECOVERY_CONFLICT';
    throw error;
  }
  activeRecoveries.add(projectId);
  try {
    return await fn();
  } finally {
    activeRecoveries.delete(projectId);
  }
}

export function recoverProjectStartup(options = {}) {
  if (!options.projectId) throw new Error('startup recovery 需要 projectId。');
  return recoverProjectStartupInternal(options);
}

function recoverProjectStartupInternal({
  db,
  projectId,
  processInstanceId,
  root,
} = {}) {
  if (!db) throw new Error('startup recovery 需要数据库。');
  if (!projectId) throw new Error('startup recovery 需要 projectId。');
  if (!processInstanceId) throw new Error('startup recovery 需要 processInstanceId。');
  if (!root) throw new Error('startup recovery 需要 root。');

  ensureBootGate(db);
  setBootGate(db, false);
  const audit = new AuditLog({ db, projectId });
  const failures = [];
  const steps = {};

  const docs = createDocumentService({ db, projectId, root });
  const sessionLifecycle = createSessionLifecycleService({
    db,
    projectId,
    documentService: docs,
  });
  const waits = createAgentRunWaitService({
    db,
    projectId,
    sessionLifecycle,
  });
  const issuer = createApprovalIssuer({
    db,
    projectId,
    reviewAcceptanceService: {},
  });
  const executionControl = createExecutionControlService({
    db,
    projectId,
    approvalService: issuer.service,
    sessionLifecycle,
  });
  executionControl.beginBootRecovery({ processInstanceId });
  const control = executionControl.get();
  const executions = createAgentRunExecutionService({
    db,
    projectId,
    waitService: waits,
    approvalService: issuer.service,
    audit,
  });

  if (control.blocked) {
    try {
      steps.approvals = issuer.service.revokeAllForProject({
        reason: 'startup-kill-recovery',
        actor: 'startup',
      });
    } catch (error) {
      if (isFatalStartupError(error)) throw error;
      failures.push({
        step: 'approval-revoke',
        code: error?.code ?? 'APPROVAL_REVOKE_FAILED',
        message: error?.message ?? String(error),
      });
    }
  }

  try {
    steps.interrupted = runInTransaction(db, () => {
      const interrupted = recoverInterruptedState(db, projectId, {
        agentRunStatus: control.blocked ? 'canceled' : 'failed',
      });
      const staleWaits = waits.recoverStaleForProcess({
        processInstanceId,
        resolution: control.blocked ? 'canceled' : 'expired',
      });
      return { ...interrupted, staleWaits };
    });
  } catch (error) {
    if (isFatalStartupError(error)) throw error;
    failures.push({
      step: 'wait-run-recovery',
      code: error?.code ?? 'STALE_CLEANUP_FAILED',
      message: error?.message ?? String(error),
    });
  }

  try {
    steps.executions = executions.recoverOldProcess({ processInstanceId });
  } catch (error) {
    if (isFatalStartupError(error)) throw error;
    failures.push({
      step: 'execution-claim-recovery',
      code: error?.code ?? 'EXECUTION_STALE_RECOVERY_FAILED',
      message: error?.message ?? String(error),
    });
  }

  try {
    steps.agentTools = reconcileAgentToolState({
      db,
      projectId,
      blocked: control.blocked,
    });
  } catch (error) {
    if (isFatalStartupError(error)) throw error;
    failures.push({
      step: 'agent-tool-reconciliation',
      code: error?.code ?? 'AGENT_TOOL_RECONCILIATION_FAILED',
      message: error?.message ?? String(error),
    });
  }

  try {
    steps.sessions = sessionLifecycle.processPending();
    for (const failure of steps.sessions.failures) {
      failures.push({
        step: 'session-cleanup',
        code: failure.code ?? 'SESSION_CLOSE_FAILED',
        message: failure.message ?? 'Session 清理失败。',
        sessionId: failure.sessionId ?? null,
      });
    }
  } catch (error) {
    if (isFatalStartupError(error)) throw error;
    failures.push({
      step: 'session-cleanup',
      code: error?.code ?? 'SESSION_CLEANUP_FAILED',
      message: error?.message ?? String(error),
    });
  }

  if (control.blocked && failures.length === 0) {
    try {
      steps.kill = executionControl.completeKill({ updatedBy: 'startup' });
    } catch (error) {
      failures.push({
        step: 'kill-complete',
        code: error?.code ?? 'KILL_COMPLETE_FAILED',
        message: error?.message ?? String(error),
      });
    }
  }

  let status = failures.length === 0 ? 'ok' : 'failed';
  try {
    executionControl.finishBootRecovery({ status, failures, processInstanceId });
  } catch (error) {
    failures.push({
      step: 'boot-state-write',
      code: error?.code ?? 'BOOT_STATE_WRITE_FAILED',
      message: error?.message ?? String(error),
    });
    status = 'failed';
    try {
      executionControl.finishBootRecovery({ status, failures, processInstanceId });
    } catch {
      // Process-local gate stays closed.
    }
  }

  if (status === 'ok') {
    setBootGate(db, true);
    try {
      audit.append('project.boot.recovery.ok', {
        processInstanceId,
        generation: control.generation,
        blocked: control.blocked,
        steps,
      });
    } catch {
      setBootGate(db, false);
      failures.push({
        step: 'boot-audit',
        code: 'BOOT_AUDIT_FAILED',
        message: '启动恢复审计写入失败。',
      });
      status = 'failed';
      try {
        executionControl.finishBootRecovery({ status, failures, processInstanceId });
      } catch {
        // Process-local gate stays closed.
      }
    }
  }
  if (status === 'failed') {
    setBootGate(db, false);
    try {
      audit.append('project.boot.recovery.failed', {
        processInstanceId,
        blocked: control.blocked,
        failures,
      });
    } catch {
      // Diagnostics may be unavailable; the in-process gate is authoritative.
    }
  }

  const finalControl = executionControl.get();
  return {
    status,
    blocked: finalControl.blocked,
    generation: finalControl.generation,
    killCompletedAt: finalControl.killCompletedAt,
    steps,
    failures,
  };
}
