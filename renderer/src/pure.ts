const MD_EXT = new Set(['md', 'markdown', 'mdx']);
const TEXT_EXT = new Set(['txt', 'log', 'rst', 'adoc', 'org', 'tex']);
const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'vue', 'svelte', 'astro',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'conf', 'css', 'scss', 'less',
  'html', 'htm', 'xml', 'svg', 'sql', 'py', 'go', 'rs', 'java', 'kt', 'kts',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'swift', 'sh', 'bash',
  'zsh', 'ps1', 'lua', 'gradle', 'proto',
]);
const TABLE_EXT = new Set(['csv', 'tsv', 'xlsx']);
const PDF_EXT = new Set(['pdf']);
const DOC_EXT = new Set(['doc']);
const DOCX_EXT = new Set(['docx']);
const PPTX_EXT = new Set(['pptx']);

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char] as string));
}

export function basename(rel: string): string {
  return rel.split('/').pop() || rel;
}

export function extOf(rel: string): string {
  const name = basename(rel);
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

export type FileKind = 'md' | 'text' | 'code' | 'table' | 'pdf' | 'doc' | 'docx' | 'pptx';

export function kindOf(rel: string): FileKind {
  const ext = extOf(rel);
  if (MD_EXT.has(ext)) return 'md';
  if (TABLE_EXT.has(ext)) return 'table';
  if (PDF_EXT.has(ext)) return 'pdf';
  if (DOC_EXT.has(ext)) return 'doc';
  if (DOCX_EXT.has(ext)) return 'docx';
  if (PPTX_EXT.has(ext)) return 'pptx';
  if (CODE_EXT.has(ext)) return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'text';
}

export function iconFor(rel: string): string {
  return {
    md: 'file-text', table: 'table', pdf: 'pdf', doc: 'file-text', docx: 'file-text', pptx: 'file-text', code: 'code', text: 'file-text',
  }[kindOf(rel)] || 'file';
}

export function iconClass(rel: string): string {
  return {
    md: 'ft-md', table: 'ft-table', pdf: 'ft-pdf', doc: 'ft-docx', docx: 'ft-docx', pptx: 'ft-pptx', code: 'ft-code', text: '',
  }[kindOf(rel)] || '';
}

export function formatBytes(size: number | undefined): string {
  if (!Number.isFinite(size)) return '';
  if (size! < 1024) return `${size} B`;
  if (size! < 1024 * 1024) return `${(size! / 1024).toFixed(1)} KB`;
  return `${(size! / 1024 / 1024).toFixed(1)} MB`;
}

export function formatTime(ms?: number | null): string {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

export function parseLocator(locator?: string | null): { page: number | null; start: number | null; end: number | null } {
  if (!locator) return { page: null, start: null, end: null };
  const page = /^p(\d+)$/.exec(locator);
  if (page) return { page: Number(page[1]), start: null, end: null };
  const range = /^(\d+)-(\d+)$/.exec(locator);
  if (range) return { page: null, start: Number(range[1]), end: Number(range[2]) };
  const single = /^(\d+)$/.exec(locator);
  if (single) return { page: null, start: Number(single[1]), end: Number(single[1]) };
  return { page: null, start: null, end: null };
}

export function formatLocator(locator?: string | null): string {
  if (!locator) return '';
  const docxParagraph = /^docx:p(\d+)$/.exec(locator);
  if (docxParagraph) return `第 ${docxParagraph[1]} 段`;
  const docxCell = /^docx:t(\d+):r(\d+):c(\d+)$/.exec(locator);
  if (docxCell) return `表 ${docxCell[1]} 第 ${docxCell[2]} 行第 ${docxCell[3]} 列`;
  const docxTable = /^docx:t(\d+)$/.exec(locator);
  if (docxTable) return `表 ${docxTable[1]}`;
  const xlsx = /^xlsx:(.+)!([A-Z]+[0-9]+)(?::([A-Z]+[0-9]+))?$/i.exec(locator);
  if (xlsx) return `表 ${xlsx[1]}!${xlsx[2]}${xlsx[3] ? `:${xlsx[3]}` : ''}`;
  const pptx = formatPptxLocator(locator);
  if (pptx) return pptx;
  if (/^p\d+$/.test(locator)) return `第 ${locator.slice(1)} 页`;
  return `第 ${locator.replace('-', '–')} 行`;
}

export function renderInlineMarkdown(text: string): string {
  let html = escapeHtml(text);
  const codes: string[] = [];
  html = html.replace(/`([^`]+)`/g, (_match, code: string) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  html = html.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, href: string) => (
    `<a href="${href}" target="_blank" rel="noreferrer">${label}</a>`
  ));
  html = html.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => (
    `<code>${escapeHtml(codes[Number(index)])}</code>`
  ));
  return html;
}

export function renderMarkdown(text: string): string {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const lineNo = i + 1;
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      const marker = fence[1];
      const start = lineNo;
      i += 1;
      const buffer: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        buffer.push(lines[i]);
        i += 1;
      }
      i += 1;
      out.push(`<pre data-line="${start}" data-end="${start + buffer.length + 1}"><code>${escapeHtml(buffer.join('\n'))}</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level} data-line="${lineNo}" data-end="${lineNo}">${renderInlineMarkdown(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(`<hr data-line="${lineNo}" data-end="${lineNo}">`);
      i += 1;
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const start = lineNo;
      const split = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
      const header = split(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        rows.push(split(lines[i]));
        i += 1;
      }
      out.push(`<table data-line="${start}" data-end="${start + rows.length + 1}">
        <thead><tr>${header.map((cell) => `<th>${renderInlineMarkdown(cell.trim())}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdown(cell.trim())}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const start = lineNo;
      const buffer: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buffer.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote data-line="${start}" data-end="${start + buffer.length - 1}"><p>${buffer.map(renderInlineMarkdown).join('<br>')}</p></blockquote>`);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+/.test(line);
      const start = lineNo;
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''));
        i += 1;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag} data-line="${start}" data-end="${start + items.length - 1}">${items.map((item) => `<li>${renderInlineMarkdown(item)}</li>`).join('')}</${tag}>`);
      continue;
    }

    const start = lineNo;
    const buffer: string[] = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !/^\s*(#{1,6}\s|```|~~~|\||>\s?|([-*+]|\d+[.)])\s+)/.test(lines[i])
      && !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i])
    ) {
      buffer.push(lines[i]);
      i += 1;
    }
    if (!buffer.length) {
      buffer.push(lines[i]);
      i += 1;
    }
    out.push(`<p data-line="${start}" data-end="${start + buffer.length - 1}">${buffer.map(renderInlineMarkdown).join('<br>')}</p>`);
  }
  return out.join('\n');
}

