import test from 'node:test';
import assert from 'node:assert/strict';

import { createTaskPlan } from '../src/core/task-planner.js';
import { assessDeliverableCompleteness, buildTaskReport } from '../src/core/task-report.js';

const plan = createTaskPlan({
  question: '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。',
});

const evidence = [
  {
    evidenceId: 'E1',
    file: 'docs/预算表.xlsx',
    anchor: 'xlsx:预算总览!A2:B2',
    locator: 'xlsx:预算总览!A2:B2',
    content: '第 2 行：Q4 预算 | 156000（公式 SUM(B3:B4)，缓存值 156000，未重算）',
    quote: '第 2 行：Q4 预算 | 156000（公式 SUM(B3:B4)，缓存值 156000，未重算）',
  },
  {
    evidenceId: 'E2',
    file: 'docs/项目周报.pptx',
    anchor: 'pptx:s3:notes',
    locator: 'pptx:s3:notes',
    content: '幻灯片 3 备注：汇报口径：预算暂按 160000 控制。',
    quote: '幻灯片 3 备注：汇报口径：预算暂按 160000 控制。',
    indexWarnings: ['幻灯片 3 包含图片，未提取'],
  },
  {
    evidenceId: 'E3',
    file: 'docs/项目周报.pptx',
    anchor: 'pptx:s2:sh2',
    locator: 'pptx:s2:sh2',
    content: '幻灯片 2：支付回调验签未完成，需在本期收口。',
    quote: '幻灯片 2：支付回调验签未完成，需在本期收口。',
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
    content: 'export async function verifyCallback(signature: string, body: string) { return Boolean(signature) && Boolean(body); }',
    quote: 'export async function verifyCallback(signature: string, body: string) { return Boolean(signature) && Boolean(body); }',
  },
  {
    evidenceId: 'E6',
    file: 'docs/需求说明.docx',
    anchor: 'docx:p2',
    locator: 'docx:p2',
    content: '本期交付范围包括登录鉴权、支付回调与报表导出。',
    quote: '本期交付范围包括登录鉴权、支付回调与报表导出。',
  },
];

test('D5-2-2：报告包含冲突、未完成、不一致、缺失和引用', () => {
  const report = buildTaskReport({ plan, evidence, missingSources: ['xml'] });
  assert.equal(report.completeness.status, 'complete');
  assert.equal(report.status, 'partial');
  assert.deepEqual(report.budgetConflicts[0].values.sort(), ['156000', '160000']);
  assert.ok(report.unfinished.some((item) => item.text.includes('验签未完成')));
  assert.ok(report.inconsistencies.some((item) => item.status === 'needs_review'));
  assert.ok(report.missingEvidence.some((item) => item.topic.includes('图片')));
  assert.ok(report.missingEvidence.some((item) => item.topic.includes('xml')));
  assert.ok(report.citations.length >= 6);
  assert.ok(report.citations.every((item) => item.file && item.locator));
  assert.ok(report.unfinished.every((item) => item.evidenceIds.length > 0));
});

test('D5-2-2：deliverableCompleteness 对缺章节/缺证据/缺引用返回 partial', () => {
  const report = buildTaskReport({ plan, evidence, missingSources: [] });
  const broken = {
    ...report,
    unfinished: [{ id: 'U1', text: '没有证据的结论', evidenceIds: [] }],
    citations: [{ evidenceId: 'E1', file: 'docs/预算表.xlsx', locator: null, quote: '' }],
    missingEvidence: null,
  };
  const result = assessDeliverableCompleteness(broken);
  assert.equal(result.status, 'partial');
  assert.equal(result.entriesWithEvidence, false);
  assert.equal(result.citationsLocatable, false);
  assert.equal(result.missingExplicit, false);
});
