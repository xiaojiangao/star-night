import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { canonicalPlanHash, createTaskPlan } from '../src/core/task-planner.js';
import { executeTaskPlan } from '../src/core/task-executor.js';
import { addStep, createRun, finishRun, getTrace } from '../src/core/trace.js';
import {
  TASK_STATE_MAX_BYTES,
  assertEvidenceIdsUnique,
  assertStepReuseAllowed,
  buildEvidenceCatalog,
  persistPolishedReport,
  readTaskStateFromTrace,
  serializeTaskState,
} from '../src/core/task-state.js';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

function writeProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs', '接口说明.md'), [
    '# 接口说明',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
    '支付回调验签未完成。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src', 'auth.ts'), [
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-state-'));
  writeProject(root);
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
  const knowledge = createKnowledgeService({
    db: project.db, projectId: project.projectId, root, gateway,
  });
  const fileDiscovery = createFileDiscoveryService({
    db: project.db, projectId: project.projectId, root,
  });
  return { root, project, knowledge, fileDiscovery };
}

async function execute(root, project, knowledge, fileDiscovery) {
  const plan = createTaskPlan({ question: TASK });
  const planHash = canonicalPlanHash(plan);
  const result = await executeTaskPlan({
    db: project.db,
    projectId: project.projectId,
    root,
    plan,
    planHash,
    confirmed: true,
    knowledge,
    fileDiscovery,
    question: TASK,
  });
  return { plan, planHash, result };
}

