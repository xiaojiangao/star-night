/**
 * PDF tool adapter powered by `pdfjs-dist` (read) and `pdf-lib` (form fill).
 */

import fs from 'node:fs/promises';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';

export function registerPdfTools(registry) {
  registry.register({
    capability: 'pdf.read_pages',
    riskLevel: RISK_LEVELS.L0,
    description: '按页提取 PDF 文本内容与页码',
    async run(input, ctx) {
      const capability = 'pdf.read_pages';
      let pdfjs;
      try {
        pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 pdfjs-dist，请先运行 npm install pdfjs-dist',
        });
      }

      const { absPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const data = new Uint8Array(await fs.readFile(absPath));
      const doc = await pdfjs.getDocument({ data }).promise;
      const requested = Array.isArray(input.pages) && input.pages.length
        ? input.pages.filter((p) => p >= 1 && p <= doc.numPages)
        : Array.from({ length: doc.numPages }, (_, i) => i + 1);

      const maxChars = Math.min(Number(input.maxCharsPerPage) || 4000, 20000);
      const pages = [];
      for (const pageNum of requested) {
        const page = await doc.getPage(pageNum);
        const content = await page.getTextContent();
        const text = content.items.map((it) => it.str || '').join(' ').slice(0, maxChars);
        pages.push({ page: pageNum, text });
      }

      return okResult({
        capability,
        data: { pageCount: doc.numPages, pages },
      });
    },
  });

  registry.register({
    capability: 'pdf.fill_form',
    riskLevel: RISK_LEVELS.L1,
    description: '填充 PDF 表单字段并原子写回（写前自动备份）',
    async run(input, ctx) {
      const capability = 'pdf.fill_form';
      let pdfLib;
      try {
        pdfLib = await import('pdf-lib');
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 pdf-lib，请先运行 npm install pdf-lib',
        });
      }

      const src = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const out = resolveWorkspacePath(ctx.workspaceRoot, input.outputFile || input.file);
      const bytes = await fs.readFile(src.absPath);
      const pdfDoc = await pdfLib.PDFDocument.load(bytes);
      const form = pdfDoc.getForm();

      const fields = input.fields && typeof input.fields === 'object' ? input.fields : {};
      const filledFields = [];
      for (const [name, value] of Object.entries(fields)) {
        try {
          if (typeof value === 'boolean') {
            const cb = form.getCheckBox(name);
            if (value) cb.check();
            else cb.uncheck();
          } else {
            const tf = form.getTextField(name);
            tf.setText(String(value ?? ''));
          }
          filledFields.push(name);
        } catch {
          // skip unmatched field names and report in summary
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
        changedFiles: [{ path: out.relPath, summary: `已填充 ${filledFields.length} 个 PDF 表单字段` }],
        data: { filledFields },
      });
    },
  });
}
