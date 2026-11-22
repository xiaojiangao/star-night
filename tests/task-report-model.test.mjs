import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTaskReport } from '../src/core/task-report.js';
import { polishTaskReport } from '../src/core/task-report-model.js';
import { createTaskPlan } from '../src/core/task-planner.js';

const plan = createTaskPlan({
  question: '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。',
});
const evidence = [
  {
    evidenceId: 'E1',
    file: 'docs/预算表.xlsx',
    anchor: 'xlsx:预算总览!A2:B2',
    locator: 'xlsx:预算总览!A2:B2',
    content: '第 2 行：Q4 预算 | 156000',
    quote: '第 2 行：Q4 预算 | 156000',
  },
  {
    evidenceId: 'E2',
    file: 'docs/项目周报.pptx',
    anchor: 'pptx:s3:notes',
    locator: 'pptx:s3:notes',
    content: '幻灯片 3 备注：预算暂按 160000 控制。',
    quote: '幻灯片 3 备注：预算暂按 160000 控制。',
    indexWarnings: ['幻灯片 3 包含图片，未提取'],
  },
  {
    evidenceId: 'E3',
    file: 'docs/项目周报.pptx',
    anchor: 'pptx:s2:sh2',
    locator: 'pptx:s2:sh2',
    content: '幻灯片 2：支付回调验签未完成。',
    quote: '幻灯片 2：支付回调验签未完成。',
  },
  {
    evidenceId: 'E4',
    file: 'docs/接口说明.md',
    anchor: null,
    locator: '1-5',
    content: '`POST /callback` 必须使用 HMAC-SHA256 验签。',
    quote: '`POST /callback` 必须使用 HMAC-SHA256 验签。',
  },
  {
    evidenceId: 'E5',
    file: 'src/auth.ts',
    anchor: null,
    locator: '1-9',
    content: 'verifyCallback(signature, body) { return Boolean(signature); }',
    quote: 'verifyCallback(signature, body) { return Boolean(signature); }',
  },
];
const report = buildTaskReport({ plan, evidence, missingSources: ['xml'] });

class MockProvider {
  constructor(text) {
    this.text = text;
    this.calls = 0;
  }

  async generate() {
    this.calls += 1;
    return { text: this.text, usage: { provider: 'mock-polish' } };
  }
}

test('D5-2-2-2：模型润色只改措辞，保留 IDs、冲突值和状态', async () => {
  const provider = new MockProvider(JSON.stringify({
    summary: '项目交付审阅摘要。',
    entries: {
      U1: { text: '支付回调验签尚未完成。' },
      B1: { text: '预算存在 156000 与 160000 两个口径。' },
    },
  }));
  const result = await polishTaskReport({ report, provider, model: 'mock-polish' });
  assert.equal(provider.calls, 1);
  assert.equal(result.status, 'polished');
  assert.equal(result.report.summary.text, '项目交付审阅摘要。');
  assert.deepEqual(result.report.budgetConflicts[0].values, report.budgetConflicts[0].values);
  assert.deepEqual(result.report.budgetConflicts[0].evidenceIds, report.budgetConflicts[0].evidenceIds);
  assert.equal(result.report.budgetConflicts[0].status, 'conflict');
  assert.equal(result.report.inconsistencies[0].status, 'needs_review');
  assert.equal(result.report.completeness.status, 'complete');
  const u1 = result.report.unfinished.find((item) => item.id === 'U1');
  assert.equal(u1.evidenceIds[0], 'E3');
});

test('D5-2-2-2：新增条目或非法 JSON 回退到骨架，不采纳', async () => {
  const extra = new MockProvider(JSON.stringify({
    entries: { X9: { text: '模型新增的结论' } },
  }));
  const extraResult = await polishTaskReport({ report, provider: extra, model: 'mock' });
  assert.equal(extraResult.status, 'fallback');
  assert.match(extraResult.error, /未知条目/);
  assert.equal(extraResult.report.summary.text, report.summary.text);
  assert.equal(extra.calls, 1);

  const invalid = new MockProvider('not json');
  const invalidResult = await polishTaskReport({ report, provider: invalid, model: 'mock' });
  assert.equal(invalidResult.status, 'fallback');
  assert.match(invalidResult.error, /不是有效 JSON/);
  assert.equal(invalid.calls, 1);
});
