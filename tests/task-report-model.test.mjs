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
  assert.equal(invalidResult.diagnostic, undefined);
  assert.equal(invalid.calls, 1);
});

test('D5-2-3：Provider 调用失败回退到原始报告，不重试', async () => {
  let calls = 0;
  const provider = {
    async generate() {
      calls += 1;
      throw new Error('network down');
    },
  };
  const result = await polishTaskReport({ report, provider, model: 'mock' });
  assert.equal(calls, 1);
  assert.equal(result.status, 'fallback');
  assert.match(result.error, /Provider 调用失败/);
  assert.equal(result.diagnostic, undefined);
  assert.equal(result.report, report);
});

test('D5-2-3：模型按 skeleton 返回 summary 对象时只取 text', async () => {
  const provider = new MockProvider(JSON.stringify({
    summary: { text: '对象形式的摘要。', evidenceIds: ['E999'] },
    entries: {},
  }));
  const result = await polishTaskReport({ report, provider, model: 'mock' });
  assert.equal(provider.calls, 1);
  assert.equal(result.status, 'polished');
  assert.equal(result.report.summary.text, '对象形式的摘要。');
  assert.deepEqual(result.report.summary.evidenceIds, report.summary.evidenceIds);
  assert.equal(result.report.completeness.status, 'complete');
});

test('D5-2-3：结构校验失败只记录安全摘要元数据', async () => {
  const provider = new MockProvider(JSON.stringify({
    summary: {
      text: 123,
      evidenceIds: ['E999'],
      'bad\u0000key': 'unsafe',
    },
    entries: { X9: { text: '不应出现在诊断中的条目内容' } },
  }));
  const result = await polishTaskReport({ report, provider, model: 'mock' });
  assert.equal(result.status, 'fallback');
  assert.equal(result.error, 'summary 格式非法');
  assert.equal(result.diagnostic.validationError, 'SUMMARY_TYPE_INVALID');
  assert.equal(result.diagnostic.summaryType, 'object');
  assert.equal(result.diagnostic.isArray, false);
  assert.deepEqual(result.diagnostic.keys, ['text', 'evidenceIds']);
  assert.equal(result.diagnostic.keysTruncated, false);
  assert.equal(result.diagnostic.unknownKeyCount, 1);
  assert.equal(result.diagnostic.matchedBranch, 'rejected');
  const serialized = JSON.stringify(result.diagnostic);
  assert.doesNotMatch(serialized, /E999/);
  assert.doesNotMatch(serialized, /不应出现/);
  assert.doesNotMatch(serialized, /bad/);

  const arrayResult = await polishTaskReport({
    report,
    provider: new MockProvider(JSON.stringify({ summary: ['not', 'a', 'string'] })),
    model: 'mock',
  });
  assert.equal(arrayResult.status, 'fallback');
  assert.equal(arrayResult.diagnostic.summaryType, 'object');
  assert.equal(arrayResult.diagnostic.isArray, true);
  assert.deepEqual(arrayResult.diagnostic.keys, []);
  assert.equal(arrayResult.diagnostic.matchedBranch, 'rejected');
});

test('D5-2-3：诊断限制键名数量和长度', async () => {
  const longKey = `a${'b'.repeat(40)}`;
  const summary = { [longKey]: 1 };
  for (let index = 0; index < 10; index += 1) summary[`key${index}`] = index;
  const result = await polishTaskReport({
    report,
    provider: new MockProvider(JSON.stringify({ summary, entries: {} })),
    model: 'mock',
  });
  assert.equal(result.status, 'fallback');
  assert.equal(result.diagnostic.validationError, 'SUMMARY_TYPE_INVALID');
  assert.deepEqual(result.diagnostic.keys, []);
  assert.equal(result.diagnostic.unknownKeyCount, 11);
  assert.equal(result.diagnostic.keysTruncated, true);
});

test('D5-2-3：诊断区分 summary null 与 undefined', async () => {
  const nullResult = await polishTaskReport({
    report,
    provider: new MockProvider(JSON.stringify({
      summary: null,
      entries: { X9: { text: 'unknown' } },
    })),
    model: 'mock',
  });
  assert.equal(nullResult.status, 'fallback');
  assert.equal(nullResult.diagnostic.summaryType, 'null');
  assert.equal(nullResult.diagnostic.validationError, 'ENTRY_UNKNOWN_ID');

  const undefinedResult = await polishTaskReport({
    report,
    provider: new MockProvider(JSON.stringify({
      entries: { X9: { text: 'unknown' } },
    })),
    model: 'mock',
  });
  assert.equal(undefinedResult.status, 'fallback');
  assert.equal(undefinedResult.diagnostic.summaryType, 'undefined');
  assert.equal(undefinedResult.diagnostic.validationError, 'ENTRY_UNKNOWN_ID');
});
