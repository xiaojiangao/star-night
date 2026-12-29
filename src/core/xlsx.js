import { inflateRawSync } from 'node:zlib';

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxCompressedBytes: 50 * 1024 * 1024,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalUncompressedBytes: 100 * 1024 * 1024,
});

const MAX_SHEETS = 100;
const MAX_ROWS = 2000;
const MAX_COLS = 100;
const MAX_CELL = 4000;
const MAX_CHUNKS = 4000;
const MAX_CHUNK_CHARS = 1800;

export class XlsxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'XlsxError';
    this.code = code;
  }
}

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
      content = method === 0
        ? raw
        : inflateRawSync(raw, Number.isFinite(maxEntryBytes)
          ? { maxOutputLength: maxEntryBytes }
          : undefined);
    } catch (error) {
      // Fail closed: do not skip malformed entries or allocate an unbounded
      // decompression result before checking its actual size.
      throw new Error(`ZIP 条目解压失败：${name}（${error.message}）`);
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
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function textOf(xml) {
  return decodeXml(
    [...String(xml).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
      .map((match) => match[1])
      .join(''),
  );
}

function attr(attrs, name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
    .exec(String(attrs ?? ''));
  return match ? (match[1] ?? match[2]) : null;
}

function normalizeCellRef(value) {
  const raw = String(value ?? '').replace(/\$/g, '').toUpperCase();
  const match = /^([A-Z]+)([0-9]+)$/.exec(raw);
  if (!match) return null;
  const row = Number(match[2]);
  if (!Number.isInteger(row) || row < 1) return null;
  return { ref: `${match[1]}${row}`, row, col: columnIndex(match[1]) };
}

function columnIndex(letters) {
  let value = 0;
  for (const char of String(letters ?? '').toUpperCase()) {
    if (char < 'A' || char > 'Z') return 0;
    value = value * 26 + (char.charCodeAt(0) - 64);
  }
  return value - 1;
}

function columnName(index) {
  let value = Number(index) + 1;
  let result = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function cellRef(row, col) {
  return `${columnName(col)}${row}`;
}

function rangeRef(row, startCol, endCol) {
  const start = cellRef(row, startCol);
  const end = cellRef(row, endCol);
  return start === end ? start : `${start}:${end}`;
}

function displayValue(value, max = MAX_CELL) {
  const text = String(value ?? '');
  if (Array.from(text).length <= max) return { text, truncated: false };
  return { text: Array.from(text).slice(0, max).join(''), truncated: true };
}

function sheetKey(name, index, used) {
  let key = String(name ?? '')
    .replace(/%/g, '%25')
    .replace(/!/g, '%21')
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
    .replace(/[\r\n\t]/g, ' ')
    .trim();
  if (!key) key = `Sheet${index}`;
  let candidate = key;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${key}~${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function parseRelationships(files) {
  const xml = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relationships = new Map();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const id = attr(match[1], 'Id');
    const target = attr(match[1], 'Target');
    if (id && target) relationships.set(id, target);
  }
  return relationships;
}

function resolveTarget(raw) {
  let target = decodeXml(raw ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const parts = target.split('/').filter(Boolean);
  if (!parts.length || parts.includes('..') || parts.includes('.')) return null;
  if (parts[0] !== 'xl') parts.unshift('xl');
  return parts.join('/');
}

function workbookSheets(workbookXml, relationships) {
  const used = new Set();
  const entries = [];
  let index = 0;
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*)\/?>/gi)) {
    index += 1;
    const attrs = match[1];
    const rawName = decodeXml(attr(attrs, 'name') ?? '').trim() || `Sheet${index}`;
    const sheetId = attr(attrs, 'sheetId');
    const relId = attr(attrs, 'r:id') ?? attr(attrs, 'id');
    const resolved = resolveTarget(relationships.get(relId));
    const fallback = `xl/worksheets/sheet${sheetId || index}.xml`;
    const state = attr(attrs, 'state') || 'visible';
    entries.push({
      name: rawName,
      key: sheetKey(rawName, index, used),
      index,
      sheetId,
      state,
      hidden: state !== 'visible',
      path: resolved || fallback,
      resolved: Boolean(resolved),
    });
  }
  return entries;
}

function parseMergedRanges(xml) {
  const ranges = [];
  for (const match of xml.matchAll(/<mergeCell\b([^>]*)\/?>/gi)) {
    const raw = attr(match[1], 'ref');
    if (!raw) continue;
    const [startRaw, endRaw] = raw.split(':');
    const start = normalizeCellRef(startRaw);
    const end = normalizeCellRef(endRaw || startRaw);
    if (!start || !end) continue;
    ranges.push({
      ref: `${start.ref}:${end.ref}`,
      startRef: start.ref,
      endRef: end.ref,
      startRow: Math.min(start.row, end.row),
      endRow: Math.max(start.row, end.row),
      startCol: Math.min(start.col, end.col),
      endCol: Math.max(start.col, end.col),
      masterRef: start.ref,
    });
  }
  return ranges;
}

function mergeForCell(row, col, ranges) {
  return ranges.find((range) => (
    row >= range.startRow && row <= range.endRow
    && col >= range.startCol && col <= range.endCol
  )) ?? null;
}

function mergeText(ranges) {
  if (!ranges.length) return '';
  return `合并：${ranges.map((range) => `${range.ref}（主单元格 ${range.masterRef}）`).join('；')}`;
}

function cellText(cell) {
  if (cell.formula) {
    const cached = cell.cachedValue !== '' && cell.cachedValue != null
      ? `缓存值 ${cell.cachedValue}`
      : '无缓存值';
    return `${cell.value || '（空）'}（公式 ${cell.formula}，${cached}，未重算）`;
  }
  return cell.value;
}

function parseCell({
  attrs,
  body,
  rowNumber,
  fallbackCol,
  sharedStrings,
  ranges,
  maxCols,
  warnings,
  state,
}) {
  const ref = normalizeCellRef(attr(attrs, 'r'));
  const row = ref?.row ?? rowNumber;
  const col = ref?.col ?? fallbackCol;
  if (ref && ref.row !== rowNumber) {
    warnings.push(`第 ${rowNumber} 行的单元格 ${ref.ref} 行号不一致`);
    state.partial = true;
  }
  if (col < 0 || col >= maxCols) {
    warnings.push(`单元格 ${cellRef(row, col)} 超出 ${maxCols} 列限制，未索引`);
    state.partial = true;
    return null;
  }
  let type = attr(attrs, 't') || 'n';
  if (!['s', 'inlineStr', 'str', 'b', 'e', 'd', 'n'].includes(type)) type = 'n';
  const formulaMatch = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/i.exec(body);
  const formulaAttrs = formulaMatch?.[1] ?? '';
  const formulaRaw = formulaMatch?.[2];
  const formula = formulaRaw != null ? decodeXml(formulaRaw).trim() : '';
  const sharedFormula = Boolean(formulaMatch && !formula && attr(formulaAttrs, 't') === 'shared');
  const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(body);
  const rawValue = vMatch?.[1];
  let value = '';
  if (type === 's') {
    const index = Number(rawValue);
    value = Number.isInteger(index) ? (sharedStrings[index] ?? '') : '';
    if (Number.isInteger(index) && sharedStrings[index] == null) {
      warnings.push(`共享字符串索引 ${index} 缺失`);
      state.partial = true;
    }
  } else if (type === 'inlineStr') {
    value = textOf(body);
  } else if (type === 'str') {
    value = decodeXml(rawValue ?? '');
  } else if (type === 'b') {
    value = rawValue === '1' ? 'TRUE' : 'FALSE';
  } else {
    value = decodeXml(rawValue ?? '');
  }
  const display = displayValue(value);
  if (display.truncated) {
    warnings.push(`单元格 ${cellRef(row, col)} 内容超过 ${MAX_CELL} 字符，已截断`);
    state.partial = true;
  }
  const cell = {
    ref: cellRef(row, col),
    row,
    col,
    value: display.text,
    type,
  };
  if (rawValue != null) cell.rawValue = decodeXml(rawValue);
  if (formula) {
    cell.formula = formula;
    cell.cachedValue = display.text;
  } else if (sharedFormula) {
    cell.formulaShared = true;
  }
  const merge = mergeForCell(row, col, ranges);
  if (merge) {
    cell.mergedRange = merge.ref;
    if (merge.masterRef === cell.ref) cell.mergedMaster = true;
    else cell.masterRef = merge.masterRef;
  }
  if (!cell.value && !cell.formula && !cell.formulaShared && !merge) return null;
  return cell;
}

function sheetChunks(sheet, rows, headerRow, warnings, state) {
  const chunks = [];
  const headerText = headerRow
    ? headerRow.cells
      .slice()
      .sort((a, b) => a.col - b.col)
      .map((cell) => cellText(cell))
      .join(' | ')
    : '';
  const header = headerText.length > 900 ? `${headerText.slice(0, 900)}…` : headerText;

  for (const row of rows) {
    const parts = row.cells
      .slice()
      .sort((a, b) => a.col - b.col)
      .map((cell) => ({ cell, text: cellText(cell) }));
    if (!parts.length) continue;
    const mergeLine = mergeText(row.mergedRanges);
    const prefix = `Sheet：${sheet.name}\n${headerRow && row.row !== headerRow.row ? `表头：${header}\n` : ''}第 ${row.row} 行：`;
    const suffix = mergeLine ? `\n${mergeLine}` : '';
    let group = [];
    let groupChars = prefix.length + suffix.length;
    const flush = () => {
      if (!group.length) return;
      const first = group[0].cell;
      const last = group[group.length - 1].cell;
      const groupStart = first.col;
      const groupEnd = last.col;
      const overlappingMerges = row.mergedRanges.filter((range) => (
        range.startCol <= groupEnd && range.endCol >= groupStart
      ));
      const anchorStart = Math.min(groupStart, ...overlappingMerges.map((range) => range.startCol));
      const anchorEnd = Math.max(groupEnd, ...overlappingMerges.map((range) => range.endCol));
      const content = `${prefix}${group.map((part) => part.text).join(' | ')}${suffix}`;
      if (content.trim()) {
        chunks.push({
          ordinal: chunks.length,
          kind: 'xlsx',
          blockKind: 'table',
          heading: sheet.name,
          headingPath: sheet.name,
          startLine: row.row,
          endLine: row.row,
          anchor: `xlsx:${sheet.key}!${rangeRef(row.row, anchorStart, anchorEnd)}`,
          content,
        });
      }
      group = [];
      groupChars = prefix.length + suffix.length;
    };

    for (const part of parts) {
      const available = Math.max(40, MAX_CHUNK_CHARS - groupChars - 3);
      let text = part.text;
      if (Array.from(text).length > available) {
        text = `${Array.from(text).slice(0, available).join('')}…`;
        warnings.push(`第 ${row.row} 行内容超过单 Chunk 上限，已截断`);
        state.partial = true;
      }
      if (group.length && groupChars + text.length + 3 > MAX_CHUNK_CHARS) flush();
      group.push({ cell: part.cell, text });
      groupChars += text.length + 3;
    }
    flush();
    if (chunks.length >= MAX_CHUNKS) {
      warnings.push(`Chunk 超过 ${MAX_CHUNKS} 个，后续行未索引`);
      state.partial = true;
      break;
    }
  }
  return chunks;
}

function parseWorksheet(entry, xml, sharedStrings, options) {
  const warnings = [];
  const state = { partial: false };
  const maxRows = options.maxRows;
  const maxCols = options.maxCols;
  const ranges = parseMergedRanges(xml);
  const rows = [];
  let rowSequence = 0;
  let truncatedRows = false;
  let truncatedCols = false;
  let nextCol = 0;

  for (const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/gi)) {
    rowSequence += 1;
    const rowNumber = Number(attr(rowMatch[1], 'r')) || rowSequence;
    if (rowNumber > maxRows) {
      truncatedRows = true;
      state.partial = true;
      warnings.push(`Sheet「${entry.name}」超过 ${maxRows} 行，后续行未索引`);
      break;
    }
    const body = rowMatch[2] ?? '';
    const cells = [];
    nextCol = 0;
    for (const cellMatch of body.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
      const cell = parseCell({
        attrs: cellMatch[1],
        body: cellMatch[2] ?? '',
        rowNumber,
        fallbackCol: nextCol,
        sharedStrings,
        ranges,
        maxCols,
        warnings,
        state,
      });
      if (cell) {
        cells.push(cell);
        nextCol = cell.col + 1;
      } else if (cellMatch[1] && /r="/.test(cellMatch[1])) {
        const ref = normalizeCellRef(attr(cellMatch[1], 'r'));
        if (ref && ref.col >= maxCols) truncatedCols = true;
      }
    }
    if (!cells.length) continue;
    const rowMerges = ranges.filter((range) => (
      rowNumber >= range.startRow && rowNumber <= range.endRow
    ));
    const cols = cells.map((cell) => cell.col);
    for (const range of rowMerges) {
      cols.push(range.startCol, range.endCol);
    }
    const startCol = Math.max(0, Math.min(...cols));
    const endCol = Math.min(maxCols - 1, Math.max(...cols));
    rows.push({
      row: rowNumber,
      anchor: `xlsx:${entry.key}!${rangeRef(rowNumber, startCol, endCol)}`,
      cells,
      mergedRanges: rowMerges,
    });
  }

  if (!rows.length) {
    warnings.push(`Sheet「${entry.name}」没有可索引单元格`);
    state.partial = true;
  }
  const headerRow = rows.find((row) => row.cells.some((cell) => !cell.formula));
  const chunks = sheetChunks(
    { name: entry.name, key: entry.key },
    rows,
    headerRow,
    warnings,
    state,
  );
  if (truncatedRows) warnings.push(`Sheet「${entry.name}」行数已截断`);
  if (truncatedCols) warnings.push(`Sheet「${entry.name}」列数超过 ${maxCols}，部分单元格未索引`);
  const status = rows.length === 0
    ? 'empty'
    : (warnings.length || state.partial ? 'partial' : 'ready');
  return {
    sheet: {
      name: entry.name,
      key: entry.key,
      index: entry.index,
      sheetId: entry.sheetId,
      hidden: entry.hidden,
      state: entry.state,
      status,
      rows,
      rowCount: rows.length,
      maxRow: rows.length ? Math.max(...rows.map((row) => row.row)) : 0,
      maxCol: rows.length ? Math.max(...rows.map((row) => Math.max(...row.cells.map((cell) => cell.col)))) : 0,
      mergedRanges: ranges,
      warnings,
      path: entry.path,
    },
    chunks,
    warnings,
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function sheetCsv(rows) {
  return rows.map((row) => {
    const cols = Math.max(0, ...row.cells.map((cell) => cell.col));
    const values = Array.from({ length: cols + 1 }, (_, col) => (
      row.cells.find((cell) => cell.col === col)?.value ?? ''
    ));
    return values.map(csvCell).join(',');
  }).join('\n');
}

/**
 * Parse a workbook into sheets, cell-level data and row-level chunks.
 *
 * Formula text and cached values are kept separate. No formula is evaluated.
 */
export function parseXlsx(buffer, options = {}) {
  let files;
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  try {
    files = unzip(buffer, { ...limits, rejectEncrypted: true });
  } catch (error) {
    throw new XlsxError('XLSX_ZIP_INVALID', error.message);
  }
  const workbookXml = files.get('xl/workbook.xml')?.toString('utf8');
  if (!workbookXml) {
    throw new XlsxError('XLSX_WORKBOOK_MISSING', 'XLSX 缺少 xl/workbook.xml。');
  }
  const relationships = parseRelationships(files);
  const entries = workbookSheets(workbookXml, relationships);
  if (!entries.length) {
    throw new XlsxError('XLSX_NO_SHEETS', 'XLSX 中没有工作表。');
  }
  const maxSheets = options.maxSheets ?? MAX_SHEETS;
  const maxRows = options.maxRows ?? MAX_ROWS;
  const maxCols = options.maxCols ?? MAX_COLS;
  const sharedXml = files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
  const sharedStrings = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((match) => textOf(match[1]));
  const worksheets = [];
  const chunks = [];
  const warnings = [];
  const selected = entries.slice(0, maxSheets);

  for (const entry of selected) {
    const xml = files.get(entry.path)?.toString('utf8');
    if (!xml) {
      const message = `Sheet「${entry.name}」缺少工作表 XML`;
      warnings.push(message);
      worksheets.push({
        name: entry.name,
        key: entry.key,
        index: entry.index,
        sheetId: entry.sheetId,
        hidden: entry.hidden,
        state: entry.state,
        status: 'unsupported',
        rows: [],
        rowCount: 0,
        maxRow: 0,
        maxCol: 0,
        mergedRanges: [],
        warnings: [message],
        path: entry.path,
      });
      continue;
    }
    if (Array.from(entry.name).length > 31) {
      warnings.push(`Sheet「${entry.name}」名称超过 31 字符`);
    }
    const parsed = parseWorksheet(entry, xml, sharedStrings, { maxRows, maxCols });
    worksheets.push(parsed.sheet);
    chunks.push(...parsed.chunks);
    warnings.push(...parsed.warnings);
  }
  if (entries.length > selected.length) {
    warnings.push(`工作簿超过 ${maxSheets} 个 Sheet，后续 Sheet 未索引`);
  }
  const status = chunks.length === 0
    ? 'unsupported'
    : (warnings.length ? 'partial' : 'ready');
  const first = worksheets[0];
  return {
    status,
    sheetPath: first?.path ?? null,
    sheets: worksheets.map((sheet) => sheet.name),
    worksheets,
    rows: first?.rows.length ?? 0,
    csv: first ? sheetCsv(first.rows) : '',
    chunks,
    warnings: [...new Set(warnings)],
    meta: {
      sheetCount: entries.length,
      parsedSheetCount: worksheets.length,
      sheetNames: worksheets.map((sheet) => sheet.name),
      hiddenSheets: worksheets.filter((sheet) => sheet.hidden).map((sheet) => sheet.name),
      chunkCount: chunks.length,
      truncatedSheets: entries.length > selected.length,
    },
  };
}

export function parseXlsxLocator(anchor) {
  const match = /^xlsx:(.+)!([A-Z]+[0-9]+)(?::([A-Z]+[0-9]+))?$/i.exec(String(anchor ?? ''));
  if (!match) return null;
  const start = normalizeCellRef(match[2]);
  const end = normalizeCellRef(match[3] || match[2]);
  if (!start || !end) return null;
  return {
    sheetKey: match[1],
    startRef: start.ref,
    endRef: end.ref,
  };
}
