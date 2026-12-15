// page-inspector.js — 页面感知层（M1/U1，移植自 main 线的零依赖 CDP 实现）
// 职责：把「用户看到的页面」变成「程序能判断的结构化事实」。
//
// 为什么不用视觉模型看图：布局遮挡本质是几何问题——谁的框盖住了谁的框、z-index 谁高、
// 能不能点。这些用 DOM + computedStyle 能精确算出来，比"模型觉得像遮挡"可靠得多，
// 而且结论可复现、可回归。截图只作为给人看的证据，不作为判断依据。
//
// 零依赖：Chromium 用系统已装的，CDP 走原生 WebSocket。

import { spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 按平台探测 Chromium 可执行文件。
 * 硬编码 /usr/bin/chromium 在 Windows 上必然失败——用户不该为了跑个演示去查路径。
 * 顺序：环境变量 > 平台常见安装位置 > PATH 里的名字（Linux 交给系统解析）。
 * @returns {string} 找到的路径；一个都没找到时返回首选候选，由 launch() 报可读错误
 */
export function detectChromium() {
  const fromEnv = process.env.STARTNIGHT_CHROMIUM;
  if (fromEnv) return fromEnv;

  const candidates = [];
  if (process.platform === 'win32') {
    const bases = [
      process.env.PROGRAMFILES,
      process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA,
    ].filter(Boolean);
    for (const base of bases) {
      candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(base, 'Chromium', 'Application', 'chrome.exe'));
    }
    // 便携式常见落点
    candidates.push(path.join(process.env.USERPROFILE || '', 'chromium', 'chrome.exe'));
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/snap/bin/chromium',
    );
  }

  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  // 没找到：返回首选候选，让 launch() 抛出带提示的错误（提示里会说明怎么指定）
  return candidates[0] || 'chromium';
}

