import { canonicalPlanHash, validateTaskPlan } from './task-planner.js';
import { evidenceSourceKind } from './cross-file-planner.js';
import { withTransaction } from './outbox.js';
import {
  addCitation,
  addStep,
  createRun,
  finishRun,
  getRun,
} from './trace.js';
import { buildTaskReport } from './task-report.js';
import {
  TaskStateError,
  buildTaskReportState,
  dependencyRefsOf,
  serializeTaskState,
} from './task-state.js';

const READ_ONLY_TOOLS = new Set(['file.discover', 'file.read', 'search', 'verify']);

export class TaskExecutionError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'TaskExecutionError';
    this.code = code;
    this.status = status;
  }
}

function evidenceKey(item) {
  return String(item.chunkId ?? `${item.file}|${item.locator ?? item.anchor ?? ''}`);
}

function taskHasAttempts(db, projectId, taskId) {
  const rows = db.prepare(`
    SELECT verify_spec FROM runs
    WHERE project_id = ? AND model = 'task-executor'
  `).all(projectId);
  return rows.some((row) => {
    try {
      const spec = row.verify_spec ? JSON.parse(row.verify_spec) : null;
      return spec?.taskId === taskId;
    } catch {
      return false;
    }
  });
}

function sourceSatisfied(required, kind) {
  return required.includes(kind) || (kind === 'pptx-notes' && required.includes('pptx'));
}

function stepQueries(step) {
  const base = `${step.title} ${step.evidenceTopics.join(' ')}`;
  const queries = [base];
  const text = `${step.title} ${step.evidenceTopics.join(' ')}`;
  if (/预算|金额|成本|费用/.test(text)) {
    queries.push(`${base} 备注 汇报口径 差异 冲突`);
  }
  if (/接口|代码|鉴权|登录/.test(text)) {
    queries.push(`${base} 登录 验签 login refreshToken verifyCallback`);
  }
  if (/未完成|风险|问题|阻塞/.test(text)) {
    queries.push(`${base} 未完成 验签 风险 阻塞`);
  }
  return [...new Set(queries)];
}

async function searchEvidence({ knowledge, db, projectId, query, limit, filePath, collections }) {
  if (knowledge?.searchAsync) {
    return knowledge.searchAsync({ query, limit, filePath, collectionIds: collections });
  }
  if (knowledge?.search) {
    return knowledge.search({ query, limit, filePath, collectionIds: collections });
  }
  return [];
}

function discoveryFiles(fileDiscovery, requiredSources) {
  const files = fileDiscovery?.list?.() ?? [];
  const filePathOf = (file) => file.path ?? file.relPath ?? file.rel_path;
  const sources = new Set(files.map((file) => evidenceSourceKind({ file: filePathOf(file) })));
  const actualMissing = requiredSources.filter((source) => (
    !sources.has(source) && !(source === 'pptx' && sources.has('pptx-notes'))
  ));
  return {
    files: files.map(filePathOf),
    sources: [...sources].sort(),
    missingSources: actualMissing,
  };
}

function stepCheckpoint({ step, runId, planHash, dependencyResultRefs, added = [] }) {
  return serializeTaskState({
    kind: 'task_step_evidence',
    stepId: step.id,
    planHash,
    sourceRunId: runId,
    dependsOn: step.dependsOn ?? [],
    dependencyResultRefs,
    evidence: added,
  }, { label: `步骤 ${step.id} 证据快照` }).text;
}

