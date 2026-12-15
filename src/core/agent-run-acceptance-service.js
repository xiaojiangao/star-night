import { randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { MessageBus } from './message-bus.js';
import { combineOutcome, verifyTechnicalWork } from './work-verification.js';

const DECISIONS = new Set(['accepted', 'rejected']);
const TERMINAL_RUN_STATUSES = new Set([
  'done', 'partial', 'failed', 'canceled', 'denied', 'expired',
  'unknown', 'recovery_required',
]);

export class AgentRunAcceptanceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AgentRunAcceptanceError';
    this.code = code;
  }
}

function view(row) {
  if (!row) return null;
  return {
    id: row.id,
    agentRunId: row.agent_run_id,
    agentToolRunId: row.agent_tool_run_id,
    decision: row.decision,
    reviewerIdentity: row.reviewer_identity,
    deviceId: row.device_id,
    note: row.note,
    evidenceRefs: row.evidence_refs ? JSON.parse(row.evidence_refs) : [],
    createdAt: row.created_at,
  };
}

/**
 * P0: post-run user acceptance. Append-only and distinct from
 * edit_review_acceptances (which records pre-apply operation review).
 */
export class AgentRunAcceptanceService {
  constructor({
    db,
    projectId,
    now = Date.now,
    idFactory = () => randomUUID(),
    messageBus = null,
    waitService = null,
  } = {}) {
    if (!db) throw new Error('AgentRunAcceptanceService 需要数据库连接。');
    if (!projectId) throw new Error('AgentRunAcceptanceService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
    this.messageBus = messageBus ?? new MessageBus({ db, projectId });
    this.waitService = waitService;
    this.audit = new AuditLog({ db, projectId });
  }

  _audit(action, payload) {
    try {
      this.audit.append(action, payload);
    } catch {
      // Audit failure must not mask the original business result/error.
    }
  }

  record({
    agentRunId,
    agentToolRunId = null,
    decision,
    note = null,
    identity,
    deviceId = null,
    idempotencyKey = null,
    evidenceRefs = [],
  } = {}) {
    if (typeof agentRunId !== 'string' || !agentRunId) {
      throw new AgentRunAcceptanceError('ACCEPTANCE_RUN_REQUIRED', '验收需要 agentRunId。');
    }
    if (!DECISIONS.has(decision)) {
      throw new AgentRunAcceptanceError(
        'ACCEPTANCE_DECISION_INVALID',
        `未知验收决定：${String(decision)}`,
      );
    }
    if (typeof identity !== 'string' || !identity.trim()) {
      throw new AgentRunAcceptanceError(
        'ACCEPTANCE_IDENTITY_REQUIRED',
        '验收需要 reviewer identity。',
      );
    }
    if (idempotencyKey) {
      const existing = this.db.prepare(`
        SELECT * FROM agent_run_acceptances
        WHERE project_id = ? AND idempotency_key = ?
        LIMIT 1
      `).get(this.projectId, idempotencyKey);
      if (existing) return view(existing);
    }
    const run = this.db.prepare(
      'SELECT id, status, technical_verification FROM agent_runs WHERE id = ? AND project_id = ?',
    ).get(agentRunId, this.projectId);
    if (!run) {
      throw new AgentRunAcceptanceError(
        'AGENT_RUN_NOT_FOUND',
        '找不到该 Agent Run。',
      );
    }
    if (!TERMINAL_RUN_STATUSES.has(run.status)) {
      throw new AgentRunAcceptanceError(
        'AGENT_RUN_NOT_TERMINAL',
        `Agent Run 尚未结束：${run.status}`,
      );
    }

    const id = this.idFactory();
    const createdAt = this.now();
    this.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, agent_tool_run_id, decision,
         reviewer_identity, device_id, note, evidence_refs, idempotency_key,
         created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      agentRunId,
      agentToolRunId,
      decision,
      identity,
      deviceId,
      note == null ? null : String(note),
      JSON.stringify(Array.isArray(evidenceRefs) ? evidenceRefs : []),
      idempotencyKey,
      createdAt,
    );

    // Acceptance is post-settle, so the run's outcome must be recomputed now.
    // Technical verification is independent and is never overwritten here.
    const savedRow = this.db.prepare(
      'SELECT * FROM agent_run_acceptances WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    const savedAcceptance = view(savedRow);
    const loopStatus = run.status === 'done'
      ? 'succeeded'
      : run.status === 'partial' ? 'partial'
        : run.status === 'canceled' ? 'cancelled' : 'failed';

    let technical;
    let computedTechnical = false;
    try {
      if (run.technical_verification) {
        technical = JSON.parse(run.technical_verification);
      } else {
        technical = verifyTechnicalWork({
          db: this.db,
          projectId: this.projectId,
          agentRunId,
          loopStatus,
          toolResults: [],
          now: this.now,
        });
        computedTechnical = true;
      }
    } catch (error) {
      this._audit('work.acceptance.verification_failed', {
        agentRunId,
        acceptanceId: id,
        message: error?.message ?? String(error),
      });
      const failure = new AgentRunAcceptanceError(
        'ACCEPTANCE_VERIFICATION_FAILED',
        `技术验证计算失败：${error?.message ?? error}`,
      );
      failure.acceptance = savedAcceptance;
      failure.cause = error;
      throw failure;
    }

    const outcome = combineOutcome({
      loopStatus,
      technical,
      acceptance: savedAcceptance,
    });
    const projection = {
      technical,
      acceptance: savedAcceptance,
      outcome,
      status: technical.status,
      checks: technical.checks,
      evidenceRefs: technical.evidenceRefs,
      verifiedAt: technical.verifiedAt,
    };

    try {
      if (!this.waitService) {
        throw new Error('缺少 waitService，无法持久化验收结果。');
      }
      if (computedTechnical) {
        this.waitService.setTechnicalVerification({
          runId: agentRunId,
          technical,
        });
      }
      this.waitService.updateOutcome({
        runId: agentRunId,
        outcome,
        verification: projection,
      });
    } catch (error) {
      this._audit('work.acceptance.persistence_failed', {
        agentRunId,
        acceptanceId: id,
        message: error?.message ?? String(error),
      });
      const failure = new AgentRunAcceptanceError(
        'ACCEPTANCE_PERSISTENCE_FAILED',
        `验收结果持久化失败：${error?.message ?? error}`,
      );
      failure.acceptance = savedAcceptance;
      failure.technical = technical;
      failure.outcome = outcome;
      failure.verification = projection;
      failure.cause = error;
      throw failure;
    }

    let eventPublished = true;
    let eventError = null;
    try {
      this.messageBus.publish('work.accepted', {
        projectId: this.projectId,
        agentRunId,
        acceptanceId: id,
        decision,
        outcome,
      });
    } catch (error) {
      eventPublished = false;
      eventError = error?.message ?? String(error);
      this._audit('work.acceptance.event_failed', {
        agentRunId,
        acceptanceId: id,
        message: eventError,
      });
    }

    return {
      ...savedAcceptance,
      outcome,
      technical,
      verification: projection,
      eventPublished,
      ...(eventError ? { eventError } : {}),
    };
  }

  latest(agentRunId) {
    return view(this.db.prepare(`
      SELECT * FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(this.projectId, agentRunId));
  }

  list(agentRunId, { limit = 20 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 20, 100));
    return this.db.prepare(`
      SELECT * FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(this.projectId, agentRunId, max).map(view);
  }
}

export function createAgentRunAcceptanceService(options = {}) {
  return new AgentRunAcceptanceService(options);
}
