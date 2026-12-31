/**
 * Excel (.xlsx) template-preserving tool adapter powered by `exceljs`.
 * Lazy-loads `exceljs` so the module stays safe even before installing optional deps.
 */

import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseXlsx } from '../xlsx.js';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';
import {
  assessExcelPreserveRisk,
  checkFormulaIntegrity,
  checkMergedCellIntegrity,
} from './template-audit.js';

async function loadExcelJS(capability) {
  try {
    const mod = await import('exceljs');
    return { ExcelJS: mod.default || mod };
  } catch {
    return {
      error: errResult({
        capability,
        code: ERROR_CODES.E_MISSING_DEPENDENCY,
        message: '未安装 exceljs，请先运行 npm install exceljs',
      }),
    };
  }
}

function countFormulas(ws) {
  let count = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      if (cell.value && typeof cell.value === 'object' && 'formula' in cell.value) {
        count += 1;
      }
    });
  });
  return count;
}

function countMerged(ws) {
  return Array.isArray(ws.model?.merges) ? ws.model.merges.length : 0;
}

function cloneRowStyle(sourceRow, targetRow, maxCol) {
  if (sourceRow.height) targetRow.height = sourceRow.height;
  for (let col = 1; col <= maxCol; col += 1) {
    const srcCell = sourceRow.getCell(col);
    const dstCell = targetRow.getCell(col);
    if (srcCell.style && Object.keys(srcCell.style).length > 0) {
      dstCell.style = JSON.parse(JSON.stringify(srcCell.style));
    }
    if (srcCell.numFmt) {
      dstCell.numFmt = srcCell.numFmt;
    }
  }
}

/**
 * Dependency-free, bounded XLSX read path for production ToolRuntime.
 * Uses StarNight's hardened ZIP/XLSX parser rather than loading ExcelJS.
 */
export async function readExcelRange(input = {}, ctx = {}) {
  const file = typeof input.path === 'string' ? input.path : input.file;
  if (typeof file !== 'string' || !file.trim()) {
    throw Object.assign(new Error('Excel 文件路径不能为空。'), { code: ERROR_CODES.E_INVALID_INPUT });
  }
  if (typeof ctx.workspaceRoot !== 'string' || !ctx.workspaceRoot) {
    throw new Error('Excel reader requires a project workspace root.');
  }
  const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, file);
  const buffer = await fs.readFile(absPath, { signal: ctx.signal });
  const maxRows = Math.min(Math.max(1, Number(input.maxRows) || 200), 1000);
  const maxCols = Math.min(Math.max(1, Number(input.maxCols) || 100), 100);
  const parsed = parseXlsx(buffer, { maxRows, maxCols });
  const selected = input.sheet
    ? parsed.worksheets.find((sheet) => sheet.name === input.sheet || sheet.key === input.sheet)
    : parsed.worksheets[0];
  if (!selected) {
    throw Object.assign(new Error(`未找到工作表：${input.sheet || '(default)'}`), { code: 'INVALID_RANGE' });
  }
  const valuesOf = (row) => {
    const width = row.cells.reduce((max, cell) => Math.max(max, cell.col + 1), 0);
    const values = Array(width).fill('');
    for (const cell of row.cells) values[cell.col] = String(cell.value ?? '');
    return values;
  };
  const rows = selected.rows ?? [];
  const allFormulaCells = rows.flatMap((row) => row.cells
    .filter((cell) => typeof cell.formula === 'string' && cell.formula)
    .map((cell) => ({ cell: cell.ref, formula: cell.formula })));
  const formulaCells = allFormulaCells.slice(0, 10000);
  const warnings = (parsed.warnings ?? []).slice(0, 200);
  if (allFormulaCells.length > formulaCells.length) warnings.push('公式单元格列表已截断');
  return {
    path: relPath,
    sheets: parsed.sheets,
    activeSheet: selected.name,
    headers: rows[0] ? valuesOf(rows[0]) : [],
    rows: rows.slice(1).map(valuesOf),
    totalRows: selected.rowCount ?? rows.length,
    formulaCells,
    warnings,
    truncated: parsed.status !== 'ready' || allFormulaCells.length > formulaCells.length,
    contentHash: `sha256:${createHash('sha256').update(buffer).digest('hex')}`,
  };
}

