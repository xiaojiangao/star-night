import { createHash } from 'node:crypto';

import { canonicalPlanHash, validateTaskPlan } from './task-planner.js';
import { addStep, createRun, getTrace } from './trace.js';
import {
  executeStep,
  persistTaskCompletion,
  TaskExecutionError,
} from './task-executor.js';
import {
  TaskStateError,
  assertEvidenceIdsUnique,
  assertStepReuseAllowed,
  readTaskStateFromTrace,
  serializeTaskState,
} from './task-state.js';

const READ_ONLY_TOOLS = new Set(['file.discover', 'file.read', 'search', 'verify']);
const CONTINUATION_STEP_KINDS = new Set([
  'task_step_completed',
  'task_step_partial',
  'task_step_blocked',
  'task_step_reused',
  'task_step_skipped',
]);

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

function loadAttempts({ db, projectId, taskId }) {
  if (!taskId) fail('TASK_ID_REQUIRED', '缺少 taskId。', 400);
  const rows = db.prepare(`
    SELECT * FROM runs
    WHERE project_id = ? AND model = 'task-executor'
    ORDER BY started_at DESC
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

function statusByStep(attempts) {
  const map = new Map();
  for (const attempt of [...attempts].reverse()) {
    for (const step of attempt.trace.steps) {
      if (!CONTINUATION_STEP_KINDS.has(step.kind)) continue;
      const stepId = step.output?.stepId ?? step.input?.stepId;
      if (!stepId) continue;
      map.set(stepId, {
        status: step.output?.status ?? 'partial',
        evidenceIds: step.output?.evidenceIds ?? [],
        missingSources: step.output?.missingSources ?? [],
        sourceRunId: step.output?.sourceRunId ?? attempt.trace.run.id,
        reused: step.output?.reused === true,
        skipped: step.output?.skipped === true,
      });
    }
  }
  return map;
}

function selectContext({ db, projectId, taskId, previousRunId = null }) {
  const attempts = loadAttempts({ db, projectId, taskId });
  const latestIndex = attempts.findIndex((attempt) => attempt.state.planValid && attempt.state.report);
  if (latestIndex < 0) {
    const hasPlan = attempts.some((attempt) => attempt.state.planValid);
    if (!hasPlan) {
      fail('TASK_LEGACY_INCOMPLETE', '旧任务缺少完整 TaskPlan，不能继续。', 409);
    }
    fail('TASK_REPORT_MISSING', '任务缺少完整报告状态，不能继续。', 409);
  }
  const latest = attempts[latestIndex];
  if (previousRunId && latest.trace.run.id !== previousRunId) {
    fail('TASK_CONTINUATION_STALE', '任务已有新的执行结果，请重新预览。', 409);
  }
  const relevant = attempts.slice(latestIndex);
  const original = [...relevant].reverse().find((attempt) => (
    attempt.state.planValid
    && attempt.trace.run.verifySpec?.kind === 'task-plan'
  )) ?? [...relevant].reverse().find((attempt) => attempt.state.planValid) ?? latest;
  const plan = latest.state.plan;
  const planHash = latest.state.planHash;
  if (!plan || !planHash || canonicalPlanHash(plan) !== planHash) {
    fail('TASK_PLAN_MISMATCH', '持久化计划版本不一致。', 409);
  }
  const evidence = (latest.state.evidence || []).map((item) => ({ ...item }));
  try {
    assertEvidenceIdsUnique(evidence, taskId);
  } catch (error) {
    if (error instanceof TaskStateError) fail(error.code, error.message, 409);
    throw error;
  }
  return {
    attempts,
    relevant,
    latest,
    original,
    plan,
    planHash,
    evidence,
    statuses: statusByStep(relevant),
    continuationIndex: relevant.filter((attempt) => (
      attempt.trace.run.verifySpec?.kind === 'task-continuation'
    )).length + 1,
  };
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

export function buildContinuationPreview({
  db,
  projectId,
  taskId,
  previousRunId = null,
  includeBlocked = false,
}) {
  const context = selectContext({ db, projectId, taskId, previousRunId });
  const steps = context.plan.steps.map((step) => {
    const prior = context.statuses.get(step.id) ?? { status: 'pending' };
    let action = 'run';
    if (step.kind !== 'deliverable') {
      if (prior.status === 'completed') action = 'reuse';
      else if (prior.status === 'blocked' && !includeBlocked) action = 'skip';
    }
    return {
      stepId: step.id,
      title: step.title,
      kind: step.kind,
      status: prior.status,
      action,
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
  if (context.latest.trace.run.status === 'failed') warnings.push('上一次 Run 为 failed，本次将创建新的 continuation Run。');
  if (!stepsToRun.some((id) => context.plan.steps.find((step) => step.id === id)?.kind !== 'deliverable')) {
    warnings.push('没有待执行的证据步骤；本次只会基于已有证据重新生成报告。');
  }
  const preview = {
    taskId,
    planHash: context.planHash,
    previousRunId: context.latest.trace.run.id,
    originalRunId: context.original.trace.run.id,
    continuationIndex: context.continuationIndex,
    latestRunStatus: context.latest.trace.run.status,
    includeBlocked: includeBlocked === true,
    plan: context.plan,
    steps,
    stepsToRun,
    stepsToReuse,
    stepsToSkip,
    warnings,
  };
  return { ...preview, continuationHash: continuationHash(preview) };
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
  const preview = buildContinuationPreview({
    db,
    projectId,
    taskId,
    previousRunId,
    includeBlocked,
  });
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
      stepsToRun: preview.stepsToRun,
      stepsToReuse: preview.stepsToReuse,
      stepsToSkip: preview.stepsToSkip,
      includeBlocked: preview.includeBlocked,
      continuationHash: preview.continuationHash,
    }, { label: 'Task continuation 持久化状态' });
  } catch (error) {
    if (error instanceof TaskStateError) fail(error.code, error.message, 413);
    throw error;
  }

  const runId = createRun(db, {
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
    runId,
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

  const evidence = context.evidence.map((item) => ({ ...item }));
  let nextId = 1;
  for (const item of evidence) {
    const match = /^E(\d+)$/.exec(item.evidenceId || '');
    if (match) nextId = Math.max(nextId, Number(match[1]) + 1);
  }
  const nextEvidenceId = { value: nextId };
  const byStep = new Map(preview.steps.map((step) => [step.stepId, step]));
  const steps = [];

  for (const [index, step] of context.plan.steps.entries()) {
    if (step.kind === 'deliverable') continue;
    const action = byStep.get(step.id)?.action ?? 'run';
    const prior = context.statuses.get(step.id) ?? {};
    if (action === 'reuse') {
      try {
        assertStepReuseAllowed({
          taskId,
          planHash: context.planHash,
          sourceTaskId: taskId,
          sourcePlanHash: context.planHash,
          sourceRunId: prior.sourceRunId ?? previousRunId,
          dependencyStatuses: (step.dependsOn ?? []).map((id) => (
            context.statuses.get(id)?.status ?? 'pending'
          )),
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
        status: prior.status ?? 'blocked',
        stepId: step.id,
        title: step.title,
        skipped: true,
        reason: 'blocked_not_selected',
        evidenceIds: prior.evidenceIds ?? [],
        missingSources: prior.missingSources ?? [],
        completionCheck: { passed: false, reason: 'blocked 步骤本次未执行。' },
      };
      addStep(db, {
        runId,
        ordinal: index * 2,
        kind: 'task_step_skipped',
        input: { stepId: step.id, reason: output.reason },
        output,
      });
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
    });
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
}