/** 在页面里跑的检测脚本：找出「非预期遮挡」。返回结构化结果。 */
const LAYOUT_AUDIT_SRC = String.raw`
(() => {
  const VW = window.innerWidth, VH = window.innerHeight;

  /** 元素的人类可读标识 */
  function labelOf(el) {
    if (!el) return '(null)';
    const id = el.id ? '#' + el.id : '';
    const cls = (el.className && typeof el.className === 'string')
      ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.')
      : '';
    const tag = el.tagName.toLowerCase();
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    return tag + id + cls + (text ? ' "' + text + '"' : '');
  }

  function styleOf(el) {
    const cs = getComputedStyle(el);
    return {
      position: cs.position,
      zIndex: cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10),
      overflow: cs.overflow,
      display: cs.display,
      visibility: cs.visibility,
      pointerEvents: cs.pointerEvents,
      transform: cs.transform,
    };
  }

  /**
   * 该元素是否建立新的层叠上下文。
   * 这是「z-index 能不能跨层比较」的判据：z-index 只在同一个层叠上下文内有效，
   * 子元素的 z-index 再大也翻不出父级建立的那个上下文。
   * 模型给「给按钮加 z-index:100 就能盖住浮层」却失败，正是漏了这一层。
   */
  function makesStackingContext(cs) {
    if (!cs) return false;
    if (cs.position === 'fixed' || cs.position === 'sticky') return true;
    if (cs.zIndex !== 'auto' && cs.position !== 'static') return true;
    if (cs.opacity !== '' && parseFloat(cs.opacity) < 1) return true;
    if (cs.transform && cs.transform !== 'none') return true;
    if (cs.filter && cs.filter !== 'none') return true;
    if (cs.isolation === 'isolate') return true;
    if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') return true;
    if (cs.willChange && /transform|opacity|filter/.test(cs.willChange)) return true;
    if (cs.contain && /paint|layout|strict|content/.test(cs.contain)) return true;
    return false;
  }

  /** 祖先链（由近到远），标注每一级是否切断了层叠上下文 */
  function ancestorChainOf(el, max) {
    const out = [];
    let cur = el ? el.parentElement : null;
    while (cur && cur !== document.documentElement && out.length < (max || 6)) {
      const cs = getComputedStyle(cur);
      out.push({
        label: labelOf(cur),
        position: cs.position,
        zIndex: cs.zIndex === 'auto' ? null : parseInt(cs.zIndex, 10),
        stackingContext: makesStackingContext(cs),
      });
      cur = cur.parentElement;
    }
    return out;
  }

  const isVisible = (el, cs) => {
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (parseFloat(cs.opacity ?? '1') === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom, area: r.width * r.height };
  };

  const overlapArea = (a, b) => {
    const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
    const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
    return w * h;
  };

  const isAncestor = (a, b) => a !== b && a.contains(b);
  const related = (a, b) => isAncestor(a, b) || isAncestor(b, a);

  // ── 1. 收集所有「浮层候选」：position fixed/absolute 且有 z-index，或 sticky ──
  const all = Array.from(document.querySelectorAll('body *'));
  const layers = [];
  const normal = [];

  for (const el of all) {
    const cs = getComputedStyle(el);
    if (!isVisible(el, cs)) continue;
    const st = styleOf(el);
    const floating = (st.position === 'fixed' || st.position === 'absolute' || st.position === 'sticky')
      && st.zIndex !== null;
    const rec = { el, label: labelOf(el), st, rect: rectOf(el) };
    if (floating) layers.push(rec);
    else normal.push(rec);
  }

  // ── 2. 找遮挡：浮层盖住了「交互元素」且不是它的祖先 ──
  const INTERACTIVE = 'a,button,input,select,textarea,[role="button"],[onclick],[tabindex]';
  const interactives = Array.from(document.querySelectorAll(INTERACTIVE))
    .filter((el) => isVisible(el, getComputedStyle(el)))
    .map((el) => ({ el, label: labelOf(el), rect: rectOf(el) }));

  const occlusions = [];
  for (const layer of layers) {
    // 浮层自身不接收点击（pointer-events:none）→ 不算遮挡交互
    if (layer.st.pointerEvents === 'none') continue;

    for (const target of interactives) {
      // 同一元素不可能遮挡自己；祖先/后代重叠属正常嵌套。两者都要排除，
      // 否则「button 盖住 button」这类自遮挡会污染报告，让人不再信这份审计。
      if (layer.el === target.el || related(layer.el, target.el)) continue;
      const ov = overlapArea(layer.rect, target.rect);
      if (ov <= 0) continue;
      const ratio = ov / Math.max(1, target.rect.area);
      if (ratio < 0.3) continue; // 盖上不到三成不算致命

      // 遮挡层 z-index 必须真的更高（同为 auto 时按 DOM 顺序，这里保守跳过）
      if (layer.st.zIndex === null) continue;

      // 真正验证：被盖住的点，elementFromPoint 返回的是不是遮挡层（或其后代）
      const cx = Math.max(target.rect.x, layer.rect.x) + Math.min(
        Math.min(target.rect.right, layer.rect.right) - Math.max(target.rect.x, layer.rect.x), 200) / 2;
      const cy = Math.max(target.rect.y, layer.rect.y) + Math.min(
        Math.min(target.rect.bottom, layer.rect.bottom) - Math.max(target.rect.y, layer.rect.y), 200) / 2;
      let hit = null;
      try { hit = document.elementFromPoint(cx, cy); } catch (_) { hit = null; }
      const actuallyBlocked = !!hit && (hit === layer.el || layer.el.contains(hit));

      occlusions.push({
        blocker: layer.label,
        blockerPosition: layer.st.position,
        blockerZ: layer.st.zIndex,
        blockerRect: { x: Math.round(layer.rect.x), y: Math.round(layer.rect.y), w: Math.round(layer.rect.w), h: Math.round(layer.rect.h) },
        // 层叠上下文信息：z-index 只在同一上下文内比较，祖先一旦建立了新上下文，
        // 子元素再大的 z-index 也翻不出去。缺这份数据，模型只能瞎猜。
        blockerAncestors: ancestorChainOf(layer.el),
        blockerMakesContext: makesStackingContext(layer.st),
        target: target.label,
        targetRect: { x: Math.round(target.rect.x), y: Math.round(target.rect.y), w: Math.round(target.rect.w), h: Math.round(target.rect.h) },
        targetAncestors: ancestorChainOf(target.el),
        targetMakesContext: makesStackingContext(target.st),
        overlapRatio: Math.round(ratio * 100) / 100,
        hitTestAt: hit ? labelOf(hit) : null,
        actuallyBlocked,
      });
    }
  }

  // ── 3. 找溢出：内容超出视口或被裁剪 ──
  const overflows = [];
  for (const rec of normal) {
    const st = rec.st;
    if (st.overflow !== 'visible' && st.overflow !== 'auto' && st.overflow !== 'scroll') {
      if (rec.el.scrollHeight > rec.el.clientHeight + 4 || rec.el.scrollWidth > rec.el.clientWidth + 4) {
        overflows.push({
          element: rec.label,
          overflow: st.overflow,
          scrollH: rec.el.scrollHeight,
          clientH: rec.el.clientHeight,
          scrollW: rec.el.scrollWidth,
          clientW: rec.el.clientWidth,
          clipped: true,
        });
      }
    }
    if (rec.rect.bottom > VH + 2 && st.position !== 'fixed') {
      overflows.push({
        element: rec.label,
        belowViewportBy: Math.round(rec.rect.bottom - VH),
        axis: 'vertical',
        note: '元素底部超出视口',
      });
    }
    // 横向溢出：元素右边界超出视口宽度。原来只查纵向，导致「窄容器塞超宽内容」
    // 这类最常见的布局故障完全检测不到（整页被撑出横向滚动条却报 0 问题）。
    if (rec.rect.right > VW + 2 && st.position !== 'fixed') {
      overflows.push({
        element: rec.label,
        beyondViewportBy: Math.round(rec.rect.right - VW),
        axis: 'horizontal',
        note: '元素右侧超出视口',
      });
    }
  }

  // 整页被撑宽也是横向溢出（谁撑的说不准，但用户会看到横向滚动条）
  const docWidth = Math.max(
    document.documentElement.scrollWidth || 0,
    document.body ? document.body.scrollWidth || 0 : 0,
  );
  if (docWidth > VW + 2) {
    overflows.push({
      element: 'document',
      beyondViewportBy: Math.round(docWidth - VW),
      axis: 'horizontal',
      note: '整页宽度超出视口（出现横向滚动条）',
    });
  }

  // ── 4. 视口与滚动状态 ──
  return {
    viewport: { w: VW, h: VH },
    documentSize: {
      scrollW: document.documentElement.scrollWidth,
      scrollH: document.documentElement.scrollHeight,
    },
    counts: { elements: all.length, floatingLayers: layers.length, interactives: interactives.length },
    // 只保留真正验证过「点不到」的遮挡，避免误报
    occlusions: occlusions.filter((o) => o.actuallyBlocked),
    // 命中测试失败但重叠度高的单独列出，供人工复核
    suspectOcclusions: occlusions.filter((o) => !o.actuallyBlocked),
    overflows: overflows.slice(0, 30),
  };
})()
`;

