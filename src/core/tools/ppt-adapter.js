/**
 * PowerPoint (.pptx) generator adapter powered by lazy-loaded `pptxgenjs`.
 */

import { ERROR_CODES, RISK_LEVELS, errResult, okResult } from './contract.js';
import { createFileBackup, resolveWorkspacePath, writeFileAtomic } from './atomic-io.js';

export function registerPptTools(registry) {
  registry.register({
    capability: 'ppt.create_deck',
    riskLevel: RISK_LEVELS.L1,
    description: '根据结构化页面定义生成 .pptx 演示文稿（写前备份并原子落盘）',
    async run(input, ctx) {
      const capability = 'ppt.create_deck';
      let PptxGenJS;
      try {
        const mod = await import('pptxgenjs');
        PptxGenJS = mod.default || mod;
      } catch {
        return errResult({
          capability,
          code: ERROR_CODES.E_MISSING_DEPENDENCY,
          message: '未安装 pptxgenjs，请先运行 npm install pptxgenjs',
        });
      }

      const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, input.outputFile);
      const pptx = new PptxGenJS();
      if (input.title) pptx.title = String(input.title);
      if (input.layout) pptx.layout = String(input.layout);

      const slides = Array.isArray(input.slides) ? input.slides : [];
      for (const s of slides) {
        const slide = pptx.addSlide();
        if (s.title) {
          slide.addText(String(s.title), {
            x: 0.6,
            y: 0.4,
            w: 8.8,
            h: 0.6,
            fontSize: 24,
            bold: true,
          });
        }
        if (Array.isArray(s.bullets) && s.bullets.length) {
          slide.addText(
            s.bullets.map((b) => ({ text: String(b), options: { bullet: true } })),
            { x: 0.7, y: 1.3, w: 8.6, h: 4.0, fontSize: 16 },
          );
        } else if (s.body) {
          slide.addText(String(s.body), { x: 0.7, y: 1.3, w: 8.6, h: 4.0, fontSize: 16 });
        }
        if (s.notes) slide.addNotes(String(s.notes));
      }

      const buf = await pptx.write({ outputType: 'nodebuffer' });
      const backup = ctx.backupFn
        ? await ctx.backupFn(absPath)
        : await createFileBackup(absPath, ctx.backupDir);
      await writeFileAtomic(absPath, Buffer.from(buf));

      return okResult({
        capability,
        backupId: backup?.backupId,
        changedFiles: [{ path: relPath, summary: `生成 PPT（${slides.length} 页）` }],
        data: { slideCount: slides.length },
      });
    },
  });
}
