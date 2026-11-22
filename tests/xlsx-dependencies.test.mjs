import test from 'node:test';
import assert from 'node:assert/strict';

import { parseXlsx } from '../src/core/xlsx.js';
import {
  buildFormulaDependencies,
  parseFormulaReferences,
} from '../src/core/xlsx-dependencies.js';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';

const sharedStrings = ['项目', '金额', 'Q4 预算', '人力'];

function workbook({ formula = 'SUM(B3:B4)', cached = '156000', extraSheet = false } = {}) {
  return makeXlsx({
    sharedStrings,
    sheets: [
      {
        name: '预算总览',
        rows: `
          <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
          <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>${formula}</f><v>${cached}</v></c></row>
          <row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>96000</v></c></row>
          <row r="4"><c r="A4" t="s"><v>2</v></c><c r="B4"><v>60000</v></c></row>`,
      },
      ...(extraSheet ? [{
        name: '人力',
        rows: '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>12</v></c></row>',
      }] : []),
    ],
  });
}

test('D2-R1：公式引用解析与不支持形式标记', () => {
  assert.deepEqual(parseFormulaReferences('SUM(B3:B4)'), {
    refs: [{
      sheetName: null,
      startRef: 'B3',
      endRef: 'B4',
      startRow: 3,
      endRow: 4,
    }],
    warnings: [],
  });
  const cross = parseFormulaReferences("SUM('人力 表'!B2:B3)");
  assert.equal(cross.refs[0].sheetName, '人力 表');
  assert.equal(cross.refs[0].startRef, 'B2');

  const named = parseFormulaReferences('SUM(MyRange)');
  assert.equal(named.refs.length, 0);
  assert.ok(named.warnings.some((warning) => warning.includes('命名区域')));

  const dynamic = parseFormulaReferences('INDIRECT("B3")');
  assert.ok(dynamic.warnings.some((warning) => warning.includes('动态')));
});

test('D2-R1：SUM(B3:B4) 补齐 B3/B4 行，保留缓存值', () => {
  const parsed = parseXlsx(workbook());
  const formula = parsed.worksheets[0].rows[1].cells.find((cell) => cell.ref === 'B2');
  assert.equal(formula.formula, 'SUM(B3:B4)');
  assert.equal(formula.cachedValue, '156000');
  const result = buildFormulaDependencies({
    parsed,
    item: { anchor: 'xlsx:预算总览!A2:B2', locator: 'xlsx:预算总览!A2:B2' },
  });
  assert.equal(result.formulaCount, 1);
  assert.deepEqual(result.dependencies.map((item) => item.chunk.anchor), [
    'xlsx:预算总览!A3:B3',
    'xlsx:预算总览!A4:B4',
  ]);
  assert.ok(result.dependencies[0].chunk.content.includes('96000'));
  assert.ok(result.dependencies[1].chunk.content.includes('60000'));
  assert.equal(formula.cachedValue, '156000');
});

test('D2-R1：范围上限、跨 Sheet 与缺失 Sheet', () => {
  const capped = buildFormulaDependencies({
    parsed: parseXlsx(workbook({ formula: 'SUM(B3:B100)' })),
    item: { anchor: 'xlsx:预算总览!A2:B2' },
    maxRows: 2,
  });
  assert.equal(capped.dependencies.length, 2);
  assert.ok(capped.warnings.some((warning) => warning.includes('超过 2 行')));

  const cross = buildFormulaDependencies({
    parsed: parseXlsx(workbook({ formula: "SUM('人力'!B2:B3)", extraSheet: true })),
    item: { anchor: 'xlsx:预算总览!A2:B2' },
  });
  assert.ok(cross.dependencies.some((item) => item.sheetName === '人力'
    && item.chunk.anchor === 'xlsx:人力!A2:B2'));

  const missing = buildFormulaDependencies({
    parsed: parseXlsx(workbook({ formula: "SUM('不存在'!B2:B3)" })),
    item: { anchor: 'xlsx:预算总览!A2:B2' },
  });
  assert.equal(missing.dependencies.length, 0);
  assert.ok(missing.warnings.some((warning) => warning.includes('不存在')));
});

test('D2-R1：缓存值与分项不一致时不覆盖缓存值', () => {
  const parsed = parseXlsx(workbook({ cached: '999' }));
  const formula = parsed.worksheets[0].rows[1].cells.find((cell) => cell.ref === 'B2');
  assert.equal(formula.cachedValue, '999');
  const result = buildFormulaDependencies({
    parsed,
    item: { anchor: 'xlsx:预算总览!A2:B2' },
  });
  assert.equal(result.dependencies.length, 2);
  assert.equal(formula.cachedValue, '999');
  assert.ok(result.dependencies[0].chunk.content.includes('96000'));
  assert.ok(result.dependencies[1].chunk.content.includes('60000'));
});

test('D2-R1：复杂公式无法解析时返回覆盖警告', () => {
  const parsed = parseXlsx(workbook({ formula: 'SUM(MyRange)' }));
  const result = buildFormulaDependencies({
    parsed,
    item: { anchor: 'xlsx:预算总览!A2:B2' },
  });
  assert.equal(result.dependencies.length, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('命名区域')));
});
