/**
 * Lightweight template fidelity & post-write format integrity checks
 * for Word (.docx) and Excel (.xlsx) adapters.
 */

const PLACEHOLDER_RE = /\{\{\s*[^{}]+?\s*\}\}/g;

export function findLeftoverPlaceholders(text) {
  if (!text || typeof text !== 'string') return [];
  const matches = text.match(PLACEHOLDER_RE) || [];
  return [...new Set(matches.map((m) => m.trim()))];
}

export function assessExcelPreserveRisk({
  filePath = '',
  hasMacros = false,
  hasPivotTables = false,
  hasCharts = false,
  hasConditionalFormatting = false,
} = {}) {
  const lower = String(filePath).toLowerCase();
  const isMacroExt = lower.endsWith('.xlsm') || lower.endsWith('.xltm');
  if (isMacroExt || hasMacros || hasPivotTables) {
    return {
      preserveRisk: 'high',
      warnings: [
        isMacroExt || hasMacros ? '检测到宏工作簿（.xlsm），建议保留副本并在桌面 Excel 复核' : null,
        hasPivotTables ? '检测到数据透视表，纯 JS 回写可能影响透视表刷新状态' : null,
      ].filter(Boolean),
    };
  }
  if (hasCharts || hasConditionalFormatting) {
    return {
      preserveRisk: 'medium',
      warnings: [
        hasCharts ? '检测到内嵌图表，写后请抽检图表数据范围与样式' : null,
        hasConditionalFormatting ? '检测到条件格式，写后请抽检高亮规则' : null,
      ].filter(Boolean),
    };
  }
  return { preserveRisk: 'low', warnings: [] };
}

export function checkFormulaIntegrity(beforeCount, afterCount, allowOverwriteFormula = false) {
  const hints = [];
  let ok = true;
  if (afterCount < beforeCount && !allowOverwriteFormula) {
    ok = false;
    hints.push(`公式数量减少（${beforeCount} → ${afterCount}），已触发公式保护`);
  } else if (afterCount < beforeCount) {
    hints.push(`公式数量减少（${beforeCount} → ${afterCount}），因显式允许覆盖而放行`);
  } else {
    hints.push(`公式数量保持完整（${afterCount} 个）`);
  }
  return { ok, hints };
}

export function checkMergedCellIntegrity(beforeCount, afterCount) {
  if (afterCount < beforeCount) {
    return {
      ok: false,
      hint: `合并单元格数量减少（${beforeCount} → ${afterCount}），请核验排版`,
    };
  }
  return {
    ok: true,
    hint: `合并单元格结构保持完整（${afterCount} 处）`,
  };
}
