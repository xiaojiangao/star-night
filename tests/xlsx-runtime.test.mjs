import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDefaultContextManager } from '../src/core/context-manager.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { getTrace } from '../src/core/trace.js';
import { expandEvidenceMarkers } from '../src/core/citations.js';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';

function makeRuntime(root) {
  const project = openProject(root);
  const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
  const knowledge = createKnowledgeService({
    db: project.db,
    projectId: project.projectId,
    root,
    gateway,
  });
  const fileDiscovery = createFileDiscoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  return { project, knowledge, fileDiscovery };
}

function workbook({ emptySheet = false, formula = 'SUM(B3:B4)' } = {}) {
  return makeXlsx({
    sharedStrings: ['项目', '金额', 'Q4 预算'],
    sheets: [
      {
        name: '预算总览',
        rows: `
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
          <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>${formula}</f><v>156000</v></c></row>
          <row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3"><v>96000</v></c></row>
          <row r="4"><c r="A4" t="s"><v>0</v></c><c r="B4"><v>60000</v></c></row>`,
      },
      ...(emptySheet ? [{ name: '空表', rows: '' }] : []),
    ],
  });
}

test('D2-2：Runtime 可打开 XLSX，不再返回 UNSUPPORTED_FORMAT', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-open-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook());
    const opened = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '打开 docs/report.xlsx',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(opened.intent, 'file-open');
    assert.equal(opened.verification.status, 'verified');
    assert.equal(opened.action?.type, 'open-file');
    assert.equal(opened.action?.path, 'docs/report.xlsx');
    assert.doesNotMatch(opened.answer, /UNSUPPORTED_FORMAT/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-2：Runtime 直接读取 XLSX 产生 xlsx anchor 与公式证据', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-content-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook());
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'docs/report.xlsx 写了什么？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.intent, 'file-content');
    assert.doesNotMatch(result.answer, /UNSUPPORTED_FORMAT/);
    const docxEvidence = result.evidence.find((item) => String(item.anchor).startsWith('xlsx:预算总览!'));
    assert.ok(docxEvidence);
    assert.equal(docxEvidence.file, 'docs/report.xlsx');
    assert.ok(result.evidence.some((item) => String(item.quote || '').includes('SUM(B3:B4)')
      && String(item.quote || '').includes('未重算')));
    const trace = getTrace(project.db, result.runId);
    const citations = trace?.citations || [];
    assert.ok(citations.length > 0);
    assert.ok(citations.every((item) => String(item.locator).startsWith('xlsx:')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-2：知识检索命中 XLSX 行级证据并保留 locator', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-knowledge-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook());
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'Q4 预算是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.intent, 'knowledge');
    assert.equal(result.verification.status, 'verified');
    const hit = result.evidence.find((item) => String(item.anchor).startsWith('xlsx:预算总览!'));
    assert.ok(hit);
    assert.equal(hit.file, 'docs/report.xlsx');
    assert.match(hit.quote, /156000/);
    const trace = getTrace(project.db, result.runId);
    assert.ok((trace?.citations || []).length > 0);
    assert.ok(trace.citations.every((item) => String(item.locator).startsWith('xlsx:')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-R1：公式依赖行作为独立证据补齐', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-deps-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook());
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'Q4 预算是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    const formula = result.evidence.find((item) => item.anchor === 'xlsx:预算总览!A2:B2');
    const dependencies = result.evidence.filter((item) => item.evidenceType === 'xlsx-formula-dependency');
    assert.ok(formula);
    assert.equal(formula.quote.includes('SUM(B3:B4)'), true);
    assert.ok(dependencies.some((item) => item.anchor === 'xlsx:预算总览!A3:B3'));
    assert.ok(dependencies.some((item) => item.anchor === 'xlsx:预算总览!A4:B4'));
    assert.ok(dependencies.every((item) => item.derivedFromEvidenceId === formula.evidenceId));
    assert.equal(result.verification.status, 'verified');

    const trace = getTrace(project.db, result.runId);
    const retrieve = trace.steps.find((step) => step.kind === 'retrieve');
    const dependencyStep = trace.steps.find((step) => step.kind === 'xlsx_formula_dependencies');
    const prompt = trace.steps.find((step) => step.kind === 'prompt');
    assert.ok(retrieve);
    assert.ok(dependencyStep);
    assert.ok(prompt);
    assert.equal(retrieve.output.some((item) => item.evidenceType === 'xlsx-formula-dependency'), false);
    const source = dependencyStep.output.sources.find((item) => item.sourceEvidenceId === formula.evidenceId);
    assert.ok(source);
    assert.deepEqual(source.addedEvidenceIds.sort(), dependencies.map((item) => item.evidenceId).sort());
    assert.ok(source.dependencies.some((item) => item.anchor === 'xlsx:预算总览!A3:B3'));
    assert.ok(source.dependencies.some((item) => item.anchor === 'xlsx:预算总览!A4:B4'));
    assert.ok(prompt.input.evidenceIds.includes(dependencies[0].evidenceId));
    assert.ok(prompt.input.evidenceIds.includes(dependencies[1].evidenceId));
    assert.ok(trace.steps.indexOf(dependencyStep) > trace.steps.indexOf(retrieve));
    assert.ok(trace.steps.indexOf(dependencyStep) < trace.steps.indexOf(prompt));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-R1：无法解析的公式标记覆盖不完整，不猜测', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-formula-warn-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook({ formula: 'SUM(MyRange)' }));
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'Q4 预算是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    const formula = result.evidence.find((item) => item.anchor === 'xlsx:预算总览!A2:B2');
    assert.ok(formula);
    assert.ok((formula.indexWarnings || []).some((warning) => warning.includes('命名区域')));
    assert.equal(result.verification.status, 'partial');
    assert.equal(result.verification.dimensions.sourceCompleteness.status, 'partial');
    assert.equal(result.evidence.some((item) => item.evidenceType === 'xlsx-formula-dependency'), false);
    const trace = getTrace(project.db, result.runId);
    const dependencyStep = trace.steps.find((step) => step.kind === 'xlsx_formula_dependencies');
    assert.ok(dependencyStep);
    assert.ok(dependencyStep.output.warnings.some((warning) => warning.includes('命名区域')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-R1：范围超限时 Trace 保留 warning', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-range-trace-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    const manyRows = Array.from({ length: 48 }, (_, offset) => {
      const row = offset + 3;
      return `<row r="${row}"><c r="A${row}" t="s"><v>0</v></c><c r="B${row}"><v>${offset}</v></c></row>`;
    }).join('');
    const large = makeXlsx({
      sharedStrings: ['项目', '金额', 'Q4 预算'],
      sheets: [{
        name: '预算总览',
        rows: `
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
          <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(B3:B100)</f><v>156000</v></c></row>
          ${manyRows}`,
      }],
    });
    writeFileSync(path.join(root, 'docs/report.xlsx'), large);
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'Q4 预算是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    const trace = getTrace(project.db, result.runId);
    const dependencyStep = trace.steps.find((step) => step.kind === 'xlsx_formula_dependencies');
    assert.ok(dependencyStep);
    assert.ok(dependencyStep.output.warnings.some((warning) => warning.includes('超过 40 行')));
    const dependencies = result.evidence.filter((item) => item.evidenceType === 'xlsx-formula-dependency');
    assert.equal(dependencies.length, 40);
    assert.equal(result.verification.status, 'partial');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-2：partial XLSX 引用使 Verifier 返回 partial', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-runtime-partial-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/report.xlsx'), workbook({ emptySheet: true }));
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'docs/report.xlsx 写了什么？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.verification.status, 'partial');
    assert.equal(result.verification.dimensions.sourceCompleteness.status, 'partial');
    assert.ok(result.evidence.some((item) => (item.indexWarnings || []).length > 0));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-2：Context 显示 XLSX 单元格 locator，直接引用保留 xlsx locator', () => {
  const manager = createDefaultContextManager();
  const assembled = manager.assemble({
    question: 'Q4 预算是多少？',
    evidence: [{
      evidenceId: 'E1',
      file: 'docs/report.xlsx',
      ext: '.xlsx',
      kind: 'xlsx',
      anchor: 'xlsx:预算总览!B2',
      content: 'Q4 预算 | 156000',
      indexWarnings: ['Sheet「空表」没有可索引单元格'],
    }],
  });
  assert.match(assembled.user, /表 预算总览!B2/);
  assert.match(assembled.user, /索引不完整/);

  const expanded = expandEvidenceMarkers(
    '预算是 156000。[docs/report.xlsx:xlsx:预算总览!B2]',
    [{
      evidenceId: 'E1',
      chunkId: 'chunk-xlsx',
      file: 'docs/report.xlsx',
      locator: 'xlsx:预算总览!B2',
      quote: 'Q4 预算 | 156000',
    }],
  );
  assert.equal(expanded.citations.length, 1);
  assert.equal(expanded.citations[0].locator, 'xlsx:预算总览!B2');
});
