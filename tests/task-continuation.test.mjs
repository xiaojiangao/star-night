import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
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
import { buildContinuationPreview, continueTaskPlan } from '../src/core/task-continuation.js';
import { addStep, createRun, finishRun, getTrace } from '../src/core/trace.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';
import { makePptx } from './helpers/pptx-fixture.mjs';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

function writeFullProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs/需求说明.docx'), makeDocx([
    paragraph('交付范围', { style: 'Heading1' }),
    paragraph('本期交付范围包括登录鉴权、支付回调与报表导出。'),
    paragraph('本期不包含移动端。'),
    table([['模块', '是否本期'], ['登录鉴权', '是'], ['移动端', '否']]),
  ].join('')));
  writeFileSync(path.join(root, 'docs/预算表.xlsx'), makeXlsx({
    sharedStrings: ['项目', '金额', 'Q4 预算', '登录鉴权研发', '支付回调研发'],
    sheets: [{
      name: '预算总览',
      rows: `
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(B3:B4)</f><v>156000</v></c></row>
        <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>96000</v></c></row>
        <row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>60000</v></c></row>`,
    }],
  }));
  writeFileSync(path.join(root, 'docs/项目周报.pptx'), makePptx({
    slides: [
      { title: '项目周报', body: '本周完成登录鉴权联调，支付回调验签未完成。' },
      { title: '风险', body: '支付回调验签未完成，需在本期收口。', notes: '风险：支付回调验签未完成。' },
      { title: '预算', body: 'Q4 预算 156000。', notes: '汇报口径：预算暂按 160000 控制。' },
    ],
  }));
  writeFileSync(path.join(root, 'docs/接口说明.md'), [
    '# 接口说明',
    '`POST /login` 返回 accessToken；`POST /refresh` 刷新 token。',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src/auth.ts'), [
    'export async function login(user: string, password: string) {',
    '  return { accessToken: `token:${user}` };',
    '}',
    'export async function refreshToken(token: string) {',
    '  return { accessToken: token };',
    '}',
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
}

function writeSimpleProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs/接口说明.md'), [
    '# 接口说明',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
    '支付回调验签未完成。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src/auth.ts'), [
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
}

