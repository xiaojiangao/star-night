import { randomUUID } from 'node:crypto';

export class ExperienceEpisodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExperienceEpisodeError';
    this.code = code;
  }
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function evidenceRefsFrom(row, parsed) {
  return parseJson(row.evidence_refs_json, parsed);
}

function mapOutcome(run) {
  if (run.outcome) {
    if (['success', 'partial_success', 'failed', 'blocked', 'unverified', 'overturned']
      .includes(run.outcome)) {
      return run.outcome;
    }
    if (run.outcome === 'cancelled') return 'blocked';
  }
  if (run.status === 'failed') return 'failed';
  if (run.status === 'canceled') return 'blocked';
  if (run.status === 'partial') return 'partial_success';
  return 'unverified';
}

function mapVerificationStatus(status) {
  if (status === 'failed' || status === 'verification_failed') return 'verification_failed';
  if (status === 'verified') return 'verified';
  if (status === 'verification_incomplete') return 'verification_incomplete';
  return status ?? 'unknown';
}

function view(row) {
  if (!row) return null;
  return {
    id: row.id,
    project_id: row.project_id,
    agent_run_id: row.agent_run_id,
    agent_tool_run_id: row.agent_tool_run_id,
    task: row.task,
    initial_intent: row.initial_intent,
    final_outcome: row.final_outcome,
    outcome_status: row.outcome_status,
    events_json: parseJson(row.events_json, []),
    evidence_refs_json: parseJson(row.evidence_refs_json, []),
    reconstruction_status: row.reconstruction_status,
    started_at: row.started_at,
    completed_at: row.completed_at,
    created_at: row.created_at,
  };
}

/**
 * Build a durable Episode from existing run evidence. It links existing rows
 * by ID and never copies large tool/file content.
 */
