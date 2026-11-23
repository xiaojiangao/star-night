import WordExtractor from 'word-extractor';

import { chunkText } from './text.js';

const WARNINGS = ['旧版 Word 仅提取纯文本，版式、图片和分页不保留。'];

/**
 * Legacy Word 97-2003 (.doc) text extraction. The parser is pure JavaScript
 * and works from a Buffer, so indexing and preview do not depend on Office or
 * external binaries.
 */
export async function parseLegacyDoc(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('旧版 Word 文件为空。');
  }
  let document;
  try {
    document = await new WordExtractor().extract(buffer);
  } catch (error) {
    throw new Error(`旧版 Word 解析失败：${error.message}`);
  }
  const text = String(document.getBody() ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .trim();
  if (!text) {
    throw new Error('旧版 Word 未提取到文本（可能只有图片、内容受保护或文件损坏）。');
  }
  return { text, warnings: WARNINGS.slice() };
}

export function legacyDocChunks(text) {
  return chunkText(text, { kind: 'doc', maxChars: 1600, overlapLines: 4 });
}
