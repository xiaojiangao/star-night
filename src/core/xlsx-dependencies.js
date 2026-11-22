import { parseXlsxLocator } from './xlsx.js';

const MAX_REFERENCE_ROWS = 40;
const MAX_DEPENDENCY_ROWS = 80;
const UNSUPPORTED_FORMULA = /\b(?:INDIRECT|OFFSET|GETPIVOTDATA|WEBSERVICE|HYPERLINK)\s*\(/i;

function refInfo(ref) {
  const match = /^([A-Z]+)(\d+)$/i.exec(String(ref ?? '').replace(/\$/g, ''));
  if (!match) return null;
  let col = 0;
  for (const char of match[1].toUpperCase()) {
    col = col * 26 + (char.charCodeAt(0) - 64);
  }
  return { row: Number(match[2]), col: col - 1 };
}

function decodeSheetName(value) {
  return String(value ?? '').replace(/''/g, "'");
}

/**
 * Extract direct cell/range references from an Excel formula. This is
 * intentionally a dependency scanner, not a formula evaluator.
 */
export function parseFormulaReferences(formula) {
  const text = String(formula ?? '');
  const refs = [];
  const warnings = [];
  if (UNSUPPORTED_FORMULA.test(text)) {
    warnings.push('公式包含不支持的动态/外部引用');
  }
  const pattern = /(?:(?:'((?:[^']|'')+)'|([A-Za-z0-9_一-鿿.]+))!)?\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?/g;
  for (const match of text.matchAll(pattern)) {
    const sheetName = decodeSheetName(match[1] ?? match[2] ?? '');
    const start = refInfo(`${match[3]}${match[4]}`);
    const end = refInfo(`${match[5] ?? match[3]}${match[6] ?? match[4]}`);
    if (!start || !end) continue;
    refs.push({
      sheetName: sheetName || null,
      startRef: `${match[3].toUpperCase()}${start.row}`,
      endRef: `${(match[5] ?? match[3]).toUpperCase()}${end.row}`,
      startRow: Math.min(start.row, end.row),
      endRow: Math.max(start.row, end.row),
    });
  }
  if (!refs.length && !warnings.length) {
    warnings.push('公式没有可解析的单元格引用（可能是命名区域）');
  }
  return { refs, warnings };
}

function findSheet(parsed, name, current) {
  if (!name) return current;
  return parsed.worksheets.find((sheet) => sheet.name === name || sheet.key === name) ?? null;
}

function rowChunks(parsed, sheet, rowNumber) {
  return parsed.chunks.filter((chunk) => (
    chunk.headingPath === sheet.name
    && chunk.startLine === rowNumber
  ));
}

/**
 * Find cells/rows directly referenced by formulas in a retrieved XLSX row.
 * The caller decides how to attach the returned rows to evidence.
 */
export function buildFormulaDependencies({
  parsed,
  item,
  existingAnchors = new Set(),
  maxRows = MAX_REFERENCE_ROWS,
  maxEvidence = MAX_DEPENDENCY_ROWS,
}) {
  const locator = parseXlsxLocator(item?.anchor || item?.locator);
  if (!locator) {
    return { dependencies: [], warnings: ['XLSX anchor 无法解析'], formulaCount: 0 };
  }
  const sheet = findSheet(parsed, locator.sheetKey, null);
  if (!sheet) {
    return { dependencies: [], warnings: ['公式所在 Sheet 未找到'], formulaCount: 0 };
  }
  const start = refInfo(locator.startRef);
  const end = refInfo(locator.endRef);
  if (!start || !end) {
    return { dependencies: [], warnings: ['XLSX 单元格范围无法解析'], formulaCount: 0 };
  }
  const formulaCells = [];
  for (const row of sheet.rows) {
    if (row.row < Math.min(start.row, end.row) || row.row > Math.max(start.row, end.row)) continue;
    for (const cell of row.cells) {
      if (cell.formula) formulaCells.push(cell);
    }
  }
  if (!formulaCells.length) {
    return { dependencies: [], warnings: [], formulaCount: 0 };
  }

  const warnings = [];
  const dependencies = [];
  const seenAnchors = new Set(existingAnchors);
  const seenDependency = new Set();
  for (const formulaCell of formulaCells) {
    const parsedRefs = parseFormulaReferences(formulaCell.formula);
    warnings.push(...parsedRefs.warnings.map((warning) => `${formulaCell.ref}：${warning}`));
    for (const ref of parsedRefs.refs) {
      const targetSheet = findSheet(parsed, ref.sheetName, sheet);
      if (!targetSheet) {
        warnings.push(`${formulaCell.ref}：引用 Sheet「${ref.sheetName}」不存在`);
        continue;
      }
      const startRow = ref.startRow;
      const endRow = ref.endRow;
      const totalRows = endRow - startRow + 1;
      const cappedEnd = Math.min(endRow, startRow + maxRows - 1);
      if (totalRows > maxRows) {
        warnings.push(`${formulaCell.ref}：依赖范围 ${ref.startRef}:${ref.endRef} 超过 ${maxRows} 行，仅补充前 ${maxRows} 行`);
      }
      for (let rowNumber = startRow; rowNumber <= cappedEnd; rowNumber += 1) {
        if (dependencies.length >= maxEvidence) {
          warnings.push(`${formulaCell.ref}：补充证据超过 ${maxEvidence} 行，已截断`);
          break;
        }
        if (targetSheet === sheet && rowNumber === formulaCell.row) continue;
        for (const chunk of rowChunks(parsed, targetSheet, rowNumber)) {
          if (seenAnchors.has(chunk.anchor) || seenDependency.has(chunk.anchor)) continue;
          seenDependency.add(chunk.anchor);
          dependencies.push({
            sheetName: targetSheet.name,
            row: rowNumber,
            chunk,
            formulaCellRef: formulaCell.ref,
          });
        }
      }
    }
  }
  return {
    dependencies,
    warnings: [...new Set(warnings)],
    formulaCount: formulaCells.length,
    formulaCells,
  };
}