const CODE_PATTERN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(import|from|export|default|const|let|var|function|return|if|else|for|of|in|while|new|throw|try|catch|class|extends|implements|interface|type|public|private|readonly|async|await|yield|switch|case|break|continue|typeof|instanceof|this|super|static|get|set|delete|void|enum|namespace|declare|require|module|package)\b|\b(\d+(?:\.\d+)?)\b/g;

export function highlightCodeLine(line: string): string {
  CODE_PATTERN.lastIndex = 0;
  let html = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = CODE_PATTERN.exec(line))) {
    html += escapeHtml(line.slice(last, match.index));
    const className = match[1]
      ? 'tok-com'
      : match[2] ? 'tok-str' : match[3] ? 'tok-key' : 'tok-num';
    html += `<span class="${className}">${escapeHtml(match[0])}</span>`;
    last = match.index + match[0].length;
  }
  html += escapeHtml(line.slice(last));
  return html || ' ';
}

export function renderLineRows(content: string, locator?: string | null, kind: FileKind = 'text'): string {
  const lines = content.split('\n');
  const { start, end } = parseLocator(locator);
  const LIMIT = 3000;
  let from = 0;
  let to = lines.length;
  if (lines.length > LIMIT) {
    if (start) {
      from = Math.max(0, start - 150);
      to = Math.min(lines.length, (end || start) + 150);
    } else {
      to = LIMIT;
    }
  }
  const rows: string[] = [];
  for (let i = from; i < to; i += 1) {
    const lineNo = i + 1;
    const hit = start && lineNo >= start && lineNo <= (end || start);
    const text = kind === 'code' ? highlightCodeLine(lines[i]) : (escapeHtml(lines[i]) || ' ');
    rows.push(`<div class="sn-line${hit ? ' hit' : ''}" data-line="${lineNo}"><span class="sn-no">${lineNo}</span><span class="sn-text">${text}</span></div>`);
  }
  const head = from > 0 ? `<div class="sn-truncated">上文还有 ${from} 行未显示。</div>` : '';
  const tail = to < lines.length ? `<div class="sn-truncated">下文还有 ${lines.length - to} 行未显示。</div>` : '';
  return `<div class="sn-code">${head}${rows.join('')}${tail}</div>`;
}

