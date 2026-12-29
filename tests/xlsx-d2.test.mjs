import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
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
import { search } from '../src/core/retrieval.js';
import { parseXlsx, parseXlsxLocator, XlsxError } from '../src/core/xlsx.js';
import { createServer } from '../src/server.js';
import { makeXlsx, zipStored } from './helpers/xlsx-fixture.mjs';

const BUDGET_ROWS = `
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
  <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(B3:B4)</f><v>156000</v></c></row>
  <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>96000</v></c></row>
  <row r="4"><c r="A4" t="s"><v>2</v></c></row>`;

function budgetWorkbook(extra = {}) {
  return makeXlsx({
    sharedStrings: ['项目', '金额', 'Q4 预算', '人力'],
    sheets: [
      { name: '预算总览', rows: BUDGET_ROWS, merges: ['A4:B4'] },
      {
        name: '人力 表',
        rows: '<row r="1"><c r="A1" t="s"><v>3</v></c><c r="B1"><v>12</v></c></row>',
      },
      { name: '空表', rows: '' },
      {
        name: '隐藏!表%',
        state: 'hidden',
        rows: '<row r="1"><c r="A1"><v>7</v></c></row>',
      },
    ],
    ...extra,
  });
}

function zipDeflatedWithDeclaredSize(name, content, declaredSize) {
  const nameBuffer = Buffer.from(name, 'utf8');
  const raw = Buffer.from(content, 'utf8');
  const compressed = deflateRawSync(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(declaredSize, 22);
  local.writeUInt16LE(nameBuffer.length, 26);
  const localPart = Buffer.concat([local, nameBuffer, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(nameBuffer.length, 28);
  const centralPart = Buffer.concat([central, nameBuffer]);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralPart.length, 12);
  end.writeUInt32LE(localPart.length, 16);
  return Buffer.concat([localPart, centralPart, end]);
}

test('D2-1 parser：多 Sheet、公式/缓存值、合并区域、隐藏与空 Sheet', () => {
  const parsed = parseXlsx(budgetWorkbook());
  assert.deepEqual(parsed.sheets, ['预算总览', '人力 表', '空表', '隐藏!表%']);
  assert.equal(parsed.status, 'partial');
  const budget = parsed.worksheets[0];
  assert.equal(budget.status, 'ready');
  const b2 = budget.rows[1].cells.find((cell) => cell.ref === 'B2');
  assert.equal(b2.formula, 'SUM(B3:B4)');
  assert.equal(b2.cachedValue, '156000');
  assert.equal(b2.value, '156000');
  assert.notEqual(b2.formula, b2.cachedValue);
  assert.equal(budget.mergedRanges[0].ref, 'A4:B4');
  assert.equal(budget.mergedRanges[0].masterRef, 'A4');
  assert.deepEqual(budget.rows[3].mergedRanges.map((range) => range.ref), ['A4:B4']);
  const a4 = budget.rows[3].cells.find((cell) => cell.ref === 'A4');
  assert.equal(a4.mergedRange, 'A4:B4');
  assert.equal(a4.mergedMaster, true);
  assert.equal(budget.rows[3].cells.some((cell) => cell.ref === 'B4'), false);
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'xlsx:预算总览!A4:B4'));
  assert.ok(parsed.chunks.some((chunk) => chunk.content.includes('合并：A4:B4')));
  assert.equal(parsed.worksheets[2].status, 'empty');
  const hidden = parsed.worksheets[3];
  assert.equal(hidden.hidden, true);
  assert.match(hidden.key, /隐藏%21表%25/);
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'xlsx:预算总览!A2:B2'));
  const formulaChunk = parsed.chunks.find((chunk) => chunk.content.includes('SUM(B3:B4)'));
  assert.ok(formulaChunk);
  assert.match(formulaChunk.content, /未重算/);
  assert.deepEqual(parseXlsxLocator('xlsx:预算总览!A2:B2'), {
    sheetKey: '预算总览',
    startRef: 'A2',
    endRef: 'B2',
  });
  assert.deepEqual(parseXlsxLocator(`xlsx:${hidden.key}!A1`), {
    sheetKey: hidden.key,
    startRef: 'A1',
    endRef: 'A1',
  });
  assert.equal(parseXlsxLocator('xlsx:人力 表!A1').sheetKey, '人力 表');
});

test('D2-1 parser：超长 Sheet 名称明确警告，不破坏 locator', () => {
  const name = `超长${'表'.repeat(40)}`;
  const parsed = parseXlsx(makeXlsx({
    sheets: [{ name, rows: '<row r="1"><c r="A1"><v>1</v></c></row>' }],
  }));
  assert.equal(parsed.status, 'partial');
  assert.ok(parsed.warnings.some((warning) => warning.includes('31')));
  assert.equal(parsed.sheets[0], name);
  assert.ok(parsed.chunks[0].anchor.startsWith(`xlsx:${name}!`));
});

