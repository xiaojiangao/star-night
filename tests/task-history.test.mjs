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
import {
  buildContinuationPreview,
  continueTaskPlan,
} from '../src/core/task-continuation.js';
import { getTaskDetail, listTasks } from '../src/core/task-history.js';
import { createServer } from '../src/server.js';
import { addStep, createRun, finishRun, getTrace } from '../src/core/trace.js';
import { serializeTaskState } from '../src/core/task-state.js';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

function writeProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs/接口说明.md'), [
    '# 接口说明',
    '支付回调验签未完成，需要在本期收口。',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src/auth.ts'), [
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-history-'));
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

test('D5-3-3：任务列表聚合尝试链并标出最新报告', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    const tasks = listTasks({ db: project.db, projectId: project.projectId });
    assert.equal(tasks.length, 1);
    const [task] = tasks;
    assert.equal(task.taskId, plan.planId);
    assert.equal(task.latestRunId, result.runId);
    assert.equal(task.latestStatus, result.status);
    assert.equal(task.latestReportRunId, result.runId);
    assert.equal(task.attemptCount, 1);
    assert.equal(task.planValid, true);
    assert.equal(task.canContinue, true);
    assert.ok(task.goal);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-3：任务详情返回计划、步骤、Evidence、报告、引用和续跑预览', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    const detail = getTaskDetail({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
    });
    assert.equal(detail.taskId, plan.planId);
    assert.ok(detail.plan);
    assert.deepEqual(detail.plan.steps, plan.steps);
    assert.equal(detail.latestAttempt.runId, result.runId);
    assert.equal(detail.latestReportRunId, result.runId);
    assert.equal(detail.reportIsLatest, true);
    assert.ok(detail.report);
    assert.ok(Array.isArray(detail.citations));
    assert.equal(detail.citations.length, detail.report.citations.length);
    assert.ok(detail.evidence.length > 0);
    assert.ok(detail.steps.length > 0);
    assert.ok(detail.traceSteps.some((step) => step.kind === 'task_plan_confirmed'));
    assert.ok(detail.traceSteps.some((step) => step.kind === 'task_deliverable'));
    assert.equal(detail.canContinue, true);
    assert.ok(detail.continuation);
    assert.equal(detail.continuation.previousRunId, result.runId);
    assert.match(detail.continuation.continuationHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(detail.attempts.map((attempt) => attempt.runId), [result.runId]);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-3：失败 attempt 成为最新，旧报告明确标记为不属于最新尝试', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    const preview = buildContinuationPreview({
      db: project.db,
      projectId: project.projectId,
      taskId: plan.planId,
      previousRunId: result.runId,
      includeBlocked: true,
    });
    await assert.rejects(() => continueTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      taskId: plan.planId,
      previousRunId: result.runId,
      continuationHash: preview.continuationHash,
      confirmed: true,
      includeBlocked: true,
      knowledge: { searchAsync: async () => { throw new Error('history boom'); } },
      fileDiscovery,
    }), /history boom/);

    const tasks = listTasks({ db: project.db, projectId: project.projectId });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].latestStatus, 'failed');
    assert.equal(tasks[0].attemptCount, 2);
    assert.equal(tasks[0].latestReportRunId, result.runId);
    assert.equal(tasks[0].error.message, 'history boom');

    const detail = getTaskDetail({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
    });
    assert.equal(detail.latestAttempt.status, 'failed');
    assert.equal(detail.reportIsLatest, false);
    assert.equal(detail.latestReportRunId, result.runId);
    assert.equal(detail.latestError.message, 'history boom');
    assert.equal(detail.canContinue, true);
    assert.equal(detail.continuation.previousRunId, detail.latestAttempt.runId);
    assert.ok(detail.attempts.some((attempt) => attempt.error?.message === 'history boom'));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-3：关闭并重新打开项目后任务详情仍可恢复', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  let taskId = '';
  let latestRunId = '';
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    taskId = plan.planId;
    latestRunId = result.runId;
  } finally {
    closeProject(project);
  }
  const reopened = openProject(root);
  try {
    const tasks = listTasks({ db: reopened.db, projectId: reopened.projectId });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].taskId, taskId);
    const detail = getTaskDetail({
      db: reopened.db, projectId: reopened.projectId, taskId,
    });
    assert.equal(detail.latestAttempt.runId, latestRunId);
    assert.ok(detail.report);
    assert.equal(detail.canContinue, true);
  } finally {
    closeProject(reopened);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-3：旧任务只读可查，但标记为不可继续', async () => {
  const { root, project } = setup();
  try {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: 'legacy task',
      model: 'task-executor',
      verifySpec: { kind: 'task-plan' },
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { planId: 'legacy-task' },
      output: { goal: 'legacy goal', steps: [] },
    });
    addStep(project.db, {
      runId,
      ordinal: 1,
      kind: 'task_deliverable',
      input: { stepId: 'step-1' },
      output: { report: { taskId: 'legacy-task', status: 'partial', citations: [], summary: { text: 'legacy report', evidenceIds: [] } } },
    });
    finishRun(project.db, {
      runId,
      status: 'partial',
      verification: { status: 'partial', reasons: ['legacy'] },
    });
    const tasks = listTasks({ db: project.db, projectId: project.projectId });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].taskId, 'legacy-task');
    assert.equal(tasks[0].planValid, false);
    assert.equal(tasks[0].canContinue, false);
    const detail = getTaskDetail({
      db: project.db, projectId: project.projectId, taskId: 'legacy-task',
    });
    assert.equal(detail.plan, null);
    assert.equal(detail.canContinue, false);
    assert.match(detail.reason, /旧任务|TaskPlan/);
    assert.equal(detail.report.summary.text, 'legacy report');
    assert.equal(detail.traceSteps.length, 2);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-3 API：GET /api/tasks 与 /api/task 返回任务历史', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  const oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  let server = null;
  try {
    const { plan, result } = await initialExecution({ project, root, knowledge, fileDiscovery });
    closeProject(project);
    server = createServer({ watch: false });
    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    const base = `http://127.0.0.1:${port}`;
    const listResponse = await fetch(`${base}/api/tasks?root=${encodeURIComponent(root)}`);
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json();
    assert.equal(list.tasks.length, 1);
    assert.equal(list.tasks[0].taskId, plan.planId);

    const detailResponse = await fetch(
      `${base}/api/task?root=${encodeURIComponent(root)}&taskId=${encodeURIComponent(plan.planId)}`,
    );
    assert.equal(detailResponse.status, 200);
    const detail = await detailResponse.json();
    assert.equal(detail.taskId, plan.planId);
    assert.equal(detail.latestAttempt.runId, result.runId);
    assert.ok(detail.continuation.continuationHash);

    const missing = await fetch(
      `${base}/api/task?root=${encodeURIComponent(root)}&taskId=missing-task`,
    );
    assert.equal(missing.status, 404);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = oldHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('工作台 Slice 1：缺少 dependsOn 的旧计划在列表中标记为不可继续', async () => {
  const { root, project } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    const legacyPlan = {
      ...plan,
      steps: plan.steps.map(({ dependsOn, ...rest }) => rest),
    };
    const planHash = canonicalPlanHash(legacyPlan);
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: TASK,
      model: 'task-executor',
      verifySpec: { kind: 'task-plan', taskId: plan.planId, planHash },
    });
    const planCheckpoint = serializeTaskState({
      taskId: plan.planId,
      planHash,
      plan: legacyPlan,
      previousRunId: null,
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'task_plan_confirmed',
      input: { taskId: plan.planId, planId: plan.planId, planHash },
      output: { taskId: plan.planId, goal: plan.goal },
      checkpointText: planCheckpoint.text,
    });
    addStep(project.db, {
      runId,
      ordinal: 1,
      kind: 'task_deliverable',
      input: { stepId: plan.steps.at(-1).id },
      output: {
        report: {
          taskId: plan.planId,
          status: 'partial',
          citations: [],
          summary: { text: 'legacy plan report', evidenceIds: [] },
        },
      },
    });
    finishRun(project.db, {
      runId,
      status: 'partial',
      verification: { status: 'partial', reasons: ['legacy plan'] },
    });

    const tasks = listTasks({ db: project.db, projectId: project.projectId });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].planValid, true, '计划哈希仍然有效');
    assert.equal(tasks[0].canContinue, false, '缺少依赖信息的旧计划不能续跑');

    const detail = getTaskDetail({
      db: project.db, projectId: project.projectId, taskId: plan.planId,
    });
    assert.equal(detail.canContinue, false);
    assert.match(detail.reason, /依赖|校验/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
