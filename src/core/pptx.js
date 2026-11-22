import { unzip } from './xlsx.js';

export class PptxError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PptxError';
    this.code = code;
  }
}

const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 2000,
  maxCompressedBytes: 50 * 1024 * 1024,
  maxEntryBytes: 20 * 1024 * 1024,
  maxTotalUncompressedBytes: 100 * 1024 * 1024,
});

const MAX_SLIDES = 200;
const MAX_SHAPES = 200;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLS = 50;
const MAX_TEXT = 4000;
const MAX_CHUNKS = 4000;

function attr(attrs, name) {
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
    .exec(String(attrs ?? ''));
  return match ? (match[1] ?? match[2]) : null;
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

function textFromXml(xml, max = MAX_TEXT) {
  const paragraphs = [...String(xml ?? '').matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)];
  const lines = (paragraphs.length ? paragraphs : [[null, String(xml ?? '')]]).map((match) => {
    let text = '';
    for (const token of match[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<a:tab\b[^>]*\/>/gi)) {
      if (token[1] != null) text += decodeXml(token[1]);
      else if (/^<a:br/i.test(token[0])) text += '\n';
      else text += '\t';
    }
    return text;
  });
  const value = lines.join('\n').trim();
  return Array.from(value).slice(0, max).join('');
}

function xmlAttr(xml, name) {
  return attr(/<p:sld\b([^>]*)>/i.exec(String(xml ?? ''))?.[1] ?? '', name);
}