test('D2-1 indexer：XLSX 进入 files/chunks/检索，原文件哈希不变', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-d2-'));
  let project = null;
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    const file = path.join(root, 'docs/report.xlsx');
    writeFileSync(file, budgetWorkbook());
    const before = createHash('sha256').update(readFileSync(file)).digest('hex');

    project = openProject(root);
    indexProject({ db: project.db, projectId: project.projectId, root });

    const registry = project.db.prepare(
      'SELECT index_status, index_warnings FROM files WHERE project_id = ? AND rel_path = ?',
    ).get(project.projectId, 'docs/report.xlsx');
    assert.equal(registry.index_status, 'ready');
    assert.ok(String(registry.index_warnings).includes('空'));

    const chunks = project.db.prepare(`
      SELECT c.anchor, c.block_kind, c.heading_path, c.content
      FROM chunks c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND f.rel_path = 'docs/report.xlsx'
      ORDER BY c.ordinal
    `).all(project.projectId);
    assert.ok(chunks.some((chunk) => chunk.anchor === 'xlsx:预算总览!A2:B2'));
    assert.ok(chunks.some((chunk) => chunk.block_kind === 'table'
      && chunk.heading_path === '预算总览'
      && chunk.content.includes('SUM(B3:B4)')));

    const hits = search(project.db, {
      query: 'Q4 预算',
      projectId: project.projectId,
      limit: 8,
      collectionIds: [project.projectId],
    });
    const hit = hits.find((item) => item.file === 'docs/report.xlsx');
    assert.ok(hit);
    assert.match(hit.locator, /^xlsx:预算总览!/);
    assert.ok(Array.isArray(hit.indexWarnings) && hit.indexWarnings.length > 0);

    const after = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(after, before);
  } finally {
    if (project) closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-1 API：结构化 sheets + 兼容原 CSV 字段', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-api-d2-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/report.xlsx'), budgetWorkbook());
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  closeProject(project);
  const server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const statusResponse = await fetch(`http://127.0.0.1:${port}/api/status?root=${encodeURIComponent(root)}`);
    const status = await statusResponse.json();
    assert.ok(status.files.some((file) => file.rel_path === 'docs/report.xlsx'));
    const response = await fetch(`http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}&file=docs%2Freport.xlsx`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.type, 'table');
    assert.equal(data.status, 'partial');
    assert.equal(data.sheet, '预算总览');
    assert.deepEqual(data.sheets, ['预算总览', '人力 表', '空表', '隐藏!表%']);
    assert.equal(data.worksheets.length, 4);
    const b2 = data.worksheets[0].rows[1].cells.find((cell) => cell.ref === 'B2');
    assert.equal(b2.formula, 'SUM(B3:B4)');
    assert.equal(b2.cachedValue, '156000');
    assert.match(data.content, /Q4 预算,156000/);
    assert.equal(data.rows, 4);
    assert.ok(data.warnings.some((warning) => warning.includes('空表')));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D2-1 安全边界：损坏 ZIP、缺 workbook、条目/解压/路径限制', () => {
  assert.throws(
    () => parseXlsx(Buffer.from('not a zip')),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
  assert.throws(
    () => parseXlsx(zipStored({ 'x.txt': 'x' })),
    (error) => error instanceof XlsxError && error.code === 'XLSX_WORKBOOK_MISSING',
  );
  assert.throws(
    () => parseXlsx(budgetWorkbook(), { limits: { maxEntries: 1 } }),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
  assert.throws(
    () => parseXlsx(budgetWorkbook(), { limits: { maxEntryBytes: 10 } }),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
  assert.throws(
    () => parseXlsx(zipStored({ '../evil.xml': 'x' })),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
  assert.throws(
    () => parseXlsx(zipStored({
      'xl/workbook.xml': '<workbook><sheets/></workbook>',
    }, { encryptedNames: ['xl/workbook.xml'] })),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
});

test('D2-1 安全边界：ZIP 声明小于真实解压体积时仍受实际输出上限保护', () => {
  const bomb = zipDeflatedWithDeclaredSize('xl/workbook.xml', 'x'.repeat(2048), 1);
  assert.throws(
    () => parseXlsx(bomb, { limits: { maxEntryBytes: 1024 } }),
    (error) => error instanceof XlsxError && error.code === 'XLSX_ZIP_INVALID',
  );
});

test('D2-1 限制：超过行数上限返回 partial，不伪造完整索引', () => {
  const parsed = parseXlsx(budgetWorkbook(), { maxRows: 2 });
  assert.equal(parsed.status, 'partial');
  assert.ok(parsed.warnings.some((warning) => warning.includes('2 行')));
  assert.ok(parsed.chunks.every((chunk) => chunk.startLine <= 2));
});
