import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';

import { resolveWorkspacePath } from './atomic-io.js';
import { parsePptx } from '../pptx.js';

/** Read-only PPTX text extraction through StarNight's bounded built-in parser. */
export async function readPptxSlides(input = {}, ctx = {}) {
  const file = typeof input.path === 'string' ? input.path : input.file;
  if (typeof file !== 'string' || !file.trim()) {
    throw Object.assign(new Error('PowerPoint 文件路径不能为空。'), { code: 'E_INVALID_INPUT' });
  }
  if (typeof ctx.workspaceRoot !== 'string' || !ctx.workspaceRoot) {
    throw new Error('PPTX reader requires a project workspace root.');
  }
  const { absPath, relPath } = resolveWorkspacePath(ctx.workspaceRoot, file);
  const buffer = await fs.readFile(absPath, { signal: ctx.signal });
  const maxSlides = Math.min(Math.max(1, Number(input.maxSlides) || 100), 100);
  const maxChars = Math.min(Math.max(1, Number(input.maxChars) || 20000), 100000);
  const parsed = parsePptx(buffer, { maxSlides });
  const slides = [];
  let remaining = maxChars;
  let truncated = parsed.status !== 'ready' || parsed.meta?.truncatedSlides === true;
  for (const slide of (parsed.slides ?? []).slice(0, maxSlides)) {
    if (remaining <= 0) { truncated = true; break; }
    const fullText = (slide.shapes ?? []).map((shape) => String(shape.text ?? '').trim())
      .filter(Boolean).join('\n');
    const text = fullText.slice(0, remaining);
    remaining -= text.length;
    const notes = [];
    for (const note of slide.notes ?? []) {
      if (notes.length >= 50 || remaining <= 0) { truncated = true; break; }
      const value = String(note.text ?? '').slice(0, remaining);
      if (value) notes.push(value);
      remaining -= value.length;
    }
    if (text.length < fullText.length) truncated = true;
    slides.push({
      index: slide.index,
      title: slide.title ?? '',
      hidden: slide.hidden === true,
      anchor: String(slide.anchor ?? `pptx:s${slide.index}`),
      text,
      notes,
      warnings: (slide.warnings ?? []).slice(0, 50),
    });
  }
  if ((parsed.slides ?? []).length > slides.length) truncated = true;
  return {
    path: relPath,
    slideCount: parsed.slideCount ?? slides.length,
    slides,
    warnings: (parsed.warnings ?? []).slice(0, 200),
    truncated,
    contentHash: `sha256:${createHash('sha256').update(buffer).digest('hex')}`,
  };
}
