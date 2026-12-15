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

function loopStatusForRunStatus(status) {
  if (status === 'done') return 'succeeded';
  if (status === 'partial') return 'partial';
  if (status === 'canceled') return 'cancelled';
  return 'failed';
}

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeNote(value) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function normalizeEvidenceRefs(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(
    value
      .map((item) => (item == null ? '' : String(item).trim()))
      .filter(Boolean),
  )].sort();
}

function acceptanceFingerprint({
  agentRunId,
  agentToolRunId,
  decision,
  reviewerIdentity,
  deviceId,
  note,
  evidenceRefs,
}) {
  return JSON.stringify({
    agentRunId: agentRunId == null ? null : String(agentRunId),
    agentToolRunId: agentToolRunId == null ? null : String(agentToolRunId),
    decision: decision == null ? null : String(decision),
    reviewerIdentity: reviewerIdentity == null ? null : String(reviewerIdentity),
    deviceId: deviceId == null ? null : String(deviceId),
    note: normalizeNote(note),
    evidenceRefs: normalizeEvidenceRefs(evidenceRefs),
  });
}

function storedAcceptanceFingerprint(row) {
  return acceptanceFingerprint({
    agentRunId: row.agent_run_id,
    agentToolRunId: row.agent_tool_run_id,
    decision: row.decision,
    reviewerIdentity: row.reviewer_identity,
    deviceId: row.device_id,
    note: row.note,
    evidenceRefs: parseJson(row.evidence_refs) ?? [],
  });
}

