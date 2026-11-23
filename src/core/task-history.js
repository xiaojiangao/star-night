import { getTrace } from './trace.js';
import { readTaskStateFromTrace } from './task-state.js';
import { validateTaskPlan } from './task-planner.js';
import {
  TaskExecutionError,
} from './task-executor.js';
import {
  buildContinuationPreview,
  collectTaskEvidence,
  loadTaskAttempts,
} from './task-continuation.js';

function traceError(trace) {
  const step = (trace?.steps ?? []).find((entry) => entry.kind === 'task_execution_error');
  if (!step) return null;
  return {
    code: step.output?.code ?? null,
    message: step.output?.message ?? '任务执行失败。',
    runId: trace.run?.id ?? null,
  };
}

function attemptSummary(attempt) {
  const run = attempt.trace.run;
  const spec = run.verifySpec ?? {};
  return {
    runId: run.id,
    status: run.status,
    question: run.question,
    kind: spec.kind ?? null,
    previousRunId: spec.previousRunId ?? null,
    continuationIndex: spec.continuationIndex ?? null,
    startedAt: run.started_at,
    finishedAt: run.finished_at ?? null,
    reportRunId: attempt.state.reportRunId ?? null,
    hasReport: Boolean(attempt.state.report),
    planValid: attempt.state.planValid === true,
    error: traceError(attempt.trace),
  };
}

function stepSummaries(attempt) {
  return (attempt.state.stepResults ?? []).map((result) => ({
    stepId: result.stepId,
    title: result.title ?? null,
    status: result.status,
    action: result.skipped ? 'skip' : result.reused ? 'reuse' : null,
    sourceRunId: result.sourceRunId ?? null,
    dependsOn: result.dependsOn ?? [],
    dependencyResultRefs: result.dependencyResultRefs ?? [],
    evidenceIds: result.evidenceIds ?? [],
    missingSources: result.missingSources ?? [],
    reused: result.reused === true,
    skipped: result.skipped === true,
  }));
}

function traceSteps(attempt) {
  return (attempt.trace.steps ?? []).map((step) => ({
    ordinal: step.ordinal,
    kind: step.kind,
    stepId: step.input?.stepId ?? step.output?.stepId ?? null,
    status: step.output?.status ?? null,
    code: step.output?.code ?? null,
    message: step.output?.message ?? null,
  }));
}

/**
 * Read-only task history over the existing Run/Step tables. No new tables and
 * no writes: every view is rebuilt from persisted task state.
 */
export function listTasks({ db, projectId, limit = 50 }) {
  const rows = db.prepare(`
    SELECT * FROM runs
    WHERE project_id = ? AND model = 'task-executor'
    ORDER BY started_at DESC, rowid DESC
  `).all(projectId);
  const tasks = new Map();
  for (const row of rows) {
    const trace = getTrace(db, row.id);
    const state = readTaskStateFromTrace(trace);
    if (!state?.taskId) continue;
    let entry = tasks.get(state.taskId);
    if (!entry) {
      const structural = state.planValid && state.plan
        ? validateTaskPlan({ steps: state.plan.steps, requirements: state.plan.requirements })
        : null;
      entry = {
        taskId: state.taskId,
        goal: state.plan?.goal ?? row.question,
        latestRunId: row.id,
        latestStatus: row.status,
        latestStartedAt: row.started_at,
        latestFinishedAt: row.finished_at ?? null,
        latestReportRunId: null,
        latestReportStatus: null,
        attemptCount: 0,
        planHash: state.planHash ?? null,
        planValid: state.planValid === true,
        canContinue: structural?.valid === true && row.status !== 'running',
        updatedAt: row.finished_at ?? row.started_at,
        error: null,
      };
      tasks.set(state.taskId, entry);
    }
    entry.attemptCount += 1;
    if (!entry.latestReportRunId && state.report) {
      entry.latestReportRunId = row.id;
      entry.latestReportStatus = state.report.status ?? null;
    }
    if (entry.latestRunId === row.id) {
      entry.goal = state.plan?.goal ?? entry.goal;
      entry.error = traceError(trace);
    }
  }
  return [...tasks.values()]
    .sort((a, b) => (b.latestStartedAt ?? 0) - (a.latestStartedAt ?? 0))
    .slice(0, limit);
}

export function getTaskDetail({ db, projectId, taskId }) {
  const attempts = loadTaskAttempts({ db, projectId, taskId });
  const latest = attempts[0];
  const latestReport = attempts.find((attempt) => attempt.state.planValid && attempt.state.report)
    ?? attempts.find((attempt) => attempt.state.report)
    ?? null;
  const planAttempt = attempts.find((attempt) => attempt.state.planValid && attempt.state.plan) ?? null;
  const plan = planAttempt?.state.plan ?? null;
  const planHash = planAttempt?.state.planHash ?? latest.state.planHash ?? null;
  const evidence = collectTaskEvidence(attempts);
  const rawReport = latestReport?.state.report ?? null;
  const report = rawReport ? { ...rawReport, citations: rawReport.citations ?? [] } : null;
  let canContinue = false;
  let reason = null;
  let continuation = null;

  if (!plan) {
    reason = '旧任务缺少完整 TaskPlan，只能查看历史。';
  } else if (latest.trace.run.status === 'running') {
    reason = '最新一次任务尝试仍在执行，完成前不能继续。';
  } else {
    const structural = validateTaskPlan({
      steps: plan.steps,
      requirements: plan.requirements,
    });
    if (!structural.valid) {
      reason = `TaskPlan 校验失败：${structural.errors.join('；')}`;
    } else {
      try {
        continuation = buildContinuationPreview({ db, projectId, taskId });
        canContinue = true;
      } catch (error) {
        if (error instanceof TaskExecutionError) reason = error.message;
        else throw error;
      }
    }
  }

  return {
    taskId,
    goal: plan?.goal ?? latest.trace.run.question,
    plan,
    planHash,
    latestAttempt: attemptSummary(latest),
    latestReportRunId: latestReport?.trace.run.id ?? null,
    latestReportStatus: report?.status ?? null,
    reportIsLatest: latestReport ? latestReport.trace.run.id === latest.trace.run.id : false,
    report,
    citations: report?.citations ?? [],
    evidence,
    steps: continuation?.steps ?? stepSummaries(latest),
    attempts: attempts.map(attemptSummary),
    traceSteps: traceSteps(latest),
    latestError: traceError(latest.trace),
    canContinue,
    reason,
    continuation: continuation ? {
      previousRunId: continuation.previousRunId,
      originalRunId: continuation.originalRunId,
      continuationIndex: continuation.continuationIndex,
      continuationHash: continuation.continuationHash,
      includeBlocked: continuation.includeBlocked,
      latestRunStatus: continuation.latestRunStatus,
      latestReportRunId: continuation.latestReportRunId,
      steps: continuation.steps,
      stepsToRun: continuation.stepsToRun,
      stepsToReuse: continuation.stepsToReuse,
      stepsToSkip: continuation.stepsToSkip,
      warnings: continuation.warnings,
    } : null,
  };
}
