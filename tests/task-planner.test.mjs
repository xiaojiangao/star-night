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
import { createServer } from '../src/server.js';
import {
  canonicalPlanHash,
  createTaskPlan,
  validateTaskPlan,
} from '../src/core/task-planner.js';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

test('D5-1：自然语言任务生成结构化计划，不产生事实结论', () => {
  const plan = createTaskPlan({ question: TASK });
  assert.equal(plan.status, 'planned');
  assert.equal(plan.executed, false);
  assert.ok(plan.goal);
  assert.match(plan.deliverable, /整理|建议/);
  assert.ok(plan.steps.length >= 4);
  assert.ok(plan.steps.some((step) => step.title.includes('未完成')));
  assert.ok(plan.steps.some((step) => step.title.includes('接口')));
  assert.ok(plan.steps.some((step) => step.title.includes('预算')));
  for (const step of plan.steps) {
    assert.ok(step.completion);
    assert.ok(step.requiredSources.length > 0);
    assert.ok(step.allowedTools.every((tool) => (
      ['file.discover', 'file.read', 'search', 'verify'].includes(tool)
    )));
  }
  assert.equal(plan.validation.valid, true);
  assert.equal(plan.validation.readOnly, true);
  assert.equal(plan.boundaries.readOnly, true);
  assert.equal(plan.boundaries.autoApply, false);
  assert.equal(plan.boundaries.memoryWrite, false);
  assert.equal(plan.boundaries.providerCall, false);
  const serialized = JSON.stringify(plan);
  assert.equal(serialized.includes('156000'), false);
  assert.equal(serialized.includes('160000'), false);
  assert.ok(plan.planningAssumptions.some((line) => line.includes('待验证假设')));
  assert.ok(plan.missingEvidencePolicy.includes('待确认'));
});

test('D5-1：补充要求可重新规划，保留原计划来源', () => {
  const first = createTaskPlan({ question: TASK });
  const second = createTaskPlan({
    question: TASK,
    adjustment: '增加测试报告检查',
    previousPlan: first,
  });
  assert.equal(second.replannedFrom, first.planId);
  assert.ok(second.requirements.some((item) => item.includes('测试报告')));
  assert.ok(second.steps.some((step) => step.title.includes('测试报告')));
  assert.equal(second.validation.valid, true);
});

test('D5-3-2-R1-A：计划步骤带显式依赖，交付物依赖全部证据步骤', () => {
  const plan = createTaskPlan({ question: TASK });
  const ids = plan.steps.map((step) => step.id);
  for (const [index, step] of plan.steps.entries()) {
    assert.ok(Array.isArray(step.dependsOn), `${step.id} 缺少显式依赖`);
    for (const dependency of step.dependsOn) {
      const dependencyIndex = ids.indexOf(dependency);
      assert.ok(dependencyIndex >= 0, `${step.id} 依赖不存在步骤 ${dependency}`);
      assert.ok(dependencyIndex < index, `${step.id} 依赖了非前序步骤 ${dependency}`);
    }
  }
  const evidenceSteps = plan.steps.filter((step) => step.kind !== 'deliverable');
  const deliverable = plan.steps.find((step) => step.kind === 'deliverable');
  assert.deepEqual(deliverable.dependsOn, evidenceSteps.map((step) => step.id));
  assert.deepEqual(plan.steps[1].dependsOn, [plan.steps[0].id]);
  assert.deepEqual(plan.steps[2].dependsOn, [plan.steps[1].id]);
  const replanned = createTaskPlan({
    question: TASK,
    adjustment: '增加测试报告检查',
    previousPlan: plan,
  });
  assert.equal(replanned.validation.valid, true);
  assert.ok(replanned.steps.every((step) => Array.isArray(step.dependsOn)));
});

test('D5-3-2-R1-A：计划校验拒绝未知、自身、非前序依赖和交付缺口', () => {
  const base = {
    requirements: ['审阅项目'],
    steps: [
      { id: 's1', title: 'A', completion: 'c', allowedTools: ['search'], dependsOn: [] },
      { id: 's2', title: 'B', completion: 'c', allowedTools: ['search'], dependsOn: ['s1'] },
      { id: 's3', title: 'C', completion: 'c', allowedTools: ['search'], kind: 'deliverable', dependsOn: ['s1', 's2'] },
    ],
  };
  assert.equal(validateTaskPlan(base).valid, true);

  const check = (mutate, pattern) => {
    const copy = JSON.parse(JSON.stringify(base));
    mutate(copy.steps);
    const result = validateTaskPlan(copy);
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join('；'));
  };
  check((steps) => { steps[1].dependsOn = ['missing']; }, /不存在/);
  check((steps) => { steps[1].dependsOn = ['s2']; }, /自身/);
  check((steps) => { steps[0].dependsOn = ['s2']; }, /非前序/);
  check((steps) => { steps[2].dependsOn = ['s1']; }, /全部证据步骤/);
});

