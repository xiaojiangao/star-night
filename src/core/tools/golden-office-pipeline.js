/**
 * End-to-end "Golden Office Pipeline" orchestrator:
 *   1. Extract source data (`browser.extract_page` or `csv.read`)
 *   2. Upsert into Excel template preserving sample row styles (`table.upsert_rows`)
 *   3. Audit formulas & cached errors (`table.recalculate_check`)
 *   4. Fill Word template preserving XML layout (`doc.replace_placeholders`)
 *   5. Optional LibreOffice visual PDF render (`verify.render_to_pdf`)
 *
 * Supports `SteeringController` mid-run instructions, safe retry, and returns all
 * `backupIds` so the UI can offer one-click rollback across every modified file.
 */

import { runWithRetry } from './steering-runner.js';

export async function runOfficeGoldenPipeline({
  bridge,
  ctx = {},
  steering,
  onStep,
  config = {},
}) {
  const stepResults = [];
  const backupIds = [];
  const changedFiles = [];

  async function execStep(id, label, capability, input, { optional = false } = {}) {
    if (steering?.isAborted) {
      return { ok: false, aborted: true, id, label };
    }
    const steered = steering?.consumePending?.() || [];
    onStep?.({ id, label, status: 'running', steered });

    const res = await runWithRetry(
      () => bridge.invoke(capability, input, ctx),
      { maxRetries: 1, steering },
    );

    if (res?.backupId) backupIds.push(res.backupId);
    if (Array.isArray(res?.changedFiles)) changedFiles.push(...res.changedFiles);

    stepResults.push({ id, label, capability, ok: Boolean(res?.ok), result: res });
    onStep?.({
      id,
      label,
      status: res?.ok ? 'done' : optional ? 'pending' : 'error',
      detail: res?.error?.message || res?.verifyHints?.[0],
    });
    return res;
  }

  // Step 1: Extract data
  if (config.sourceUrl) {
    const r1 = await execStep('extract', '提取网页数据', 'browser.extract_page', {
      tabId: config.browserTabId,
      mode: config.extractMode || 'table',
    });
    if (!r1?.ok) return { ok: false, stepResults, backupIds, changedFiles };
  } else if (config.sourceCsv) {
    const r1 = await execStep('extract', '读取数据源表格', 'csv.read', { file: config.sourceCsv });
    if (!r1?.ok) return { ok: false, stepResults, backupIds, changedFiles };
  }

  // Step 2: Excel template upsert (style cloned from templateRow)
  if (config.excelFile && config.excelKeyColumn && Array.isArray(config.excelRows)) {
    const r2 = await execStep('excel-upsert', '按模板样式更新 Excel', 'table.upsert_rows', {
      file: config.excelFile,
      sheet: config.excelSheet,
      keyColumn: config.excelKeyColumn,
      rows: config.excelRows,
      templateRow: config.excelTemplateRow,
    });
    if (!r2?.ok) return { ok: false, stepResults, backupIds, changedFiles };

    // Step 3: Formula integrity audit
    await execStep('excel-check', '检查公式错误与缓存值', 'table.recalculate_check', {
      file: config.excelFile,
      sheet: config.excelSheet,
    }, { optional: true });
  }

  // Step 4: Word template XML-preserving replacement
  if (config.wordTemplate && config.wordValues) {
    const r4 = await execStep('word-fill', '按模板保真生成 Word', 'doc.replace_placeholders', {
      templateFile: config.wordTemplate,
      outputFile: config.wordOutput || config.wordTemplate,
      values: config.wordValues,
    });
    if (!r4?.ok) return { ok: false, stepResults, backupIds, changedFiles };

    // Step 5: Optional LibreOffice PDF visual check
    if (config.renderVerifyPdf !== false) {
      await execStep('visual-pdf', '渲染 PDF 排版复核稿', 'verify.render_to_pdf', {
        file: config.wordOutput || config.wordTemplate,
      }, { optional: true });
    }
  }

  return { ok: true, stepResults, backupIds, changedFiles };
}
