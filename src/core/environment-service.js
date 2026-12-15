// environment-service.js — M1/U1 环境感知入口
//
// 只观察「当前项目目录内的 file:// 页面」和「本机 http(s) 页面」：
//   - 外部站点一律拒绝（未经授权不把用户数字环境送出去）；
//   - 观察是只读的：启动无头 Chromium，读 DOM + computedStyle，用完立即关闭；
//   - 同时只允许一个观察，避免并发拉起多个浏览器。
//
// 事实来源是 DOM/几何，不是视觉模型；截图只作为证据的话后续再加。

import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { PageInspector, detectChromium } from './environment/page-inspector.js';
import { PICK_SCRIPT } from './environment/picker-script.js';
import {
  applyCssFix,
  applyPageFix,
  decideFixVerdict,
  elementFactsExpression,
  rollbackPageFix,
} from './environment/page-fixer.js';
import { FixProposalError, validateFixProposal } from './environment/fix-proposal.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class EnvironmentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EnvironmentError';
    this.code = code;
  }
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function filePathFromUrl(parsed) {
  let p = decodeURIComponent(parsed.pathname);
  // new URL('file://C:/x').pathname === '/C:/x'；file:///C:/x 同样是 '/C:/x'
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  return path.resolve(p);
}

/**
 * 校验并规范化页面地址，同时返回给 UI 的说明。
 * @returns {{url:string, kind:'file'|'http', file?:string}}
 */
export function resolvePageTarget(url, root) {
  const raw = String(url || '').trim();
  if (!raw) throw new EnvironmentError('URL_REQUIRED', '请输入要观察的页面地址。');

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new EnvironmentError('URL_INVALID', '页面地址不是合法 URL。');
  }
  if (parsed.username || parsed.password) {
    throw new EnvironmentError('URL_CREDENTIALS', '页面地址里不能带用户名或密码。');
  }

  if (parsed.protocol === 'file:') {
    const absolute = filePathFromUrl(parsed);
    const projectRoot = path.resolve(root);
    const rel = path.relative(projectRoot, absolute);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new EnvironmentError('URL_OUTSIDE_PROJECT', '只能观察当前项目目录内的本地页面。');
    }
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      throw new EnvironmentError('URL_NOT_FOUND', '页面文件不存在。');
    }
    let real;
    try {
      const rootReal = realpathSync(projectRoot);
      real = realpathSync(absolute);
      const realRel = path.relative(rootReal, real);
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new EnvironmentError('URL_OUTSIDE_PROJECT', '只能观察当前项目目录内的本地页面。');
      }
    } catch (error) {
      if (error instanceof EnvironmentError) throw error;
      throw new EnvironmentError('URL_NOT_FOUND', '页面文件不存在。');
    }
    return { url: pathToFileURL(real).href, kind: 'file', file: real };
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    if (!LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new EnvironmentError('URL_NOT_LOCAL', '只能观察本机页面（localhost / 127.0.0.1）。');
    }
    return { url: parsed.href, kind: 'http' };
  }

  throw new EnvironmentError('URL_SCHEME', '只支持 file:// 或本机 http(s) 页面。');
}

/** 当前是否有页面观察在进行（无头 Chromium 只能串行启动）。 */
let activeObservation = null;

export function environmentCapabilities() {
  const chromiumPath = detectChromium();
  return {
    chromium: { path: chromiumPath, found: existsSync(chromiumPath) },
    allowed: {
      file: '当前项目目录内的本地页面',
      http: '本机 localhost / 127.0.0.1',
    },
    observing: activeObservation
      ? {
        mode: activeObservation.mode || 'observe',
        url: activeObservation.url,
        startedAt: activeObservation.startedAt,
      }
      : null,
  };
}

/**
 * 观察一个页面，返回结构化布局事实。
 * @param {{root:string, url:string, windowSize?:[number,number], timeoutMs?:number}} opts
 */
export async function observePage({ root, url, windowSize, timeoutMs } = {}) {
  const target = resolvePageTarget(url, root);
  if (activeObservation) {
    throw new EnvironmentError('ENV_BUSY', '已有页面观察在进行，等它结束再试。');
  }
  const startedAt = Date.now();
  activeObservation = { url: target.url, startedAt };
  const inspector = new PageInspector({ windowSize, timeoutMs });
  try {
    await inspector.launch();
    await inspector.goto(target.url, { waitMs: 800 });
    const audit = await inspector.auditLayout();
    return {
      ...audit,
      url: target.url,
      kind: target.kind,
      observedAt: Date.now(),
      durationMs: Date.now() - startedAt,
      source: 'DOM + computedStyle（无视觉模型）',
    };
  } catch (err) {
    if (err instanceof EnvironmentError) throw err;
    throw new EnvironmentError('OBSERVE_FAILED', `页面观察失败：${err.message}`);
  } finally {
    try {
      await inspector.close();
    } catch {
      // 关闭失败不覆盖原始结果/错误
    }
    activeObservation = null;
  }
}

/** 在页面里注入元素指认器；返回 'ready' | 'already'。 */
export async function injectPicker(inspector) {
  return inspector.evaluate(PICK_SCRIPT);
}

/** 读取用户右键选中的元素事实；未选择返回 null。 */
export async function readPick(inspector) {
  return inspector.evaluate('window.__SN_PICK_RESULT__ || null');
}

/**
 * 打开一个可见浏览器，让用户用鼠标右键指认元素。
 * 用户交互完成前不返回；Esc 取消，超时自动关闭。
 * @param {{root:string, url:string, timeoutMs?:number}} opts
 */