export async function executeStep({
  step,
  index,
  runId,
  db,
  projectId,
  root,
  question,
  knowledge,
  fileDiscovery,
  evidence,
  nextEvidenceId,
  planHash = null,
  results = new Map(),
  fileScope = null,
}) {
  const dependsOn = step.dependsOn ?? [];
  const dependencyResultRefs = dependencyRefsOf(step, results);
  const scopedSources = fileScope
    ? [evidenceSourceKind({ file: fileScope })]
    : null;
  const requiredSources = scopedSources ?? step.requiredSources;
  addStep(db, {
    runId,
    ordinal: index * 2,
    kind: 'task_step_started',
    input: { stepId: step.id, title: step.title, kind: step.kind },
    output: { status: 'running' },
  });

  if (step.kind === 'deliverable') {
    const output = {
      status: 'blocked',
      stepId: step.id,
      title: step.title,
      sourceRunId: runId,
      planHash,
      dependsOn,
      dependencyResultRefs,
      evidenceIds: [],
      missingSources: [],
      warnings: ['D5-2-1 不生成最终报告，留 D5-2-2。'],
      completionCheck: { passed: false, reason: '报告生成不在本阶段范围。' },
    };
    addStep(db, {
      runId, ordinal: index * 2 + 1, kind: 'task_step_blocked', input: { stepId: step.id }, output,
    });
    return output;
  }

  if (step.kind === 'discovery') {
    const found = discoveryFiles(fileDiscovery, requiredSources);
    const output = {
      status: found.files.length === 0 ? 'blocked' : found.missingSources.length ? 'partial' : 'completed',
      stepId: step.id,
      title: step.title,
      sourceRunId: runId,
      planHash,
      dependsOn,
      dependencyResultRefs,
      files: found.files,
      sources: found.sources,
      evidenceIds: [],
      missingSources: found.missingSources,
      warnings: found.missingSources.map((source) => `缺少来源：${source}`),
      completionCheck: {
        passed: found.missingSources.length === 0,
        reason: found.missingSources.length
          ? `缺少来源：${found.missingSources.join('、')}`
          : '项目范围内所有要求来源均可定位。',
      },
    };
    addStep(db, {
      runId,
      ordinal: index * 2 + 1,
      kind: output.status === 'completed' ? 'task_step_completed' : output.status === 'partial' ? 'task_step_partial' : 'task_step_blocked',
      input: { stepId: step.id },
      output,
      checkpointText: stepCheckpoint({ step, runId, planHash, dependencyResultRefs }),
    });
    return output;
  }

  const existingByKey = new Map(evidence.map((item) => [evidenceKey(item), item]));
  const added = [];
  // Evidence a re-executed step still finds counts as found even when the
  // merged catalog already contains it; otherwise an invalidated step would be
  // persisted as blocked just because deduplication skipped its own hits.
  const found = new Map();
  const queries = stepQueries(step);
  const collect = async (query) => {
    const hits = await searchEvidence({
      knowledge, db, projectId, query, limit: 8, filePath: fileScope, collections: null,
    });
    for (const hit of hits) {
      const key = evidenceKey(hit);
      let item = existingByKey.get(key);
      if (!item) {
        item = { ...hit, evidenceId: `E${nextEvidenceId.value}`, originRunId: runId };
        nextEvidenceId.value += 1;
        evidence.push(item);
        existingByKey.set(key, item);
        added.push(item);
      }
      found.set(key, item);
    }
  };
  for (const query of queries) await collect(query);

  let sources = new Set([...found.values()].map(evidenceSourceKind));
  let missingSources = requiredSources.filter((source) => (
    !sources.has(source) && !(source === 'pptx' && sources.has('pptx-notes'))
  ));
  if (missingSources.length) {
    await collect(`${step.title} ${missingSources.join(' ')}`);
    sources = new Set([...found.values()].map(evidenceSourceKind));
    missingSources = requiredSources.filter((source) => (
      !sources.has(source) && !(source === 'pptx' && sources.has('pptx-notes'))
    ));
  }

  const foundItems = [...found.values()];
  const files = [...new Set(added.map((item) => item.file))];
  const readFiles = [];
  for (const file of files) {
    try {
      const document = await knowledge?.readDocument?.(file);
      readFiles.push({ file, size: document?.size ?? null });
    } catch (error) {
      readFiles.push({ file, error: error.message });
    }
  }

  const status = found.size === 0 ? 'blocked' : missingSources.length ? 'partial' : 'completed';
  const output = {
    status,
    stepId: step.id,
    title: step.title,
    sourceRunId: runId,
    planHash,
    dependsOn,
    dependencyResultRefs,
    queries,
    evidenceIds: foundItems.map((item) => item.evidenceId),
    locators: foundItems.map((item) => item.locator ?? item.anchor ?? null),
    sources: [...sources].sort(),
    missingSources,
    readFiles,
    warnings: missingSources.map((source) => `缺少来源：${source}`),
    completionCheck: {
      passed: status === 'completed',
      reason: status === 'completed'
        ? '所有要求来源均有可定位证据。'
        : status === 'blocked'
          ? '未找到可定位证据。'
          : `缺少来源：${missingSources.join('、')}`,
    },
  };
  addStep(db, {
    runId,
    ordinal: index * 2 + 1,
    kind: status === 'completed' ? 'task_step_completed' : status === 'partial' ? 'task_step_partial' : 'task_step_blocked',
    input: { stepId: step.id },
    output,
    checkpointText: stepCheckpoint({ step, runId, planHash, dependencyResultRefs, added }),
  });
  return output;
}