/** 极简 CDP 客户端（原生 WebSocket，无第三方） */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP 调用失败'));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const handler of handlers) {
            try {
              handler(msg.params || {});
            } catch {
              // 单个事件监听失败不影响 CDP 主流程
            }
          }
        }
      }
    });
  }

  /** 订阅 CDP 事件；返回取消订阅函数。 */
  on(method, handler) {
    let handlers = this.listeners.get(method);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(method, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      if (handlers.size === 0) this.listeners.delete(method);
    };
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP 连接超时')), 10000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('CDP 连接失败')); }, { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() { try { this.ws.close(); } catch (_) { /* noop */ } }
}

export class PageInspector {
  /**
   * @param {{chromiumPath?: string, headless?: boolean, windowSize?: [number,number], timeoutMs?: number}} [opts]
   */
  constructor(opts = {}) {
    this.chromiumPath = opts.chromiumPath || process.env.STARTNIGHT_CHROMIUM || detectChromium();
    this.headless = opts.headless !== false;
    this.windowSize = opts.windowSize || [1440, 900];
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.proc = null;
    this.cdp = null;
    this.profileDir = null;
    this.styleSheets = new Map();
  }

  /** 启动浏览器并连上页面级 CDP */
  async launch() {
    if (!existsSync(this.chromiumPath)) {
      throw new Error(
        `page-inspector: 找不到 Chromium。\n` +
        `  尝试的路径：${this.chromiumPath}\n` +
        `  解决办法（任选其一）：\n` +
        `    1) 装 Google Chrome 或 Microsoft Edge（Windows 自带 Edge 即可）\n` +
        `    2) 设置环境变量 STARTNIGHT_CHROMIUM 指向 chrome.exe / chrome 的完整路径\n` +
        `    3) 构造时传 { chromiumPath: '...' }`
      );
    }
    this.profileDir = mkdtempSync(path.join(os.tmpdir(), 'startnight-inspect-'));
    const args = [
      this.headless ? '--headless=new' : '',
      '--disable-gpu',
      // root 环境必须关沙箱，否则 Chromium 直接退出
      ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
      '--remote-debugging-port=0',
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--allow-file-access-from-files',
      `--window-size=${this.windowSize[0]},${this.windowSize[1]}`,
      'about:blank',
    ].filter(Boolean);

    this.proc = spawn(this.chromiumPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });

