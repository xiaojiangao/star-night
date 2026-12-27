import { createHash, randomUUID } from 'node:crypto';

import { redactSecrets, redactStructuredSecrets } from './secrets.js';

const SETTLED_RUN_STATUSES = new Set([
  'done', 'partial', 'failed', 'canceled', 'interrupted', 'blocked',
  'denied', 'expired', 'unknown', 'recovery_required',
]);

export class ExperienceEpisodeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExperienceEpisodeError';
    this.code = code;
  }
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function mapOutcome(run) {
  if (run.outcome) {
    if (['success', 'partial_success', 'failed', 'blocked', 'unverified', 'overturned']
      .includes(run.outcome)) return run.outcome;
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

function redacted(value) {
  return value == null ? null : redactSecrets(String(value));
}

function view(row) {
  if (!row) return null;
  const snapshot = redactStructuredSecrets(parseJson(row.snapshot_json, {}) ?? {});
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  const evidenceRefs = Array.isArray(snapshot.evidenceRefs) ? snapshot.evidenceRefs : [];
  const run = snapshot.run ?? {};
  return {
    id: row.id,
    projectId: row.project_id,
    agentRunId: row.agent_run_id,
    runStatus: row.run_status,
    outcome: row.outcome ?? null,
    outcome_status: row.outcome ?? mapOutcome({ status: row.run_status, outcome: row.outcome }),
    task: run.question ?? null,
    initial_intent: run.question ?? null,
    final_outcome: run.answer ?? null,
    events_json: events,
    evidence_refs_json: evidenceRefs,
    evidenceRefs,
    snapshot,
    snapshotHash: row.snapshot_hash,
    reconstruction_status: 'reconstructed',
    workflow: run.workflow ?? { parentRunId: null, stage: 'task', learningEligible: true },
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    createdAt: row.created_at,
  };
}

/**
 * Rebuild an immutable Episode snapshot from existing run evidence. Late
 * evidence (acceptance/verification after capture) is linked by ID at claim
 * creation time instead of mutating this snapshot.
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

  recordFromRun({
    agentRunId,
    agentToolRunId = null,
    workflowParentRunId = undefined,
    workflowId = null,
  } = {}) {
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
    if (!SETTLED_RUN_STATUSES.has(run.status)) {
      throw new ExperienceEpisodeError('EPISODE_RUN_NOT_SETTLED', '只有已经结束的 Run 才能重建 Episode。');
    }
    const linkedRun = run.run_id
      ? this.db.prepare(`
        SELECT question, answer, model FROM runs WHERE id = ? AND project_id = ?
      `).get(run.run_id, this.projectId) ?? null
      : null;

    const toolRun = agentToolRunId
      ? this.db.prepare(`
        SELECT * FROM agent_tool_runs
        WHERE id = ? AND project_id = ?
      `).get(agentToolRunId, this.projectId)
      : this.db.prepare(`
        SELECT * FROM agent_tool_runs
        WHERE project_id = ? AND agent_run_id = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 1
      `).get(this.projectId, agentRunId);
    if (toolRun?.agent_run_id && toolRun.agent_run_id !== agentRunId) {
      throw new ExperienceEpisodeError(
        'EPISODE_TOOL_RUN_MISMATCH',
        'AgentToolRun 已关联到另一个 Agent Run。',
      );
    }
    const toolResult = parseJson(toolRun?.result_json, {}) ?? {};

    const toolCalls = this.db.prepare(`
      SELECT * FROM tool_calls
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      tool: row.tool,
      status: row.status,
      argsHash: row.args_hash,
      argsRedacted: parseJson(row.args_redacted, row.args_redacted ?? null),
      resultHash: row.result_hash,
      reconcileHash: row.reconcile_hash,
      error: redacted(row.error),
      durationMs: row.duration_ms,
      taint: row.taint,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    }));

    const observations = this.db.prepare(`
      SELECT * FROM agent_tool_observations
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      toolCallId: row.tool_call_id,
      tool: row.tool,
      status: row.status,
      summary: row.summary,
      contentHash: row.content_hash,
      contentBytes: row.content_bytes,
      truncated: row.truncated === 1,
      taint: row.taint,
      artifactRef: row.artifact_ref,
      createdAt: row.created_at,
    }));

    const acceptances = this.db.prepare(`
      SELECT * FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      agentToolRunId: row.agent_tool_run_id,
      decision: row.decision,
      note: redacted(row.note),
      evidenceRefs: parseJson(row.evidence_refs, []),
      createdAt: row.created_at,
    }));

    const experienceUsages = this.db.prepare(`
      SELECT * FROM experience_usages
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      experienceId: row.experience_id,
      experienceVersionId: row.experience_version_id,
      stage: row.stage,
      decision: row.decision,
      outcome: row.outcome,
      detail: parseJson(row.detail_json, {}),
      createdAt: row.created_at,
    }));

    const agentToolRuns = this.db.prepare(`
      SELECT * FROM agent_tool_runs
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      status: row.status,
      resultHash: row.result_json == null ? null : hash(row.result_json),
      error: redacted(row.error),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    // During an internal child stage, AgentRuntime records the Episode before
    // AgentToolService writes agent_run_id back to this projection. Preserve
    // the enclosing tool-run evidence explicitly rather than dropping it.
    if (toolRun && !agentToolRuns.some((item) => item.id === toolRun.id)) {
      agentToolRuns.push({
        id: toolRun.id,
        status: toolRun.status,
        resultHash: toolRun.result_json == null ? null : hash(toolRun.result_json),
        error: redacted(toolRun.error),
        createdAt: toolRun.created_at,
        updatedAt: toolRun.updated_at,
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
    const editTransactions = transactions.map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      documentId: row.document_id,
      status: row.status,
      baseContentHash: row.base_content_hash,
      workingContentHash: row.working_content_hash,
      applyToolCallId: row.apply_tool_call_id,
      saveToolCallId: row.save_tool_call_id,
      createdAt: row.created_at,
    }));
    const editVerifications = [];
    for (const transaction of transactions) {
      for (const row of this.db.prepare(`
        SELECT * FROM edit_verifications
        WHERE transaction_id = ?
        ORDER BY created_at ASC, rowid ASC
      `).all(transaction.id)) {
        editVerifications.push({
          id: row.id,
          transactionId: row.transaction_id,
          status: mapVerificationStatus(row.status),
          verifiedBy: row.verified_by,
          createdAt: row.created_at,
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
    `).all(this.projectId, agentRunId).map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      acceptedOperations: parseJson(row.accepted_operations, []),
      createdAt: row.created_at,
    }));
    const saveReceipts = transactions.flatMap((transaction) => this.db.prepare(`
      SELECT * FROM document_save_receipts
      WHERE transaction_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(transaction.id)).map((row) => ({
      id: row.id,
      transactionId: row.transaction_id,
      documentId: row.document_id,
      versionId: row.version_id,
      contentHash: row.content_hash,
      status: row.status,
      createdAt: row.created_at,
    }));

    const events = [];
    const evidenceRefs = new Set([`agent_run:${agentRunId}`]);
    const observedTools = new Set(toolCalls.map((call) => call.tool));
    const workflowStage = observedTools.has('document.save')
      ? 'save'
      : observedTools.has('document.verify_edit')
        ? 'verify'
        : observedTools.has('document.apply_edit')
          ? 'apply'
          : observedTools.has('document.propose_edit')
            ? 'proposal'
            : 'task';
    // AgentToolService stores the parent workflow on its durable run projection.
    // Child stage runs are evidence within a larger task, not independent tasks
    // whose local outcome should train the user's reusable experience base.
    const parentRunId = workflowParentRunId ?? toolRun?.origin_run_id ?? null;
    const resolvedWorkflowId = workflowId ?? run.workflow_id ?? null;
    const workflowRow = resolvedWorkflowId
      ? this.db.prepare(
        'SELECT metadata_json FROM root_workflows WHERE id = ? AND project_id = ?',
      ).get(resolvedWorkflowId, this.projectId)
      : null;
    const workflowMetadata = parseJson(workflowRow?.metadata_json, {}) ?? {};
    const workflow = {
      workflowId: resolvedWorkflowId,
      parentRunId,
      stage: workflowStage,
      learningEligible: !parentRunId,
      conditionProfile: workflowMetadata.conditionProfile
        ? redactStructuredSecrets(workflowMetadata.conditionProfile)
        : null,
    };
    if (toolRun) evidenceRefs.add(`agent_tool_run:${toolRun.id}`);
    if (run.verification || run.technical_verification) {
      evidenceRefs.add(`work_verification:${agentRunId}`);
    }
    for (const call of toolCalls) {
      evidenceRefs.add(`tool_call:${call.id}`);
      events.push({
        type: 'tool_call',
        tool: call.tool,
        status: call.status,
        error: call.error,
        observed: true,
        evidenceRefs: [`tool_call:${call.id}`],
        at: call.createdAt,
      });
    }
    for (const observation of observations) {
      evidenceRefs.add(`observation:${observation.id}`);
      events.push({
        type: 'observation',
        tool: observation.tool,
        status: observation.status,
        summary: observation.summary,
        truncated: observation.truncated,
        artifactRef: observation.artifactRef,
        observed: true,
        evidenceRefs: [`observation:${observation.id}`],
        at: observation.createdAt,
      });
    }
    for (const transaction of editTransactions) {
      evidenceRefs.add(`transaction:${transaction.id}`);
      events.push({
        type: 'edit_transaction',
        transactionId: transaction.id,
        documentId: transaction.documentId,
        status: transaction.status,
        observed: true,
        evidenceRefs: [`transaction:${transaction.id}`],
        at: transaction.createdAt,
      });
    }
    for (const verification of editVerifications) {
      evidenceRefs.add(`edit_verification:${verification.id}`);
      events.push({
        type: 'verification',
        transactionId: verification.transactionId,
        recordId: verification.id,
        status: verification.status,
        observed: true,
        evidenceRefs: [`edit_verification:${verification.id}`],
        at: verification.createdAt,
      });
    }
    for (const acceptance of reviewAcceptances) {
      evidenceRefs.add(`review_acceptance:${acceptance.id}`);
      events.push({
        type: 'review_acceptance',
        proposalId: acceptance.proposalId,
        acceptanceId: acceptance.id,
        observed: true,
        evidenceRefs: [`review_acceptance:${acceptance.id}`],
        at: acceptance.createdAt,
      });
    }
    for (const acceptance of acceptances) {
      evidenceRefs.add(`task_acceptance:${acceptance.id}`);
      events.push({
        type: 'acceptance',
        decision: acceptance.decision,
        note: acceptance.note,
        observed: true,
        evidenceRefs: [`task_acceptance:${acceptance.id}`],
        at: acceptance.createdAt,
      });
    }
    for (const receipt of saveReceipts) {
      evidenceRefs.add(`save_receipt:${receipt.id}`);
    }
    for (const usage of experienceUsages) {
      evidenceRefs.add(`experience_usage:${usage.id}`);
    }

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
      const failed = ['failed', 'verify_failed', 'save_failed', 'recovery_required']
        .includes(previous.status)
        || editVerifications.some(
          (verification) => verification.transactionId === previous.id
            && verification.status === 'verification_failed',
        );
      if (!failed) continue;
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

    const requestQuestion = run.question ?? linkedRun?.question ?? toolResult.question ?? null;
    const finalAnswer = run.answer ?? linkedRun?.answer ?? toolResult.answer ?? null;
    const snapshot = redactStructuredSecrets({
      schemaVersion: 1,
      run: {
        id: run.id,
        runId: run.run_id ?? null,
        rootAgent: run.root_agent,
        status: run.status,
        outcome: mapOutcome(run),
        question: redacted(requestQuestion),
        answer: redacted(finalAnswer),
        model: run.model ?? linkedRun?.model ?? null,
        provider: run.provider ?? null,
        verifySpec: parseJson(run.verify_spec, null),
        budget: parseJson(run.budget, null),
        used: parseJson(run.used, null),
        traceId: run.trace_id ?? null,
        workflow,
        verification: parseJson(run.verification, null),
        technicalVerification: parseJson(run.technical_verification, null),
        createdAt: run.created_at,
        finishedAt: run.finished_at ?? null,
      },
      events: sequenced,
      evidenceRefs: [...evidenceRefs],
      toolCalls,
      observations,
      acceptances,
      experienceUsages,
      agentToolRuns,
      editTransactions,
      editVerifications,
      reviewAcceptances,
      saveReceipts,
    });
    const snapshotJson = JSON.stringify(snapshot);
    const id = this.idFactory();
    const createdAt = this.now();
    this.db.prepare(`
      INSERT OR IGNORE INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      agentRunId,
      run.status,
      snapshot.run.outcome,
      snapshotJson,
      hash(snapshotJson),
      run.created_at ?? null,
      run.finished_at ?? null,
      createdAt,
    );
    return view(this.db.prepare(`
      SELECT * FROM experience_episodes WHERE project_id = ? AND agent_run_id = ?
    `).get(this.projectId, agentRunId));
  }

  capturePendingEpisodes({ limit = 50 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 50, 200));
    const pending = this.db.prepare(`
      SELECT r.id FROM agent_runs r
      LEFT JOIN experience_episodes e
        ON e.project_id = r.project_id AND e.agent_run_id = r.id
      WHERE r.project_id = ?
        AND r.status IN ('done','partial','failed','canceled','interrupted','blocked','denied','expired','unknown','recovery_required')
        AND e.id IS NULL
      ORDER BY COALESCE(r.finished_at, r.created_at) ASC, r.id ASC
      LIMIT ?
    `).all(this.projectId, max);
    const results = [];
    for (const row of pending) {
      try {
        results.push({ captured: true, episode: this.recordFromRun({ agentRunId: row.id }) });
      } catch (error) {
        results.push({
          captured: false,
          agentRunId: row.id,
          error: {
            code: error?.code ?? 'EPISODE_CAPTURE_FAILED',
            message: error?.message ?? String(error),
          },
        });
      }
    }
    return {
      attempted: pending.length,
      captured: results.filter((item) => item.captured).length,
      failed: results.filter((item) => !item.captured).length,
      results,
    };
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