function setup({ simple = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-continuation-'));
  if (simple) writeSimpleProject(root);
  else writeFullProject(root);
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

async function initialExecution({ project, root, knowledge, fileDiscovery }) {
  const plan = createTaskPlan({ question: TASK });
  const result = await executeTaskPlan({
    db: project.db,
    projectId: project.projectId,
    root,
    plan,
    planHash: canonicalPlanHash(plan),
    confirmed: true,
    knowledge,
    fileDiscovery,
    question: TASK,
  });
  return { plan, result };
}

test('D5-3-2：预览并创建 continuation Run，已完成步骤复用', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    const originalTraceBefore = JSON.stringify(getTrace(project.db, result.runId));
    const preview = buildContinuationPreview({
      db: project.db,
      projectId: project.projectId,
      taskId: plan.planId,
      previousRunId: result.runId,
    });
    assert.equal(preview.taskId, plan.planId);
    assert.equal(preview.previousRunId, result.runId);
    assert.match(preview.continuationHash, /^[a-f0-9]{64}$/);
    assert.ok(preview.stepsToReuse.includes('step-1'));
    assert.ok(preview.stepsToRun.includes('step-6'));
    const reused = preview.steps.find((step) => step.stepId === 'step-1');
    assert.equal(reused.action, 'reuse');
    assert.equal(reused.status, 'completed');

    const continuation = await continueTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      taskId: plan.planId,
      previousRunId: result.runId,
      continuationHash: preview.continuationHash,
      confirmed: true,
      includeBlocked: false,
      knowledge,
      fileDiscovery,
    });
    assert.notEqual(continuation.runId, result.runId);
    assert.equal(continuation.continuationOf, result.runId);
    assert.equal(continuation.status, 'partial');
    assert.equal(JSON.stringify(getTrace(project.db, result.runId)), originalTraceBefore);

    const trace = getTrace(project.db, continuation.runId);
    const planStep = trace.steps.find((step) => step.kind === 'task_plan_confirmed');
    assert.equal(planStep.checkpoint.previousRunId, result.runId);
    assert.deepEqual(planStep.checkpoint.plan, plan);
    const reusedStep = trace.steps.find((step) => step.kind === 'task_step_reused');
    assert.equal(reusedStep.output.stepId, 'step-1');
    assert.equal(reusedStep.output.sourceRunId, result.runId);
    assert.equal(
      trace.steps.some((step) => step.kind === 'task_step_started'
        && step.input?.stepId === 'step-1'),
      false,
    );
    const deliverable = trace.steps.find((step) => step.kind === 'task_deliverable');
    assert.equal(deliverable.checkpoint.taskId, plan.planId);
    assert.equal(deliverable.checkpoint.reportRunId, continuation.runId);
    assert.equal(deliverable.checkpoint.report.taskId, plan.planId);
    assert.equal(deliverable.checkpoint.report.planHash, canonicalPlanHash(plan));
    assert.ok(deliverable.checkpoint.report.evidenceIds.length > 0);
    assert.equal(
      new Set(deliverable.checkpoint.evidence.map((item) => item.evidenceId)).size,
      deliverable.checkpoint.evidence.length,
    );
    assert.ok(deliverable.checkpoint.evidence.some((item) => item.originRunId === result.runId));
    assert.equal(trace.steps.some((step) => step.kind === 'task_execution_summary'), true);
    assert.equal(trace.steps.find((step) => step.kind === 'task_execution_summary').output.taskId, plan.planId);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-2：blocked 默认跳过，includeBlocked 会改变预览 hash', async () => {
  const { root, project, knowledge, fileDiscovery } = setup({ simple: true });
  try {
    const plan = createTaskPlan({ question: TASK });
    const result = await executeTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      plan,
      planHash: canonicalPlanHash(plan),
      confirmed: true,
      knowledge,
      fileDiscovery,
      question: TASK,
    });
    const blocked = result.steps.filter((step) => step.status === 'blocked' && step.stepId);
    assert.ok(blocked.length > 0, 'fixture should contain blocked steps');
    const base = buildContinuationPreview({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
      previousRunId: result.runId,
    });
    const included = buildContinuationPreview({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
      previousRunId: result.runId, includeBlocked: true,
    });
    assert.ok(base.stepsToSkip.length >= blocked.length);
    assert.equal(included.stepsToSkip.length, 0);
    assert.notEqual(base.continuationHash, included.continuationHash);

    const continuation = await continueTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      taskId: plan.planId,
      previousRunId: result.runId,
      continuationHash: base.continuationHash,
      confirmed: true,
      includeBlocked: false,
      knowledge,
      fileDiscovery,
    });
    const trace = getTrace(project.db, continuation.runId);
    const skippedIds = trace.steps
      .filter((step) => step.kind === 'task_step_skipped')
      .map((step) => step.output.stepId);
    assert.ok(base.stepsToSkip.every((stepId) => skippedIds.includes(stepId)));
    for (const stepId of base.stepsToSkip) {
      assert.equal(
        trace.steps.some((step) => step.kind === 'task_step_started' && step.input?.stepId === stepId),
        false,
      );
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-2：旧任务缺少完整计划时拒绝 continuation', async () => {
  const { root, project } = setup({ simple: true });
  try {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: 'legacy',
      model: 'task-executor',
      verifySpec: { kind: 'task-plan', planHash: 'legacy' },
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { planId: 'legacy-task', planHash: 'legacy' },
      output: { goal: 'legacy', steps: [] },
    });
    addStep(project.db, {
      runId,
      ordinal: 1,
      kind: 'task_deliverable',
      input: { stepId: 'step-1' },
      output: { report: { taskId: 'legacy-task', citations: [] } },
    });
    finishRun(project.db, {
      runId,
      status: 'partial',
      verification: { status: 'partial', reasons: ['legacy'] },
    });
    assert.throws(
      () => buildContinuationPreview({
        db: project.db,
        projectId: project.projectId,
        taskId: 'legacy-task',
        previousRunId: runId,
      }),
      (error) => error.code === 'TASK_LEGACY_INCOMPLETE' && error.status === 409,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-2：旧 previousRunId 或 hash 不匹配时拒绝，不创建 Run', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    const preview = buildContinuationPreview({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
      previousRunId: result.runId,
    });
    const before = project.db.prepare('SELECT COUNT(*) AS count FROM runs').get().count;
    await assert.rejects(
      () => continueTaskPlan({
        db: project.db, projectId: project.projectId, root, taskId: plan.planId,
        previousRunId: result.runId, continuationHash: 'bad-hash', confirmed: true,
        knowledge, fileDiscovery,
      }),
      (error) => error.code === 'TASK_CONTINUATION_STALE' && error.status === 409,
    );
    await assert.rejects(
      () => continueTaskPlan({
        db: project.db, projectId: project.projectId, root, taskId: plan.planId,
        previousRunId: 'old-run', continuationHash: preview.continuationHash, confirmed: true,
        knowledge, fileDiscovery,
      }),
      (error) => error.code === 'TASK_CONTINUATION_STALE' && error.status === 409,
    );
    assert.equal(project.db.prepare('SELECT COUNT(*) AS count FROM runs').get().count, before);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
