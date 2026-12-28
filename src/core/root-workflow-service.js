import { createHash, randomUUID } from 'node:crypto';

const OUTCOMES = new Set([
  'success', 'partial_success', 'failed', 'blocked', 'unverified', 'overturned',
]);
const TERMINAL_RUNS = new Set([
  'done', 'partial', 'failed', 'canceled', 'interrupted', 'blocked',
  'denied', 'expired', 'unknown', 'recovery_required',
]);

function parseJson(value, fallback = {}) {
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function hash(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function rowToSettlement(row) {
  if (!row) return null;
  return {
    id: row.id,
    workflowId: row.workflow_id,
    version: row.version,
    trigger: row.trigger,
    outcome: row.outcome,
    learningReady: row.learning_ready === 1,
    positiveLearningReady: row.positive_learning_ready === 1,
    readiness: parseJson(row.readiness_json),
    evidenceView: parseJson(row.evidence_view_json),
    package: parseJson(row.package_json),
    packageHash: row.package_hash,
    createdAt: row.created_at,
  };
}

/**
 * Root Workflow identity and append-only settlement boundary.
 * This service never mutates Episodes or source evidence; each settlement
 * stores a deterministic, hash-bound package referencing immutable Episodes.
 */
export class RootWorkflowService {
  constructor({
    db,
    projectId,
    now = Date.now,
    idFactory = () => randomUUID(),
  } = {}) {
    if (!db) throw new Error('RootWorkflowService 需要数据库连接。');
    if (!projectId) throw new Error('RootWorkflowService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
  }

  create({
    workflowId = this.idFactory(),
    workflowType = 'agent',
    rootAgentRunId = null,
    rootAgentToolRunId = null,
    metadata = {},
  } = {}) {
    const at = this.now();
    this.db.prepare(`
      INSERT OR IGNORE INTO root_workflows
        (id, project_id, workflow_type, status, root_agent_run_id,
         root_agent_tool_run_id, metadata_json, created_at, updated_at)
      VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)
    `).run(
      workflowId, this.projectId, workflowType, rootAgentRunId,
      rootAgentToolRunId, JSON.stringify(metadata ?? {}), at, at,
    );
    const workflow = this.get(workflowId);
    if (!workflow) throw new Error('Root Workflow 创建失败。');
    return workflow;
  }

  get(workflowId) {
    const row = this.db.prepare(
      'SELECT * FROM root_workflows WHERE id = ? AND project_id = ?',
    ).get(workflowId, this.projectId);
    if (!row) return null;
    return {
      id: row.id,
      workflowType: row.workflow_type,
      status: row.status,
      rootAgentRunId: row.root_agent_run_id,
      rootAgentToolRunId: row.root_agent_tool_run_id,
      finalOutcome: row.final_outcome,
      metadata: parseJson(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  attachAgentRun(workflowId, agentRunId, { root = false } = {}) {
    this._requireWorkflow(workflowId);
    const run = this.db.prepare(
      'SELECT id FROM agent_runs WHERE id = ? AND project_id = ?',
    ).get(agentRunId, this.projectId);
    if (!run) throw new Error('Agent Run 不存在，无法关联 Root Workflow。');
    this.db.prepare(`
      UPDATE root_workflows SET status = 'open', final_outcome = NULL, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(this.now(), workflowId, this.projectId);
    if (root) {
      this.db.prepare(`
        UPDATE root_workflows SET root_agent_run_id = COALESCE(root_agent_run_id, ?),
          updated_at = ? WHERE id = ? AND project_id = ?
      `).run(agentRunId, this.now(), workflowId, this.projectId);
    }
    return workflowId;
  }

  attachAgentToolRun(workflowId, agentToolRunId, { root = false } = {}) {
    this._requireWorkflow(workflowId);
    const run = this.db.prepare(
      'SELECT id FROM agent_tool_runs WHERE id = ? AND project_id = ?',
    ).get(agentToolRunId, this.projectId);
    if (!run) throw new Error('Agent Tool Run 不存在，无法关联 Root Workflow。');
    this.db.prepare(`
      UPDATE root_workflows SET status = 'open', final_outcome = NULL, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(this.now(), workflowId, this.projectId);
    if (root) {
      this.db.prepare(`
        UPDATE root_workflows SET root_agent_tool_run_id = COALESCE(root_agent_tool_run_id, ?),
          updated_at = ? WHERE id = ? AND project_id = ?
      `).run(agentToolRunId, this.now(), workflowId, this.projectId);
    }
    return workflowId;
  }

  resolveForToolRun({ agentToolRunId, originRunId = null, workflowType = 'agent_tool' } = {}) {
    if (!agentToolRunId) throw new Error('resolveForToolRun 需要 agentToolRunId。');
    const current = this.db.prepare(`
      SELECT workflow_id FROM agent_tool_runs
      WHERE id = ? AND project_id = ?
    `).get(agentToolRunId, this.projectId);
    if (!current) throw new Error('Agent Tool Run 不存在。');
    if (current.workflow_id) return current.workflow_id;

    let inherited = null;
    if (originRunId) {
      inherited = this.db.prepare(`
        SELECT workflow_id FROM agent_tool_runs
        WHERE id = ? AND project_id = ?
      `).get(originRunId, this.projectId)?.workflow_id ?? null;
    }
    const workflowId = inherited ?? this.idFactory();
    this.create({
      workflowId,
      workflowType,
      rootAgentToolRunId: inherited ? null : agentToolRunId,
    });
    this.db.prepare(`
      UPDATE root_workflows SET status = 'open', final_outcome = NULL, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(this.now(), workflowId, this.projectId);
    return workflowId;
  }

  latestSettlement(workflowId) {
    this._requireWorkflow(workflowId);
    const row = this.db.prepare(`
      SELECT * FROM workflow_settlements
      WHERE project_id = ? AND workflow_id = ?
      ORDER BY version DESC LIMIT 1
    `).get(this.projectId, workflowId);
    return rowToSettlement(row);
  }

  settle({
    workflowId,
    outcome = 'unverified',
    trigger = 'runtime_terminal',
    requireAcceptance = false,
    metadata = {},
  } = {}) {
    this._requireWorkflow(workflowId);
    if (!OUTCOMES.has(outcome)) throw new Error(`不支持的 Workflow Outcome：${outcome}`);
    const workflowMetadata = this.get(workflowId)?.metadata ?? {};
    if (workflowMetadata.conditionProfile) {
      metadata = {
        ...(metadata ?? {}),
        conditionProfile: workflowMetadata.conditionProfile,
      };
    }

    // A late acceptance is a new settlement event, not a policy reset.
    // Preserve the previous immutable package's readiness policy unless the
    // caller explicitly supplies an overriding value.
    const previousSettlement = this.latestSettlement(workflowId);
    if (trigger === 'user_acceptance' && previousSettlement) {
      metadata = {
        ...(previousSettlement.package?.metadata ?? {}),
        ...(metadata ?? {}),
      };
      requireAcceptance = Boolean(
        requireAcceptance || previousSettlement.readiness?.requireAcceptance,
      );
    }

    const runRows = this.db.prepare(`
      SELECT id, status, outcome, question, answer, technical_verification,
             verification, created_at, finished_at
      FROM agent_runs
      WHERE project_id = ? AND workflow_id = ?
      ORDER BY created_at, id
    `).all(this.projectId, workflowId);
    const episodes = this.db.prepare(`
      SELECT e.id, e.agent_run_id, e.outcome, e.run_status, e.snapshot_hash,
             e.snapshot_json, e.created_at
      FROM experience_episodes e
      JOIN agent_runs r ON r.id = e.agent_run_id AND r.project_id = e.project_id
      WHERE e.project_id = ? AND r.workflow_id = ?
      ORDER BY e.created_at, e.id
    `).all(this.projectId, workflowId);

    const runIds = runRows.map((row) => row.id);
    const acceptances = runIds.length
      ? this.db.prepare(`
        SELECT id, agent_run_id, agent_tool_run_id, decision, evidence_refs, created_at
        FROM agent_run_acceptances
        WHERE project_id = ? AND agent_run_id IN (${runIds.map(() => '?').join(',')})
        ORDER BY created_at, id
      `).all(this.projectId, ...runIds)
      : [];
    const toolRuns = this.db.prepare(`
      SELECT id, origin_run_id, status, result_json, created_at, updated_at
      FROM agent_tool_runs
      WHERE project_id = ? AND workflow_id = ?
      ORDER BY created_at, id
    `).all(this.projectId, workflowId);

    const evidenceRefs = new Map();
    for (const episode of episodes) {
      const snapshot = parseJson(episode.snapshot_json);
      for (const ref of Array.isArray(snapshot.evidenceRefs) ? snapshot.evidenceRefs : []) {
        // A shared ref is one piece of evidence, not independent evidence
        // from every Episode that happens to mention it. Keep its first
        // deterministic owner, matching learnWorkflow's Episode aggregation.
        if (evidenceRefs.has(ref)) continue;
        evidenceRefs.set(ref, {
          sourceRef: ref,
          episodeId: episode.id,
          agentRunId: episode.agent_run_id,
        });
      }
    }
    for (const acceptance of acceptances) {
      const ref = `task_acceptance:${acceptance.id}`;
      evidenceRefs.set(ref, {
        sourceRef: ref,
        episodeId: episodes.find((item) => item.agent_run_id === acceptance.agent_run_id)?.id ?? null,
        agentRunId: acceptance.agent_run_id,
        decision: acceptance.decision,
      });
    }

    const nonTerminalRuns = runRows
      .filter((row) => !TERMINAL_RUNS.has(row.status))
      .map((row) => row.id);
    const nonTerminalToolRuns = toolRuns
      .filter((row) => !TERMINAL_RUNS.has(row.status))
      .map((row) => row.id);
    const accepted = acceptances.some((item) => item.decision === 'accepted');
    const missing = [];
    if (!episodes.length) missing.push('episode_missing');
    if (nonTerminalRuns.length) missing.push('runs_not_terminal');
    if (nonTerminalToolRuns.length) missing.push('agent_tool_runs_not_terminal');
    if (requireAcceptance && !accepted) missing.push('acceptance_missing');
    const requiredEvidence = Array.isArray(metadata.requiredEvidence) ? metadata.requiredEvidence : [];
    for (const evidenceType of requiredEvidence) {
      if (evidenceType === 'acceptance') {
        if (!accepted) missing.push('acceptance_evidence_missing');
      } else if (![...evidenceRefs.keys()].some((ref) => ref.startsWith(`${evidenceType}:`))) {
        missing.push(`${evidenceType}_evidence_missing`);
      }
    }
    if (metadata.requireTechnicalVerification
      && ![...evidenceRefs.keys()].some((ref) => ref.startsWith('work_verification:'))
      && !runRows.some((row) => parseJson(row.technical_verification, null))) {
      missing.push('technical_verification_missing');
    }
    if (metadata.requireSaveReceipt
      && ![...evidenceRefs.keys()].some((ref) => ref.startsWith('save_receipt:'))) {
      missing.push('save_receipt_missing');
    }
    if (outcome === 'unverified') missing.push('outcome_unverified');
    if (outcome === 'overturned') missing.push('outcome_overturned');
    if (['failed', 'blocked'].includes(outcome)
      && !episodes.some((item) => ['failed', 'blocked', 'canceled'].includes(item.outcome)
        || ['failed', 'blocked', 'canceled'].includes(item.run_status))) {
      missing.push('failure_evidence_missing');
    }
    const learningReady = missing.length === 0;
    const positiveLearningReady = learningReady && outcome === 'success';
    const readiness = {
      learningReady,
      positiveLearningReady,
      reasons: missing,
      requireAcceptance: Boolean(requireAcceptance),
      requiredEvidence,
      requireTechnicalVerification: Boolean(metadata.requireTechnicalVerification),
      requireSaveReceipt: Boolean(metadata.requireSaveReceipt),
      accepted,
      episodeCount: episodes.length,
      runCount: runRows.length,
      terminalRunCount: runRows.length - nonTerminalRuns.length,
      nonTerminalAgentToolRunIds: nonTerminalToolRuns,
    };

    const episodeRefs = episodes.map((episode) => {
      const snapshot = parseJson(episode.snapshot_json);
      const workflow = snapshot.run?.workflow ?? {};
      return {
        episodeId: episode.id,
        agentRunId: episode.agent_run_id,
        outcome: episode.outcome,
        runStatus: episode.run_status,
        stage: workflow.stage ?? 'unknown',
        learningEligible: workflow.learningEligible !== false,
        snapshotHash: episode.snapshot_hash,
      };
    });
    const evidenceView = {
      episodeRefs,
      evidenceRefs: [...evidenceRefs.values()],
      acceptances: acceptances.map((item) => ({
        id: item.id,
        agentRunId: item.agent_run_id,
        decision: item.decision,
        createdAt: item.created_at,
      })),
      runs: runRows.map((item) => ({
        agentRunId: item.id,
        status: item.status,
        outcome: item.outcome,
        verification: parseJson(item.verification, null),
        technicalVerification: parseJson(item.technical_verification, null),
      })),
      agentToolRuns: toolRuns.map((item) => ({
        agentToolRunId: item.id,
        originRunId: item.origin_run_id,
        status: item.status,
        resultHash: item.result_json == null ? null : hash(item.result_json),
      })),
    };
    const packageCore = {
      schemaVersion: 1,
      workflowId,
      workflowType: this.get(workflowId).workflowType,
      outcome,
      episodeRefs,
      evidenceRefs: [...evidenceRefs.values()],
      acceptances: evidenceView.acceptances,
      runs: evidenceView.runs,
      agentToolRuns: evidenceView.agentToolRuns,
      metadata,
      readiness,
    };
    const packageHash = hash(JSON.stringify(packageCore));
    const existing = this.db.prepare(
      'SELECT * FROM workflow_settlements WHERE project_id = ? AND workflow_id = ? AND package_hash = ?',
    ).get(this.projectId, workflowId, packageHash);
    if (existing) {
      this.db.prepare(`
        UPDATE root_workflows SET status = 'settled', final_outcome = ?, updated_at = ?
        WHERE id = ? AND project_id = ?
      `).run(outcome, this.now(), workflowId, this.projectId);
      return { ...rowToSettlement(existing), duplicate: true };
    }
    const latest = this.latestSettlement(workflowId);

    const version = (latest?.version ?? 0) + 1;
    const id = this.idFactory();
    const at = this.now();
    const packageValue = { ...packageCore, settlementId: id, settlementVersion: version, packageHash };
    this.db.prepare(`
      INSERT INTO workflow_settlements
        (id, project_id, workflow_id, version, trigger, outcome, learning_ready,
         positive_learning_ready, readiness_json, evidence_view_json, package_json,
         package_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.projectId, workflowId, version, trigger, outcome,
      learningReady ? 1 : 0, positiveLearningReady ? 1 : 0,
      JSON.stringify(readiness), JSON.stringify(evidenceView),
      JSON.stringify(packageValue), packageHash, at,
    );
    this.db.prepare(`
      UPDATE root_workflows SET status = 'settled', final_outcome = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(outcome, at, workflowId, this.projectId);
    return rowToSettlement(this.db.prepare(
      'SELECT * FROM workflow_settlements WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId));
  }

  _requireWorkflow(workflowId) {
    if (!workflowId) throw new Error('需要 workflowId。');
    const row = this.db.prepare(
      'SELECT id FROM root_workflows WHERE id = ? AND project_id = ?',
    ).get(workflowId, this.projectId);
    if (!row) throw new Error('Root Workflow 不存在或不属于当前项目。');
    return row;
  }
}

export function createRootWorkflowService(options) {
  return new RootWorkflowService(options);
}