test('D5-1：计划校验拒绝写入/Apply/Save 工具', () => {
  const invalid = validateTaskPlan({
    requirements: ['审阅项目'],
    steps: [{
      id: 'step-1',
      title: '写文件',
      completion: '写成功',
      allowedTools: ['file.write', 'apply'],
    }],
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some((error) => error.includes('非只读工具')));
});

test('D5-1：/api/task-plan 只返回计划，不索引/不写 Memory/不改文件', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-plan-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  const file = path.join(root, 'docs', 'a.md');
  writeFileSync(file, '# A\n\nTASK-PLAN-MARKER\n');
  const before = createHash('sha256').update(readFileSync(file)).digest('hex');
  const project = openProject(root);
  closeProject(project);

  const server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/task-plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, question: TASK }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.plan.executed, false);
    assert.equal(data.plan.status, 'planned');
    assert.equal(data.plan.validation.valid, true);
    assert.equal(data.plan.steps.some((step) => step.allowedTools.includes('apply')), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const after = createHash('sha256').update(readFileSync(file)).digest('hex');
  assert.equal(after, before);
  const reopened = openProject(root);
  try {
    assert.equal(reopened.db.prepare('SELECT COUNT(*) AS count FROM memories').get().count, 0);
    assert.equal(reopened.db.prepare('SELECT COUNT(*) AS count FROM files').get().count, 0);
  } finally {
    closeProject(reopened);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Slice 2：文件名含输出关键词时仍保留文档证据步骤', () => {
  const plan = createTaskPlan({
    question: '审阅文件 docs/项目报告.docx，找出尚未完成的事项，整理成报告。',
  });
  const fileStep = plan.steps.find((step) => (
    step.kind !== 'deliverable' && step.title.includes('项目报告.docx')
  ));
  assert.ok(fileStep, '被审阅的文档必须成为证据步骤');
  const deliverable = plan.steps.find((step) => step.kind === 'deliverable');
  assert.ok(deliverable);
  assert.equal(deliverable.kind, 'deliverable');
  assert.ok(plan.steps.some((step) => step.title.includes('尚未完成')));
  assert.equal(plan.validation.valid, true);

  const spaced = createTaskPlan({
    question: '审阅文件 docs/Q4 预算 报告.xlsx，找出尚未完成的事项，整理成报告。',
  });
  assert.ok(
    spaced.steps.some((step) => step.kind !== 'deliverable' && step.title.includes('Q4 预算 报告.xlsx')),
    '含空格的文档路径也必须成为证据步骤',
  );

  const whole = createTaskPlan({ question: '审阅这个项目，找出风险，整理成报告。' });
  assert.ok(whole.steps.some((step) => step.kind === 'discovery'));
  assert.ok(whole.steps.some((step) => step.kind === 'deliverable'));
});

test('Slice 3.1：文件范围计划只要求该文件的来源，项目范围保持跨文件', () => {
  const filePlan = createTaskPlan({
    question: '审阅文件 docs/项目需求说明.docx，找出尚未完成的事项，检查接口实现风险，整理成报告。',
    scope: { kind: 'file', file: 'docs/项目需求说明.docx' },
  });
  assert.deepEqual(filePlan.scope, { kind: 'file', file: 'docs/项目需求说明.docx' });
  for (const step of filePlan.steps) {
    assert.deepEqual(step.requiredSources, ['docx'], `${step.id} 只应要求 docx`);
  }
  assert.ok(filePlan.planningAssumptions.some((line) => line.includes('审阅范围限定为文件')));
  assert.equal(filePlan.validation.valid, true);
  assert.equal(canonicalPlanHash(filePlan), canonicalPlanHash({ ...filePlan }));

  const projectPlan = createTaskPlan({
    question: '审阅这个项目，找出接口实现风险，整理成报告。',
  });
  assert.equal(projectPlan.scope, null);
  assert.ok(projectPlan.steps.some((step) => step.requiredSources.length > 1));
  assert.equal(projectPlan.validation.valid, true);
});