function relationships(files, path) {
  const xml = files.get(path)?.toString('utf8') ?? '';
  const map = new Map();
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/gi)) {
    const id = attr(match[1], 'Id');
    const target = attr(match[1], 'Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function normalizePath(baseDir, target) {
  let value = decodeXml(target ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  const parts = `${baseDir}/${value}`.split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  if (!out.length || out[0] !== 'ppt') return null;
  return out.join('/');
}

function shapeInfo(token, shapeIndex) {
  const attrs = /<p:sp\b([^>]*)>/i.exec(token)?.[1] ?? '';
  const nv = /<p:cNvPr\b([^>]*)\/?>/i.exec(token)?.[1] ?? '';
  const ph = /<p:ph\b([^>]*)\/?>/i.exec(token)?.[1] ?? '';
  const placeholder = attr(ph, 'type') || '';
  const text = textFromXml(token);
  return {
    index: shapeIndex,
    id: attr(nv, 'id') || null,
    name: decodeXml(attr(nv, 'name') ?? ''),
    kind: /^(title|ctrTitle|subTitle)$/i.test(placeholder) ? 'title' : 'text',
    placeholder,
    text,
    attrs,
  };
}

function tableFromToken(token, slideIndex, tableIndex) {
  const rows = [];
  const rowMatches = [...token.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/gi)];
  for (const [rowIndex, rowMatch] of rowMatches.entries()) {
    if (rowIndex >= MAX_TABLE_ROWS) break;
    const cells = [];
    const cellMatches = [...rowMatch[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/gi)];
    for (const [colIndex, cellMatch] of cellMatches.entries()) {
      if (colIndex >= MAX_TABLE_COLS) break;
      cells.push({
        row: rowIndex + 1,
        col: colIndex + 1,
        ref: `${String.fromCharCode(65 + (colIndex % 26))}${rowIndex + 1}`,
        anchor: `pptx:s${slideIndex}:t${tableIndex}:r${rowIndex + 1}:c${colIndex + 1}`,
        text: textFromXml(cellMatch[1]),
      });
    }
    rows.push({
      row: rowIndex + 1,
      anchor: `pptx:s${slideIndex}:t${tableIndex}:r${rowIndex + 1}`,
      cells,
    });
  }
  return {
    index: tableIndex,
    anchor: `pptx:s${slideIndex}:t${tableIndex}`,
    rows,
  };
}

function slideTokens(xml) {
  return [...String(xml ?? '').matchAll(/<p:(sp|pic|graphicFrame|grpSp|cxnSp)\b[^>]*?(?:\/>|>[\s\S]*?<\/p:\1>)/gi)];
}

function parseSlideShapes(xml, slideIndex, warnings, state) {
  const shapes = [];
  let shapeIndex = 0;
  for (const match of slideTokens(xml)) {
    shapeIndex += 1;
    if (shapeIndex > MAX_SHAPES) {
      warnings.push(`幻灯片 ${slideIndex} 形状超过 ${MAX_SHAPES} 个，后续形状未索引`);
      state.partial = true;
      break;
    }
    const kind = match[1].toLowerCase();
    const token = match[0];
    if (kind === 'sp') {
      const info = shapeInfo(token, shapeIndex);
      const text = info.text;
      if (!text) continue;
      shapes.push({
        index: shapeIndex,
        id: info.id,
        name: info.name,
        kind: info.kind,
        anchor: `pptx:s${slideIndex}:sh${shapeIndex}`,
        text,
        placeholder: info.placeholder || null,
        warnings: [],
      });
      continue;
    }
    if (kind === 'graphicframe') {
      if (/<a:tbl\b/i.test(token)) {
        const table = tableFromToken(token, slideIndex, shapeIndex);
        shapes.push({
          index: shapeIndex,
          id: null,
          name: 'Table',
          kind: 'table',
          anchor: `pptx:s${slideIndex}:sh${shapeIndex}`,
          table,
          text: '',
          warnings: table.rows.length >= MAX_TABLE_ROWS ? ['表格行数超过上限，部分行未索引'] : [],
        });
        if (table.rows.length >= MAX_TABLE_ROWS) state.partial = true;
        continue;
      }
      if (/<c:chart\b|<dgm:relIds\b|<p:oleObj\b/i.test(token)) {
        warnings.push(`幻灯片 ${slideIndex} 包含图表/SmartArt/嵌入对象，未提取`);
        state.partial = true;
        shapes.push({
          index: shapeIndex,
          id: null,
          name: 'Unsupported graphic',
          kind: 'other',
          anchor: `pptx:s${slideIndex}:sh${shapeIndex}`,
          text: '',
          warnings: ['未提取内容'],
        });
        continue;
      }
      warnings.push(`幻灯片 ${slideIndex} 包含未识别图形，未提取`);
      state.partial = true;
      continue;
    }
    if (kind === 'pic') {
      warnings.push(`幻灯片 ${slideIndex} 包含图片，未提取`);
      state.partial = true;
      shapes.push({
        index: shapeIndex,
        id: null,
        name: 'Picture',
        kind: 'image',
        anchor: `pptx:s${slideIndex}:sh${shapeIndex}`,
        text: '',
        warnings: ['图片未提取'],
      });
      continue;
    }
    if (kind === 'grpsp') {
      warnings.push(`幻灯片 ${slideIndex} 包含组合形状，未展开`);
      state.partial = true;
      continue;
    }
    if (kind === 'cxnsp') {
      warnings.push(`幻灯片 ${slideIndex} 包含连接线，未提取`);
      state.partial = true;
    }
  }
  return shapes;
}

function parseNotes(files, slidePath, slideIndex, warnings, state) {
  const slideDir = slidePath.slice(0, slidePath.lastIndexOf('/'));
  const rels = relationships(files, `${slideDir}/_rels/${slidePath.split('/').pop()}.rels`);
  const notesRel = [...rels.entries()].find(([, target]) => /notesSlide\d*\.xml$/i.test(target));
  if (!notesRel) return [];
  const notesPath = normalizePath(slideDir, notesRel[1]);
  if (!notesPath) {
    warnings.push(`幻灯片 ${slideIndex} 备注路径越界，未读取`);
    state.partial = true;
    return [];
  }
  const xml = files.get(notesPath)?.toString('utf8');
  if (!xml) {
    warnings.push(`幻灯片 ${slideIndex} 备注 XML 缺失，未读取`);
    state.partial = true;
    return [];
  }
  const notes = [];
  for (const match of slideTokens(xml)) {
    if (match[1].toLowerCase() !== 'sp') continue;
    const info = shapeInfo(match[0], notes.length + 1);
    if (/^(sldNum|hdr|ftr|dt)$/i.test(info.placeholder)) continue;
    if (!info.text) continue;
    notes.push({
      index: notes.length + 1,
      anchor: `pptx:s${slideIndex}:notes`,
      text: info.text,
    });
  }
  return notes;
}

function buildChunks(slide, title, chunks, warnings, state) {
  const heading = title || `幻灯片 ${slide.index}`;
  const add = (content, anchor, blockKind) => {
    if (!content || !content.trim()) return;
    if (chunks.length >= MAX_CHUNKS) {
      warnings.push(`Chunk 超过 ${MAX_CHUNKS} 个，后续内容未索引`);
      state.partial = true;
      return;
    }
    chunks.push({
      ordinal: chunks.length,
      kind: 'pptx',
      blockKind,
      heading,
      headingPath: heading,
      startLine: slide.index,
      endLine: slide.index,
      anchor,
      content,
    });
  };

  for (const shape of slide.shapes) {
    if (shape.kind === 'text' || shape.kind === 'title') {
      add(`幻灯片 ${slide.index}：${heading}\n${shape.text}`, shape.anchor, shape.kind === 'title' ? 'slide-title' : 'text');
      continue;
    }
    if (shape.kind === 'table' && shape.table) {
      const header = shape.table.rows[0]?.cells.map((cell) => cell.text).join(' | ') ?? '';
      for (const row of shape.table.rows) {
        const values = row.cells.map((cell) => cell.text).join(' | ');
        add(
          `幻灯片 ${slide.index}：${heading}\n${header && row.row !== 1 ? `表头：${header}\n` : ''}第 ${row.row} 行：${values}`,
          row.anchor,
          'table',
        );
      }
    }
  }
  for (const note of slide.notes) {
    add(`幻灯片 ${slide.index} 备注：${note.text}`, `pptx:s${slide.index}:notes`, 'notes');
  }
  if (!chunks.some((chunk) => chunk.startLine === slide.index)) {
    warnings.push(`幻灯片 ${slide.index} 没有可索引文本`);
    state.partial = true;
  }
}

export function parsePptx(buffer, options = {}) {
  let files;
  const limits = { ...DEFAULT_LIMITS, ...(options.limits ?? {}) };
  try {
    files = unzip(buffer, { ...limits, rejectEncrypted: true });
  } catch (error) {
    throw new PptxError('PPTX_ZIP_INVALID', error.message);
  }
  const presentation = files.get('ppt/presentation.xml')?.toString('utf8');
  if (!presentation) {
    throw new PptxError('PPTX_PRESENTATION_MISSING', 'PPTX 缺少 ppt/presentation.xml。');
  }
  const rels = relationships(files, 'ppt/_rels/presentation.xml.rels');
  const slideIds = [...presentation.matchAll(/<p:sldId\b([^>]*)\/?>/gi)];
  if (!slideIds.length) {
    throw new PptxError('PPTX_NO_SLIDES', 'PPTX 中没有幻灯片。');
  }
  const maxSlides = options.maxSlides ?? MAX_SLIDES;
  const selected = slideIds.slice(0, maxSlides);
  const warnings = [];
  const slides = [];
  const chunks = [];
  const state = { partial: slideIds.length > maxSlides };

  for (const [offset, match] of selected.entries()) {
    const slideIndex = offset + 1;
    const relId = attr(match[1], 'r:id') ?? attr(match[1], 'id');
    const slidePath = normalizePath('ppt', rels.get(relId));
    if (!slidePath) {
      warnings.push(`幻灯片 ${slideIndex} 关系路径缺失或越界，未解析`);
      state.partial = true;
      continue;
    }
    const xml = files.get(slidePath)?.toString('utf8');
    if (!xml) {
      warnings.push(`幻灯片 ${slideIndex} XML 缺失，未解析`);
      state.partial = true;
      slides.push({
        index: slideIndex,
        id: relId,
        hidden: false,
        title: null,
        anchor: `pptx:s${slideIndex}`,
        shapes: [],
        notes: [],
        warnings: ['幻灯片 XML 缺失'],
      });
      continue;
    }
    const slideWarnings = [];
    const shapes = parseSlideShapes(xml, slideIndex, slideWarnings, state);
    const titleShape = shapes.find((shape) => shape.kind === 'title' && shape.text)
      ?? shapes.find((shape) => shape.text);
    const title = titleShape?.text.split('\n').map((line) => line.trim()).find(Boolean) ?? null;
    const notes = parseNotes(files, slidePath, slideIndex, slideWarnings, state);
    const hidden = xmlAttr(xml, 'show') === '0';
    const slide = {
      index: slideIndex,
      id: relId,
      hidden,
      title,
      anchor: `pptx:s${slideIndex}`,
      shapes,
      notes,
      warnings: slideWarnings,
    };
    buildChunks(slide, title, chunks, warnings, state);
    slides.push(slide);
    warnings.push(...slideWarnings.map((warning) => (
      warning.startsWith(`幻灯片 ${slideIndex}`) ? warning : `幻灯片 ${slideIndex}：${warning}`
    )));
  }
  if (slideIds.length > maxSlides) {
    warnings.push(`幻灯片超过 ${maxSlides} 页，后续页面未索引`);
  }
  const uniqueWarnings = [...new Set(warnings)];
  const status = chunks.length === 0
    ? 'unsupported'
    : (state.partial || uniqueWarnings.length ? 'partial' : 'ready');
  return {
    status,
    slides,
    slideCount: slides.length,
    chunks,
    warnings: uniqueWarnings,
    meta: {
      slideCount: slides.length,
      hiddenSlideCount: slides.filter((slide) => slide.hidden).length,
      shapeCount: slides.reduce((sum, slide) => sum + slide.shapes.length, 0),
      chunkCount: chunks.length,
      truncatedSlides: slideIds.length > maxSlides,
    },
  };
}
