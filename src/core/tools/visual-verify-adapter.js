/**
 * Visual verification adapter for Office documents (.docx / .xlsx / .pptx).
 * Uses local LibreOffice headless (`soffice`) when available to render documents
 * into PDF for layout inspection without rebuilding from HTML.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { resolveWorkspacePath } from './atomic-io.js';

const SOFFICE_CANDIDATES = [
  'soffice',
  'libreoffice',
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
];

function probeBinary(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 5000 }, (err, stdout) => {
      if (err) resolve(null);
      else resolve({ bin, version: String(stdout || '').trim() });
    });
  });
}

export async function findLibreOffice() {
  for (const bin of SOFFICE_CANDIDATES) {
    const found = await probeBinary(bin);
    if (found) return found;
  }
  return null;
}

export function registerVisualVerifyTools(registry) {
  registry.register({
    capability: 'verify.detect_libreoffice',
    riskLevel: RISK_LEVELS.L0,
    description: '检测本机是否安装 LibreOffice headless（用于排版视觉复核与公式重算）',
    async run() {
      const capability = 'verify.detect_libreoffice';
      const found = await findLibreOffice();
      return okResult({
        capability,
        data: found
          ? { available: true, binary: found.bin, version: found.version }
          : { available: false, installHint: '安装 LibreOffice 后即可启用高保真 PDF/截图排版自检' },
      });
    },
  });

  registry.register({
    capability: 'verify.render_to_pdf',
    riskLevel: RISK_LEVELS.L0,
    description: '调用 LibreOffice headless 将 .docx / .xlsx / .pptx 渲染为 PDF 供排版复核',
    async run(input, ctx) {
      const capability = 'verify.render_to_pdf';
      const found = await findLibreOffice();
      if (!found) {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未检测到 LibreOffice（soffice），暂无法进行高保真 PDF 视觉渲染复核',
        });
      }

      const src = resolveWorkspacePath(ctx.workspaceRoot, input.file);
      const outDirRel = input.outDir || '.startnight-verify';
      const outDir = resolveWorkspacePath(ctx.workspaceRoot, outDirRel);
      await fs.mkdir(outDir.absPath, { recursive: true });

      await new Promise((resolve, reject) => {
        execFile(
          found.bin,
          ['--headless', '--convert-to', 'pdf', '--outdir', outDir.absPath, src.absPath],
          { timeout: Math.min(Number(input.timeoutMs) || 45_000, 120_000) },
          (err) => (err ? reject(err) : resolve()),
        );
      });

      const pdfName = `${path.basename(src.absPath, path.extname(src.absPath))}.pdf`;
      const pdfRel = path.posix.join(outDir.relPath.replace(/\\/g, '/'), pdfName);

      return okResult({
        capability,
        verifyHints: [`已渲染排版复核 PDF：${pdfRel}`],
        data: { pdfFile: pdfRel, sourceFile: src.relPath, renderer: found.version },
      });
    },
  });
}
