import { canonicalPlanHash, validateTaskPlan } from './task-planner.js';
import { evidenceSourceKind } from './cross-file-planner.js';
import { addStep, createRun, finishRun } from './trace.js';
import { buildTaskReport } from './task-report.js';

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

async function executeStep({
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
}) {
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
    const found = discoveryFiles(fileDiscovery, step.requiredSources);
    const output = {
      status: found.files.length === 0 ? 'blocked' : found.missingSources.length ? 'partial' : 'completed',
      stepId: step.id,
      title: step.title,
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
    });
    return output;
  }

  const existingKeys = new Set(evidence.map(evidenceKey));
  const added = [];
  const queries = stepQueries(step);
  const collect = async (query) => {
    const hits = await searchEvidence({
      knowledge, db, projectId, query, limit: 8, filePath: null, collections: null,
    });
    for (const hit of hits) {
      const key = evidenceKey(hit);
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      const item = { ...hit, evidenceId: `E${nextEvidenceId.value}` };
      nextEvidenceId.value += 1;
      evidence.push(item);
      added.push(item);
    }
  };
  for (const query of queries) await collect(query);

  let sources = new Set(added.map(evidenceSourceKind));
  let missingSources = step.requiredSources.filter((source) => (
    !sources.has(source) && !(source === 'pptx' && sources.has('pptx-notes'))
  ));
  if (missingSources.length) {
    await collect(`${step.title} ${missingSources.join(' ')}`);
    sources = new Set(added.map(evidenceSourceKind));
    missingSources = step.requiredSources.filter((source) => (
      !sources.has(source) && !(source === 'pptx' && sources.has('pptx-notes'))
    ));
  }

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

  const status = added.length === 0 ? 'blocked' : missingSources.length ? 'partial' : 'completed';
  const output = {
    status,
    stepId: step.id,
    title: step.title,
    queries,
    evidenceIds: added.map((item) => item.evidenceId),
    locators: added.map((item) => item.locator ?? item.anchor ?? null),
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
  });
  return output;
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

  const runId = createRun(db, {
    projectId,
    question: question || plan.goal,
    model: 'task-executor',
    verifySpec: { kind: 'task-plan', planHash },
  });
  addStep(db, {
    runId,
    ordinal: 0,
    kind: 'task_plan_confirmed',
    input: { planId: plan.planId, planHash },
    output: {
      goal: plan.goal,
      deliverable: plan.deliverable,
      steps: plan.steps.map((step) => ({ id: step.id, title: step.title, kind: step.kind })),
      readOnly: true,
    },
  });

  const evidence = [];
  const steps = [];
  const nextEvidenceId = { value: 1 };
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
    });
    steps.push(output);
  }

  const missingSources = [...new Set(steps.flatMap((step) => step.missingSources || []))];
  const report = buildTaskReport({ plan, evidence, missingSources });
  const deliverablePlan = plan.steps.find((step) => step.kind === 'deliverable');
  if (deliverablePlan) {
    const deliverableStatus = report.completeness.status === 'complete' ? 'completed' : 'partial';
    const ordinal = plan.steps.length * 2;
    addStep(db, {
      runId,
      ordinal,
      kind: 'task_step_started',
      input: { stepId: deliverablePlan.id, title: deliverablePlan.title, kind: 'deliverable' },
      output: { status: 'running' },
    });
    const deliverableOutput = {
      status: deliverableStatus,
      stepId: deliverablePlan.id,
      title: deliverablePlan.title,
      report,
      evidenceIds: report.citations.map((citation) => citation.evidenceId),
      missingSources: report.missingEvidence.map((item) => item.topic),
      completionCheck: {
        passed: report.completeness.status === 'complete',
        reason: report.completeness.reason,
      },
    };
    addStep(db, {
      runId,
      ordinal: ordinal + 1,
      kind: 'task_deliverable',
      input: { stepId: deliverablePlan.id },
      output: deliverableOutput,
    });
    steps.push(deliverableOutput);
  }

  const evidenceSteps = steps.filter((step) => step.stepId !== deliverablePlan?.id);
  const allBlocked = evidenceSteps.every((step) => step.status === 'blocked');
  const status = allBlocked
    ? 'failed'
    : (report.status === 'completed' && steps.every((step) => step.status === 'completed')
      ? 'completed'
      : 'partial');
  const summary = {
    status,
    planId: plan.planId,
    planHash,
    report,
    deliverable: {
      status: report.completeness.status === 'complete' ? 'completed' : 'partial',
      completeness: report.completeness,
    },
    steps,
    evidence,
    missingSources,
    readFiles: [...new Set(steps.flatMap((step) => (step.readFiles || []).map((file) => file.file)))],
  };
  addStep(db, {
    runId,
    ordinal: plan.steps.length * 2 + 2,
    kind: 'task_execution_summary',
    input: { planId: plan.planId },
    output: summary,
  });
  finishRun(db, {
    runId,
    status,
    answer: null,
    verification: {
      status: status === 'completed' ? 'verified' : 'partial',
      reasons: [status === 'completed'
        ? '只读任务步骤与结构化报告完成。'
        : '部分步骤未完成或报告不完整。'],
      dimensions: {
        taskPlanCoverage: {
          status: status === 'completed' ? 'complete' : 'partial',
          reason: '按 TaskPlan 步骤执行。',
        },
        deliverableCompleteness: report.completeness,
        sourceCompleteness: {
          status: report.missingEvidence.length ? 'partial' : 'complete',
          files: [...new Set(report.missingEvidence.flatMap((item) => item.sources || []))],
          warnings: report.missingEvidence.map((item) => item.topic),
          reason: report.missingEvidence.length ? '报告包含缺失证据。' : '未发现缺失来源。',
        },
      },
    },
  });
  return { runId, ...summary };
}
