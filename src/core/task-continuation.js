import { createHash } from 'node:crypto';

import { canonicalPlanHash, validateTaskPlan } from './task-planner.js';
import { addStep, createRun, getTrace } from './trace.js';
import { withTransaction } from './outbox.js';
import {
  executeStep,
  finishTaskFailure,
  persistTaskCompletion,
  TaskExecutionError,
} from './task-executor.js';
import {
  TaskStateError,
  assertEvidenceIdsUnique,
  assertStepReuseAllowed,
  canReuseStep,
  dependencyRefsOf,
  readTaskStateFromTrace,
  serializeTaskState,
} from './task-state.js';

const READ_ONLY_TOOLS = new Set(['file.discover', 'file.read', 'search', 'verify']);

function fail(code, message, status = 400) {
  throw new TaskExecutionError(code, message, status);
}

function parseVerifySpec(run) {
  if (run?.verifySpec && typeof run.verifySpec === 'object') return run.verifySpec;
  if (typeof run?.verify_spec === 'string') {
    try { return JSON.parse(run.verify_spec); } catch { return null; }
  }
  return null;
}

export function loadTaskAttempts({ db, projectId, taskId }) {
  if (!taskId) fail('TASK_ID_REQUIRED', '缺少 taskId。', 400);
  const rows = db.prepare(`
    SELECT * FROM runs
    WHERE project_id = ? AND model = 'task-executor'
    ORDER BY started_at DESC, rowid DESC
  `).all(projectId);
  const attempts = [];
  for (const row of rows) {
    const spec = parseVerifySpec(row);
    if (spec?.taskId && spec.taskId !== taskId) continue;
    const trace = getTrace(db, row.id);
    const state = readTaskStateFromTrace(trace);
    if (!state || state.taskId !== taskId) continue;
    attempts.push({ trace, state });
  }
  if (!attempts.length) fail('TASK_NOT_FOUND', '找不到该任务。', 404);
  return attempts;
}

/**
 * Step results merged across every attempt, newest attempt wins per step. A
 * failed attempt still counts: its completed steps are the latest results.
 */
function collectResults(attempts) {
  const results = new Map();
  for (const attempt of attempts) {
    for (const result of attempt.state.stepResults ?? []) {
      if (!results.has(result.stepId)) results.set(result.stepId, result);
    }
  }
  return results;
}