function projectionMatches(value, acceptanceId, outcome, technicalStatus) {
  const parsed = parseJson(value);
  return Boolean(
    parsed
    && typeof parsed === 'object'
    && parsed.acceptance?.id === acceptanceId
    && parsed.outcome === outcome
    && parsed.technical?.status === technicalStatus
    && parsed.status === technicalStatus,
  );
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

  _latestAcceptanceRow(agentRunId) {
    return this.db.prepare(`
      SELECT * FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(this.projectId, agentRunId) ?? null;
  }

  _outboxRow(dedupeKey) {
    try {
      return this.db.prepare(`
        SELECT id, status, last_error FROM outbox_events
        WHERE project_id = ? AND dedupe_key = ?
        LIMIT 1
      `).get(this.projectId, dedupeKey) ?? null;
    } catch {
      return null;
    }
  }

  _publishAcceptedEvent({ acceptance, outcome }) {
    const dedupeKey = `work.accepted:${acceptance.id}`;
    const payload = {
      projectId: this.projectId,
      agentRunId: acceptance.agentRunId,
      acceptanceId: acceptance.id,
      decision: acceptance.decision,
      outcome,
    };
    try {
      const before = this._outboxRow(dedupeKey);
      if (before?.status === 'published') {
        return { published: true, error: null };
      }
      if (typeof this.messageBus?.publish !== 'function') {
        throw new Error('MessageBus 不可用。');
      }
      this.messageBus.publish('work.accepted', payload, { dedupeKey });
      const after = this._outboxRow(dedupeKey);
      if (after && after.status !== 'published') {
        const message = after.last_error || `outbox 状态为 ${after.status}`;
        this._audit('work.acceptance.event_failed', {
          agentRunId: acceptance.agentRunId,
          acceptanceId: acceptance.id,
          message,
        });
        return { published: false, error: message };
      }
      return { published: true, error: null };
    } catch (error) {
      const message = error?.message ?? String(error);
      this._audit('work.acceptance.event_failed', {
        agentRunId: acceptance.agentRunId,
        acceptanceId: acceptance.id,
        message,
      });
      return { published: false, error: message };
    }
  }

  _settleAcceptance(acceptanceRow, run) {
    const savedAcceptance = view(acceptanceRow);
    const agentRunId = acceptanceRow.agent_run_id;
    const loopStatus = loopStatusForRunStatus(run.status);

    let technical;
    let technicalMissing = false;
    try {
      if (run.technical_verification) {
        technical = JSON.parse(run.technical_verification);
        if (!technical || typeof technical !== 'object') {
          throw new Error('technical_verification 不是对象。');
        }
      } else {
        technical = verifyTechnicalWork({
          db: this.db,
          projectId: this.projectId,
          agentRunId,
          loopStatus,
          toolResults: [],
          now: this.now,
        });
        technicalMissing = true;
      }
    } catch (error) {
      this._audit('work.acceptance.verification_failed', {
        agentRunId,
        acceptanceId: savedAcceptance.id,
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

    const latestRow = this._latestAcceptanceRow(agentRunId);
    const isLatest = !latestRow || latestRow.id === savedAcceptance.id;
    const expectedOutcome = combineOutcome({
      loopStatus,
      technical,
      acceptance: savedAcceptance,
    });

    let outcome;
    let projection;
    if (isLatest) {
      outcome = expectedOutcome;
      projection = {
        technical,
        acceptance: savedAcceptance,
        outcome,
        status: technical.status,
        checks: technical.checks,
        evidenceRefs: technical.evidenceRefs,
        verifiedAt: technical.verifiedAt,
      };
    } else {
      outcome = run.outcome ?? expectedOutcome;
      const persisted = parseJson(run.verification);
      projection = persisted && typeof persisted === 'object'
        ? persisted
        : {
          technical,
          acceptance: savedAcceptance,
          outcome,
          status: technical.status,
          checks: technical.checks,
          evidenceRefs: technical.evidenceRefs,
          verifiedAt: technical.verifiedAt,
        };
    }

    const needsTechnical = technicalMissing;
    const needsProjection = isLatest && (
      run.outcome !== outcome
      || !projectionMatches(
        run.verification,
        savedAcceptance.id,
        outcome,
        technical.status,
      )
    );

    if (needsTechnical || needsProjection) {
      try {
        if (!this.waitService) {
          throw new Error('缺少 waitService，无法持久化验收结果。');
        }
        if (needsTechnical) {
          this.waitService.setTechnicalVerification({
            runId: agentRunId,
            technical,
          });
        }
        if (needsProjection) {
          this.waitService.updateOutcome({
            runId: agentRunId,
            outcome,
            verification: projection,
          });
        }
      } catch (error) {
        this._audit('work.acceptance.persistence_failed', {
          agentRunId,
          acceptanceId: savedAcceptance.id,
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
    }

    const event = this._publishAcceptedEvent({
      acceptance: savedAcceptance,
      outcome,
    });
    return {
      ...savedAcceptance,
      outcome,
      technical,
      verification: projection,
      eventPublished: event.published,
      ...(event.error ? { eventError: event.error } : {}),
    };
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
      if (existing) {
        const requestedFingerprint = acceptanceFingerprint({
          agentRunId,
          agentToolRunId,
          decision,
          reviewerIdentity: identity,
          deviceId,
          note,
          evidenceRefs,
        });
        if (requestedFingerprint !== storedAcceptanceFingerprint(existing)) {
          throw new AgentRunAcceptanceError(
            'ACCEPTANCE_IDEMPOTENCY_CONFLICT',
            '幂等键已绑定到不同的验收请求参数。',
          );
        }
        const existingRun = this.db.prepare(
          'SELECT id, status, outcome, technical_verification, verification FROM agent_runs WHERE id = ? AND project_id = ?',
        ).get(existing.agent_run_id, this.projectId);
        if (!existingRun) {
          throw new AgentRunAcceptanceError(
            'AGENT_RUN_NOT_FOUND',
            '找不到该 Agent Run。',
          );
        }
        return this._settleAcceptance(existing, existingRun);
      }
    }

    const run = this.db.prepare(
      'SELECT id, status, outcome, technical_verification, verification FROM agent_runs WHERE id = ? AND project_id = ?',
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
      JSON.stringify(normalizeEvidenceRefs(evidenceRefs)),
      idempotencyKey,
      createdAt,
    );

    const savedRow = this.db.prepare(
      'SELECT * FROM agent_run_acceptances WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return this._settleAcceptance(savedRow, run);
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
