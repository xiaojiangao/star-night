const CJK_RUN = /[㐀-鿿぀-ヿ가-힯]+/g;
const LATIN_WORD = /[a-z0-9_]+/g;

/**
 * Normalize text before chunking / tokenizing.
 * Keeps newlines because citations are line-based.
 */
export function normalizeText(input) {
  return String(input ?? '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '');
}

/**
 * Split text into line-based chunks. Markdown headings start a new chunk,
 * and each chunk keeps the original 1-based line range so an answer can
 * cite the exact place the user will see in the preview.
 */
export function chunkText(input, options = {}) {
  const {
    maxChars = 1200,
    overlapLines = 6,
    kind = 'text',
    page = null,
  } = options;

  const text = normalizeText(input);
  const lines = text.split('\n');
  const chunks = [];
  let buffer = [];
  let bufferChars = 0;
  let startLine = 1;
  let heading = null;
  let ordinal = 0;

  const flush = (endLine, allowOverlap = true) => {
    const content = buffer.join('\n').trim();
    if (!content) {
      buffer = [];
      bufferChars = 0;
      startLine = endLine + 1;
      return;
    }
    chunks.push({
      ordinal: ordinal++,
      kind,
      heading,
      startLine,
      endLine: Math.max(startLine, endLine),
      page,
      content,
    });
    const keep = allowOverlap && overlapLines > 0
      ? buffer.slice(-overlapLines)
      : [];
    buffer = keep;
    bufferChars = keep.join('\n').length;
    startLine = keep.length ? Math.max(1, endLine - keep.length + 1) : endLine + 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const headingMatch = kind === 'markdown' ? /^(#{1,6})\s+(.+?)\s*$/.exec(line) : null;

    if (headingMatch) {
      if (bufferChars >= Math.floor(maxChars * 0.35)) {
        flush(lineNo - 1, false);
      }
      heading = headingMatch[2];
      if (buffer.length === 0) startLine = lineNo;
    }

    buffer.push(line);
    bufferChars += line.length + 1;

    if (bufferChars >= maxChars) {
      flush(lineNo);
    }
  }

  if (buffer.length || bufferChars > 0) {
    flush(lines.length, false);
  }

  return chunks;
}

/**
 * CJK text has no spaces, so FTS5's unicode61 tokenizer would index a whole
 * sentence as one token. Emit characters + bigrams + the full run. Latin text
 * is indexed as words. Duplicates are kept so BM25 still sees term frequency.
 */
export function tokenize(input) {
  const text = normalizeText(input).normalize('NFKC').toLowerCase();
  const tokens = [];

  for (const match of text.matchAll(LATIN_WORD)) {
    tokens.push(match[0]);
  }

  for (const match of text.matchAll(CJK_RUN)) {
    const run = match[0];
    const chars = Array.from(run);
    tokens.push(run);
    for (let i = 0; i < chars.length; i++) {
      tokens.push(chars[i]);
      if (i + 1 < chars.length) tokens.push(chars[i] + chars[i + 1]);
    }
  }

  return tokens;
}

export function ftsTokens(input) {
  return tokenize(input).join(' ');
}

export function buildFtsQuery(input) {
  const all = [...new Set(tokenize(input))];
  // For CJK, characters and bigrams are both indexed. Using every character
  // in an OR query makes an unrelated question match on "的" / "在". Prefer
  // multi-character terms; fall back to single characters only when the
  // query has nothing else (e.g. a one-character search).
  const multi = all.filter((term) => Array.from(term).length >= 2);
  const terms = (multi.length ? multi : all).slice(0, 64);
  if (!terms.length) return null;
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ');
}

function queryTerms(input) {
  const terms = [...new Set(tokenize(input))].filter((term) => Array.from(term).length >= 2);
  return terms.length ? terms : [...new Set(tokenize(input))];
}

/**
 * Pick a short verbatim quote that the verifier can compare against the
 * chunk. Prefer a line containing query terms over the first line.
 */
export function snippetFor(content, query, maxChars = 240) {
  const normalized = normalizeText(content);
  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  const terms = queryTerms(query);

  let best = null;
  let bestScore = -1;
  for (const line of lines) {
    const lower = line.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (lower.includes(term.toLowerCase())) score += 1;
    }
    if (score > bestScore) {
      best = line;
      bestScore = score;
    }
  }

  const chosen = bestScore > 0 ? best : lines[0] ?? normalized.trim();
  // Keep the quote verbatim. The verifier checks that it appears in the
  // original chunk; adding an ellipsis here would make that check fail.
  return chosen.length <= maxChars ? chosen : chosen.slice(0, maxChars);
}

const STOP_PHRASES = [
  '分别是什么', '分别有哪些', '是什么', '什么是', '为什么', '怎么样',
  '怎么', '如何', '哪些', '哪个', '一句话', '概括', '总结', '请问',
  '帮我', '告诉我', '介绍一下', '解释一下', '一下', '是不是', '有没有',
  '能否', '可以', '什么', '多少', '几个', '以及', '还有',
  '的', '了', '吗', '呢', '吧', '啊', '呀', '是', '和', '与', '及',
  '在', '对', '中', '有', '用', '请',
];

/**
 * Extract 2–4 character CJK n-grams from the meaningful part of a question.
 * FTS5's OR query has no notion of proximity, so these phrases are used to
 * rerank candidates: a chunk containing "五个内核" should beat a chunk that
 * merely contains "五个" and "内核" far apart.
 */
export function extractPhrases(input) {
  let text = normalizeText(input).normalize('NFKC');
  text = text.replace(/[?？!！。；;，,、：:（）()【】\[\]「」“”"']+/g, ' ');
  for (const stop of STOP_PHRASES) {
    text = text.split(stop).join(' ');
  }

  const phrases = new Set();
  for (const segment of text.split(/\s+/).filter(Boolean)) {
    if (/^[a-z0-9_]+$/i.test(segment)) {
      if (segment.length >= 2) phrases.add(segment.toLowerCase());
      continue;
    }
    const chars = Array.from(segment);
    if (chars.length >= 2 && chars.length <= 12) phrases.add(segment);
    for (let length = 2; length <= Math.min(4, chars.length); length++) {
      for (let start = 0; start + length <= chars.length; start++) {
        phrases.add(chars.slice(start, start + length).join(''));
      }
    }
  }

  return [...phrases].filter((phrase) => Array.from(phrase).length >= 2).slice(0, 48);
}

export function locatorFor({ page, startLine, endLine, anchor }) {
  if (anchor) return String(anchor);
  if (page != null) return `p${page}`;
  if (startLine != null && endLine != null && endLine > startLine) {
    return `${startLine}-${endLine}`;
  }
  return String(startLine ?? 1);
}

export function displayLocator(locator) {
  if (!locator) return '';
  const docxParagraph = /^docx:p(\d+)$/.exec(locator);
  if (docxParagraph) return `第 ${docxParagraph[1]} 段`;
  const docxCell = /^docx:t(\d+):r(\d+):c(\d+)$/.exec(locator);
  if (docxCell) return `表 ${docxCell[1]} 第 ${docxCell[2]} 行第 ${docxCell[3]} 列`;
  const docxTable = /^docx:t(\d+)$/.exec(locator);
  if (docxTable) return `表 ${docxTable[1]}`;
  const xlsx = /^xlsx:(.+)!([A-Z]+[0-9]+)(?::([A-Z]+[0-9]+))?$/i.exec(locator);
  if (xlsx) return `表 ${xlsx[1]}!${xlsx[2]}${xlsx[3] ? `:${xlsx[3]}` : ''}`;
  const pptx = /^pptx:s(\d+)(?::(sh\d+|notes|t\d+(?::r\d+(?::c\d+)?)?))?$/i.exec(locator);
  if (pptx) {
    if (!pptx[2]) return `幻灯片 ${pptx[1]}`;
    if (pptx[2] === 'notes') return `幻灯片 ${pptx[1]} 备注`;
    const shape = /^sh(\d+)$/i.exec(pptx[2]);
    if (shape) return `幻灯片 ${pptx[1]} 形状 ${shape[1]}`;
    const cell = /^t(\d+):r(\d+):c(\d+)$/i.exec(pptx[2]);
    if (cell) return `幻灯片 ${pptx[1]} 表 ${cell[1]} 第 ${cell[2]} 行第 ${cell[3]} 列`;
    const row = /^t(\d+):r(\d+)$/i.exec(pptx[2]);
    if (row) return `幻灯片 ${pptx[1]} 表 ${row[1]} 第 ${row[2]} 行`;
    return `幻灯片 ${pptx[1]}`;
  }
  if (/^p\d+$/.test(locator)) return `第 ${locator.slice(1)} 页`;
  return `第 ${locator.replace('-', '–')} 行`;
}

export function makeCitationLabel(file, locator) {
  return `${file}:${locator}`;
}
