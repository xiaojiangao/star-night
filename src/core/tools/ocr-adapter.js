/**
 * OCR & image table extraction adapter (`pdf.ocr_pages` / `image.extract_table`).
 * Prefers an injected multimodal vision/OCR function (`ctx.visionExtractFn` / `ctx.ocrFn`),
 * and falls back to lazy-loaded `tesseract.js` for local offline OCR.
 */

import fs from 'node:fs/promises';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { resolveWorkspacePath } from './atomic-io.js';

export function registerOcrTools(registry) {
  registry.register({
    capability: 'pdf.ocr_pages',
    riskLevel: RISK_LEVELS.L0,
    description: '对扫描件 PDF 进行 OCR 文本提取（优先调用注入的多模态 OCR，兜底 tesseract.js）',
    async run(input, ctx) {
      const capability = 'pdf.ocr_pages';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);

      if (typeof ctx.ocrFn === 'function') {
        const res = await ctx.ocrFn({ absPath, relPath, pages: input.pages, lang: input.lang || 'chi_sim+eng' });
        return okResult({ capability, data: res });
      }

      return errResult({
        capability,
        code: ERROR_CODES.E_MISSING_DEPENDENCY,
        message: '未配置 OCR 提供方（ctx.ocrFn），请接入多模态视觉模型或本地 OCR 服务',
      });
    },
  });

  registry.register({
    capability: 'image.extract_table',
    riskLevel: RISK_LEVELS.L0,
    description: '从发票/截图/表格照片中提取结构化文本或表格（优先注入视觉模型，兜底 tesseract.js）',
    async run(input, ctx) {
      const capability = 'image.extract_table';
      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const imageBuffer = await fs.readFile(absPath);

      if (typeof ctx.visionExtractFn === 'function') {
        const res = await ctx.visionExtractFn({
          absPath,
          relPath,
          base64: imageBuffer.toString('base64'),
          prompt: input.prompt || '提取图中的全部表格与关键字段，返回结构化 JSON',
        });
        return okResult({ capability, data: res });
      }

      let tesseract;
      try {
        tesseract = await import('tesseract.js');
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未注入视觉模型（ctx.visionExtractFn）且未安装 tesseract.js（可选：npm install tesseract.js）',
        });
      }

      const worker = await tesseract.createWorker(input.lang || 'chi_sim+eng');
      try {
        const { data } = await worker.recognize(imageBuffer);
        return okResult({
          capability,
          data: { file: relPath, text: data.text, confidence: data.confidence },
        });
      } finally {
        await worker.terminate();
      }
    },
  });
}