export function renderTable(content: string, ext: string): string {
  const delimiter = ext === 'tsv' ? '\t' : ',';
  const rows = content.split('\n').filter(Boolean).slice(0, 400)
    .map((line) => line.split(delimiter).map((cell) => cell.trim()));
  return `<div class="table-shell"><div class="table-scroll"><table class="data-table"><tbody>${rows
    .map((row, index) => `<tr>${row.map((cell) => `<${index === 0 ? 'th' : 'td'}>${escapeHtml(cell)}</${index === 0 ? 'th' : 'td'}>`).join('')}</tr>`)
    .join('')}</tbody></table></div></div>`;
}

export function renderPdf(pages: { page: number; text: string }[], locator?: string | null): string {
  const { page } = parseLocator(locator);
  return pages.map((item) => `
    <section class="sn-pdf-page${page === item.page ? ' hit' : ''}" data-page="${item.page}">
      <div class="sn-page-no">第 ${item.page} 页</div>
      <div class="sn-pdf-text">${escapeHtml(item.text.trim())}</div>
    </section>`).join('');
}

export type DocxCell = {
  row: number;
  col: number;
  anchor: string;
  text: string;
};

export type DocxBlock = {
  block_kind: 'heading' | 'paragraph' | 'table';
  anchor: string;
  text: string;
  level?: number | null;
  heading_path?: string[];
  table?: {
    index: number;
    rows: Array<{ row: number; anchor: string; cells: DocxCell[] }>;
  };
};

function anchorMatches(anchor: string, locator?: string | null): boolean {
  if (!locator) return false;
  return anchor === locator
    || anchor.startsWith(`${locator}:`)
    || locator.startsWith(`${anchor}:`);
}

function docxText(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br>');
}

export function renderDocx(blocks: DocxBlock[] = [], locator?: string | null): string {
  if (!blocks.length) {
    return '<div class="empty-small">没有可预览的 DOCX 正文。</div>';
  }
  return blocks.map((block) => {
    const hit = anchorMatches(block.anchor, locator) ? ' hit' : '';
    if (block.block_kind === 'heading') {
      const level = Math.min(6, Math.max(1, Number(block.level) || 1));
      return `<h${level} class="docx-heading${hit}" data-anchor="${escapeHtml(block.anchor)}">${docxText(block.text)}</h${level}>`;
    }
    if (block.block_kind === 'table') {
      const rows = (block.table?.rows || []).map((row) => {
        const rowHit = anchorMatches(row.anchor, locator) ? ' hit' : '';
        const cells = (row.cells || []).map((cell) => {
          const cellHit = anchorMatches(cell.anchor, locator) ? ' hit' : '';
          return `<td class="${cellHit.trim()}" data-anchor="${escapeHtml(cell.anchor)}">${docxText(cell.text)}</td>`;
        }).join('');
        return `<tr class="${rowHit.trim()}" data-anchor="${escapeHtml(row.anchor)}">${cells}</tr>`;
      }).join('');
      return `<div class="table-shell docx-table${hit}" data-anchor="${escapeHtml(block.anchor)}"><div class="table-scroll"><table class="data-table"><tbody>${rows}</tbody></table></div></div>`;
    }
    return `<p class="docx-paragraph${hit}" data-anchor="${escapeHtml(block.anchor)}">${docxText(block.text)}</p>`;
  }).join('');
}

export type XlsxCell = {
  ref: string;
  row: number;
  col: number;
  value: string;
  anchor?: string;
  type?: string;
  formula?: string;
  cachedValue?: string;
  formulaShared?: boolean;
  mergedRange?: string;
  mergedMaster?: boolean;
  masterRef?: string;
};

export type XlsxRow = {
  row: number;
  anchor: string;
  cells: XlsxCell[];
  mergedRanges?: Array<{ ref: string; masterRef: string }>;
};

