// page-fixer.js — 把通过校验的提案写进本地页面，并可撤销（M1/U1）
//
// 纪律：
//   1. 只改当前项目目录内的 .html/.htm 源文件；
//   2. 写之前必须先备份到 <root>/.startnight/environment/backups/；
//   3. 只插入一段带 data-sn-fix 标记的 <style>，不解析、不重写原有 CSS；
//   4. 撤销 = 用备份整体还原，避免“删标记”漏掉后续改动。

import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { FixProposalError, validateFixProposal } from './fix-proposal.js';

const BACKUP_ROOT = ['.startnight', 'environment', 'backups'];

function within(root, absolute) {
  const rel = path.relative(path.resolve(root), path.resolve(absolute));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isWithinReal(rootReal, targetReal) {
  const rel = path.relative(rootReal, targetReal);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertProjectFile(root, file, pattern, message) {
  const rootPath = path.resolve(root);
  const absolute = path.resolve(file);
  if (!within(rootPath, absolute)) {
    throw new FixProposalError('OUTSIDE_PROJECT', '只能修改当前项目目录内的文件。');
  }
  if (!existsSync(absolute)) {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  let rootReal;
  let real;
  try {
    rootReal = realpathSync(rootPath);
    real = realpathSync(absolute);
  } catch {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  if (!isWithinReal(rootReal, real)) {
    throw new FixProposalError('OUTSIDE_PROJECT', '只能修改当前项目目录内的文件。');
  }
  if (!pattern.test(real)) {
    throw new FixProposalError('BAD_FILE_TYPE', message);
  }
  if (!statSync(real).isFile()) {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  return real;
}

function assertStableRealFile(realFile, root) {
  if (!existsSync(realFile)) {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  const real = realpathSync(realFile);
  if (real !== realFile) {
    throw new FixProposalError('OUTSIDE_PROJECT', '文件真实路径发生变化，拒绝写入。');
  }
  const rootReal = realpathSync(path.resolve(root));
  if (!isWithinReal(rootReal, real)) {
    throw new FixProposalError('OUTSIDE_PROJECT', '只能修改当前项目目录内的文件。');
  }
  if (!statSync(real).isFile()) {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  return real;
}

function assertPageFile(root, file) {
  return assertProjectFile(root, file, /\.html?$/i, '当前只支持直接修改 .html / .htm 页面。');
}

function assertBackupDir(root, dir) {
  mkdirSync(dir, { recursive: true });
  const rootReal = realpathSync(path.resolve(root));
  const dirReal = realpathSync(dir);
  if (!isWithinReal(rootReal, dirReal)) {
    throw new FixProposalError('BAD_BACKUP', '备份目录不在当前项目目录内。');
  }
  return dirReal;
}

function backupDir(root, markerId) {
  return path.join(path.resolve(root), ...BACKUP_ROOT, `${Date.now()}-${markerId}`);
}

/**
 * 应用一条已校验的提案。
 * @param {{root:string, file:string, proposal:object}} opts
 */
export function applyPageFix({ root, file, proposal }) {
  const absolute = assertPageFile(root, file);
  const normalized = validateFixProposal(
    { selector: proposal?.selector },
    proposal,
  );

  const html = readFileSync(absolute, 'utf8');
  const markerId = `sn-fix-${randomUUID().slice(0, 8)}`;
  const declarations = Object.entries(normalized.declarations)
    .map(([property, value]) => `  ${property}: ${value};`)
    .join('\n');
  const styleTag = [
    `<style data-sn-fix="${markerId}">`,
    `${normalized.selector} {`,
    declarations,
    '}',
    '</style>',
  ].join('\n');

  const closeHead = /<\/head\s*>/i;
  const match = closeHead.exec(html);
  if (!match) {
    throw new FixProposalError('NO_HEAD', '页面里找不到 </head>，无法安全插入覆盖样式。');
  }
  const insertAt = match.index;
  const patched = `${html.slice(0, insertAt)}${styleTag}\n${html.slice(insertAt)}`;

  const dir = backupDir(root, markerId);
  const realDir = assertBackupDir(root, dir);
  const backupPath = path.join(realDir, path.basename(absolute));
  copyFileSync(absolute, backupPath);

  assertStableRealFile(absolute, root);
  writeFileSync(absolute, patched, 'utf8');
  return {
    file: absolute,
    markerId,
    backupPath,
    inserted: styleTag,
    declarations: normalized.declarations,
  };
}

function renderDeclarations(declarations) {
  return Object.entries(declarations)
    .map(([property, value]) => `  ${property}: ${value};`)
    .join('\n');
}

function cssParseError(message) {
  return new FixProposalError('CSS_PARSE_FAILED', message);
}

function skipCssComment(css, index, end) {
  const close = css.indexOf('*/', index + 2);
  if (close < 0 || close + 2 > end) throw cssParseError('CSS 注释未闭合，拒绝修改。');
  return close + 2;
}

function skipCssString(css, index, end) {
  const quote = css[index];
  let i = index + 1;
  while (i < end) {
    if (css[i] === '\\') {
      i += 2;
      continue;
    }
    if (css[i] === quote) return i + 1;
    i += 1;
  }
  throw cssParseError('CSS 字符串未闭合，拒绝修改。');
}

function findCssBlockEnd(css, open, end) {
  let depth = 0;
  let i = open;
  while (i < end) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      i = skipCssComment(css, i, end);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(css, i, end);
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  throw cssParseError('CSS 大括号不匹配，拒绝修改。');
}

function stripCssComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      i = skipCssComment(text, i, text.length);
      continue;
    }
    if (ch === '"' || ch === "'") {
      const next = skipCssString(text, i, text.length);
      out += text.slice(i, next);
      i = next;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function scanCssRules(css) {
  const rules = [];
  function parseRange(start, end, nested) {
    let i = start;
    let preludeStart = start;
    while (i < end) {
      const ch = css[i];
      if (ch === '/' && css[i + 1] === '*') {
        i = skipCssComment(css, i, end);
        continue;
      }
      if (ch === '"' || ch === "'") {
        i = skipCssString(css, i, end);
        continue;
      }
      if (ch === '{') {
        const close = findCssBlockEnd(css, i, end);
        const prelude = stripCssComments(css.slice(preludeStart, i)).trim();
        if (prelude.startsWith('@')) {
          parseRange(i + 1, close, true);
        } else if (prelude) {
          rules.push({
            selectorText: prelude,
            preludeStart,
            bodyStart: i + 1,
            bodyEnd: close,
            ruleEnd: close + 1,
          });
        }
        i = close + 1;
        preludeStart = i;
        continue;
      }
      if (ch === '}') {
        if (!nested) throw cssParseError('CSS 大括号不匹配，拒绝修改。');
        return;
      }
      if (ch === ';') {
        i += 1;
        preludeStart = i;
        continue;
      }
      i += 1;
    }
  }
  parseRange(0, css.length, false);
  return rules;
}

function splitTopLevelCommas(text) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      i = skipCssComment(text, i, text.length);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(text, i, text.length);
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts;
}

function normalizeSelector(selector) {
  return stripCssComments(selector).replace(/\s+/g, ' ').trim();
}

function ruleMatchesSelector(rule, normalizedTarget) {
  return splitTopLevelCommas(rule.selectorText)
    .some((part) => normalizeSelector(part) === normalizedTarget);
}

function findTopLevelColon(text) {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '/' && text[i + 1] === '*') {
      i = skipCssComment(text, i, text.length);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(text, i, text.length);
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    else if ((ch === ')' || ch === ']') && depth > 0) depth -= 1;
    else if (ch === ':' && depth === 0) return i;
    i += 1;
  }
  return -1;
}

function leadingCssTriviaLength(text) {
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i += 1;
      continue;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      i = skipCssComment(text, i, text.length);
      continue;
    }
    break;
  }
  return i;
}

function parseBodySegments(css, bodyStart, bodyEnd) {
  const segments = [];
  let segmentStart = bodyStart;
  const push = (end) => {
    const raw = css.slice(segmentStart, end);
    const triviaLen = leadingCssTriviaLength(raw);
    const body = raw.slice(triviaLen);
    const colon = findTopLevelColon(body);
    if (colon < 0) return;
    const property = body.slice(0, colon).trim();
    if (!/^(?:--)?[a-zA-Z_][\w-]*$/.test(property)) return;
    const valueRaw = body.slice(colon + 1);
    const trimmedValue = valueRaw.replace(/\s+$/, '');
    const trailing = valueRaw.slice(trimmedValue.length);
    const important = /!\s*important\s*$/i.test(trimmedValue);
    const value = trimmedValue
      .replace(/!\s*important\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    segments.push({
      start: segmentStart,
      end,
      trivia: raw.slice(0, triviaLen),
      trailing,
      property: property.toLowerCase(),
      important,
      value,
    });
  };
  let i = bodyStart;
  while (i < bodyEnd) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      i = skipCssComment(css, i, bodyEnd);
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipCssString(css, i, bodyEnd);
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      i += 1;
      while (i < bodyEnd && depth > 0) {
        const next = css[i];
        if (next === '/' && css[i + 1] === '*') {
          i = skipCssComment(css, i, bodyEnd);
          continue;
        }
        if (next === '"' || next === "'") {
          i = skipCssString(css, i, bodyEnd);
          continue;
        }
        if (next === '(') depth += 1;
        else if (next === ')') depth -= 1;
        i += 1;
      }
      continue;
    }
    if (ch === ';') {
      push(i);
      i += 1;
      segmentStart = i;
      continue;
    }
    i += 1;
  }
  if (segmentStart < bodyEnd) push(bodyEnd);
  return segments;
}

function verifyPatchedCss(css, normalizedTarget, declarations) {
  const rules = scanCssRules(css).filter((rule) => ruleMatchesSelector(rule, normalizedTarget));
  if (!rules.length) {
    throw new FixProposalError('CSS_EDIT_FAILED', '修改后找不到目标选择器，拒绝写入。');
  }
  const found = new Set();
  for (const rule of rules) {
    for (const segment of parseBodySegments(css, rule.bodyStart, rule.bodyEnd)) {
      if (!Object.prototype.hasOwnProperty.call(declarations, segment.property)) continue;
      const expected = String(declarations[segment.property]).replace(/\s+/g, ' ').trim().toLowerCase();
      if (segment.value === expected) found.add(segment.property);
    }
  }
  for (const property of Object.keys(declarations)) {
    if (!found.has(property)) {
      throw new FixProposalError('CSS_EDIT_FAILED', `CSS 修改后无法确认属性 ${property}，拒绝写入。`);
    }
  }
}

/**
 * 把提案写回外部 CSS 文件：命中已有规则就合并声明，否则在文件末尾追加一条带标记的规则。
 * @param {{root:string, cssFile:string, proposal:object}} opts
 */
export function applyCssFix({ root, cssFile, proposal }) {
  const absolute = assertProjectFile(root, cssFile, /\.css$/i, '只能写回 .css 文件。');
  const normalized = validateFixProposal({ selector: proposal?.selector }, proposal);
  const css = readFileSync(absolute, 'utf8');
  const markerId = `sn-fix-${randomUUID().slice(0, 8)}`;
  const declarations = normalized.declarations;
  const normalizedTarget = normalizeSelector(normalized.selector);

  const rules = scanCssRules(css);
  const matching = rules.filter((rule) => ruleMatchesSelector(rule, normalizedTarget));
  const patches = [];
  const replacedProps = new Set();
  for (const rule of matching) {
    for (const segment of parseBodySegments(css, rule.bodyStart, rule.bodyEnd)) {
      if (!Object.prototype.hasOwnProperty.call(declarations, segment.property)) continue;
      replacedProps.add(segment.property);
      const text = `${segment.trivia}${segment.property}: ${declarations[segment.property]}`
        + `${segment.important ? ' !important' : ''}${segment.trailing}`;
      patches.push({ start: segment.start, end: segment.end, text });
    }
  }
  const missing = Object.keys(declarations).filter((property) => !replacedProps.has(property));
  let patched;
  let mode;
  let inserted;
  if (!matching.length) {
    inserted = `/* SN-FIX:${markerId} */\n${normalized.selector} {\n${renderDeclarations(declarations)}\n}`;
    patched = `${css.replace(/\s*$/, '')}\n\n${inserted}\n`;
    mode = 'appended';
  } else {
    if (missing.length) {
      const rule = matching[matching.length - 1];
      const body = css.slice(rule.bodyStart, rule.bodyEnd);
      const multiline = body.includes('\n');
      const trimmedBody = body.replace(/\s+$/, '');
      const needsSeparator = trimmedBody.length > 0 && !trimmedBody.endsWith(';');
      const insertion = `${needsSeparator ? ';' : ''}${missing.map((property) => (
        `${multiline ? '\n  ' : ' '}${property}: ${declarations[property]};`
      )).join('')}`;
      patches.push({ start: rule.bodyEnd, end: rule.bodyEnd, text: insertion });
    }
    patches.sort((left, right) => right.start - left.start);
    patched = css;
    for (const patch of patches) {
      patched = patched.slice(0, patch.start) + patch.text + patched.slice(patch.end);
    }
    mode = 'merged';
    inserted = renderDeclarations(declarations);
  }

  verifyPatchedCss(patched, normalizedTarget, declarations);

  const dir = backupDir(root, markerId);
  const realDir = assertBackupDir(root, dir);
  const backupPath = path.join(realDir, path.basename(absolute));
  copyFileSync(absolute, backupPath);
  assertStableRealFile(absolute, root);
  writeFileSync(absolute, patched, 'utf8');

  return {
    file: absolute,
    markerId,
    backupPath,
    mode,
    inserted,
    declarations,
  };
}

/** 用备份还原页面或 CSS 文件。 */
export function rollbackPageFix({ root, file, backupPath }) {
  const absolute = assertProjectFile(root, file, /\.(html?|css)$/i, '只支持还原 .html/.htm/.css 文件。');
  const backupInput = path.resolve(backupPath || '');
  const backupRoot = path.join(path.resolve(root), ...BACKUP_ROOT);
  if (!backupPath || !existsSync(backupInput)) {
    throw new FixProposalError('BACKUP_NOT_FOUND', '备份文件不存在。');
  }
  if (!existsSync(backupRoot)) {
    throw new FixProposalError('BAD_BACKUP', '备份路径不在本项目的备份目录内。');
  }
  const rootReal = realpathSync(path.resolve(root));
  const backupRootReal = realpathSync(backupRoot);
  if (!isWithinReal(rootReal, backupRootReal)) {
    throw new FixProposalError('BAD_BACKUP', '备份目录不在当前项目目录内。');
  }
  const backupReal = realpathSync(backupInput);
  if (!isWithinReal(backupRootReal, backupReal)) {
    throw new FixProposalError('BAD_BACKUP', '备份路径不在本项目的备份目录内。');
  }
  if (!statSync(backupReal).isFile()) {
    throw new FixProposalError('BACKUP_NOT_FOUND', '备份文件不存在。');
  }
  if (path.basename(backupReal) !== path.basename(absolute)) {
    throw new FixProposalError('BAD_BACKUP', '备份文件与目标文件不一致。');
  }
  assertStableRealFile(absolute, root);
  copyFileSync(backupReal, absolute);
  return { restored: true, file: absolute, backupPath: backupReal };
}

/** 在页面里查同一个 selector 的当前事实；找不到返回 {found:false}。 */
export function elementFactsExpression(selector) {
  return `(() => {
    const sel = ${JSON.stringify(String(selector))};
    let el = null;
    try { el = document.querySelector(sel); } catch (e) { return { found: false, error: 'bad-selector' }; }
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let hit = null;
    try { hit = document.elementFromPoint(cx, cy); } catch (e) { hit = null; }
    const covered = hit && hit !== el && !el.contains(hit);
    const hitCs = covered ? getComputedStyle(hit) : null;
    const tag = el.tagName.toLowerCase();
    const label = tag
      + (el.id ? '#' + el.id : '')
      + (typeof el.className === 'string' && el.className
        ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.')
        : '');
    return {
      found: true,
      selector: sel,
      label,
      text: (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 120),
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      viewport: { w: window.innerWidth, h: window.innerHeight },
      inViewport: r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth,
      style: {
        position: cs.position,
        zIndex: cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10),
        display: cs.display,
        visibility: cs.visibility,
        opacity: cs.opacity,
        overflow: cs.overflow,
      },
      coveredBy: covered ? {
        label: hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : ''),
        tag: hit.tagName.toLowerCase(),
        position: hitCs.position,
        zIndex: hitCs.zIndex === 'auto' ? null : parseInt(hitCs.zIndex, 10),
      } : null,
    };
  })()`;
}

/**
 * 判定修复是否达成目标。只依据重新观察到的真实环境事实。
 * @param {{coveredBy?:object|null, rect?:object, inViewport?:boolean}} before 指认时的事实
 * @param {{found:boolean, coveredBy?:object|null, rect?:object, inViewport?:boolean}} after
 */
export function decideFixVerdict(before, after) {
  if (!after || !after.found) return 'regressed';
  const beforeCovered = Boolean(before && before.coveredBy);
  const afterCovered = Boolean(after.coveredBy);
  if (beforeCovered && !afterCovered && after.inViewport) return 'fixed';
  if (!beforeCovered && afterCovered) return 'regressed';
  if (beforeCovered && afterCovered) return 'not-fixed';
  const moved = Boolean(
    before && before.rect && after.rect
    && (before.rect.x !== after.rect.x
      || before.rect.y !== after.rect.y
      || before.rect.w !== after.rect.w
      || before.rect.h !== after.rect.h),
  );
  return moved ? 'changed' : 'not-fixed';
}
