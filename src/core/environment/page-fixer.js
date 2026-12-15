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

function assertProjectFile(root, file, pattern, message) {
  const absolute = path.resolve(file);
  if (!within(root, absolute)) {
    throw new FixProposalError('OUTSIDE_PROJECT', '只能修改当前项目目录内的文件。');
  }
  if (!pattern.test(absolute)) {
    throw new FixProposalError('BAD_FILE_TYPE', message);
  }
  if (!existsSync(absolute) || !statSync(absolute).isFile()) {
    throw new FixProposalError('FILE_NOT_FOUND', '文件不存在。');
  }
  return absolute;
}

function assertPageFile(root, file) {
  return assertProjectFile(root, file, /\.html?$/i, '当前只支持直接修改 .html / .htm 页面。');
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
  mkdirSync(dir, { recursive: true });
  const backupPath = path.join(dir, path.basename(absolute));
  copyFileSync(absolute, backupPath);

  writeFileSync(absolute, patched, 'utf8');
  return {
    file: absolute,
    markerId,
    backupPath,
    inserted: styleTag,
    declarations: normalized.declarations,
  };
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderDeclarations(declarations) {
  return Object.entries(declarations)
    .map(([property, value]) => `  ${property}: ${value};`)
    .join('\n');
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

  const ruleRe = new RegExp(
    `(^|\\n[ \\t]*)(${escapeRegExp(normalized.selector)})\\s*\\{([\\s\\S]*?)\\}`,
    'm',
  );
  const match = ruleRe.exec(css);
  let patched;
  let mode;
  let inserted;
  if (match) {
    const body = match[3];
    const lines = body.split('\n').filter((line) => line.trim() !== '');
    const replaced = new Set();
    const merged = lines.map((line) => {
      const prop = line.match(/^\s*([a-zA-Z-]+)\s*:/);
      if (prop && Object.prototype.hasOwnProperty.call(declarations, prop[1].toLowerCase())) {
        const key = prop[1].toLowerCase();
        replaced.add(key);
        return `  ${key}: ${declarations[key]};`;
      }
      return line;
    });
    for (const [key, value] of Object.entries(declarations)) {
      if (!replaced.has(key)) merged.push(`  ${key}: ${value};`);
    }
    const block = `${match[1]}${normalized.selector} {\n${merged.join('\n')}\n}`;
    patched = css.slice(0, match.index) + block + css.slice(match.index + match[0].length);
    mode = 'merged';
    inserted = block;
  } else {
    inserted = `/* SN-FIX:${markerId} */\n${normalized.selector} {\n${renderDeclarations(declarations)}\n}`;
    patched = `${css.replace(/\s*$/, '')}\n\n${inserted}\n`;
    mode = 'appended';
  }

  const dir = backupDir(root, markerId);
  mkdirSync(dir, { recursive: true });
  const backupPath = path.join(dir, path.basename(absolute));
  copyFileSync(absolute, backupPath);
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
  const backup = path.resolve(backupPath || '');
  const backupRoot = path.join(path.resolve(root), ...BACKUP_ROOT);
  if (!within(backupRoot, backup)) {
    throw new FixProposalError('BAD_BACKUP', '备份路径不在本项目的备份目录内。');
  }
  if (!existsSync(backup)) {
    throw new FixProposalError('BACKUP_NOT_FOUND', '备份文件不存在。');
  }
  copyFileSync(backup, absolute);
  return { restored: true, file: absolute, backupPath: backup };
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