export type XlsxSheet = {
  name: string;
  key: string;
  index: number;
  hidden: boolean;
  state?: string;
  status: 'ready' | 'partial' | 'empty' | 'unsupported';
  rows: XlsxRow[];
  rowCount: number;
  maxRow: number;
  maxCol: number;
  warnings?: string[];
};

function parseXlsxAnchor(anchor?: string | null) {
  const match = /^xlsx:(.+)!([A-Z]+\d+)(?::([A-Z]+\d+))?$/i.exec(String(anchor ?? ''));
  if (!match) return null;
  const decode = (ref: string) => {
    const m = /^([A-Z]+)(\d+)$/i.exec(ref);
    if (!m) return null;
    let col = 0;
    for (const char of m[1].toUpperCase()) col = col * 26 + (char.charCodeAt(0) - 64);
    return { row: Number(m[2]), col: col - 1 };
  };
  const start = decode(match[2]);
  const end = decode(match[3] || match[2]);
  if (!start || !end) return null;
  return { key: match[1], start, end };
}

function xlsxAnchorMatches(anchor: string, locator?: string | null): boolean {
  if (!locator) return false;
  const target = parseXlsxAnchor(locator);
  if (!target) return false;
  const current = parseXlsxAnchor(anchor);
  if (!current || current.key !== target.key) return false;
  const rowOverlap = Math.max(current.start.row, target.start.row)
    <= Math.min(current.end.row, target.end.row);
  const colOverlap = Math.max(current.start.col, target.start.col)
    <= Math.min(current.end.col, target.end.col);
  return rowOverlap && colOverlap;
}

export function xlsxSheetIndexForLocator(
  locator: string | null | undefined,
  worksheets: XlsxSheet[] = [],
): number | null {
  const target = parseXlsxAnchor(locator);
  if (!target) return null;
  const index = worksheets.findIndex((sheet) => sheet.key === target.key || sheet.name === target.key);
  return index >= 0 ? index : null;
}

