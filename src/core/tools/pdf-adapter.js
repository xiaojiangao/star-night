/**
 * PDF tool adapter powered by `pdfjs-dist` (read) and `pdf-lib` (form fill).
 */

import fs from 'node:fs/promises';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';

export const PDF_LIMITS = Object.freeze({
  maxFileBytes: 128 * 1024 * 1024,
  maxPagesPerRead: 100,
  defaultPagesPerRead: 20,
  maxCharsPerPage: 20_000,
  defaultTotalChars: 200_000,
  maxTotalChars: 400_000,
  maxFormFields: 100,
  maxFormFieldNameChars: 256,
  maxFormFieldValueChars: 10_000,
});

export function normalizePdfReadRequest(input = {}, pageCount = 0) {
  const requested = Array.isArray(input.pages) && input.pages.length > 0;
  const maxPages = Math.min(
    Math.max(Math.trunc(Number(input.maxPages) || PDF_LIMITS.defaultPagesPerRead), 1),
    PDF_LIMITS.maxPagesPerRead,
  );
  const pages = requested
    ? [...new Set(input.pages.filter((page) => Number.isSafeInteger(page) && page >= 1 && page <= pageCount))].slice(0, maxPages)
    : Array.from({ length: Math.min(pageCount, maxPages) }, (_, index) => index + 1);
  const maxCharsPerPage = Math.min(
    Math.max(Math.trunc(Number(input.maxCharsPerPage) || 4000), 1),
    PDF_LIMITS.maxCharsPerPage,
  );
  const maxTotalChars = Math.min(
    Math.max(Math.trunc(Number(input.maxTotalChars) || PDF_LIMITS.defaultTotalChars), 1),
    PDF_LIMITS.maxTotalChars,
  );
  return {
    pages,
    maxCharsPerPage,
    maxTotalChars,
    truncated: pages.length < (requested
      ? new Set(input.pages.filter((page) => Number.isSafeInteger(page) && page >= 1 && page <= pageCount)).size
      : pageCount),
  };
}

function validatePdfFileSize(stat) {
  if (stat.size > PDF_LIMITS.maxFileBytes) {
    const error = new Error(`PDF 文件超过读取上限（${PDF_LIMITS.maxFileBytes} bytes）。`);
    error.code = 'PDF_FILE_TOO_LARGE';
    throw error;
  }
}

export function normalizePdfFormFields(input = {}) {
  const source = input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields)
    ? Object.entries(input.fields)
    : [];
  if (source.length > PDF_LIMITS.maxFormFields) {
    const error = new Error('表单字段数超过上限（' + PDF_LIMITS.maxFormFields + '）。');
    error.code = 'PDF_FORM_FIELDS_TOO_MANY';
    throw error;
  }
  for (const [name, value] of source) {
    if (!name.trim() || name.length > PDF_LIMITS.maxFormFieldNameChars) {
      const error = new Error('表单字段名称为空或超过长度限制。');
      error.code = 'PDF_FORM_FIELD_NAME_INVALID';
      throw error;
    }
    if (typeof value !== 'string' && typeof value !== 'boolean') {
      const error = new Error('PDF 表单字段值只允许字符串或布尔值。');
      error.code = 'PDF_FORM_FIELD_VALUE_INVALID';
      throw error;
    }
    if (typeof value === 'string' && value.length > PDF_LIMITS.maxFormFieldValueChars) {
      const error = new Error('表单字段值超过长度限制。');
      error.code = 'PDF_FORM_FIELD_VALUE_TOO_LONG';
      throw error;
    }
  }
  return source;
}

