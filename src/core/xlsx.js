import { inflateRawSync } from 'node:zlib';

const MAX_ROWS = 500;
const MAX_COLS = 100;
const MAX_CELL = 2000;

function readUInt32(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

/**
 * Minimal ZIP reader shared by XLSX and DOCX: stored + deflate entries.
 * Defaults preserve the original XLSX behavior; DOCX passes explicit limits.
 */
export function unzip(buffer, {
  maxEntries = Infinity,
  maxCompressedBytes = Infinity,
  maxEntryBytes = Infinity,
  maxTotalUncompressedBytes = Infinity,
  rejectEncrypted = false,
} = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error('不是有效的 ZIP 文件。');
  }
  if (buffer.length > maxCompressedBytes) {
    throw new Error('ZIP 文件超过大小限制。');
  }
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65558); offset -= 1) {
    if (readUInt32(buffer, offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP 缺少结束记录。');
  const entries = buffer.readUInt16LE(eocd + 10);
  if (entries > maxEntries) throw new Error('ZIP 条目数量超过限制。');
  let cursor = readUInt32(buffer, eocd + 16);
  const files = new Map();
  let totalUncompressed = 0;
  let actualUncompressed = 0;
  for (let index = 0; index < entries; index += 1) {
    if (readUInt32(buffer, cursor) !== 0x02014b50) break;
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = readUInt32(buffer, cursor + 20);
    const uncompressedSize = readUInt32(buffer, cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = readUInt32(buffer, cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;
    if (rejectEncrypted && (flags & 0x0001)) {
      throw new Error(`ZIP 条目已加密：${name}`);
    }
    const normalized = name.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
      throw new Error(`ZIP 条目路径越界：${name}`);
    }
    if (uncompressedSize > maxEntryBytes) {
      throw new Error(`ZIP 条目超过解压大小限制：${name}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalUncompressedBytes) {
      throw new Error('ZIP 总解压大小超过限制。');
    }
    if (readUInt32(buffer, localOffset) !== 0x04034b50) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    let content;
    try {
      content = method === 0 ? raw : inflateRawSync(raw);
    } catch {
      // Skip unreadable entries rather than failing the whole archive.
      continue;
    }
    if (content.length > maxEntryBytes) {
      throw new Error(`ZIP 条目超过解压大小限制：${name}`);
    }
    actualUncompressed += content.length;
    if (actualUncompressed > maxTotalUncompressedBytes) {
      throw new Error('ZIP 总解压大小超过限制。');
    }
    files.set(name, content);
  }
  return files;
}

function decodeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&');
}

function textOf(xml) {
  return decodeXml(
    [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((match) => match[1])
      .join(''),
  );
}

function columnIndex(ref) {
  const letters = /^([A-Z]+)/.exec(String(ref ?? ''));
  if (!letters) return 0;
  let value = 0;
  for (const char of letters[1]) {
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return value - 1;
}

function firstSheetPath(files) {
  const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const workbook = files.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const sheet = /<sheet\b[^>]*r:id="([^"]+)"/.exec(workbook);
  if (sheet) {
    const rel = new RegExp(`<Relationship[^>]*Id="${sheet[1]}"[^>]*Target="([^"]+)"`)
      .exec(rels)
      ?? new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${sheet[1]}"`)
        .exec(rels);
    if (rel) {
      const target = rel[1].replace(/^\/?xl\//, '');
      if (files.has(`xl/${target}`)) return `xl/${target}`;
    }
  }
  if (files.has('xl/worksheets/sheet1.xml')) return 'xl/worksheets/sheet1.xml';
  return [...files.keys()].find((name) => name.startsWith('xl/worksheets/') && name.endsWith('.xml'));
}

/**
 * Parse the first worksheet as a CSV table. This is intentionally a preview
 * parser (values, shared strings, inline strings), not a formula engine.
 */
export function parseXlsx(buffer) {
  const files = unzip(buffer);
  const sheetPath = firstSheetPath(files);
  if (!sheetPath) throw new Error('XLSX 中没有工作表。');
  const shared = [...(files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '')
    .matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => textOf(match[1]));
  const sheetXml = files.get(sheetPath).toString('utf8');
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= MAX_ROWS) break;
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2];
      const ref = /r="([^"]+)"/.exec(attrs)?.[1];
      const type = /t="([^"]+)"/.exec(attrs)?.[1];
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = '';
      if (type === 's') value = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = textOf(body);
      else if (type === 'str') value = decodeXml(raw ?? '');
      else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
      else value = raw ?? '';
      if (value.length > MAX_CELL) value = lengthSafeSlice(value, MAX_CELL);
      const index = ref ? columnIndex(ref) : cells.length;
      if (index < MAX_COLS) cells[index] = value;
    }
    rows.push(Array.from({ length: Math.min(cells.length, MAX_COLS) }, (_, index) => cells[index] ?? ''));
  }
  return {
    sheetPath,
    sheets: [...(files.get('xl/workbook.xml')?.toString('utf8') ?? '')
      .matchAll(/<sheet\b[^>]*name="([^"]+)"/g)].map((match) => decodeXml(match[1])),
    rows: rows.length,
    csv: rows.map((row) => row.map(csvCell).join(',')).join('\n'),
  };
}

function lengthSafeSlice(value, max) {
  return Array.from(value).slice(0, max).join('');
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
