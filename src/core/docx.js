import { unzip } from './xlsx.js';

export class DocxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DocxError';
    this.code = code;
  }
}

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxCompressedBytes: 50 * 1024 * 1024,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalUncompressedBytes: 100 * 1024 * 1024,
});

function decodeXml(value) {
  return String(value ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function textOfRuns(xml) {
  let text = '';
  const pattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>/gi;
  for (const match of String(xml ?? '').matchAll(pattern)) {
    if (match[1] != null) text += decodeXml(match[1]);
    else if (/^<w:tab/i.test(match[0])) text += '\t';
    else if (/^<w:br/i.test(match[0])) text += '\n';
  }
  return text;
}

function headingLevel(paragraphXml) {
  const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/i.exec(paragraphXml)?.[1] ?? '';
  const normalized = String(style).trim().toLowerCase().replace(/\s+/g, '');
  const named = normalized.match(/^(?:heading|标题)([1-6])$/);
  if (named) return Number(named[1]);
  if (/^[1-6]$/.test(normalized)) return Number(normalized);
  const outline = /<w:outlineLvl\b[^>]*w:val="(\d+)"/i.exec(paragraphXml)?.[1];
  if (outline != null) {
    const level = Number(outline) + 1;
    if (level >= 1 && level <= 6) return level;
  }
  return null;
}

function paragraphText(paragraphXml) {
  return textOfRuns(paragraphXml).replace(/\r\n/g, '\n');
}

function parseTable(tableXml, tableIndex) {
  const rows = [];
  const rowMatches = [...String(tableXml).matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/gi)];
  for (let rowIndex = 0; rowIndex < rowMatches.length; rowIndex += 1) {
    const cells = [];
    const cellMatches = [...rowMatches[rowIndex][1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/gi)];
    for (let colIndex = 0; colIndex < cellMatches.length; colIndex += 1) {
      const paragraphs = [...cellMatches[colIndex][1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi)]
        .map((match) => paragraphText(match[0]))
        .filter((text) => text.trim());
      cells.push({
        row: rowIndex + 1,
        col: colIndex + 1,
        anchor: `docx:t${tableIndex}:r${rowIndex + 1}:c${colIndex + 1}`,
        text: paragraphs.join('\n'),
      });
    }
    rows.push({
      row: rowIndex + 1,
      anchor: `docx:t${tableIndex}:r${rowIndex + 1}`,
      cells,
    });
  }
  return rows;
}

function archiveWarnings(files) {
  const warnings = new Set();
  for (const name of files.keys()) {
    if (/^word\/header\d*\.xml$/i.test(name)) warnings.add('页眉未索引');
    if (/^word\/footer\d*\.xml$/i.test(name)) warnings.add('页脚未索引');
    if (/^word\/footnotes\.xml$/i.test(name)) warnings.add('脚注未索引');
    if (/^word\/endnotes\.xml$/i.test(name)) warnings.add('尾注未索引');
    if (/^word\/comments\.xml$/i.test(name)) warnings.add('批注未索引');
    if (/^word\/media\//i.test(name)) warnings.add('图片未索引');
    if (/^word\/embeddings\//i.test(name)) warnings.add('嵌入对象未索引');
  }
  return [...warnings];
}

/**
 * Parse a DOCX into ordered blocks and indexable chunks. This is a read-only
 * subset: headings, paragraphs and tables. Unsupported structures are reported
 * as warnings instead of being silently presented as complete content.
 */
export function parseDocx(buffer, {
  limits = {},
  maxTableRows = 500,
  maxTableCols = 100,
} = {}) {
  let files;
  try {
    files = unzip(buffer, { ...DEFAULT_LIMITS, ...limits, rejectEncrypted: true });
  } catch (error) {
    throw new DocxError('DOCX_ZIP_INVALID', error.message);
  }
  const documentXml = files.get('word/document.xml');
  if (!documentXml) {
    throw new DocxError('DOCX_DOCUMENT_MISSING', 'DOCX 缺少 word/document.xml。');
  }
  const xml = documentXml.toString('utf8');
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i.exec(xml);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const warnings = new Set(archiveWarnings(files));
  if (/<w:drawing\b|<w:pict\b|<w:txbxContent\b/i.test(body)) warnings.add('图片/图形/文本框未完整索引');
  if (/<w:del\b/i.test(body)) warnings.add('修订删除内容未索引');
  if (/<w:ins\b/i.test(body)) warnings.add('修订插入内容按当前文本索引');
  if (/<w:instrText\b/i.test(body)) warnings.add('域代码未执行');

  const blocks = [];
  const chunks = [];
  let paragraphIndex = 0;
  let tableIndex = 0;
  let headingCount = 0;
  let headings = [];

  const pushParagraph = (paragraphXml) => {
    paragraphIndex += 1;
    const text = paragraphText(paragraphXml).trim();
    if (!text) return;
    const level = headingLevel(paragraphXml);
    if (level) {
      headings = headings.slice(0, level - 1);
      headings[level - 1] = text;
      headings = headings.filter(Boolean);
      headingCount += 1;
    }
    const headingPath = headings.slice();
    const anchor = `docx:p${paragraphIndex}`;
    const blockKind = level ? 'heading' : 'paragraph';
    blocks.push({
      block_kind: blockKind,
      anchor,
      paragraph: paragraphIndex,
      level: level ?? null,
      heading_path: headingPath,
      text,
    });
    chunks.push({
      ordinal: chunks.length,
      kind: 'docx',
      blockKind,
      anchor,
      headingPath: headingPath.join(' > '),
      heading: headingPath[headingPath.length - 1] ?? null,
      startLine: paragraphIndex,
      endLine: paragraphIndex,
      content: text,
    });
  };

  const tokenPattern = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/gi;
  for (const match of body.matchAll(tokenPattern)) {
    const token = match[0];
    if (/^<w:tbl\b/i.test(token)) {
      if (/<w:tbl\b/i.test(token.slice(1))) warnings.add('嵌套表格仅解析外层');
      tableIndex += 1;
      const rows = parseTable(token, tableIndex).slice(0, maxTableRows).map((row) => ({
        ...row,
        cells: row.cells.slice(0, maxTableCols),
      }));
      const headingPath = headings.slice();
      const tableText = rows.map((row) => row.cells.map((cell) => cell.text).join(' | ')).join('\n');
      blocks.push({
        block_kind: 'table',
        anchor: `docx:t${tableIndex}`,
        table: {
          index: tableIndex,
          rows,
        },
        heading_path: headingPath,
        text: tableText,
      });
      for (const row of rows) {
        const text = row.cells.map((cell) => cell.text).join(' | ');
        if (!text.trim()) continue;
        chunks.push({
          ordinal: chunks.length,
          kind: 'docx',
          blockKind: 'table',
          anchor: row.anchor,
          headingPath: headingPath.join(' > '),
          heading: headingPath[headingPath.length - 1] ?? null,
          startLine: paragraphIndex + row.row,
          endLine: paragraphIndex + row.row,
          content: text,
        });
      }
      continue;
    }
    pushParagraph(token);
  }

  const hasText = blocks.some((block) => String(block.text ?? '').trim());
  const status = hasText
    ? (warnings.size ? 'partial' : 'ready')
    : 'unsupported';
  if (!hasText) warnings.add('没有可索引的正文文本');

  return {
    status,
    blocks,
    chunks,
    warnings: [...warnings],
    meta: {
      paragraphCount: paragraphIndex,
      tableCount: tableIndex,
      headingCount,
    },
  };
}