function evidenceNumber(id) {
  const match = /^E(\d+)$/.exec(id || '');
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

/**
 * Evidence is merged chronologically so ids stay unique and the newest copy of
 * an id wins; failed attempts keep the evidence their completed steps already
 * persisted.
 */
export function collectTaskEvidence(attempts) {
  const catalog = new Map();
  const add = (item) => {
    const id = String(item?.evidenceId ?? '');
    if (!id) return;
    catalog.set(id, item);
  };
  for (const attempt of [...attempts].reverse()) {
    for (const item of attempt.state.evidence ?? []) add(item);
    for (const result of attempt.state.stepResults ?? []) {
      for (const item of result.evidence ?? []) add(item);
    }
  }
  return [...catalog.values()].sort((a, b) => evidenceNumber(a.evidenceId) - evidenceNumber(b.evidenceId));
}

function selectContext({ db, projectId, taskId, previousRunId = null }) {
  const attempts = loadTaskAttempts({ db, projectId, taskId });
  const latestAttempt = attempts[0];
  const latestRunId = latestAttempt.trace.run.id;
  const latestReport = attempts.find((attempt) => attempt.state.planValid && attempt.state.report) ?? null;
  if (!latestAttempt.state.planValid || !latestAttempt.state.plan) {
    fail('TASK_LEGACY_INCOMPLETE', '最新任务尝试缺少完整 TaskPlan，不能继续。', 409);
  }
  const plan = latestAttempt.state.plan;
  const planHash = latestAttempt.state.planHash;
  if (!planHash || canonicalPlanHash(plan) !== planHash) {
    fail('TASK_PLAN_MISMATCH', '持久化计划版本不一致。', 409);
  }
  if (previousRunId && previousRunId !== latestRunId) {
    fail('TASK_CONTINUATION_STALE', '任务已有新的执行尝试，请重新预览。', 409);
  }
  const evidence = collectTaskEvidence(attempts);
  try {
    assertEvidenceIdsUnique(evidence, taskId);
  } catch (error) {
    if (error instanceof TaskStateError) fail(error.code, error.message, 409);
    throw error;
  }
  const original = [...attempts].reverse().find((attempt) => (
    attempt.trace.run.verifySpec?.kind === 'task-plan'
  )) ?? [...attempts].reverse()[0];
  return {
    attempts,
    latestAttempt,
    latestRunId,
    latestReport,
    plan,
    planHash,
    results: collectResults(attempts),
    evidence,
    original,
    continuationIndex: attempts.length + 1,
  };
}

/**
 * A step can only be reused when all of its dependencies are being reused in
 * this same continuation; otherwise a re-executed dependency invalidates the
 * downstream snapshot.
 */
export function decideStepAction({
  step,
  prior,
  results = new Map(),
  actions = new Map(),
  includeBlocked = false,
}) {
  if (step.kind === 'deliverable') return 'run';
  const dependencies = step.dependsOn ?? [];
  const dependenciesReused = dependencies.every((id) => actions.get(id) === 'reuse');
  if (prior?.status === 'completed'
    && dependenciesReused
    && canReuseStep({ step, prior, results })) {
    return 'reuse';
  }
  if (prior?.status === 'blocked' && !includeBlocked) return 'skip';
  return 'run';
}

export function planStepActions({ plan, results = new Map(), includeBlocked = false }) {
  const actions = new Map();
  for (const step of plan?.steps ?? []) {
    actions.set(step.id, decideStepAction({
      step,
      prior: results.get(step.id),
      results,
      actions,
      includeBlocked,
    }));
  }
  return actions;
}

function continuationHash(preview) {
  return createHash('sha256').update(JSON.stringify({
    taskId: preview.taskId,
    planHash: preview.planHash,
    previousRunId: preview.previousRunId,
    includeBlocked: preview.includeBlocked,
    steps: preview.steps.map((step) => ({
      stepId: step.stepId,
      status: step.status,
      action: step.action,
    })),
  })).digest('hex');
}

function previewFromContext(context, includeBlocked = false) {
  const { plan, results, latestRunId, latestAttempt, latestReport } = context;
  const actions = planStepActions({ plan, results, includeBlocked });
  const steps = plan.steps.map((step) => {
    const prior = results.get(step.id) ?? { status: 'pending' };
    const action = actions.get(step.id);
    return {
      stepId: step.id,
      title: step.title,
      kind: step.kind,
      status: prior.status,
      action,
      dependsOn: step.dependsOn ?? [],
      dependencyResultRefs: prior.dependencyResultRefs ?? [],
      evidenceIds: prior.evidenceIds ?? [],
      missingSources: prior.missingSources ?? [],
      sourceRunId: prior.sourceRunId ?? null,
      reused: action === 'reuse',
      skipped: action === 'skip',
    };
  });
  const stepsToRun = steps.filter((step) => step.action === 'run').map((step) => step.stepId);
  const stepsToReuse = steps.filter((step) => step.action === 'reuse').map((step) => step.stepId);
  const stepsToSkip = steps.filter((step) => step.action === 'skip').map((step) => step.stepId);
  const warnings = [];
  if (stepsToSkip.length) warnings.push('blocked 步骤默认跳过；如需重试请显式包含。');
  if (latestAttempt.trace.run.status === 'running') {
    warnings.push('最新一次任务尝试仍在执行；完成前不能继续。');
  }
  if (latestAttempt.trace.run.status === 'failed') {
    warnings.push('上一次 Run 为 failed，本次将从最新尝试继续，不会回退到更早的报告 Run。');
  }
  if (!latestReport) warnings.push('任务还没有可复用的报告；本次会从最新尝试继续。');
  if (!stepsToRun.some((id) => plan.steps.find((step) => step.id === id)?.kind !== 'deliverable')) {
    warnings.push('没有待执行的证据步骤；本次只会基于已有证据重新生成报告。');
  }
  const preview = {
    taskId: plan.planId,
    planHash: context.planHash,
    previousRunId: latestRunId,
    originalRunId: context.original.trace.run.id,
    latestAttemptRunId: latestRunId,
    latestReportRunId: latestReport?.trace.run.id ?? null,
    continuationIndex: context.continuationIndex,
    latestRunStatus: latestAttempt.trace.run.status,
    includeBlocked: includeBlocked === true,
    plan,
    steps,
    stepsToRun,
    stepsToReuse,
    stepsToSkip,
    warnings,
  };
  return { ...preview, continuationHash: continuationHash(preview) };
}

export function buildContinuationPreview({
  db,
  projectId,
  taskId,
  previousRunId = null,
  includeBlocked = false,
}) {
  return previewFromContext(
    selectContext({ db, projectId, taskId, previousRunId }),
    includeBlocked,
  );
}

export async function continueTaskPlan({
  db,
  projectId,
  root,
  taskId,
  previousRunId,
  continuationHash: expectedHash,
  confirmed = false,
  includeBlocked = false,
  knowledge = null,
  fileDiscovery = null,
  question = null,
}) {
  if (confirmed !== true) fail('TASK_CONTINUATION_CONFIRM_REQUIRED', '任务延续需要用户确认。', 403);
  if (!taskId || !previousRunId || !expectedHash) {
    fail('TASK_CONTINUATION_INPUT_REQUIRED', '缺少 taskId、previousRunId 或 continuationHash。', 400);
  }
  const context = selectContext({ db, projectId, taskId, previousRunId });
  if (context.latestAttempt.trace.run.status === 'running') {
    fail('TASK_CONTINUATION_BUSY', '最新一次任务尝试仍在执行，不能并发续接。', 409);
  }
  const preview = previewFromContext(context, includeBlocked);
  if (preview.continuationHash !== expectedHash) {
    fail('TASK_CONTINUATION_STALE', '任务延续预览已变化，请重新确认。', 409);
  }
  for (const step of context.plan.steps) {
    for (const tool of step.allowedTools ?? []) {
      if (!READ_ONLY_TOOLS.has(tool)) {
        fail('TASK_CONTINUATION_TOOL_NOT_ALLOWED', `步骤 ${step.id} 使用了非只读工具：${tool}`, 403);
      }
    }
  }
  const structural = validateTaskPlan({
    steps: context.plan.steps,
    requirements: context.plan.requirements,
    scope: context.plan.scope,
  });
  if (!structural.valid) {
    fail('TASK_CONTINUATION_PLAN_INVALID', `TaskPlan 校验失败：${structural.errors.join('；')}`, 400);
  }

  let planCheckpoint;
  try {
    planCheckpoint = serializeTaskState({
      taskId,
      planHash: context.planHash,
      plan: context.plan,
      previousRunId,
      continuationHash: preview.continuationHash,
      continuationIndex: context.continuationIndex,
    }, { label: 'Task continuation 持久化状态' });
  } catch (error) {
    if (error instanceof TaskStateError) fail(error.code, error.message, 413);
    throw error;
  }

  // The check and the Run creation share one transaction: a second consumer of
  // the same previousRunId sees a newer latest attempt and is rejected.
  const runId = withTransaction(db, () => {
    const fresh = selectContext({ db, projectId, taskId, previousRunId });
    if (fresh.latestAttempt.trace.run.status === 'running') {
      fail('TASK_CONTINUATION_BUSY', '最新一次任务尝试仍在执行，不能并发续接。', 409);
    }
    if (fresh.continuationIndex !== context.continuationIndex) {
      fail('TASK_CONTINUATION_STALE', '任务延续预览已变化，请重新确认。', 409);
    }
    const id = createRun(db, {
      projectId,
      question: question || context.plan.question || context.plan.goal,
      model: 'task-executor',
      verifySpec: {
        kind: 'task-continuation',
        taskId,
        planHash: context.planHash,
        previousRunId,
        continuationHash: preview.continuationHash,
        continuationIndex: context.continuationIndex,
      },
    });
    addStep(db, {
      runId: id,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { taskId, planId: context.plan.planId, planHash: context.planHash, previousRunId },
      output: {
        taskId,
        previousRunId,
        goal: context.plan.goal,
        deliverable: context.plan.deliverable,
        steps: preview.steps.map((step) => ({
          id: step.stepId,
          title: step.title,
          kind: step.kind,
          action: step.action,
        })),
        readOnly: true,
      },
      checkpointText: planCheckpoint.text,
    });
    return id;
  });

  const evidence = context.evidence.map((item) => ({ ...item }));
  let nextId = 1;
  for (const item of evidence) {
    const match = /^E(\d+)$/.exec(item.evidenceId || '');
    if (match) nextId = Math.max(nextId, Number(match[1]) + 1);
  }
  const nextEvidenceId = { value: nextId };
  const results = new Map(context.results);
  const actions = new Map();
  const steps = [];

  try {
    for (const [index, step] of context.plan.steps.entries()) {
      if (step.kind === 'deliverable') continue;
      const prior = results.get(step.id);
      const dependencies = step.dependsOn ?? [];
      const action = decideStepAction({ step, prior, results, actions, includeBlocked });
      actions.set(step.id, action);
      if (action === 'reuse') {
        const currentRefs = dependencyRefsOf(step, results);
        try {
          assertStepReuseAllowed({
            taskId,
            planHash: context.planHash,
            sourceTaskId: taskId,
            sourcePlanHash: context.planHash,
            sourceRunId: prior.sourceRunId ?? previousRunId,
            dependencyStatuses: dependencies.map((id) => results.get(id)?.status ?? 'pending'),
            dependencyResultRefs: prior.dependencyResultRefs,
            currentDependencyRefs: currentRefs,
          });
        } catch (error) {
          if (error instanceof TaskStateError) fail(error.code, error.message, 409);
          throw error;
        }
        const output = {
          status: 'completed',
          stepId: step.id,
          title: step.title,
          reused: true,
          sourceRunId: prior.sourceRunId ?? previousRunId,
          planHash: context.planHash,
          dependsOn: dependencies,
          dependencyResultRefs: prior.dependencyResultRefs ?? [],
          evidenceIds: prior.evidenceIds ?? [],
          missingSources: [],
          completionCheck: { passed: true, reason: '复用已完成步骤。' },
        };
        addStep(db, {
          runId,
          ordinal: index * 2,
          kind: 'task_step_reused',
          input: { stepId: step.id, sourceRunId: output.sourceRunId },
          output,
        });
        steps.push(output);
        continue;
      }
      if (action === 'skip') {
        const output = {
          status: prior?.status ?? 'blocked',
          stepId: step.id,
          title: step.title,
          skipped: true,
          reason: 'blocked_not_selected',
          sourceRunId: prior?.sourceRunId ?? null,
          planHash: context.planHash,
          dependsOn: dependencies,
          dependencyResultRefs: prior?.dependencyResultRefs ?? [],
          evidenceIds: prior?.evidenceIds ?? [],
          missingSources: prior?.missingSources ?? [],
          completionCheck: { passed: false, reason: 'blocked 步骤本次未执行。' },
        };
        addStep(db, {
          runId,
          ordinal: index * 2,
          kind: 'task_step_skipped',
          input: { stepId: step.id, reason: output.reason },
          output,
        });
        results.set(step.id, { ...output });
        steps.push(output);
        continue;
      }
      const output = await executeStep({
        step,
        index: index + 1,
        runId,
        db,
        projectId,
        root,
        question: question || context.plan.question || context.plan.goal,
        knowledge,
        fileDiscovery,
        evidence,
        nextEvidenceId,
        planHash: context.planHash,
        results,
        fileScope: context.plan.scope?.kind === 'file' ? context.plan.scope.file : null,
      });
      results.set(step.id, output);
      steps.push(output);
    }

    const missingSources = [...new Set(steps.flatMap((step) => step.missingSources || []))];
    const result = persistTaskCompletion({
      db,
      taskId,
      plan: context.plan,
      planHash: context.planHash,
      runId,
      steps,
      evidence,
      missingSources,
      results,
    });
    return {
      ...result,
      continuationOf: previousRunId,
      continuationIndex: context.continuationIndex,
      continuationHash: preview.continuationHash,
      stepsToRun: preview.stepsToRun,
      stepsToReuse: preview.stepsToReuse,
      stepsToSkip: preview.stepsToSkip,
    };
  } catch (error) {
    finishTaskFailure(db, runId, error);
    if (error instanceof TaskStateError) {
      throw new TaskExecutionError(error.code, error.message, 413);
    }
    throw error;
  }
}