/**
 * Terminal failure closure: every abnormal exit records an error step and ends
 * the Run as failed. Never masks the original error, and never double-finishes.
 */
export function finishTaskFailure(db, runId, error) {
  try {
    const run = getRun(db, runId);
    if (!run || run.status !== 'running') return;
    const max = db.prepare(
      'SELECT MAX(ordinal) AS ordinal FROM steps WHERE run_id = ?',
    ).get(runId);
    const code = error?.code ?? 'TASK_EXECUTION_ERROR';
    const message = String(error?.message ?? error ?? '未知错误');
    withTransaction(db, () => {
      addStep(db, {
        runId,
        ordinal: Number(max?.ordinal ?? -1) + 1,
        kind: 'task_execution_error',
        input: { code },
        output: { status: 'failed', code, message },
      });
      finishRun(db, {
        runId,
        status: 'failed',
        answer: null,
        verification: { status: 'failed', reasons: [message], errorCode: code },
      });
    });
  } catch {
    // Failure closure must not mask the original error.
  }
}

export async function executeTaskPlan({
  db,
  projectId,
  root,
  plan,
  planHash,
  confirmed = false,
  knowledge = null,
  fileDiscovery = null,
  question = null,
}) {
  if (confirmed !== true) {
    throw new TaskExecutionError('TASK_CONFIRM_REQUIRED', '任务计划尚未确认。', 403);
  }
  if (!plan || !planHash) {
    throw new TaskExecutionError('INVALID_PLAN', '缺少 TaskPlan 或 planHash。', 400);
  }
  for (const step of plan.steps ?? []) {
    for (const tool of step.allowedTools ?? []) {
      if (!READ_ONLY_TOOLS.has(tool)) {
        throw new TaskExecutionError('PLAN_TOOL_NOT_ALLOWED', `步骤 ${step.id} 使用了非只读工具：${tool}`, 403);
      }
    }
  }
  const structural = validateTaskPlan({
    steps: plan.steps,
    requirements: plan.requirements,
    scope: plan.scope,
  });
  if (!structural.valid || plan.validation?.valid === false) {
    throw new TaskExecutionError(
      'INVALID_PLAN',
      `TaskPlan 校验失败：${[...(structural.errors || []), ...(plan.validation?.errors || [])].join('；')}`,
      400,
    );
  }
  const actualHash = canonicalPlanHash(plan);
  if (actualHash !== planHash) {
    throw new TaskExecutionError('PLAN_CHANGED_RECONFIRM', '计划已变化，请重新确认。', 409);
  }

  const taskId = plan.planId;
  if (taskHasAttempts(db, projectId, taskId)) {
    throw new TaskExecutionError(
      'TASK_ALREADY_EXECUTED',
      '该计划已经执行过；请从任务历史查看结果或继续执行。',
      409,
    );
  }
  const fileScope = plan.scope?.kind === 'file' ? plan.scope.file : null;
  let planCheckpoint;
  try {
    planCheckpoint = serializeTaskState({
      taskId,
      planHash: actualHash,
      plan,
      previousRunId: null,
    }, { label: 'TaskPlan 持久化状态' });
  } catch (error) {
    if (error instanceof TaskStateError) {
      throw new TaskExecutionError(error.code, error.message, 413);
    }
    throw error;
  }

  const runId = createRun(db, {
    projectId,
    question: question || plan.goal,
    model: 'task-executor',
    verifySpec: { kind: 'task-plan', taskId, planHash: actualHash },
  });

  const evidence = [];
  const steps = [];
  const results = new Map();
  const nextEvidenceId = { value: 1 };
  try {
    addStep(db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { taskId, planId: plan.planId, planHash: actualHash },
      output: {
        taskId,
        goal: plan.goal,
        deliverable: plan.deliverable,
        steps: plan.steps.map((step) => ({ id: step.id, title: step.title, kind: step.kind })),
        readOnly: true,
      },
      checkpointText: planCheckpoint.text,
    });
    for (const [index, step] of plan.steps.entries()) {
      if (step.kind === 'deliverable') continue;
      const output = await executeStep({
        step,
        index: index + 1,
        runId,
        db,
        projectId,
        root,
        question: question || plan.goal,
        knowledge,
        fileDiscovery,
        evidence,
        nextEvidenceId,
        planHash: actualHash,
        results,
        fileScope,
      });
      results.set(step.id, output);
      steps.push(output);
    }

    const missingSources = [...new Set(steps.flatMap((step) => step.missingSources || []))];
    return persistTaskCompletion({
      db,
      taskId,
      plan,
      planHash: actualHash,
      runId,
      steps,
      evidence,
      missingSources,
      results,
    });
  } catch (error) {
    finishTaskFailure(db, runId, error);
    if (error instanceof TaskStateError) {
      throw new TaskExecutionError(error.code, error.message, 413);
    }
    throw error;
  }
}