    // 从 stderr 里抓 DevTools 地址。注意这里拿到的是 **browser 级** WebSocket，
    // 它不支持 Page.enable 等页面域命令；必须再查 /json/list 找到具体 page target 的 ws 地址。
    const browserWs = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待 DevTools 端口超时')), this.timeoutMs);
      let buf = '';
      this.proc.stderr.on('data', (d) => {
        buf += d.toString();
        const m = buf.match(/ws:\/\/[^\s]+/);
        if (m) { clearTimeout(timer); resolve(m[0]); }
      });
      this.proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chromium 启动失败（exit ${code}）`)); });
    });

    const port = new URL(browserWs).port;
    const listUrl = `http://127.0.0.1:${port}/json/list`;
    const pageWs = await (async () => {
      for (let i = 0; i < 50; i++) {
        try {
          const res = await fetch(listUrl);
          const targets = await res.json();
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) return page.webSocketDebuggerUrl;
        } catch (_) { /* 端口还没就绪，重试 */ }
        await delay(100);
      }
      throw new Error('未能在 /json/list 中找到 page target');
    })();

    this.cdp = await CDP.connect(pageWs);
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    return this;
  }

  /** 打开 URL（支持 file:// 与 http://） */
  async goto(url, { waitMs = 600 } = {}) {
    const loaded = new Promise((resolve) => {
      const onMsg = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.method === 'Page.loadEventFired') resolve();
      };
      this.cdp.ws.addEventListener('message', onMsg, { once: false });
      setTimeout(resolve, this.timeoutMs);
    });
    await this.cdp.send('Page.navigate', { url });
    await loaded;
    await delay(waitMs); // 让前端框架完成首屏渲染
    return this;
  }

  /** 在页面上下文执行表达式，返回值 */
  async evaluate(expression) {
    const res = await this.cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`页面内执行出错：${res.exceptionDetails.text || res.exceptionDetails.exception?.description}`);
    }
    return res.result?.value;
  }

  /** 布局审计：返回结构化遮挡/溢出报告 */
  async auditLayout() {
    return this.evaluate(LAYOUT_AUDIT_SRC);
  }

  /**
   * 取某个 selector 命中元素匹配到的真实 CSS 规则与源文件（CDP CSS domain）。
   * 返回的 sourceURL 可用于定位外部 .css；inline <style> 的 sourceURL 通常是页面自身。
   */
  async matchedStyles(selector) {
    await this.cdp.send('DOM.enable');
    this.styleSheets = new Map();
    const off = this.cdp.on('CSS.styleSheetAdded', (params) => {
      const header = params && params.header;
      if (header && header.styleSheetId) {
        this.styleSheets.set(header.styleSheetId, header.sourceURL || null);
      }
    });
    try {
      await this.cdp.send('CSS.enable');
      // 给 styleSheetAdded 事件一点时间到达，否则 sourceURL 会缺失。
      await delay(200);
      const doc = await this.cdp.send('DOM.getDocument', { depth: 0 });
      const queried = await this.cdp.send('DOM.querySelector', {
        nodeId: doc.root.nodeId,
        selector,
      });
      if (!queried || !queried.nodeId) return { found: false, rules: [] };
      const matched = await this.cdp.send('CSS.getMatchedStylesForNode', {
        nodeId: queried.nodeId,
      });
      const rules = [];
      for (const entry of (matched && matched.matchedCSSRules) || []) {
        const rule = entry.rule || {};
        const origin = rule.origin || entry.origin || 'regular';
        if (origin !== 'regular') continue;
        const sourceURL = rule.styleSheetId
          ? (this.styleSheets.get(rule.styleSheetId) || null)
          : null;
        const properties = ((rule.style && rule.style.cssProperties) || [])
          .map((item) => ({
            name: item.name,
            value: item.value,
            important: Boolean(item.important),
            disabled: Boolean(item.disabled),
          }))
          .filter((item) => item.name);
        if (!properties.length) continue;
        rules.push({
          selector: (rule.selectorList && rule.selectorList.text) || null,
          sourceURL,
          properties,
          origin,
        });
      }
      return { found: true, rules };
    } finally {
      off();
      try {
        await this.cdp.send('CSS.disable');
      } catch {
        // CSS domain 未启用或已断开时忽略
      }
    }
  }

  /** 截图，返回保存路径 */
  async screenshot(outPath, { fullPage = false } = {}) {
    let clip;
    if (fullPage) {
      const m = await this.cdp.send('Page.getLayoutMetrics');
      const size = m.cssContentSize || m.contentSize;
      clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
    }
    const res = await this.cdp.send('Page.captureScreenshot', {
      format: 'png',
      ...(clip ? { clip, captureBeyondViewport: true } : {}),
    });
    writeFileSync(outPath, Buffer.from(res.data, 'base64'));
    return outPath;
  }

  /** 取某个 CSS 选择器的元素几何信息（用于"用户框选区域 → 定位元素"） */
  async elementAtPoint(x, y) {
    return this.evaluate(`(() => {
      const el = document.elementFromPoint(${Number(x)}, ${Number(y)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        className: typeof el.className === 'string' ? el.className : null,
        text: (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        position: cs.position,
        zIndex: cs.zIndex,
        chain: (() => {
          const out = [];
          let cur = el;
          while (cur && cur !== document.documentElement) {
            out.push(cur.tagName.toLowerCase() + (cur.id ? '#' + cur.id : '') +
              (typeof cur.className === 'string' && cur.className ? '.' + cur.className.trim().split(/\\s+/)[0] : ''));
            cur = cur.parentElement;
          }
          return out.slice(0, 8);
        })(),
      };
    })()`);
  }

  async close() {
    if (this.cdp) this.cdp.close();
    if (this.proc) {
      this.proc.kill('SIGTERM');
      await delay(200);
      try { this.proc.kill('SIGKILL'); } catch (_) { /* 已退出 */ }
      if (typeof this.proc.once === 'function') {
        await Promise.race([
          new Promise((resolve) => this.proc.once('exit', resolve)),
          delay(1000),
        ]);
      }
    }
    if (this.profileDir) {
      try {
        rmSync(this.profileDir, {
          recursive: true,
          force: true,
          maxRetries: 50,
          retryDelay: 100,
        });
      } catch (error) {
        if (!['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) throw error;
      }
    }
  }
}

export { LAYOUT_AUDIT_SRC };