export async function pickElement({ root, url, timeoutMs = 120000 } = {}) {
  const target = resolvePageTarget(url, root);
  if (activeObservation) {
    throw new EnvironmentError('ENV_BUSY', '已有页面观察或指认在进行，等它结束再试。');
  }
  const timeout = Math.max(5000, Math.min(Number(timeoutMs) || 120000, 300000));
  const startedAt = Date.now();
  activeObservation = { mode: 'pick', url: target.url, startedAt };
  const inspector = new PageInspector({ headless: false });
  try {
    await inspector.launch();
    await inspector.goto(target.url, { waitMs: 800 });
    await injectPicker(inspector);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const picked = await readPick(inspector);
      if (picked) {
        if (picked.cancelled) {
          throw new EnvironmentError('PICK_CANCELLED', '已取消元素指认。');
        }
        let matchedStyles = null;
        if (picked.selector) {
          try {
            matchedStyles = await inspector.matchedStyles(picked.selector);
          } catch (err) {
            matchedStyles = { found: false, rules: [], error: err.message };
          }
        }
        return {
          ...picked,
          matchedStyles,
          kind: target.kind,
          source: 'DOM + computedStyle（无视觉模型）',
          durationMs: Date.now() - startedAt,
        };
      }
      await delay(150);
    }
    throw new EnvironmentError('PICK_TIMEOUT', '等待选择超时，浏览器已关闭。');
  } catch (err) {
    if (err instanceof EnvironmentError) throw err;
    throw new EnvironmentError('PICK_FAILED', `元素指认失败：${err.message}`);
  } finally {
    try {
      await inspector.close();
    } catch {
      // 关闭失败不覆盖原始结果/错误
    }
    activeObservation = null;
  }
}

/** 从指认事实里找一条属于当前项目的 .css 源文件；找不到则回退为内联覆盖。 */
function projectCssTarget(root, before) {
  const rules = before && before.matchedStyles && before.matchedStyles.rules;
  if (!Array.isArray(rules)) return null;
  const projectRoot = path.resolve(root);
  for (const rule of rules) {
    if (!rule || !rule.sourceURL || !/^file:/i.test(rule.sourceURL)) continue;
    let file;
    try {
      file = fileURLToPath(rule.sourceURL);
    } catch {
      continue;
    }
    if (!/\.css$/i.test(file)) continue;
    const resolved = path.resolve(file);
    const rel = path.relative(projectRoot, resolved);
    const lexicalInside = !rel.startsWith('..') && !path.isAbsolute(rel);
    if (!existsSync(resolved)) continue;
    let real;
    try {
      real = realpathSync(resolved);
    } catch {
      continue;
    }
    const rootReal = realpathSync(projectRoot);
    const realRel = path.relative(rootReal, real);
    const realInside = !realRel.startsWith('..') && !path.isAbsolute(realRel);
    if (lexicalInside && !realInside) {
      throw new FixProposalError(
        'OUTSIDE_PROJECT',
        'CSS 源文件通过符号链接指向项目目录外部，拒绝修改。',
      );
    }
    if (!realInside) continue;
    if (!/\.css$/i.test(real)) continue;
    if (!statSync(real).isFile()) continue;
    return real;
  }
  return null;
}

/**
 * 应用一条元素修复提案，并用新的浏览器重新观察同一 selector。
 * 只允许当前项目内的 file:// 页面；http 页面不能直接改源文件。
 */
export async function applyAndVerifyFix({ root, url, proposal, before } = {}) {
  const target = resolvePageTarget(url, root);
  if (target.kind !== 'file') {
    throw new EnvironmentError('APPLY_FILE_ONLY', '只能修改当前项目内的本地页面文件；本机 http 页面不能直接改源文件。');
  }
  const normalized = validateFixProposal(before, proposal);
  if (activeObservation) {
    throw new EnvironmentError('ENV_BUSY', '已有页面观察或指认在进行，等它结束再试。');
  }
  const startedAt = Date.now();
  activeObservation = { mode: 'apply', url: target.url, startedAt };
  try {
    // 元素匹配到的规则来自项目内 .css → 写回 CSS；否则退回页面内联覆盖。
    const cssFile = projectCssTarget(root, before);
    const applied = cssFile
      ? applyCssFix({ root, cssFile, proposal: normalized })
      : applyPageFix({ root, file: target.file, proposal: normalized });
    const applyTarget = cssFile
      ? { kind: 'css', file: cssFile }
      : { kind: 'inline', file: target.file };
    let after = null;
    const inspector = new PageInspector({ headless: true });
    try {
      await inspector.launch();
      await inspector.goto(target.url, { waitMs: 600 });
      after = await inspector.evaluate(elementFactsExpression(normalized.selector));
      if (after && after.found) {
        try {
          after.matchedStyles = await inspector.matchedStyles(normalized.selector);
        } catch (err) {
          after.matchedStyles = { found: false, rules: [], error: err.message };
        }
      }
    } catch (err) {
      after = { found: false, error: `验证失败：${err.message}` };
    } finally {
      try {
        await inspector.close();
      } catch {
        // 关闭失败不覆盖应用结果
      }
    }
    const verdict = after && !after.error ? decideFixVerdict(before, after) : 'unverified';
    return {
      applied: true,
      ...applied,
      applyTarget,
      verdict,
      after,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    activeObservation = null;
  }
}

/** 用备份还原页面文件。 */
export function rollbackFix({ root, file, backupPath } = {}) {
  return rollbackPageFix({ root, file, backupPath });
}