/**
 * Persist the report, evidence, citations and terminal Run state for a task
 * execution. Shared by initial execution and continuation.
 */
export function persistTaskCompletion({
  db,
  taskId,
  plan,
  planHash,
  runId,
  steps,
  evidence,
  missingSources = [],
  results = new Map(),
}) {
  const report = buildTaskReport({ plan, evidence, missingSources });
  let reportState;
  let reportCheckpoint;
  try {
    reportState = buildTaskReportState({
      taskId,
      planHash,
      runId,
      report,
      evidence,
    });
    reportCheckpoint = serializeTaskState(reportState, { label: '任务报告持久化状态' });
  } catch (error) {
    if (error instanceof TaskStateError) {
      finishTaskFailure(db, runId, error);
      throw new TaskExecutionError(error.code, error.message, 413);
    }
    throw error;
  }

  const persistedReport = reportState.report;
  const allSteps = [...steps];
  const deliverablePlan = plan.steps.find((step) => step.kind === 'deliverable');
  const deliverableStatus = persistedReport.completeness.status === 'complete' ? 'completed' : 'partial';
  const evidenceById = new Map(evidence.map((item) => [item.evidenceId, item]));
  const deliverableOutput = deliverablePlan ? {
    status: deliverableStatus,
    stepId: deliverablePlan.id,
    title: deliverablePlan.title,
    sourceRunId: runId,
    planHash,
    dependsOn: deliverablePlan.dependsOn ?? [],
    dependencyResultRefs: dependencyRefsOf(deliverablePlan, results),
    reportRunId: runId,
    reportStatus: persistedReport.status,
    completeness: persistedReport.completeness,
    evidenceIds: persistedReport.citations.map((citation) => citation.evidenceId),
    missingSources: persistedReport.missingEvidence.map((item) => item.topic),
    completionCheck: {
      passed: persistedReport.completeness.status === 'complete',
      reason: persistedReport.completeness.reason,
    },
  } : null;

  if (deliverablePlan) allSteps.push(deliverableOutput);
  const evidenceSteps = allSteps.filter((step) => step.stepId !== deliverablePlan?.id);
  const allBlocked = evidenceSteps.every((step) => step.status === 'blocked');
  const status = allBlocked
    ? 'failed'
    : (persistedReport.status === 'completed' && allSteps.every((step) => step.status === 'completed')
      ? 'completed'
      : 'partial');
  const readFiles = [...new Set(allSteps.flatMap((step) => (step.readFiles || []).map((file) => file.file)))];
  const summary = {
    status,
    taskId,
    planId: plan.planId,
    planHash,
    report: persistedReport,
    deliverable: {
      status: persistedReport.completeness.status === 'complete' ? 'completed' : 'partial',
      completeness: persistedReport.completeness,
    },
    steps: allSteps,
    evidence,
    missingSources,
    readFiles,
  };
  const traceSummary = {
    status,
    taskId,
    planId: plan.planId,
    planHash,
    runId,
    steps: allSteps.map((step) => ({
      stepId: step.stepId,
      title: step.title,
      status: step.status,
      evidenceIds: step.evidenceIds ?? [],
      missingSources: step.missingSources ?? [],
    })),
    report: {
      status: persistedReport.status,
      completeness: persistedReport.completeness.status,
      citations: persistedReport.citations.length,
      evidenceIds: persistedReport.evidenceIds,
    },
    counts: {
      evidence: evidence.length,
      citations: persistedReport.citations.length,
      steps: allSteps.length,
    },
    missingSources,
    readFiles,
  };
  const verification = {
    status: status === 'completed' ? 'verified' : 'partial',
    reasons: [status === 'completed'
      ? '只读任务步骤与结构化报告完成。'
      : '部分步骤未完成或报告不完整。'],
    dimensions: {
      taskPlanCoverage: {
        status: status === 'completed' ? 'complete' : 'partial',
        reason: '按 TaskPlan 步骤执行。',
      },
      deliverableCompleteness: persistedReport.completeness,
      sourceCompleteness: {
        status: persistedReport.missingEvidence.length ? 'partial' : 'complete',
        files: [...new Set(persistedReport.missingEvidence.flatMap((item) => item.sources || []))],
        warnings: persistedReport.missingEvidence.map((item) => item.topic),
        reason: persistedReport.missingEvidence.length ? '报告包含缺失证据。' : '未发现缺失来源。',
      },
    },
  };

  withTransaction(db, () => {
    if (deliverablePlan) {
      const ordinal = plan.steps.length * 2;
      addStep(db, {
        runId,
        ordinal,
        kind: 'task_step_started',
        input: { stepId: deliverablePlan.id, title: deliverablePlan.title, kind: 'deliverable' },
        output: { status: 'running' },
      });
      addStep(db, {
        runId,
        ordinal: ordinal + 1,
        kind: 'task_deliverable',
        input: { stepId: deliverablePlan.id, taskId, planHash },
        output: deliverableOutput,
        checkpointText: reportCheckpoint.text,
      });
    }
    for (const citation of persistedReport.citations) {
      const source = evidenceById.get(citation.evidenceId);
      addCitation(db, {
        runId,
        citation: {
          chunkId: source?.chunkId ?? null,
          file: citation.file,
          locator: citation.locator,
          quote: citation.quote,
          supported: true,
          reason: null,
        },
      });
    }
    addStep(db, {
      runId,
      ordinal: plan.steps.length * 2 + 2,
      kind: 'task_execution_summary',
      input: { taskId, planId: plan.planId, planHash },
      output: traceSummary,
    });
    finishRun(db, { runId, status, answer: null, verification });
  });
  return { runId, ...summary };
}
