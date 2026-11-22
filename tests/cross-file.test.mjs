import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { ask } from '../src/core/runtime.js';
import { getTrace } from '../src/core/trace.js';
import { detectTaskPlan, evidenceSourceKind } from '../src/core/cross-file-planner.js';
import { verifyAnswer } from '../src/core/verifier.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';
import { makePptx } from './helpers/pptx-fixture.mjs';

const QUESTION = '这个项目 Q4 预算多少、本期交付范围是什么、登录鉴权怎么实现、当前最大风险是什么？请给出跨文件引用；如果文件之间冲突或证据不足，请明确指出。';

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
    '',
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

class OracleProvider {
  async generate({ evidence }) {
    const pick = (predicate) => evidence.find(predicate);
    const budget = pick((item) => item.file.endsWith('.xlsx') && String(item.content).includes('156000'));
    const note = pick((item) => item.file.endsWith('.pptx') && String(item.anchor).endsWith(':notes')
      && String(item.content).includes('160000'));
    const scope = pick((item) => item.file.endsWith('.docx') && String(item.content).includes('交付范围'));
    const authCode = pick((item) => item.file.endsWith('auth.ts'));
    const authMd = pick((item) => item.file.endsWith('.md'));
    const risk = pick((item) => item.file.endsWith('.pptx') && String(item.content).includes('支付回调验签未完成'));
    const cite = (item) => (item ? `[${item.evidenceId}]` : '');
    assert.ok(budget && note && scope && authCode && authMd && risk, 'oracle evidence missing');
    return {
      text: [
        `Q4 预算存在两个口径：XLSX 为 156000 ${cite(budget)}，PPTX 备注为 160000 ${cite(note)}，两者冲突，不能静默合并。`,
        `本期交付范围包括登录鉴权、支付回调与报表导出，不包含移动端 ${cite(scope)}。`,
        `登录鉴权由 login、refreshToken、verifyCallback 实现 ${cite(authCode)}，接口说明见 ${cite(authMd)}。`,
        `当前最大风险是支付回调验签未完成 ${cite(risk)}。`,
        'PPTX 图片/图表未提取，无法确认其中内容。',
      ].join('\n'),
      usage: { provider: 'oracle-test' },
    };
  }
}

function makeEvidence() {
  const content = {
    xlsx: '第 2 行：Q4 预算 | 156000（公式 SUM(B3:B4)，缓存值 156000，未重算）',
    note: '幻灯片 3 备注：汇报口径：预算暂按 160000 控制。',
    scope: '本期交付范围包括登录鉴权、支付回调与报表导出。',
    code: 'export async function login(user: string, password: string) {',
    md: '`POST /login` 返回 accessToken；`POST /refresh` 刷新 token。',
    risk: '幻灯片 2：支付回调验签未完成，需在本期收口。',
  };
  return [
    { evidenceId: 'E1', chunkId: 'c1', file: 'docs/预算表.xlsx', anchor: 'xlsx:预算总览!A2:B2', locator: 'xlsx:预算总览!A2:B2', content: content.xlsx, quote: content.xlsx },
    { evidenceId: 'E2', chunkId: 'c2', file: 'docs/项目周报.pptx', anchor: 'pptx:s3:notes', locator: 'pptx:s3:notes', content: content.note, quote: content.note },
    { evidenceId: 'E3', chunkId: 'c3', file: 'docs/需求说明.docx', anchor: 'docx:p2', locator: 'docx:p2', content: content.scope, quote: content.scope },
    { evidenceId: 'E4', chunkId: 'c4', file: 'src/auth.ts', anchor: null, locator: '1-9', content: content.code, quote: content.code },
    { evidenceId: 'E5', chunkId: 'c5', file: 'docs/接口说明.md', anchor: null, locator: '1-5', content: content.md, quote: content.md },
    { evidenceId: 'E6', chunkId: 'c6', file: 'docs/项目周报.pptx', anchor: 'pptx:s2:sh2', locator: 'pptx:s2:sh2', content: content.risk, quote: content.risk },
  ];
}

