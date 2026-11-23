import { addStep, getRun, getTrace } from './trace.js';
import { canonicalPlanHash } from './task-planner.js';

export const TASK_STATE_MAX_BYTES = 1024 * 1024;

export const TASK_STEP_RESULT_KINDS = new Set([
  'task_step_completed',
  'task_step_partial',
  'task_step_blocked',
  'task_step_reused',
  'task_step_skipped',
]);

export class TaskStateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'TaskStateError';
    this.code = code;
  }
}

/**
 * Task state is persisted as JSON in an existing step checkpoint. Unlike the
 * generic trace serialiser, this never truncates: a value that does not fit is
 * rejected before any state row is written.
 */
export function serializeTaskState(value, {
  maxBytes = TASK_STATE_MAX_BYTES,
  label = '任务状态',
} = {}) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (error) {
    throw new TaskStateError('TASK_STATE_SERIALIZE_FAILED', `${label}无法序列化：${error.message}`);
  }
  if (text == null) {
    throw new TaskStateError('TASK_STATE_SERIALIZE_FAILED', `${label}为空。`);
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > maxBytes) {
    throw new TaskStateError(
      'TASK_STATE_TOO_LARGE',
      `${label}超过上限：${bytes} 字节 > ${maxBytes} 字节。`,
    );
  }
  return { text, bytes };
}

export function buildEvidenceCatalog({ evidence = [], runId = null } = {}) {
  return evidence.map((item) => ({
    evidenceId: String(item.evidenceId ?? ''),
    chunkId: item.chunkId ?? null,
    file: item.file ?? null,
    locator: item.locator ?? item.anchor ?? null,
    quote: item.quote ?? item.content ?? '',
    sourceKind: item.sourceKind ?? null,
    originRunId: item.originRunId ?? runId,
  }));
}

export function assertEvidenceIdsUnique(catalog, taskId = null) {
  const seen = new Set();
  for (const item of catalog) {
    if (!item.evidenceId) {
      throw new TaskStateError('TASK_EVIDENCE_ID_MISSING', `任务 ${taskId ?? '?'} 存在空 evidenceId。`);
    }
    if (seen.has(item.evidenceId)) {
      throw new TaskStateError(
        'TASK_EVIDENCE_ID_NOT_UNIQUE',
        `任务 ${taskId ?? '?'} 的 evidenceId 重复：${item.evidenceId}`,
      );
    }
    seen.add(item.evidenceId);
  }
  return true;
}

export function buildTaskReportState({
  taskId,
  planHash,
  runId,
  report,
  evidence = [],
  polished = null,
  generatedAt = Date.now(),
}) {
  if (!taskId || !planHash || !runId || !report) {
    throw new TaskStateError('TASK_REPORT_STATE_INVALID', '报告状态缺少 taskId、planHash、runId 或 report。');
  }
  const catalog = buildEvidenceCatalog({ evidence, runId });
  assertEvidenceIdsUnique(catalog, taskId);
  const evidenceIds = catalog.map((item) => item.evidenceId);
  const known = new Set(evidenceIds);
  for (const citation of report.citations ?? []) {
    if (citation?.evidenceId && !known.has(citation.evidenceId)) {
      throw new TaskStateError(
        'TASK_REPORT_EVIDENCE_MISSING',
        `报告引用 ${citation.evidenceId} 不在任务 Evidence 目录中。`,
      );
    }
  }
  const persistedReport = {
    ...report,
    reportRunId: runId,
    planHash,
    evidenceIds,
    generatedAt,
  };
  return {
    taskId,
    planHash,
    reportRunId: runId,
    generatedAt,
    report: persistedReport,
    polished,
    evidence: catalog,
  };
}

/**
 * Append the polished report as a new immutable step. The deterministic
 * deliverable checkpoint is never overwritten.
 */
export function persistPolishedReport({
  db,
  runId,
  report,
  model = null,
  profileId = null,
  generatedAt = Date.now(),
}) {
  const run = getRun(db, runId);
  if (!run || run.model !== 'task-executor') {
    throw new TaskStateError('TASK_REPORT_RUN_NOT_FOUND', '找不到对应的任务执行 Run。');
  }
  const trace = getTrace(db, runId);
  const deliverable = trace?.steps?.find((step) => step.kind === 'task_deliverable');
  const base = deliverable?.checkpoint;
  if (!base?.taskId || !base?.planHash) {
    throw new TaskStateError('TASK_REPORT_STATE_MISSING', '任务缺少完整报告状态，不能持久化润色结果。');
  }
  if (report?.taskId !== base.taskId) {
    throw new TaskStateError('TASK_REPORT_TASK_MISMATCH', '润色报告不属于该任务。');
  }
  const state = {
    taskId: base.taskId,
    planHash: base.planHash,
    reportRunId: runId,
    baseReportRunId: base.reportRunId ?? runId,
    generatedAt,
    model,
    profileId,
    report,
  };
  const serialized = serializeTaskState(state, { label: '润色报告持久化状态' });
  const ordinal = Math.max(...trace.steps.map((step) => Number(step.ordinal) || 0), -1) + 1;
  const stepId = addStep(db, {
    runId,
    ordinal,
    kind: 'task_report_polished',
    input: { taskId: base.taskId, planHash: base.planHash, model, profileId },
    output: { status: 'polished', reportRunId: runId, model, profileId },
    checkpointText: serialized.text,
  });
  return { stepId, state };
}