function xlsxColumnName(index: number): string {
  let value = index + 1;
  let result = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

export function renderXlsx(
  worksheets: XlsxSheet[] = [],
  locator?: string | null,
  preferredIndex = 0,
): string {
  if (!worksheets.length) return '<div class="empty-small">没有可预览的 XLSX 工作表。</div>';
  const index = Math.min(Math.max(0, Number(preferredIndex) || 0), worksheets.length - 1);
  const sheet = worksheets[index];
  const tabs = `<div class="sheet-tabs">${worksheets.map((item, tabIndex) => (
    `<button class="sheet-tab${tabIndex === index ? ' active' : ''}" type="button" data-xlsx-tab="${tabIndex}">${escapeHtml(item.name)}${item.hidden ? ' <span class="sheet-hidden">隐藏</span>' : ''}</button>`
  )).join('')}<span class="sheet-meta">${sheet.rowCount} 行 · ${sheet.maxCol + 1} 列</span></div>`;
  if (!sheet.rows.length) {
    return `${tabs}<div class="empty-small">Sheet「${escapeHtml(sheet.name)}」没有可显示单元格。</div>`;
  }
  const maxCol = Math.min(100, Math.max(0, ...sheet.rows.flatMap((row) => row.cells.map((cell) => cell.col))));
  const head = `<thead><tr><th class="row-no"></th>${Array.from({ length: maxCol + 1 }, (_, col) => `<th>${xlsxColumnName(col)}</th>`).join('')}</tr></thead>`;
  const body = sheet.rows.map((row) => {
    const rowHit = xlsxAnchorMatches(row.anchor, locator) ? ' hit' : '';
    const cells = Array.from({ length: maxCol + 1 }, (_, col) => {
      const cell = row.cells.find((item) => item.col === col);
      const anchor = cell?.anchor || `xlsx:${sheet.key}!${xlsxColumnName(col)}${row.row}`;
      const hit = xlsxAnchorMatches(anchor, locator) ? ' hit' : '';
      const classes = `xlsx-cell${hit}${cell?.formula ? ' has-formula' : ''}${cell?.mergedRange ? ' merged-cell' : ''}`;
      const value = cell ? escapeHtml(cell.value) : '';
      const formula = cell?.formula
        ? `<span class="xlsx-formula">公式 ${escapeHtml(cell.formula)} · 缓存值 ${escapeHtml(cell.cachedValue || '')} · 未重算</span>`
        : '';
      return `<td class="${classes}" data-anchor="${escapeHtml(anchor)}"${cell?.mergedRange ? ` title="合并区域 ${escapeHtml(cell.mergedRange)}"` : ''}>${value}${formula}</td>`;
    }).join('');
    return `<tr class="xlsx-row${rowHit}" data-anchor="${escapeHtml(row.anchor)}"><th class="row-no">${row.row}</th>${cells}</tr>`;
  }).join('');
  return `${tabs}<div class="table-shell xlsx-table"><div class="table-scroll"><table class="data-table"><thead>${head}</thead><tbody>${body}</tbody></table></div></div>`;
}

export type PptxCell = {
  row: number;
  col: number;
  ref: string;
  anchor: string;
  text: string;
};

export type PptxTableRow = {
  row: number;
  anchor: string;
  cells: PptxCell[];
};

export type PptxShape = {
  index: number;
  id: string | null;
  name: string;
  kind: 'title' | 'text' | 'table' | 'image' | 'other';
  anchor: string;
  text: string;
  placeholder?: string | null;
  table?: { index: number; anchor: string; rows: PptxTableRow[] };
  warnings?: string[];
};

export type PptxNote = {
  index: number;
  anchor: string;
  text: string;
};

export type PptxSlide = {
  index: number;
  id: string | null;
  hidden: boolean;
  title: string | null;
  anchor: string;
  shapes: PptxShape[];
  notes: PptxNote[];
  warnings: string[];
};

function parsePptxLocator(locator?: string | null) {
  const match = /^pptx:s(\d+)(?::(sh\d+|notes|t\d+(?::r\d+(?::c\d+)?)?))?$/i.exec(String(locator ?? ''));
  if (!match) return null;
  return { slide: Number(match[1]), part: match[2] || null };
}

function formatPptxLocator(locator?: string | null): string | null {
  const parsed = parsePptxLocator(locator);
  if (!parsed) return null;
  if (!parsed.part) return `幻灯片 ${parsed.slide}`;
  if (parsed.part === 'notes') return `幻灯片 ${parsed.slide} 备注`;
  const shape = /^sh(\d+)$/i.exec(parsed.part);
  if (shape) return `幻灯片 ${parsed.slide} 形状 ${shape[1]}`;
  const cell = /^t(\d+):r(\d+):c(\d+)$/i.exec(parsed.part);
  if (cell) return `幻灯片 ${parsed.slide} 表 ${cell[1]} 第 ${cell[2]} 行第 ${cell[3]} 列`;
  const row = /^t(\d+):r(\d+)$/i.exec(parsed.part);
  if (row) return `幻灯片 ${parsed.slide} 表 ${row[1]} 第 ${row[2]} 行`;
  return `幻灯片 ${parsed.slide}`;
}

export function pptxSlideIndexForLocator(
  locator: string | null | undefined,
  slides: PptxSlide[] = [],
): number | null {
  const parsed = parsePptxLocator(locator);
  if (!parsed) return null;
  const index = slides.findIndex((slide) => slide.index === parsed.slide);
  return index >= 0 ? index : null;
}

function pptxAnchorMatches(anchor: string, locator?: string | null): boolean {
  if (!locator) return false;
  return anchor === locator
    || anchor.startsWith(`${locator}:`)
    || locator.startsWith(`${anchor}:`);
}

function pptxText(text: string): string {
  return escapeHtml(text).replace(/\n/g, '<br>');
}

export function renderPptx(
  slides: PptxSlide[] = [],
  locator?: string | null,
  preferredIndex = 0,
): string {
  if (!slides.length) return '<div class="empty-small">没有可预览的 PPTX 幻灯片。</div>';
  const index = Math.min(Math.max(0, Number(preferredIndex) || 0), slides.length - 1);
  const slide = slides[index];
  const tabs = `<div class="ppt-slide-tabs">${slides.map((item, tabIndex) => (
    `<button class="ppt-slide-tab${tabIndex === index ? ' active' : ''}" type="button" data-pptx-slide="${tabIndex}">${item.index}. ${escapeHtml(item.title || '未命名')}${item.hidden ? ' <span class="sheet-hidden">隐藏</span>' : ''}</button>`
  )).join('')}<span class="sheet-meta">${slides.length} 页</span></div>`;
  const warning = slide.warnings.length
    ? `<div class="sn-note sn-bad">本页未提取内容：${slide.warnings.map(escapeHtml).join('；')}</div>`
    : '';
  const shapes = slide.shapes.map((shape) => {
    const hit = pptxAnchorMatches(shape.anchor, locator) ? ' hit' : '';
    if (shape.kind === 'table' && shape.table) {
      const rows = shape.table.rows.map((row) => {
        const rowHit = pptxAnchorMatches(row.anchor, locator) ? ' hit' : '';
        const cells = row.cells.map((cell) => {
          const cellHit = pptxAnchorMatches(cell.anchor, locator) ? ' hit' : '';
          return `<td class="pptx-cell${cellHit}" data-anchor="${escapeHtml(cell.anchor)}">${pptxText(cell.text)}</td>`;
        }).join('');
        return `<tr class="pptx-row${rowHit}" data-anchor="${escapeHtml(row.anchor)}"><th class="row-no">${row.row}</th>${cells}</tr>`;
      }).join('');
      return `<div class="pptx-shape pptx-table${hit}" data-anchor="${escapeHtml(shape.anchor)}"><div class="table-shell"><div class="table-scroll"><table class="data-table"><tbody>${rows}</tbody></table></div></div></div>`;
    }
    if (shape.kind === 'image' || shape.kind === 'other') {
      return `<div class="pptx-shape pptx-unsupported${hit}" data-anchor="${escapeHtml(shape.anchor)}"><strong>${shape.kind === 'image' ? '图片' : '未支持图形'}</strong><span>${escapeHtml((shape.warnings || []).join('；') || '未提取内容')}</span></div>`;
    }
    return `<div class="pptx-shape pptx-text${shape.kind === 'title' ? ' pptx-title' : ''}${hit}" data-anchor="${escapeHtml(shape.anchor)}">${pptxText(shape.text)}</div>`;
  }).join('');
  const notes = slide.notes.length
    ? `<div class="pptx-notes${pptxAnchorMatches(`pptx:s${slide.index}:notes`, locator) ? ' hit' : ''}" data-anchor="pptx:s${slide.index}:notes"><strong>备注</strong>${slide.notes.map((note) => `<div>${pptxText(note.text)}</div>`).join('')}</div>`
    : '';
  return `<div class="pptx-preview">${tabs}${warning}<div class="pptx-slide${pptxAnchorMatches(slide.anchor, locator) ? ' hit' : ''}" data-anchor="${escapeHtml(slide.anchor)}"><div class="pptx-slide-meta">幻灯片 ${slide.index} / ${slides.length}${slide.hidden ? ' · 隐藏' : ''}</div>${shapes}${notes}</div></div>`;
}

export function linkifyCitations(html: string): string {
  return html.replace(/\[([^[\]<>]+?):((?:docx:)?(?:p\d+|t\d+(?::r\d+)?(?::c\d+)?)|xlsx:[^[\]<>]+![A-Z]+\d+(?::[A-Z]+\d+)?|pptx:s\d+(?::(?:sh\d+|notes|t\d+(?::r\d+(?::c\d+)?)?))?|\d+(?:-\d+)?)\]/g, (match, file: string, locator: string) => {
    if (/^E\d+$/.test(file)) return match;
    return `<button class="cite" type="button" data-file="${escapeHtml(file)}" data-locator="${escapeHtml(locator)}" title="打开原文">${file}:${locator}</button>`;
  });
}

export const VERIFY_LABELS: Record<string, string> = {
  verified: '已验证',
  partial: '部分验证',
  failed: '未通过验证',
  not_found: '证据不足',
  ambiguous: '需要消歧',
  out_of_scope: '超出 Scope',
  scan_incomplete: '扫描不完整',
  access_denied: '无权访问',
  cancelled: '已取消',
};

export const FILE_TYPE_LABEL: Record<FileKind, string> = {
  md: 'Markdown', code: '代码', table: '表格', pdf: 'PDF', doc: 'Word（旧版）', docx: 'Word', pptx: 'PPT', text: '文本',
};