export function registerPdfTools(registry, {
  pdfjsLoader = () => import('pdfjs-dist/legacy/build/pdf.mjs'),
  pdfLibLoader = () => import('pdf-lib'),
} = {}) {
  registry.register({
    capability: 'pdf.read_pages',
    riskLevel: RISK_LEVELS.L0,
    description: '按页提取 PDF 文本内容与页码（受文件大小、页数和输出字符预算限制）',
    async run(input, ctx) {
      const capability = 'pdf.read_pages';
      let pdfjs;
      try {
        pdfjs = await pdfjsLoader();
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 pdfjs-dist，请先安装 PDF 读取依赖',
        });
      }

      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const stat = await fs.stat(absPath);
      try {
        validatePdfFileSize(stat);
      } catch (error) {
        return errResult({ capability, code: ERROR_CODES.E_INVALID_INPUT, message: error.message });
      }
      const data = new Uint8Array(await fs.readFile(absPath));
      const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
      try {
        const request = normalizePdfReadRequest(input, doc.numPages);
        const pages = [];
        let remainingChars = request.maxTotalChars;
        let contentTruncated = false;
        for (const pageNum of request.pages) {
          if (remainingChars <= 0) {
            contentTruncated = true;
            break;
          }
          const page = await doc.getPage(pageNum);
          const content = await page.getTextContent();
          const rawText = content.items.map((item) => item.str || '').join(' ');
          const allowedChars = Math.min(request.maxCharsPerPage, remainingChars);
          const text = rawText.slice(0, allowedChars);
          if (rawText.length > allowedChars) contentTruncated = true;
          pages.push({ page: pageNum, text });
          remainingChars -= text.length;
        }
        const outputTruncated = request.truncated || contentTruncated
          || pages.length < request.pages.length;
        return okResult({
          capability,
          data: { pageCount: doc.numPages, pages, truncated: outputTruncated },
          warnings: outputTruncated ? ['PDF 输出受页数或字符预算限制，未提取全部请求内容。'] : [],
        });
      } finally {
        await doc.destroy?.();
      }
    },
  });

  registry.register({
    capability: 'pdf.fill_form',
    riskLevel: RISK_LEVELS.L1,
    description: '填充 PDF 表单字段并原子写回（写前自动备份）',
    async run(input, ctx) {
      const capability = 'pdf.fill_form';
      let fields;
      try {
        // Reject malformed or excessive input before loading the parser or
        // materializing the PDF in memory.
        fields = normalizePdfFormFields(input);
      } catch (error) {
        return errResult({
          capability,
          code: ERROR_CODES.E_INVALID_INPUT,
          message: error.message,
        });
      }

      let pdfLib;
      try {
        pdfLib = await pdfLibLoader();
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 pdf-lib，请先安装 PDF 表单依赖',
        });
      }

      const src = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const out = resolveWorkspacePath(ctx.workspaceRoot, input.outputFile || input.file);
      const stat = await fs.stat(src.absPath);
      try {
        validatePdfFileSize(stat);
      } catch (error) {
        return errResult({ capability, code: ERROR_CODES.E_INVALID_INPUT, message: error.message });
      }
      const bytes = await fs.readFile(src.absPath);
      const pdfDoc = await pdfLib.PDFDocument.load(bytes);
      const form = pdfDoc.getForm();

      const filledFields = [];
      for (const [name, value] of fields) {
        try {
          if (typeof value === 'boolean') {
            const checkbox = form.getCheckBox(name);
            if (value) checkbox.check();
            else checkbox.uncheck();
          } else {
            form.getTextField(name).setText(value);
          }
          filledFields.push(name);
        } catch {
          // Skip unmatched field names and report only fields actually filled.
        }
      }

      const backup = ctx.backupFn
        ? await ctx.backupFn(out.absPath)
        : await createFileBackup(out.absPath, ctx.backupDir);
      const saved = await pdfDoc.save();
      await writeFileAtomic(out.absPath, Buffer.from(saved));

      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: out.relPath,         changedFiles: [{ path: out.relPath, summary: '已填充 ' + filledFields.length + ' 个 PDF 表单字段' }],
        data: { filledFields },
      });
    },
  });
}
