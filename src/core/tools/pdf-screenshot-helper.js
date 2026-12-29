/**
 * Renders PDF pages into PNG images via local `pdftoppm` (poppler-utils)
 * so multimodal vision models can inspect rendered Office layouts page by page.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { resolveWorkspacePath } from './atomic-io.js';

function probePdftoppm() {
  return new Promise((resolve) => {
    execFile('pdftoppm', ['-v'], { timeout: 5000 }, (err) => resolve(!err));
  });
}

export function registerPdfScreenshotTools(registry) {
  registry.register({
    capability: 'verify.pdf_to_images',
    riskLevel: RISK_LEVELS.L0,
    description: '将排版复核 PDF 逐页渲染为 PNG 图片，供多模态视觉自检使用',
    async run(input, ctx) {
      const capability = 'verify.pdf_to_images';
      const available = await probePdftoppm();
      if (!available) {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未检测到 pdftoppm（Poppler），暂无法将 PDF 转为逐页 PNG 图片',
        });
      }

      const src = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const outDir = resolveWorkspacePath(ctx.workspaceRoot, input.outDir || '.startnight-verify/pages');
      await fs.mkdir(outDir.absPath, { recursive: true });

      const prefix = path.join(outDir.absPath, path.basename(src.absPath, path.extname(src.absPath)));
      const dpi = Math.min(Math.max(Number(input.dpi) || 144, 72), 300);
      const maxPages = Math.min(Math.max(Number(input.maxPages) || 6, 1), 20);

      await new Promise((resolve, reject) => {
        execFile(
          'pdftoppm',
          ['-png', '-r', String(dpi), '-f', '1', '-l', String(maxPages), src.absPath, prefix],
          { timeout: 60_000 },
          (err) => (err ? reject(err) : resolve()),
        );
      });

      const allFiles = await fs.readdir(outDir.absPath);
      const base = path.basename(prefix);
      const images = allFiles
        .filter((f) => f.startsWith(`${base}-`) && f.endsWith('.png'))
        .sort()
        .map((f) => path.posix.join(outDir.relPath.replace(/\\/g, '/'), f));

      return okResult({
        capability,
        verifyHints: [`已生成 ${images.length} 页视觉复核截图`],
        data: { images, dpi },
      });
    },
  });
}
