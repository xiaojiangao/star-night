import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import {
  findBrowser,
  launchBrowser,
  waitFor,
} from './helpers/browser.mjs';

let server = null;
let browser = null;
let root = '';
let oldHome;
let skipReason = '';

function listen(httpServer) {
  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => resolve(httpServer.address().port));
  });
}

function closeServer(httpServer) {
  return new Promise((resolve) => httpServer.close(resolve));
}

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-react-'));
  oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    [
      '# 鉴权',
      '',
      '支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。',
      '回调失败后按 1s、5s、30s 退避重试。',
      '',
    ].join('\n'),
  );

  server = createServer();
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/react/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('React 工作台：三栏布局、项目打开、流式提问、引用回跳、Trace 与内容搜索', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;

  const layout = await evaluate(`(() => ({
    rail: !!document.querySelector('.rail'),
    sidebar: !!document.querySelector('.sidebar'),
    center: !!document.querySelector('.center'),
    chat: !!document.querySelector('.chat-panel'),
    statusbar: !!document.querySelector('.statusbar'),
    drawer: !!document.querySelector('#taskDrawer'),
    palette: !!document.querySelector('#paletteBackdrop'),
  }))()`);
  const a11y = await evaluate(`(() => ({
    skip: !!document.querySelector('.skip-link[href="#snMain"]'),
    main: !!document.querySelector('#snMain'),
    railLabels: [...document.querySelectorAll('.rail-btn')].every((button) => button.getAttribute('aria-label')),
    dialogs: [...document.querySelectorAll('dialog')].every((dialog) => dialog.getAttribute('aria-label')),
    live: !!document.querySelector('.toasts[role="status"]'),
  }))()`);
  assert.equal(a11y.skip, true);
  assert.equal(a11y.main, true);
  assert.equal(a11y.railLabels, true);
  assert.equal(a11y.dialogs, true);
  assert.equal(a11y.live, true);
  assert.deepEqual(layout, {
    rail: true, sidebar: true, center: true, chat: true,
    statusbar: true, drawer: true, palette: true,
  });

  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(root)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await evaluate('document.querySelector("#rootOpenBtn").click()');

  await waitFor(
    () => evaluate(`
      (document.querySelector('#statusIndex')?.textContent || '').includes('索引就绪')
      && document.querySelectorAll('#fileTree [data-file]').length >= 1
    `),
    30000,
    150,
  );

  await evaluate('document.querySelector("#modelPill").click()');
  await waitFor(
    () => evaluate('!!document.querySelector(".popover.open [data-provider=mock]")'),
    5000,
    60,
  );
  await evaluate('document.querySelector(".popover.open [data-provider=mock]").click()');

  await evaluate(`(() => {
    const input = document.querySelector('#composerInput');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '支付回调怎么验签？');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await evaluate('document.querySelector("#sendBtn").click()');

  await waitFor(
    () => evaluate('!!document.querySelector(".msg.assistant .verify-badge.verified")'),
    20000,
    100,
  );

  const answerState = await evaluate(`(() => {
    const card = [...document.querySelectorAll('.msg.assistant')]
      .find((node) => node.querySelector('.verify-badge.verified'));
    return {
      badge: card.querySelector('.verify-badge').textContent.trim(),
      answer: card.querySelector('.msg-body').textContent,
      citations: card.querySelectorAll('.cite[data-file]').length,
      evidence: card.querySelectorAll('.sn-evidence-item').length,
      hasTrace: !!card.querySelector('[data-action=trace]'),
    };
  })()`);
  assert.equal(answerState.badge, '已验证');
  assert.match(answerState.answer, /支付回调/);
  assert.ok(answerState.citations >= 1);
  assert.ok(answerState.evidence >= 1);
  assert.equal(answerState.hasTrace, true);

  await evaluate('document.querySelector(".msg.assistant .cite[data-file]").click()');
  await waitFor(
    () => evaluate(`
      (document.querySelector('#previewToolbar')?.textContent || '').includes('auth.md')
      && document.querySelectorAll('#previewViewport .md-hit, #previewViewport .sn-line.hit').length >= 1
    `),
    10000,
    80,
  );

  await evaluate('document.querySelector(".msg.assistant [data-action=trace]").click()');
  await waitFor(
    () => evaluate(`
      document.querySelector('#traceDialog')?.open
      && document.querySelectorAll('#traceDialog .sn-trace-step').length >= 4
    `),
    8000,
    80,
  );
  await evaluate('document.querySelector("#traceDialog").close()');

  // Palette content search opens the cited location.
  await evaluate('document.querySelector("#commandTrigger").click()');
  await waitFor(() => evaluate('document.querySelector("#paletteBackdrop").classList.contains("open")'), 5000, 50);
  await evaluate(`(() => {
    const input = document.querySelector('.palette-search input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '支付回调');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelectorAll(".palette-item[data-kind=content]").length >= 1'),
    8000,
    100,
  );
  await evaluate('document.querySelector(".palette-item[data-kind=content]").click()');
  await waitFor(
    () => evaluate(`(document.querySelector('#previewToolbar')?.textContent || '').includes('auth.md')`),
    8000,
    80,
  );

  assert.deepEqual(errors, []);
});