export class EpisodeRecorder {
  constructor({
    db,
    projectId,
    now = Date.now,
    idFactory = () => randomUUID(),
  } = {}) {
    if (!db) throw new Error('EpisodeRecorder 需要数据库连接。');
    if (!projectId) throw new Error('EpisodeRecorder 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
  }

  recordFromRun({ agentRunId, agentToolRunId = null } = {}) {
    if (typeof agentRunId !== 'string' || !agentRunId) {
      throw new ExperienceEpisodeError('EPISODE_RUN_REQUIRED', 'Episode 需要 agentRunId。');
    }
    const existing = this.db.prepare(`
      SELECT * FROM experience_episodes
      WHERE project_id = ? AND agent_run_id = ?
    `).get(this.projectId, agentRunId);
    if (existing) return view(existing);

    const run = this.db.prepare(
      'SELECT * FROM agent_runs WHERE id = ? AND project_id = ?',
    ).get(agentRunId, this.projectId);
    if (!run) {
      throw new ExperienceEpisodeError('EPISODE_RUN_NOT_FOUND', '找不到该 Agent Run。');
    }
    const toolRun = agentToolRunId
      ? this.db.prepare(`
        SELECT * FROM agent_tool_runs
        WHERE id = ? AND project_id = ? AND agent_run_id = ?
      `).get(agentToolRunId, this.projectId, agentRunId)
      : this.db.prepare(`
        SELECT * FROM agent_tool_runs
        WHERE project_id = ? AND agent_run_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `).get(this.projectId, agentRunId);
    const toolResult = parseJson(toolRun?.result_json, {}) ?? {};

    const events = [];
    const evidenceRefs = new Set([`agent_run:${agentRunId}`]);
    if (toolRun) evidenceRefs.add(`agent_tool_run:${toolRun.id}`);
    if (run.verification || run.technical_verification) {
      evidenceRefs.add(`work_verification:${agentRunId}`);
    }

    for (const call of this.db.prepare(`
      SELECT * FROM tool_calls
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId)) {
      const ref = `tool_call:${call.id}`;
      evidenceRefs.add(ref);
      events.push({
        type: 'tool_call',
        tool: call.tool,
        status: call.status,
        error: call.error ?? null,
        observed: true,
        evidenceRefs: [ref],
        at: call.created_at,
      });
    }

    for (const observation of this.db.prepare(`
      SELECT * FROM agent_tool_observations
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId)) {
      const ref = `observation:${observation.id}`;
      evidenceRefs.add(ref);
      events.push({
        type: 'observation',
        tool: observation.tool,
        status: observation.status,
        summary: observation.summary,
        truncated: observation.truncated === 1,
        artifactRef: observation.artifact_ref,
        observed: true,
        evidenceRefs: [ref],
        at: observation.created_at,
      });
    }

    const transactionRows = this.db.prepare(`
      SELECT et.*, et.rowid AS _rowid FROM edit_transactions et
      JOIN tool_calls tc
        ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
      WHERE tc.project_id = ? AND tc.run_id = ?
      ORDER BY et.created_at ASC, et.rowid ASC
    `).all(this.projectId, agentRunId);
    const transactionsById = new Map();
    for (const transaction of transactionRows) {
      if (!transactionsById.has(transaction.id)) transactionsById.set(transaction.id, transaction);
    }
    const transactions = [...transactionsById.values()];

    for (const transaction of transactions) {
      const ref = `transaction:${transaction.id}`;
      evidenceRefs.add(ref);
      events.push({
        type: 'edit_transaction',
        transactionId: transaction.id,
        documentId: transaction.document_id,
        status: transaction.status,
        observed: true,
        evidenceRefs: [ref],
        at: transaction.created_at,
      });
      for (const verification of this.db.prepare(`
        SELECT * FROM edit_verifications
        WHERE transaction_id = ?
        ORDER BY created_at ASC, rowid ASC
      `).all(transaction.id)) {
        const verificationRef = `edit_verification:${verification.id}`;
        evidenceRefs.add(verificationRef);
        events.push({
          type: 'verification',
          transactionId: transaction.id,
          recordId: verification.id,
          status: mapVerificationStatus(verification.status),
          observed: true,
          evidenceRefs: [verificationRef],
          at: verification.created_at,
        });
      }
    }

    const reviewAcceptances = this.db.prepare(`
      SELECT DISTINCT era.* FROM edit_review_acceptances era
      JOIN edit_proposals ep ON ep.id = era.proposal_id
      JOIN edit_transactions et ON et.proposal_id = ep.id
      JOIN tool_calls tc
        ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
      WHERE tc.project_id = ? AND tc.run_id = ?
      ORDER BY era.created_at ASC
    `).all(this.projectId, agentRunId);
    for (const acceptance of reviewAcceptances) {
      const ref = `review_acceptance:${acceptance.id}`;
      evidenceRefs.add(ref);
      events.push({
        type: 'review_acceptance',
        proposalId: acceptance.proposal_id,
        acceptanceId: acceptance.id,
        observed: true,
        evidenceRefs: [ref],
        at: acceptance.created_at,
      });
    }

    const acceptances = this.db.prepare(`
      SELECT * FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId);
    for (const acceptance of acceptances) {
      const ref = `task_acceptance:${acceptance.id}`;
      evidenceRefs.add(ref);
      events.push({
        type: 'acceptance',
        decision: acceptance.decision,
        note: acceptance.note,
        observed: true,
        evidenceRefs: [ref],
        at: acceptance.created_at,
      });
    }

    // A later transaction for the same document after a failure is an inferred
    // correction/re-propose signal (not a DB fact on its own).
    const byDocument = new Map();
    for (const transaction of transactions) {
      const key = transaction.document_id || `transaction:${transaction.id}`;
      const list = byDocument.get(key) ?? [];
      list.push(transaction);
      byDocument.set(key, list);
    }
    for (const [documentId, list] of byDocument.entries()) {
      if (list.length < 2) continue;
      const previous = list[list.length - 2];
      const latest = list[list.length - 1];
      const previouslyFailed = ['failed', 'verify_failed', 'save_failed', 'recovery_required']
        .includes(previous.status)
        || this.db.prepare(`
          SELECT 1 AS found FROM edit_verifications
          WHERE transaction_id = ? AND status = 'failed' LIMIT 1
        `).get(previous.id);
      if (!previouslyFailed) continue;
      events.push({
        type: 'strategy_changed',
        reason: 're_propose',
        documentId,
        inferred: true,
        evidenceRefs: [
          `transaction:${previous.id}`,
          `transaction:${latest.id}`,
        ],
        at: latest.created_at,
      });
    }

    events.sort((left, right) => (left.at ?? 0) - (right.at ?? 0));
    const sequenced = events.map((event, index) => ({ seq: index + 1, ...event }));

    const id = this.idFactory();
    const createdAt = this.now();
    const outcomeStatus = mapOutcome(run);
    const task = toolResult.question == null ? null : String(toolResult.question);
    const answer = toolResult.answer == null ? null : String(toolResult.answer);

    this.db.prepare(`
      INSERT OR IGNORE INTO experience_episodes
        (id, project_id, agent_run_id, agent_tool_run_id, task, initial_intent,
         final_outcome, outcome_status, events_json, evidence_refs_json,
         reconstruction_status, started_at, completed_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      agentRunId,
      toolRun?.id ?? agentToolRunId ?? null,
      task,
      task,
      answer,
      outcomeStatus,
      JSON.stringify(sequenced),
      JSON.stringify([...evidenceRefs]),
      'reconstructed',
      run.created_at ?? null,
      run.finished_at ?? null,
      createdAt,
    );

    return view(this.db.prepare(
      'SELECT * FROM experience_episodes WHERE project_id = ? AND agent_run_id = ?',
    ).get(this.projectId, agentRunId));
  }

  get(episodeId) {
    return view(this.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(episodeId, this.projectId));
  }

  list({ limit = 20 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 20, 200));
    return this.db.prepare(`
      SELECT * FROM experience_episodes
      WHERE project_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(this.projectId, max).map(view);
  }
}

export function createEpisodeRecorder(options = {}) {
  return new EpisodeRecorder(options);
}
