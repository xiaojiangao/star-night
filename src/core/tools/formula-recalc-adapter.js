/**
 * Excel formula error & recalculation audit tool.
 * Scans cached formula errors (`#REF!`, `#DIV/0!`, `#VALUE!`, `#NAME?`, `#N/A`, `#NUM!`)
 * via lazy-loaded `exceljs`, and optionally flags sheets needing HyperFormula/LibreOffice recalc.
 */

import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { resolveWorkspacePath } from './atomic-io.js';

const EXCEL_ERROR_TOKENS = new Set(['#REF!', '#DIV/0!', '#VALUE!', '#NAME?', '#N/A', '#NUM!', '#NULL!']);

export function registerFormulaRecalcTools(registry) {
  registry.register({
    capability: 'table.recalculate_check',
    riskLevel: RISK_LEVELS.L0,
    description: '扫描 Excel 工作簿公式数量、未缓存结果与 #REF!/#DIV/0!/#VALUE! 等错误单元格',
    async run(input, ctx) {
      const capability = 'table.recalculate_check';
      let ExcelJS;
      try {
        const mod = await import('exceljs');
        ExcelJS = mod.default || mod;
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 exceljs，请先运行 npm install exceljs',
        });
      }

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(absPath);

      const targetSheets = input.sheet
        ? [wb.getWorksheet(input.sheet)].filter(Boolean)
        : wb.worksheets;

      let totalFormulas = 0;
      const missingCache = [];
      const errorCells = [];

      for (const ws of targetSheets) {
        ws.eachRow({ includeEmpty: false }, (row) => {
          row.eachCell({ includeEmpty: false }, (cell) => {
            const val = cell.value;
            if (val && typeof val === 'object' && 'formula' in val) {
              totalFormulas += 1;
              if (val.result === undefined || val.result === null) {
                missingCache.push(`${ws.name}!${cell.address}`);
              } else if (
                typeof val.result === 'object' &&
                val.result?.error &&
                EXCEL_ERROR_TOKENS.has(val.result.error)
              ) {
                errorCells.push({ cell: `${ws.name}!${cell.address}`, error: val.result.error, formula: val.formula });
              } else if (typeof val.result === 'string' && EXCEL_ERROR_TOKENS.has(val.result)) {
                errorCells.push({ cell: `${ws.name}!${cell.address}`, error: val.result, formula: val.formula });
              }
            }
          });
        });
      }

      const verifyHints = [
        `共检查 ${targetSheets.length} 个工作表，包含 ${totalFormulas} 个公式`,
        errorCells.length === 0
          ? '未发现公式计算错误（#REF!/#DIV/0!/#VALUE! 等）'
          : `发现 ${errorCells.length} 个公式错误单元格，请检查：${errorCells.slice(0, 5).map((e) => `${e.cell}(${e.error})`).join(', ')}`,
      ];
      if (missingCache.length > 0) {
        verifyHints.push(`有 ${missingCache.length} 个公式缺少缓存值，建议用 LibreOffice / HyperFormula 重算一次`);
      }

      return okResult({
        capability,
        preserveRisk: errorCells.length > 0 ? 'high' : missingCache.length > 0 ? 'medium' : 'low',
        verifyHints,
        data: {
          file: relPath,
          totalFormulas,
          errorCells,
          missingCacheCount: missingCache.length,
          missingCacheSample: missingCache.slice(0, 20),
        },
      });
    },
  });
}
