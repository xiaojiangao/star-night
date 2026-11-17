import { randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';

const ACTIVE_TRANSACTION_STATUSES = [
  'preparing', 'saving', 'save_failed', 'recovery_required',
  'applied', 'verified',
];
const ACTIVE_EXECUTION_STATUSES = [
  'claimed', 'started', 'unknown', 'recovery_required',
];
const PENDING_PROPOSAL_STATUSES = ['proposed', 'reviewing', 'applied'];
const TERMINAL_PROPOSAL_STATUSES = new Set(['rejected', 'saved']);

export class SessionLifecycleError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SessionLifecycleError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new SessionLifecycleError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('SESSION_LIFECYCLE_ARGUMENT', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function stringList(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    fail('SESSION_LIFECYCLE_ARGUMENT', `${label} 必须是字符串数组。`, { field: label });
  }
  return [...new Set(value)];
}

/**
 * B4.3 session lifecycle.
 *
 * Closing a document session is database-only. A session that is linked to an
 * executing or recovery-required C3.1 transaction (or an active execution
 * claim) is deferred, never closed. Cleanup intent is persisted before the
 * close is attempted so failures can be retried and audited.
 */
export class SessionLifecycleService {
  constructor({
    db,
    projectId,
    documentService,
    audit = null,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
  }) {
    if (!db) throw new Error('SessionLifecycleService 需要数据库连接。');
    if (!projectId) throw new Error('SessionLifecycleService 需要 projectId。');
    if (!documentService || typeof documentService.close !== 'function') {
      throw new Error('SessionLifecycleService 需要 DocumentService。');
    }
    this.db = db;
    this.projectId = projectId;
    this.documentService = documentService;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
    this.idFactory = idFactory;
  }

  closeForKill({ reason = 'kill', actor = null } = {}) {
    return this._closeSessions(this._openProjectSessions(), {
      reason,
      actor,
      scope: 'kill',
    });
  }

  closeForRun(runId, { reason = 'run_completed', actor = null } = {}) {
    requiredString(runId, 'runId');
    return this._closeSessions(this._sessionIdsForRun(runId), {
      reason,
      actor,
      scope: 'run',
      runId,
    });
  }

  registerForRun(runId, { reason = 'run_completed', actor = null } = {}) {
    requiredString(runId, 'runId');
    const registered = this._registerSessions(this._sessionIdsForRun(runId), {
      reason,
      runId,
      actor,
    });
    return { runId, registered };
  }

  registerForWait({ waitId, reason, actor = null } = {}) {
    requiredString(waitId, 'waitId');
    requiredString(reason, 'reason');
    const wait = this.db.prepare(`
      SELECT * FROM agent_run_waits WHERE id = ? AND project_id = ?
    `).get(waitId, this.projectId);
    if (!wait) return { waitId, registered: [] };

    const sessionIds = [];
    if (wait.proposal_id) {
      const proposal = this.db.prepare(
        'SELECT session_id FROM edit_proposals WHERE id = ?',
      ).get(wait.proposal_id);
      if (proposal?.session_id) sessionIds.push(proposal.session_id);
    }
    if (wait.transaction_id) {
      const transaction = this.db.prepare(
        'SELECT session_id FROM edit_transactions WHERE id = ?',
      ).get(wait.transaction_id);
      if (transaction?.session_id) sessionIds.push(transaction.session_id);
    }
    return {
      waitId,
      registered: this._registerSessions(sessionIds, {
        reason,
        runId: wait.run_id,
        waitId,
        actor,
      }),
    };
  }

  /**
   * Proposal state settlement emits a cleanup request only; this service
   * decides whether the run/session still has pending work and how to close.
   */
  requestForProposal({ proposalId, reason = 'proposal_terminal', actor = null } = {}) {
    requiredString(proposalId, 'proposalId');
    const proposal = this.db.prepare(`
      SELECT p.* FROM edit_proposals p
      JOIN documents d ON d.id = p.document_id
      WHERE p.id = ? AND d.project_id = ?
    `).get(proposalId, this.projectId);
    if (!proposal || !TERMINAL_PROPOSAL_STATUSES.has(proposal.status)) {
      return {
        proposalId,
        registered: [],
        skipped: 'PROPOSAL_NOT_TERMINAL',
        closed: 0,
        closedSessions: [],
        deferredSessions: [],
        failures: [],
      };
    }
    if (this._hasPendingProposalForScope(proposal)) {
      return {
        proposalId,
        registered: [],
        skipped: 'PENDING_PROPOSALS',
        closed: 0,
        closedSessions: [],
        deferredSessions: [],
        failures: [],
      };
    }

    const sessionIds = proposal.run_id
      ? this._sessionIdsForRun(proposal.run_id)
      : [proposal.session_id];
    const registered = this._registerSessions(sessionIds, {
      reason,
      runId: proposal.run_id,
      actor,
    });
    const processed = this.processPending({ guardPendingProposals: true });
    return { proposalId, registered, ...processed };
  }

  /**
   * Retry pending/failed tasks. Deferred tasks are included by default so a
   * host can call processPending() when a C3.1 transaction or execution claim
   * reaches a terminal state, without waiting for a process restart.
   */
  processPending({ includeDeferred = true, guardPendingProposals = false, limit = 200 } = {}) {
    const statuses = includeDeferred
      ? ['pending', 'failed', 'deferred']
      : ['pending', 'failed'];
    const placeholders = statuses.map(() => '?').join(',');
    const tasks = this.db.prepare(`
      SELECT * FROM session_cleanup_tasks
      WHERE project_id = ? AND status IN (${placeholders})
      ORDER BY updated_at ASC, created_at ASC
      LIMIT ?
    `).all(this.projectId, ...statuses, Math.max(1, Number(limit) || 1));

    const result = {
      attempted: tasks.length,
      closed: 0,
      alreadyClosed: 0,
      closedSessions: [],
      deferredSessions: [],
      failures: [],
    };
    for (const task of tasks) {
      let outcome;
      try {
        outcome = this._processTask(task, { guardPendingProposals });
      } catch (error) {
        outcome = this._recordFailure(task, error);
      }
      if (outcome.status === 'closed') {
        result.closed += 1;
        result.closedSessions.push(outcome.sessionId);
        if (outcome.alreadyClosed) result.alreadyClosed += 1;
      } else if (outcome.status === 'deferred') {
        result.deferredSessions.push({
          sessionId: outcome.sessionId,
          reason: outcome.reason,
        });
      } else {
        result.failures.push({
          sessionId: outcome.sessionId,
          code: outcome.code ?? 'SESSION_CLOSE_FAILED',
          message: outcome.message ?? 'Session 关闭失败。',
        });
      }
    }
    return result;
  }

  retryDeferred({ limit = 200 } = {}) {
    return this.processPending({ includeDeferred: true, limit });
  }

  getTask(sessionId) {
    const row = this.db.prepare(`
      SELECT * FROM session_cleanup_tasks
      WHERE project_id = ? AND session_id = ?
    `).get(this.projectId, sessionId);
    return row ? this._taskView(row) : null;
  }

  listTasks({ status = null } = {}) {
    const rows = status
      ? this.db.prepare(`
        SELECT * FROM session_cleanup_tasks
        WHERE project_id = ? AND status = ?
        ORDER BY created_at ASC
      `).all(this.projectId, status)
      : this.db.prepare(`
        SELECT * FROM session_cleanup_tasks
        WHERE project_id = ?
        ORDER BY created_at ASC
      `).all(this.projectId);
    return rows.map((row) => this._taskView(row));
  }

  _closeSessions(sessionIds, { reason, actor = null, scope, runId = null }) {
    const registered = this._registerSessions(sessionIds, {
      reason,
      runId,
      actor,
    });
    const processed = this.processPending();
    return {
      ...processed,
      scope,
      reason,
      registered,
    };
  }

  _sessionIdsForRun(runId) {
    return this.db.prepare(`
      SELECT s.id AS session_id
      FROM document_sessions s
      JOIN documents d ON d.id = s.document_id
      WHERE d.project_id = ?
        AND s.closed_at IS NULL
        AND (
          s.run_id = ?
          OR EXISTS (
            SELECT 1 FROM edit_proposals p
            WHERE p.session_id = s.id AND p.run_id = ?
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM edit_proposals p
          WHERE p.session_id = s.id
            AND p.status IN ('proposed', 'reviewing', 'applied')
        )
    `).all(this.projectId, runId, runId).map((row) => row.session_id);
  }

  _openProjectSessions() {
    return this.db.prepare(`
      SELECT s.id AS session_id
      FROM document_sessions s
      JOIN documents d ON d.id = s.document_id
      WHERE d.project_id = ? AND s.closed_at IS NULL
      ORDER BY s.created_at ASC
    `).all(this.projectId).map((row) => row.session_id);
  }

  _registerSessions(sessionIds, { reason, runId = null, waitId = null, actor = null }) {
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return [];
    const unique = [...new Set(sessionIds.filter(Boolean))];
    if (unique.length === 0) return [];

    return runInTransaction(this.db, () => {
      const at = this.now();
      const registered = [];
      for (const sessionId of unique) {
        const session = this.db.prepare(`
          SELECT s.id, s.document_id, s.closed_at
          FROM document_sessions s
          JOIN documents d ON d.id = s.document_id
          WHERE s.id = ? AND d.project_id = ?
        `).get(sessionId, this.projectId);
        if (!session || session.closed_at != null) continue;

        const existing = this.db.prepare(`
          SELECT * FROM session_cleanup_tasks
          WHERE project_id = ? AND session_id = ?
        `).get(this.projectId, sessionId);
        if (existing?.status === 'closed') continue;

        if (existing) {
          this.db.prepare(`
            UPDATE session_cleanup_tasks
            SET run_id = COALESCE(?, run_id),
                wait_id = COALESCE(?, wait_id),
                reason = ?,
                status = 'pending',
                detail = NULL,
                updated_at = ?
            WHERE id = ?
          `).run(runId, waitId, reason, at, existing.id);
          registered.push(sessionId);
        } else {
          this.db.prepare(`
            INSERT INTO session_cleanup_tasks
              (id, project_id, session_id, document_id, run_id, wait_id,
               reason, status, attempts, detail, created_at, updated_at, closed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?, NULL)
          `).run(
            this.idFactory(),
            this.projectId,
            sessionId,
            session.document_id,
            runId,
            waitId,
            reason,
            at,
            at,
          );
          registered.push(sessionId);
        }
        this._audit('session.cleanup.registered', {
          sessionId,
          documentId: session.document_id,
          runId,
          waitId,
          reason,
          actor,
        });
      }
      return registered;
    });
  }

  _processTask(task, { guardPendingProposals = false } = {}) {
    return runInTransaction(this.db, () => {
      const current = this.db.prepare(`
        SELECT * FROM session_cleanup_tasks WHERE id = ? AND project_id = ?
      `).get(task.id, this.projectId);
      if (!current) {
        return { status: 'failed', sessionId: task.session_id, code: 'TASK_MISSING' };
      }
      if (current.status === 'closed') {
        return { status: 'closed', sessionId: current.session_id, alreadyClosed: true };
      }
      const session = this.db.prepare(`
        SELECT s.* FROM document_sessions s
        JOIN documents d ON d.id = s.document_id
        WHERE s.id = ? AND d.project_id = ?
      `).get(current.session_id, this.projectId);
      const at = this.now();
      if (!session || session.closed_at != null) {
        this.db.prepare(`
          UPDATE session_cleanup_tasks
          SET status = 'closed',
              attempts = attempts + 1,
              detail = 'externally_closed',
              updated_at = ?,
              closed_at = COALESCE(closed_at, ?)
          WHERE id = ?
        `).run(at, at, current.id);
        this._audit('session.cleanup.closed', {
          sessionId: current.session_id,
          reason: current.reason,
          detail: 'externally_closed',
        });
        return { status: 'closed', sessionId: current.session_id, alreadyClosed: true };
      }

      if (guardPendingProposals && this._hasPendingProposal(current.session_id)) {
        this.db.prepare(`
          UPDATE session_cleanup_tasks
          SET status = 'deferred',
              attempts = attempts + 1,
              detail = 'PENDING_PROPOSALS',
              updated_at = ?
          WHERE id = ?
        `).run(at, current.id);
        this._audit('session.cleanup.deferred', {
          sessionId: current.session_id,
          runId: current.run_id,
          waitId: current.wait_id,
          reason: 'PENDING_PROPOSALS',
        });
        return {
          status: 'deferred',
          sessionId: current.session_id,
          reason: 'PENDING_PROPOSALS',
        };
      }

      const blocking = this._blockingReason(current.session_id);
      if (blocking) {
        this.db.prepare(`
          UPDATE session_cleanup_tasks
          SET status = 'deferred',
              attempts = attempts + 1,
              detail = ?,
              updated_at = ?
          WHERE id = ?
        `).run(blocking, at, current.id);
        this._audit('session.cleanup.deferred', {
          sessionId: current.session_id,
          runId: current.run_id,
          waitId: current.wait_id,
          reason: blocking,
        });
        return {
          status: 'deferred',
          sessionId: current.session_id,
          reason: blocking,
        };
      }

      this.documentService.close(current.session_id);
      this.db.prepare(`
        UPDATE session_cleanup_tasks
        SET status = 'closed',
            attempts = attempts + 1,
            detail = NULL,
            updated_at = ?,
            closed_at = ?
        WHERE id = ?
      `).run(at, at, current.id);
      this._audit('session.cleanup.closed', {
        sessionId: current.session_id,
        runId: current.run_id,
        waitId: current.wait_id,
        reason: current.reason,
      });
      return { status: 'closed', sessionId: current.session_id };
    });
  }

  _hasPendingProposalForScope(proposal) {
    const placeholders = PENDING_PROPOSAL_STATUSES.map(() => '?').join(',');
    if (proposal.run_id) {
      return Boolean(this.db.prepare(`
        SELECT 1 FROM edit_proposals
        WHERE run_id = ? AND id != ? AND status IN (${placeholders})
        LIMIT 1
      `).get(proposal.run_id, proposal.id, ...PENDING_PROPOSAL_STATUSES));
    }
    return this._hasPendingProposal(proposal.session_id, proposal.id);
  }

  _hasPendingProposal(sessionId, excludeProposalId = null) {
    const placeholders = PENDING_PROPOSAL_STATUSES.map(() => '?').join(',');
    return Boolean(this.db.prepare(`
      SELECT 1 FROM edit_proposals
      WHERE session_id = ?
        AND (? IS NULL OR id != ?)
        AND status IN (${placeholders})
      LIMIT 1
    `).get(sessionId, excludeProposalId, excludeProposalId, ...PENDING_PROPOSAL_STATUSES));
  }

  _blockingReason(sessionId) {
    const transaction = this.db.prepare(`
      SELECT status FROM edit_transactions
      WHERE session_id = ?
        AND status IN (${ACTIVE_TRANSACTION_STATUSES.map(() => '?').join(',')})
      ORDER BY created_at DESC LIMIT 1
    `).get(sessionId, ...ACTIVE_TRANSACTION_STATUSES);
    if (transaction) {
      return `EDIT_TRANSACTION_${String(transaction.status).toUpperCase()}`;
    }

    const execution = this.db.prepare(`
      SELECT e.status
      FROM agent_run_executions e
      JOIN agent_run_waits w ON w.id = e.wait_id
      WHERE e.project_id = ?
        AND e.status IN (${ACTIVE_EXECUTION_STATUSES.map(() => '?').join(',')})
        AND (
          w.proposal_id IN (SELECT id FROM edit_proposals WHERE session_id = ?)
          OR w.transaction_id IN (SELECT id FROM edit_transactions WHERE session_id = ?)
        )
      LIMIT 1
    `).get(
      this.projectId,
      ...ACTIVE_EXECUTION_STATUSES,
      sessionId,
      sessionId,
    );
    if (execution) {
      return `EXECUTION_${String(execution.status).toUpperCase()}`;
    }
    return null;
  }

  _recordFailure(task, error) {
    const message = error?.message ?? String(error);
    const code = error?.code ?? 'SESSION_CLOSE_FAILED';
    try {
      const at = this.now();
      runInTransaction(this.db, () => {
        this.db.prepare(`
          UPDATE session_cleanup_tasks
          SET status = 'failed',
              attempts = attempts + 1,
              detail = ?,
              updated_at = ?
          WHERE id = ? AND project_id = ?
        `).run(`${code}: ${message}`, at, task.id, this.projectId);
        this._audit('session.cleanup.failed', {
          sessionId: task.session_id,
          runId: task.run_id,
          waitId: task.wait_id,
          code,
          message,
        });
      });
    } catch {
      // The original close failure is still reported to the caller.
    }
    return {
      status: 'failed',
      sessionId: task.session_id,
      code,
      message,
    };
  }

  _taskView(row) {
    return {
      id: row.id,
      sessionId: row.session_id,
      documentId: row.document_id ?? null,
      runId: row.run_id ?? null,
      waitId: row.wait_id ?? null,
      reason: row.reason,
      status: row.status,
      attempts: Number(row.attempts),
      detail: row.detail ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      closedAt: row.closed_at ?? null,
    };
  }

  _audit(action, payload) {
    try {
      this.audit.append(action, payload);
    } catch {
      throw new SessionLifecycleError('SESSION_LIFECYCLE_AUDIT_FAILED', 'Session 清理审计写入失败。');
    }
  }
}

export function createSessionLifecycleService(options) {
  return new SessionLifecycleService(options);
}