function citationFor(item) {
  return { evidenceId: item.evidenceId, chunkId: item.chunkId, quote: item.quote };
}

const ANSWER = 'Q4 预算 156000 与 160000 冲突；本期交付范围包括登录鉴权、支付回调、报表导出，不包含移动端；登录鉴权 login refreshToken verifyCallback；最大风险是支付回调验签未完成；图片未提取。';

test('D4-R1：固定问题识别四个主题并补齐 PPTX 备注', async () => {
  const plan = detectTaskPlan(QUESTION);
  assert.deepEqual(plan.themes.map((theme) => theme.key), ['budget', 'scope', 'auth', 'risk']);
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-d4-cross-'));
  let project = null;
  try {
    writeProject(root);
    project = openProject(root);
    indexProject({ db: project.db, projectId: project.projectId, root });
    const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({ db: project.db, projectId: project.projectId, root, gateway });
    const fileDiscovery = createFileDiscoveryService({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: QUESTION,
      provider: new OracleProvider(),
      model: 'deterministic-oracle',
      limit: 20,
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    const trace = getTrace(project.db, result.runId);
    const planStep = trace.steps.find((step) => step.kind === 'cross_file_evidence_plan');
    assert.ok(planStep);
    const budget = planStep.output.themes.find((record) => record.theme === 'budget');
    assert.ok(budget);
    assert.ok(budget.addedLocators.includes('pptx:s3:notes'));
    assert.ok(result.evidence.some((item) => item.anchor === 'pptx:s3:notes'));
    assert.ok(result.evidence.some((item) => item.anchor === 'xlsx:预算总览!A2:B2'));
    assert.ok(new Set(result.citations.map((item) => item.file)).size >= 4);
    assert.equal(result.verification.dimensions.taskPlanCoverage.status, 'complete');
    assert.equal(result.verification.dimensions.sourceCompleteness.status, 'partial');
    assert.equal(result.verification.status, 'partial');
  } finally {
    if (project) closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D4-R2：遗漏 PPTX 或预算备注时 Verifier 不能判完整', () => {
  const plan = detectTaskPlan(QUESTION);
  const evidence = makeEvidence();
  const all = evidence.map(citationFor);
  const complete = verifyAnswer({
    answer: ANSWER,
    evidence,
    citations: all,
    question: QUESTION,
    taskPlan: plan,
  });
  assert.equal(complete.dimensions.taskPlanCoverage.status, 'complete');

  const noPptx = verifyAnswer({
    answer: ANSWER,
    evidence,
    citations: all.filter((citation) => !['E2', 'E6'].includes(citation.evidenceId)),
    question: QUESTION,
    taskPlan: plan,
  });
  assert.equal(noPptx.status, 'partial');
  assert.equal(noPptx.dimensions.taskPlanCoverage.status, 'partial');
  assert.ok(noPptx.dimensions.sourceCompleteness.warnings.some((warning) => warning.includes('pptx-notes')));

  const noBudgetNote = verifyAnswer({
    answer: ANSWER,
    evidence,
    citations: all.filter((citation) => citation.evidenceId !== 'E2'),
    question: QUESTION,
    taskPlan: plan,
  });
  assert.equal(noBudgetNote.status, 'partial');
  const budget = noBudgetNote.dimensions.taskPlanCoverage.themes.find((theme) => theme.key === 'budget');
  assert.equal(budget.missingSources.includes('pptx-notes'), true);
});

test('D4-R2：来源类型分类', () => {
  assert.equal(evidenceSourceKind({ file: 'a.xlsx' }), 'xlsx');
  assert.equal(evidenceSourceKind({ file: 'a.pptx', anchor: 'pptx:s3:notes' }), 'pptx-notes');
  assert.equal(evidenceSourceKind({ file: 'a.pptx', anchor: 'pptx:s2:sh2' }), 'pptx');
  assert.equal(evidenceSourceKind({ file: 'a.docx' }), 'docx');
  assert.equal(evidenceSourceKind({ file: 'a.md' }), 'markdown');
  assert.equal(evidenceSourceKind({ file: 'a.ts' }), 'code');
});