export function registerExcelTools(registry) {
  registry.register({
    capability: 'table.read_range',
    riskLevel: RISK_LEVELS.L0,
    description: '读取 Excel 工作簿的工作表列表、表头、数据行与公式单元格位置',
    async run(input, ctx) {
      const capability = 'table.read_range';
      const { ExcelJS, error } = await loadExcelJS(capability);
      if (error) return error;

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(absPath);

      const sheets = wb.worksheets.map((s) => s.name);
      const ws = input.sheet ? wb.getWorksheet(input.sheet) : wb.worksheets[0];
      if (!ws) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: `未找到工作表：${input.sheet || '(default)'}`,
        });
      }

      const maxRows = Math.min(Number(input.maxRows) || 200, 1000);
      const rows = [];
      const formulaCells = [];
      ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber > maxRows) return;
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        row.eachCell({ includeEmpty: false }, (cell) => {
          if (cell.value && typeof cell.value === 'object' && 'formula' in cell.value) {
            formulaCells.push({ cell: cell.address, formula: cell.value.formula });
          }
        });
        rows.push(vals);
      });

      const risk = assessExcelPreserveRisk({
        filePath: relPath,
        hasCharts: Array.isArray(ws.getImages?.()) && ws.getImages().length > 0,
      });

      return okResult({
        capability,
        preserveRisk: risk.preserveRisk,
        warnings: risk.warnings,
        data: {
          sheets,
          activeSheet: ws.name,
          headers: rows[0] || [],
          rows: rows.slice(1),
          totalRows: ws.rowCount,
          formulaCells,
        },
      });
    },
  });

  registry.register({
    capability: 'table.write_cells',
    riskLevel: RISK_LEVELS.L1,
    description: '按单元格写入值或公式（默认保护既有公式单元格，写前自动快照并原子落盘）',
    async run(input, ctx) {
      const capability = 'table.write_cells';
      const { ExcelJS, error } = await loadExcelJS(capability);
      if (error) return error;

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(absPath);

      const ws = input.sheet ? wb.getWorksheet(input.sheet) : wb.worksheets[0];
      if (!ws) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: `未找到工作表：${input.sheet || '(default)'}`,
        });
      }

      const updates = Array.isArray(input.updates) ? input.updates : [];
      const allowOverwriteFormula = Boolean(input.allowOverwriteFormula);
      const beforeFormulas = countFormulas(ws);
      const beforeMerged = countMerged(ws);

      for (const u of updates) {
        const cell = ws.getCell(u.cell);
        const isFormula = cell.value && typeof cell.value === 'object' && 'formula' in cell.value;
        if (isFormula && !allowOverwriteFormula) {
          return errResult({
            capability,
            code: ERROR_CODES.E_FORMULA_PROTECTED,
            message: `单元格 ${ws.name}!${u.cell} 包含公式，已阻止覆盖（如需覆盖请显式传 allowOverwriteFormula: true）`,
          });
        }
        if (u.formula !== undefined) {
          cell.value = { formula: String(u.formula).replace(/^=/, '') };
        } else {
          cell.value = u.value;
        }
      }

      const afterFormulas = countFormulas(ws);
      const afterMerged = countMerged(ws);
      const formulaCheck = checkFormulaIntegrity(beforeFormulas, afterFormulas, allowOverwriteFormula);
      const mergedCheck = checkMergedCellIntegrity(beforeMerged, afterMerged);
      const risk = assessExcelPreserveRisk({ filePath: relPath });

      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);

      const outBuffer = await wb.xlsx.writeBuffer();
      await writeFileAtomic(absPath, Buffer.from(outBuffer));

      return okResult({
        capability,
        backupId: backup?.backupId,
        preserveRisk: risk.preserveRisk,
        warnings: risk.warnings,
        verifyHints: [...formulaCheck.hints, mergedCheck.hint],
        changedFiles: [
          {
            path: relPath,
            summary: `更新 ${ws.name} 中 ${updates.length} 个单元格`,
            locator: updates[0]?.cell ? `${ws.name}!${updates[0].cell}` : ws.name,
          },
        ],
        data: { updatedCount: updates.length, sheet: ws.name },
      });
    },
  });

  registry.register({
    capability: 'table.upsert_rows',
    riskLevel: RISK_LEVELS.L1,
    description: '按主键更新或追加行，自动从模板样本行深拷贝样式与数字格式',
    async run(input, ctx) {
      const capability = 'table.upsert_rows';
      const { ExcelJS, error } = await loadExcelJS(capability);
      if (error) return error;

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(absPath);

      const ws = input.sheet ? wb.getWorksheet(input.sheet) : wb.worksheets[0];
      if (!ws) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: `未找到工作表：${input.sheet || '(default)'}`,
        });
      }

      const headerRow = ws.getRow(Number(input.headerRow) || 1);
      const headers = [];
      headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        headers[colNumber] = String(cell.value ?? '').trim();
      });

      const keyColIdx = headers.findIndex((h) => h === input.keyColumn);
      if (keyColIdx < 1) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: `未找到主键列：${input.keyColumn}`,
        });
      }

      const templateRowIdx = Number(input.templateRow) || Math.min((Number(input.headerRow) || 1) + 1, ws.rowCount);
      const templateRow = ws.getRow(templateRowIdx);
      const maxCol = Math.max(headers.length - 1, templateRow.cellCount || 1);
      const beforeFormulas = countFormulas(ws);
      const beforeMerged = countMerged(ws);

      const indexByKey = new Map();
      ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber <= (Number(input.headerRow) || 1)) return;
        const keyVal = row.getCell(keyColIdx).value;
        if (keyVal !== null && keyVal !== undefined && String(keyVal) !== '') {
          indexByKey.set(String(keyVal), rowNumber);
        }
      });

      let inserted = 0;
      let updated = 0;
      const incoming = Array.isArray(input.rows) ? input.rows : [];
      for (const item of incoming) {
        const key = String(item[input.keyColumn] ?? '');
        if (!key) continue;
        let row;
        if (indexByKey.has(key)) {
          row = ws.getRow(indexByKey.get(key));
          updated += 1;
        } else {
          row = ws.getRow(ws.rowCount + 1);
          cloneRowStyle(templateRow, row, maxCol);
          indexByKey.set(key, row.number);
          inserted += 1;
        }
        for (let col = 1; col <= maxCol; col += 1) {
          const h = headers[col];
          if (h && Object.prototype.hasOwnProperty.call(item, h)) {
            row.getCell(col).value = item[h];
          }
        }
        row.commit();
      }

      const risk = assessExcelPreserveRisk({ filePath: relPath });
      const formulaCheck = checkFormulaIntegrity(beforeFormulas, countFormulas(ws), false);
      const mergedCheck = checkMergedCellIntegrity(beforeMerged, countMerged(ws));

      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);

      // Ensure directory exists before atomic write
      await fs.access(absPath);
      const outBuffer = await wb.xlsx.writeBuffer();
      await writeFileAtomic(absPath, Buffer.from(outBuffer));

      return okResult({
        capability,
        backupId: backup?.backupId,
        preserveRisk: risk.preserveRisk,
        warnings: risk.warnings,
        verifyHints: [
          `已按样本行第 ${templateRowIdx} 行克隆样式与数字格式`,
          ...formulaCheck.hints,
          mergedCheck.hint,
        ],
        changedFiles: [
          {
            path: relPath,
            summary: `${ws.name} 新增 ${inserted} 行、更新 ${updated} 行`,
            locator: ws.name,
          },
        ],
        data: { inserted, updated, sheet: ws.name },
      });
    },
  });
}