test('D5-3-1：完整 TaskPlan、报告、证据和引用可持久化关联', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  const before = Object.fromEntries([
    'docs/接口说明.md', 'src/auth.ts',
  ].map((file) => [file, createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex')]));
  try {
    const { plan, planHash, result } = await execute(root, project, knowledge, fileDiscovery);
    const trace = getTrace(project.db, result.runId);
    const planStep = trace.steps.find((step) => step.kind === 'task_plan_confirmed');
    assert.ok(planStep);
    assert.deepEqual(planStep.checkpoint.plan, plan);
    assert.equal(planStep.checkpoint.planHash, planHash);
    assert.equal(planStep.checkpoint.taskId, plan.planId);
    assert.equal(trace.run.verifySpec.taskId, plan.planId);

    const deliverable = trace.steps.find((step) => step.kind === 'task_deliverable');
    assert.ok(deliverable);
    const state = deliverable.checkpoint;
    assert.equal(state.taskId, plan.planId);
    assert.equal(state.planHash, planHash);
    assert.equal(state.reportRunId, result.runId);
    assert.equal(state.report.reportRunId, result.runId);
    assert.equal(state.report.planHash, planHash);
    assert.ok(state.report.generatedAt > 0);
    assert.ok(state.report.evidenceIds.length > 0);
    assert.equal(new Set(state.report.evidenceIds).size, state.report.evidenceIds.length);
    assert.equal(new Set(state.evidence.map((item) => item.evidenceId)).size, state.evidence.length);
    assert.ok(state.evidence.every((item) => item.originRunId === result.runId));

    const citations = project.db.prepare(
      'SELECT * FROM citations WHERE run_id = ?',
    ).all(result.runId);
    assert.equal(citations.length, state.report.citations.length);
    for (const citation of state.report.citations) {
      const evidence = state.evidence.find((item) => item.evidenceId === citation.evidenceId);
      assert.ok(evidence, `missing evidence ${citation.evidenceId}`);
      const row = citations.find((item) => item.locator === citation.locator
        && item.file_path === citation.file);
      assert.ok(row, `missing citation row ${citation.evidenceId}`);
      assert.equal(row.chunk_id, evidence.chunkId);
      assert.equal(row.supported, 1);
    }

    const summaryStep = trace.steps.find((step) => step.kind === 'task_execution_summary');
    assert.ok(summaryStep?.output);
    assert.equal(summaryStep.output.taskId, plan.planId);
    assert.equal(summaryStep.output.report.evidenceIds.length, state.report.evidenceIds.length);
    assert.ok(JSON.stringify(summaryStep.output).length < 20000);
    assert.equal(deliverable.output.report, undefined);
    assert.equal(deliverable.output.reportRunId, result.runId);
    const restored = readTaskStateFromTrace(trace);
    assert.equal(restored.canContinue, true);
    assert.equal(restored.legacyIncomplete, false);
    assert.deepEqual(restored.plan, plan);
    assert.equal(restored.reportRunId, result.runId);

    for (const file of Object.keys(before)) {
      const after = createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex');
      assert.equal(after, before[file]);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-1：20k+ checkpoint 不截断，超过 1 MiB 明确失败', async () => {
  const { root, project } = setup();
  try {
    const huge = 'x'.repeat(25000);
    const serialized = serializeTaskState({ huge });
    assert.ok(serialized.text.length > 20000);
    assert.equal(JSON.parse(serialized.text).huge.length, 25000);

    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: 'large state',
      model: 'task-executor',
      verifySpec: { kind: 'task-plan' },
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { taskId: 'large-task' },
      output: { status: 'large' },
      checkpointText: serialized.text,
    });
    const trace = getTrace(project.db, runId);
    assert.equal(trace.steps[0].checkpoint.huge.length, 25000);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  assert.throws(
    () => serializeTaskState({ tooBig: 'x'.repeat(TASK_STATE_MAX_BYTES) }),
    (error) => error.code === 'TASK_STATE_TOO_LARGE',
  );
});

test('D5-3-1：超限 TaskPlan 在执行前失败，不留下 Run', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    const huge = {
      ...plan,
      requirements: [...plan.requirements, 'x'.repeat(TASK_STATE_MAX_BYTES + 10)],
    };
    const before = project.db.prepare('SELECT COUNT(*) AS count FROM runs').get().count;
    await assert.rejects(
      () => executeTaskPlan({
        db: project.db,
        projectId: project.projectId,
        root,
        plan: huge,
        planHash: canonicalPlanHash(huge),
        confirmed: true,
        knowledge,
        fileDiscovery,
      }),
      (error) => error.code === 'TASK_STATE_TOO_LARGE' && error.status === 413,
    );
    const after = project.db.prepare('SELECT COUNT(*) AS count FROM runs').get().count;
    assert.equal(after, before);
    assert.equal(project.db.prepare('SELECT COUNT(*) AS count FROM steps').get().count, 0);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-1：报告状态超限时失败，不留下交付物/摘要/引用', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    let sequence = 0;
    knowledge.searchAsync = async () => Array.from({ length: 8 }, () => {
      sequence += 1;
      return {
        chunkId: `huge-chunk-${sequence}`,
        file: 'docs/接口说明.md',
        locator: `huge:${sequence}`,
        anchor: `huge:${sequence}`,
        quote: 'x'.repeat(20000),
        content: 'x'.repeat(20000),
      };
    });
    const plan = createTaskPlan({ question: TASK });
    await assert.rejects(
      () => executeTaskPlan({
        db: project.db,
        projectId: project.projectId,
        root,
        plan,
        planHash: canonicalPlanHash(plan),
        confirmed: true,
        knowledge,
        fileDiscovery,
      }),
      (error) => error.code === 'TASK_STATE_TOO_LARGE' && error.status === 413,
    );
    const run = project.db.prepare(
      "SELECT * FROM runs WHERE model = 'task-executor' ORDER BY started_at DESC LIMIT 1",
    ).get();
    assert.ok(run);
    assert.equal(run.status, 'failed');
    const trace = getTrace(project.db, run.id);
    assert.equal(trace.steps.some((step) => step.kind === 'task_execution_error'), true);
    assert.equal(trace.run.verification.errorCode, 'TASK_STATE_TOO_LARGE');
    assert.equal(trace.steps.some((step) => step.kind === 'task_deliverable'), false);
    assert.equal(trace.steps.some((step) => step.kind === 'task_execution_summary'), false);
    assert.equal(
      project.db.prepare('SELECT COUNT(*) AS count FROM citations WHERE run_id = ?').get(run.id).count,
      0,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-1：旧任务可读但不可继续', async () => {
  const { root, project } = setup();
  try {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: 'legacy task',
      model: 'task-executor',
      verifySpec: { kind: 'task-plan', planHash: 'legacy-hash' },
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { planId: 'legacy-task', planHash: 'legacy-hash' },
      output: { goal: 'legacy', steps: [{ id: 'step-1', title: 'legacy' }] },
    });
    addStep(project.db, {
      runId,
      ordinal: 1,
      kind: 'task_deliverable',
      input: { stepId: 'step-1' },
      output: { report: { taskId: 'legacy-task', summary: { text: 'legacy report' } } },
    });
    finishRun(project.db, {
      runId,
      status: 'partial',
      verification: { status: 'partial', reasons: ['legacy'] },
    });
    const state = readTaskStateFromTrace(getTrace(project.db, runId));
    assert.equal(state.taskId, 'legacy-task');
    assert.equal(state.plan, null);
    assert.equal(state.report.summary.text, 'legacy report');
    assert.equal(state.canContinue, false);
    assert.equal(state.legacyIncomplete, true);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-1：Step 复用校验来源、计划版本和依赖', () => {
  const base = {
    taskId: 'task-1',
    planHash: 'hash-1',
    sourceTaskId: 'task-1',
    sourcePlanHash: 'hash-1',
    sourceRunId: 'run-1',
  };
  assert.equal(assertStepReuseAllowed(base), true);
  assert.throws(
    () => assertStepReuseAllowed({ ...base, sourceTaskId: 'task-2' }),
    (error) => error.code === 'TASK_REUSE_TASK_MISMATCH',
  );
  assert.throws(
    () => assertStepReuseAllowed({ ...base, sourcePlanHash: 'hash-2' }),
    (error) => error.code === 'TASK_REUSE_PLAN_MISMATCH',
  );
  assert.throws(
    () => assertStepReuseAllowed({ ...base, dependencyStatuses: ['partial'] }),
    (error) => error.code === 'TASK_REUSE_DEPENDENCY_BLOCKED',
  );
  assert.throws(
    () => assertStepReuseAllowed({ ...base, sourceRunId: '' }),
    (error) => error.code === 'TASK_REUSE_SOURCE_MISSING',
  );
});

test('D5-3-1：Evidence ID 在任务内必须唯一', () => {
  assert.throws(
    () => assertEvidenceIdsUnique(buildEvidenceCatalog({
      runId: 'run-1',
      evidence: [
        { evidenceId: 'E1', file: 'a', locator: '1', quote: 'a' },
        { evidenceId: 'E1', file: 'b', locator: '2', quote: 'b' },
      ],
    }), 'task-1'),
    (error) => error.code === 'TASK_EVIDENCE_ID_NOT_UNIQUE',
  );
});

test('D5-3-1：润色报告追加保存，确定性报告不被覆盖', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await execute(root, project, knowledge, fileDiscovery);
    const traceBefore = getTrace(project.db, result.runId);
    const deliverableBefore = traceBefore.steps.find((step) => step.kind === 'task_deliverable');
    const polished = {
      ...deliverableBefore.checkpoint.report,
      summary: { ...deliverableBefore.checkpoint.report.summary, text: '润色后的摘要。' },
    };
    const saved = persistPolishedReport({
      db: project.db,
      runId: result.runId,
      report: polished,
      model: 'mock-polish',
      profileId: 'fake',
      generatedAt: 1234,
    });
    assert.ok(saved.stepId);
    const traceAfter = getTrace(project.db, result.runId);
    const polishedStep = traceAfter.steps.find((step) => step.kind === 'task_report_polished');
    assert.ok(polishedStep);
    assert.equal(polishedStep.checkpoint.report.summary.text, '润色后的摘要。');
    assert.equal(polishedStep.checkpoint.taskId, plan.planId);
    assert.equal(polishedStep.checkpoint.baseReportRunId, result.runId);
    assert.equal(polishedStep.checkpoint.generatedAt, 1234);
    assert.deepEqual(
      traceAfter.steps.find((step) => step.kind === 'task_deliverable').checkpoint,
      deliverableBefore.checkpoint,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
