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
import { createTaskPlan, canonicalPlanHash } from '../src/core/task-planner.js';
import {
  executeStep,
  executeTaskPlan,
  TaskExecutionError,
} from '../src/core/task-executor.js';
import { createRun, getTrace } from '../src/core/trace.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';
import { makePptx } from './helpers/pptx-fixture.mjs';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

function writeProject(root) {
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
      { title: '预算', body: 'Q4 预算 156000。', notes: '汇报口径：预算暂按 160000 控制。', image: true, chart: true },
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

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-exec-'));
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

test('D5-2-1：执行前必须确认计划和 hash', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    const planHash = canonicalPlanHash(plan);
    await assert.rejects(
      executeTaskPlan({
        db: project.db, projectId: project.projectId, root, plan, planHash,
        confirmed: false, knowledge, fileDiscovery,
      }),
      (error) => error instanceof TaskExecutionError && error.code === 'TASK_CONFIRM_REQUIRED',
    );
    await assert.rejects(
      executeTaskPlan({
        db: project.db, projectId: project.projectId, root, plan,
        planHash: 'bad-hash', confirmed: true, knowledge, fileDiscovery,
      }),
      (error) => error instanceof TaskExecutionError && error.code === 'PLAN_CHANGED_RECONFIRM',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-2-2：按计划执行只读证据步骤并生成结构化报告', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  const files = [
    'docs/需求说明.docx',
    'docs/预算表.xlsx',
    'docs/项目周报.pptx',
    'docs/接口说明.md',
    'src/auth.ts',
  ];
  const before = Object.fromEntries(files.map((file) => [
    file, createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex'),
  ]));
  try {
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
    assert.equal(result.status, 'partial');
    assert.ok(result.runId);
    assert.equal(result.deliverable.status, 'completed');
    assert.ok(result.steps.some((step) => step.status === 'completed'));
    assert.ok(result.steps.some((step) => step.stepId === plan.steps.at(-1).id
      && step.status === 'completed'));
    assert.ok(result.report);
    assert.equal(result.report.completeness.status, 'complete');
    assert.deepEqual(result.report.budgetConflicts[0].values.sort(), ['156000', '160000']);
    assert.ok(result.report.unfinished.length > 0);
    assert.ok(result.report.inconsistencies.length > 0);
    assert.ok(result.report.missingEvidence.length > 0);
    assert.ok(result.report.citations.length >= 4);
    assert.equal(result.report.status, 'partial');
    assert.ok(result.evidence.length > 0);
    assert.ok(result.evidence.some((item) => String(item.locator).startsWith('xlsx:')));
    assert.ok(result.evidence.some((item) => String(item.locator) === 'pptx:s3:notes'));
    const trace = getTrace(project.db, result.runId);
    assert.ok(trace.steps.some((step) => step.kind === 'task_plan_confirmed'));
    assert.ok(trace.steps.some((step) => step.kind === 'task_step_started'));
    assert.ok(trace.steps.some((step) => ['task_step_completed', 'task_step_partial', 'task_step_blocked']
      .includes(step.kind)));
    assert.ok(trace.steps.some((step) => step.kind === 'task_deliverable'));
    assert.equal(project.db.prepare('SELECT COUNT(*) AS count FROM memories').get().count, 0);
    assert.equal(project.db.prepare('SELECT COUNT(*) AS count FROM files').get().count, 5);
    for (const file of files) {
      const after = createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex');
      assert.equal(after, before[file], `${file} 不应被修改`);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-2-1：计划含写入工具时拒绝执行', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    const changed = {
      ...plan,
      steps: plan.steps.map((step, index) => (index === 0
        ? { ...step, allowedTools: ['file.write'] }
        : step)),
      validation: { valid: true, errors: [], readOnly: true },
    };
    await assert.rejects(
      executeTaskPlan({
        db: project.db,
        projectId: project.projectId,
        root,
        plan: changed,
        planHash: canonicalPlanHash(changed),
        confirmed: true,
        knowledge,
        fileDiscovery,
      }),
      (error) => error instanceof TaskExecutionError && error.code === 'PLAN_TOOL_NOT_ALLOWED',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-2-R1-B：重跑步骤命中目录内已有证据时不被误判为 blocked', async () => {
  const { root, project } = setup();
  try {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: 're-execute invalidated step',
      model: 'task-executor',
      verifySpec: { kind: 'task-continuation' },
    });
    const evidence = [{
      evidenceId: 'E1',
      chunkId: 'chunk-1',
      file: 'docs/接口说明.md',
      locator: 'md:1',
      anchor: 'md:1',
      quote: '支付回调验签未完成。',
      content: '支付回调验签未完成。',
      originRunId: 'old-run',
    }];
    const hit = {
      chunkId: 'chunk-1',
      file: 'docs/接口说明.md',
      locator: 'md:1',
      anchor: 'md:1',
      quote: '支付回调验签未完成。',
      content: '支付回调验签未完成。',
    };
    const output = await executeStep({
      step: {
        id: 'step-2',
        title: '检查接口实现风险',
        kind: 'evidence',
        evidenceTopics: ['接口/代码'],
        requiredSources: ['markdown'],
        allowedTools: ['search'],
        dependsOn: [],
      },
      index: 1,
      runId,
      db: project.db,
      projectId: project.projectId,
      root,
      question: '检查接口实现风险',
      knowledge: { searchAsync: async () => [hit] },
      fileDiscovery: null,
      evidence,
      nextEvidenceId: { value: 2 },
      planHash: 'hash-1',
      results: new Map(),
    });
    assert.equal(output.status, 'completed');
    assert.deepEqual(output.evidenceIds, ['E1']);
    assert.equal(evidence.length, 1, '不应重复写入已有证据');
    assert.equal(evidence[0].originRunId, 'old-run', '已有证据的来源不被改写');
    const trace = getTrace(project.db, runId);
    assert.equal(trace.steps.some((step) => step.kind === 'task_step_completed'), true);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D5-3-2-R1-D：计划步骤写入失败时 Run 以 failed 收口', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    let failedOnce = false;
    const flaky = {
      prepare(sql) {
        const statement = project.db.prepare(sql);
        if (!failedOnce && /INSERT INTO steps/i.test(sql)) {
          failedOnce = true;
          return { run: () => { throw new Error('disk full'); } };
        }
        return statement;
      },
      exec: (sql) => project.db.exec(sql),
    };
    await assert.rejects(
      () => executeTaskPlan({
        db: flaky,
        projectId: project.projectId,
        root,
        plan,
        planHash: canonicalPlanHash(plan),
        confirmed: true,
        knowledge,
        fileDiscovery,
      }),
      /disk full/,
    );
    const run = project.db.prepare(`
      SELECT * FROM runs
      WHERE project_id = ? AND model = 'task-executor'
      ORDER BY started_at DESC, rowid DESC
      LIMIT 1
    `).get(project.projectId);
    assert.ok(run);
    assert.equal(run.status, 'failed');
    const trace = getTrace(project.db, run.id);
    assert.ok(trace.steps.some((step) => step.kind === 'task_execution_error'));
    assert.equal(trace.run.verification.status, 'failed');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Slice 3.1：同一计划不能重复创建初始 Run', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({ question: TASK });
    const planHash = canonicalPlanHash(plan);
    await executeTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      plan,
      planHash,
      confirmed: true,
      knowledge,
      fileDiscovery,
    });
    const before = project.db.prepare(`
      SELECT COUNT(*) AS count FROM runs WHERE model = 'task-executor'
    `).get().count;
    await assert.rejects(
      () => executeTaskPlan({
        db: project.db,
        projectId: project.projectId,
        root,
        plan,
        planHash,
        confirmed: true,
        knowledge,
        fileDiscovery,
      }),
      (error) => error.code === 'TASK_ALREADY_EXECUTED' && error.status === 409,
    );
    const after = project.db.prepare(`
      SELECT COUNT(*) AS count FROM runs WHERE model = 'task-executor'
    `).get().count;
    assert.equal(after, before, '重复执行不能创建新的初始 Run');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Slice 3.1：单文档范围只检索该文件，不要求其他来源', async () => {
  const { root, project, knowledge, fileDiscovery } = setup();
  try {
    const plan = createTaskPlan({
      question: '审阅文件 docs/需求说明.docx，找出尚未完成的事项，检查接口实现风险，整理成报告。',
      scope: { kind: 'file', file: 'docs/需求说明.docx' },
    });
    const result = await executeTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      plan,
      planHash: canonicalPlanHash(plan),
      confirmed: true,
      knowledge,
      fileDiscovery,
    });
    assert.ok(result.evidence.length > 0);
    assert.ok(
      result.evidence.every((item) => item.file === 'docs/需求说明.docx'),
      '文件范围的证据只能来自该文件',
    );
    assert.equal(result.missingSources.includes('xlsx'), false);
    assert.equal(result.missingSources.includes('code'), false);
    for (const step of result.steps) {
      assert.equal((step.missingSources || []).includes('xlsx'), false);
      assert.equal((step.missingSources || []).includes('code'), false);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