/**
 * The dependency snapshot a step consumed: for every declared dependency, the
 * Run that produced the result actually used. Comparing snapshots is how a
 * downstream result is invalidated when an upstream step is re-executed.
 */
export function dependencyRefsOf(step, results = new Map()) {
  return (step.dependsOn ?? []).map((stepId) => ({
    stepId,
    sourceRunId: results.get(stepId)?.sourceRunId ?? null,
  }));
}

export function sameDependencyRefs(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  const key = (ref) => `${ref?.stepId ?? ''}@${ref?.sourceRunId ?? ''}`;
  const rightKeys = new Set(right.map(key));
  return left.every((ref) => (
    typeof ref?.stepId === 'string'
    && typeof ref?.sourceRunId === 'string'
    && ref.sourceRunId !== ''
    && rightKeys.has(key(ref))
  ));
}

export function canReuseStep({ step, prior, results = new Map() }) {
  if (prior?.status !== 'completed') return false;
  const dependencies = step.dependsOn ?? [];
  if (dependencies.some((stepId) => results.get(stepId)?.status !== 'completed')) return false;
  return sameDependencyRefs(prior.dependencyResultRefs, dependencyRefsOf(step, results));
}

/**
 * Reuse is only valid when the source belongs to the same task/plan version,
 * every dependency already completed, and the dependency result snapshot still
 * matches what this step consumed.
 */
export function assertStepReuseAllowed({
  taskId,
  planHash,
  sourceTaskId,
  sourcePlanHash,
  sourceRunId,
  dependencyStatuses = [],
  dependencyResultRefs = null,
  currentDependencyRefs = null,
}) {
  if (!sourceRunId) {
    throw new TaskStateError('TASK_REUSE_SOURCE_MISSING', '复用步骤缺少来源 Run。');
  }
  if (sourceTaskId !== taskId) {
    throw new TaskStateError('TASK_REUSE_TASK_MISMATCH', '复用步骤不属于同一任务。');
  }
  if (sourcePlanHash !== planHash) {
    throw new TaskStateError('TASK_REUSE_PLAN_MISMATCH', '复用步骤的计划版本不一致。');
  }
  const blocked = dependencyStatuses.filter((status) => status !== 'completed');
  if (blocked.length) {
    throw new TaskStateError(
      'TASK_REUSE_DEPENDENCY_BLOCKED',
      `复用步骤的依赖尚未完成：${blocked.join('、')}`,
    );
  }
  if (dependencyResultRefs != null && currentDependencyRefs != null
    && !sameDependencyRefs(dependencyResultRefs, currentDependencyRefs)) {
    throw new TaskStateError(
      'TASK_REUSE_RESULT_CHANGED',
      '复用步骤的依赖结果已被重新执行，旧结果不能继续复用。',
    );
  }
  return true;
}

export function readStepResultsFromTrace(trace, runId = trace?.run?.id ?? null) {
  const results = [];
  for (const step of trace?.steps ?? []) {
    if (!TASK_STEP_RESULT_KINDS.has(step.kind)) continue;
    const output = step.output ?? {};
    const stepId = output.stepId ?? step.input?.stepId;
    if (!stepId) continue;
    const checkpoint = step.checkpoint ?? null;
    results.push({
      stepId,
      title: output.title ?? null,
      status: output.status ?? 'partial',
      sourceRunId: output.sourceRunId ?? checkpoint?.sourceRunId ?? runId,
      dependsOn: Array.isArray(output.dependsOn)
        ? output.dependsOn
        : (checkpoint?.dependsOn ?? []),
      dependencyResultRefs: Array.isArray(output.dependencyResultRefs)
        ? output.dependencyResultRefs
        : (checkpoint?.dependencyResultRefs ?? []),
      evidenceIds: output.evidenceIds ?? [],
      missingSources: output.missingSources ?? [],
      reused: output.reused === true,
      skipped: output.skipped === true,
      evidence: Array.isArray(checkpoint?.evidence) ? checkpoint.evidence : [],
    });
  }
  return results;
}

/**
 * Read persisted task state without re-planning. Legacy task runs have no full
 * plan checkpoint; their report remains readable but continuation is disabled.
 */
export function readTaskStateFromTrace(trace) {
  const run = trace?.run ?? null;
  if (!run) return null;
  const steps = trace.steps ?? [];
  const planStep = steps.find((step) => step.kind === 'task_plan_confirmed') ?? null;
  const deliverable = steps.find((step) => step.kind === 'task_deliverable') ?? null;
  const planState = planStep?.checkpoint ?? null;
  const reportState = deliverable?.checkpoint ?? null;
  const plan = planState?.plan ?? null;
  const planHash = planState?.planHash ?? run.verifySpec?.planHash ?? null;
  const report = reportState?.report ?? deliverable?.output?.report ?? null;
  const taskId = planState?.taskId
    ?? planStep?.input?.planId
    ?? report?.taskId
    ?? null;
  let planValid = false;
  if (plan && planHash) {
    try {
      planValid = canonicalPlanHash(plan) === planHash;
    } catch {
      planValid = false;
    }
  }
  return {
    taskId,
    plan,
    planHash,
    planValid,
    report,
    evidence: reportState?.evidence ?? [],
    stepResults: readStepResultsFromTrace(trace, run?.id ?? null),
    citations: trace.citations ?? [],
    reportRunId: reportState?.reportRunId ?? deliverable?.output?.report?.reportRunId ?? null,
    canContinue: planValid,
    legacyIncomplete: !planValid,
    run,
    steps,
  };
}
