import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pageUrl = pathToFileURL(path.join(root, 'prototype', 'index.html')).href;

let browser = null;
let skipReason = '';

function findBrowser() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || '';
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, timeout = 15000, interval = 60) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(interval);
  }
  throw new Error(`等待超时（${timeout}ms）${lastError ? `：${lastError.message}` : ''}`);
}

function connectCDP(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const handlers = [];

  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); }, { once: true });
  });

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP 调用失败'));
      else resolve(msg.result);
      return;
    }
    for (const handler of handlers) handler(msg);
  });

  return {
    opened,
    on(handler) { handlers.push(handler); },
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { try { ws.close(); } catch (_) { /* noop */ } },
  };
}

async function launchBrowser(exe) {
  const profile = mkdtempSync(path.join(tmpdir(), 'startnight-test-'));
  const child = spawn(exe, [
    '--headless=new',
    '--disable-gpu',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--allow-file-access-from-files',
    '--window-size=1440,900',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  try {
    port = await waitFor(() => {
      if (!existsSync(portFile)) return null;
      const line = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0];
      return line ? Number(line) : null;
    }, 15000, 100);
  } catch (err) {
    child.kill('SIGKILL');
    throw new Error(`浏览器未启动：${err.message}\n${stderr.slice(0, 800)}`);
  }

  const target = await waitFor(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    const targets = await res.json();
    return targets.find((t) => t.type === 'page') || null;
  }, 10000, 100);

  const cdp = connectCDP(target.webSocketDebuggerUrl);
  await cdp.opened;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');

  const errors = [];
  cdp.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.text || 'Runtime exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const text = msg.params.entry.text || '';
      if (!/favicon/i.test(text)) errors.push(text);
    }
  });

  async function evaluate(expression) {
    const result = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  async function close() {
    try { await cdp.send('Browser.close'); } catch (_) { /* noop */ }
    cdp.close();
    await delay(300);
    try { child.kill('SIGKILL'); } catch (_) { /* noop */ }
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* noop */ }
  }

  await cdp.send('Page.navigate', { url: pageUrl });
  await waitFor(() => evaluate('document.readyState === "complete"'), 15000, 80);
  await waitFor(() => evaluate('document.querySelectorAll("#fileTree .tree-row").length > 0'), 15000, 80);
  await delay(400);

  return { cdp, evaluate, close, errors, profile };
}

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  browser = await launchBrowser(exe);
});

after(async () => {
  if (browser) await browser.close();
});

function requireBrowser(t) {
  if (browser) return true;
  t.skip(skipReason);
  return false;
}

test('原型启动：文件树、Markdown 预览、标签页可见', async (t) => {
  if (!requireBrowser(t)) return;
  const { evaluate } = browser;

  const state = await evaluate(`(() => ({
    title: document.title,
    treeRows: document.querySelectorAll('#fileTree .tree-row').length,
    activeTab: document.querySelector('.tab.active')?.textContent?.trim() || '',
    hasMarkdown: !!document.querySelector('#previewViewport .md'),
    previewChars: document.querySelector('#previewViewport .md')?.textContent?.trim().length || 0,
  }))()`);

  assert.match(state.title, /StartNight/i);
  assert.ok(state.treeRows >= 5, `文件树条目过少：${state.treeRows}`);
  assert.ok(state.activeTab.length > 0, '没有激活的标签页');
  assert.equal(state.hasMarkdown, true, '默认应渲染 Markdown 预览');
  assert.ok(state.previewChars > 100, `预览内容过少：${state.previewChars}`);
});

test('多格式预览：代码 / 表格 / PDF / 图片可切换', async (t) => {
  if (!requireBrowser(t)) return;
  const { evaluate } = browser;

  const open = async (fileId, selector) => {
    await evaluate(`document.querySelector('[data-open-file="${fileId}"]').click()`);
    await waitFor(() => evaluate(`!!document.querySelector('${selector}')`), 5000, 50);
  };

  await open('main-ts', '.code-body');
  assert.ok(await evaluate('document.querySelectorAll(".code-line").length > 3'), '代码行未渲染');

  await open('budget', '.data-table');
  assert.ok(await evaluate('document.querySelectorAll(".data-table tbody tr").length > 0'), '表格行未渲染');

  await open('q4pdf', '.pdf-page');
  assert.ok((await evaluate('document.querySelector(".pdf-page").textContent.trim().length')) > 20, 'PDF 内容为空');

  await open('arch', '.image-canvas');
  assert.ok(await evaluate('!!document.querySelector(".image-canvas svg")'), '图片未渲染');

  await open('prd', '.md');
});

test('划词 → 引用卡片 → 发送 → 回答带引用', async (t) => {
  if (!requireBrowser(t)) return;
  const { evaluate } = browser;

  await evaluate(`(() => {
    const p = document.querySelector('#previewViewport .md p[data-cite]');
    if (!p) throw new Error('找不到可选择的段落');
    const range = document.createRange();
    range.selectNodeContents(p);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 400, clientY: 300 }));
    return sel.toString().length;
  })()`);

  await waitFor(() => evaluate('document.querySelector("#selectionToolbar").classList.contains("show")'), 3000, 50);
  const selected = await evaluate('window.getSelection().toString().trim().length');
  assert.ok(selected >= 2, `选区过短：${selected}`);

  await evaluate('document.querySelector(\'[data-sel="ask"]\').click()');
  await waitFor(() => evaluate('!!document.querySelector(".pending-quote")'), 3000, 50);
  assert.equal(await evaluate('document.activeElement?.id'), 'composerInput', '点击问 AI 后应聚焦输入框');

  const before = await evaluate('document.querySelectorAll(".msg.assistant").length');
  await evaluate(`(() => {
    const input = document.querySelector('#composerInput');
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(input, '这段在讲什么？');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#sendBtn').click();
  })()`);

  await waitFor(
    () => evaluate(`document.querySelectorAll('.msg.assistant').length > ${before}`),
    20000,
    100,
  );
  await waitFor(() => evaluate('!!document.querySelector(".msg.assistant .cite")'), 20000, 100);
  assert.ok(
    await evaluate('document.querySelectorAll(".msg.user").length >= 1'),
    '用户消息未渲染',
  );

  // 引用回跳：点击后应打开目标文件并高亮原文
  await evaluate('document.querySelector(".msg.assistant .cite").click()');
  await waitFor(() => evaluate('!!document.querySelector(".cite-flash")'), 4000, 40);
});

test('任务抽屉与主题切换可用', async (t) => {
  if (!requireBrowser(t)) return;
  const { evaluate } = browser;

  await evaluate('document.querySelector("#queueBtn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskDrawer").getAttribute("aria-hidden") === "false"'), 3000, 50);
  assert.ok(await evaluate('document.querySelector("#taskDrawer").classList.contains("open")'), '任务抽屉未打开');
  assert.ok(await evaluate('document.querySelectorAll("#jobList .job-card").length > 0'), '任务列表为空');

  const before = await evaluate('document.documentElement.dataset.theme');
  await evaluate('document.querySelector("#themeBtn").click()');
  const after = await evaluate('document.documentElement.dataset.theme');
  assert.notEqual(after, before, '主题未切换');
});

test('运行期间无未处理的控制台错误', async (t) => {
  if (!requireBrowser(t)) return;
  await delay(500);
  const relevant = browser.errors.filter((e) => !/favicon/i.test(e));
  assert.deepEqual(relevant, [], `控制台错误：\n${relevant.join('\n')}`);
});
