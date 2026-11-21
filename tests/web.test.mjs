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

  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-web-'));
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
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('Web 工作台：三栏布局、后台索引、划词、提问、引用回跳与 Trace', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;
  const setTextValue = async (selector, value) => {
    await evaluate(`(() => {
      const field = document.querySelector(${JSON.stringify(selector)});
      const proto = field instanceof window.HTMLTextAreaElement
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 60));
  };

  const layout = await evaluate(`(() => ({
    rail: !!document.querySelector('.rail'),
    sidebar: !!document.querySelector('.sidebar'),
    center: !!document.querySelector('.center'),
    chat: !!document.querySelector('.chat-panel'),
    statusbar: !!document.querySelector('.statusbar'),
    drawer: !!document.querySelector('#taskDrawer'),
    palette: !!document.querySelector('#paletteBackdrop'),
  }))()`);
  assert.deepEqual(layout, {
    rail: true, sidebar: true, center: true, chat: true,
    statusbar: true, drawer: true, palette: true,
  });

  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    input.value = ${JSON.stringify(root)};
    document.querySelector('#rootOpenBtn').click();
    return true;
  })()`);

  await waitFor(
    () => evaluate(`
      (document.querySelector('#statusIndex').textContent || '').includes('索引就绪')
      && document.querySelectorAll('#fileTree [data-file]').length >= 1
    `),
    30000,
    150,
  );

  const indexed = await evaluate(`(() => ({
    status: document.querySelector('#statusIndex').textContent,
    indexLabel: document.querySelector('#indexLabel').textContent,
    fileRows: document.querySelectorAll('#fileTree [data-file]').length,
  }))()`);
  assert.match(indexed.status, /1 文件/);
  assert.match(indexed.indexLabel, /已索引 1\/1/);
  assert.equal(indexed.fileRows, 1);

  // Recently opened projects are offered in the root dialog.
  await evaluate('document.querySelector("#projectSwitchBtn").click()');
  await waitFor(
    () => evaluate(`
      document.querySelector('#rootDialog').open
      && document.querySelectorAll('#recentProjects .sn-recent-project').length >= 1
    `),
    15000,
    60,
  );
  await evaluate('document.querySelector("#rootDialog").close()');

  // Content search in the command palette opens the cited location.
  await evaluate('document.querySelector("#commandTrigger").click()');
  await waitFor(
    () => evaluate('!!document.querySelector("#paletteInput")'),
    15000,
    50,
  );
  await evaluate(`(() => {
    const input = document.querySelector('#paletteInput');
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
    () => evaluate('(document.querySelector("#previewToolbar").textContent || "").includes("auth.md")'),
    8000,
    80,
  );

  // Open the indexed file from the tree; Markdown preview should render.
  await evaluate('document.querySelector("#fileTree [data-file]").click()');
  await waitFor(
    () => evaluate('document.querySelectorAll("#previewViewport .md .sn-line, #previewViewport .md p, #previewViewport .md h1").length >= 1'),
    10000,
    80,
  );

  // Selection toolbar: select the first paragraph and ask AI.
  await evaluate(`(() => {
    const block = document.querySelector('#previewViewport .md p, #previewViewport .md h1');
    if (!block) return false;
    const range = document.createRange();
    range.selectNodeContents(block);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    block.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector("#selectionToolbar").classList.contains("show")'),
    15000,
    50,
  );
  await evaluate('document.querySelector("#selectionToolbar [data-sel=ask]").click()');
  await waitFor(
    () => evaluate('!!document.querySelector("#pendingQuote .pending-quote")'),
    15000,
    50,
  );

  // Switch to Mock through the model popover.
  await evaluate('document.querySelector("#modelPill").click()');
  await waitFor(() => evaluate('document.querySelector("#popover").classList.contains("open")'), 15000, 50);
  await evaluate('document.querySelector("#popover [data-provider=mock]").click()');
  await waitFor(() => evaluate('document.querySelector("#statusModel").textContent.includes("Mock")'), 15000, 50);

  // Save a project memory through the palette → memory dialog.
  await evaluate('document.querySelector("#commandTrigger").click()');
  await waitFor(
    () => evaluate(`[...document.querySelectorAll('.palette-item')]
      .some((node) => node.textContent.includes('项目记忆'))`),
    15000,
    50,
  );
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('.palette-item')]
      .find((node) => node.textContent.includes('项目记忆'));
    item.click();
    return true;
  })()`);
  await waitFor(() => evaluate('document.querySelector("#memoryDialog").open'), 15000, 50);
  await evaluate(`(() => {
    const textarea = document.querySelector('#memoryContent');
    const textSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    textSetter.call(textarea, '项目约定：支付回调验签使用 HMAC-SHA256。');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    const select = document.querySelector('#memoryType');
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
    selectSetter.call(select, 'decision');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await evaluate('document.querySelector("#memorySaveBtn").click()');
  await waitFor(
    () => evaluate('document.querySelectorAll("#memoryList .sn-memory-row").length >= 1'),
    8000,
    80,
  );
  await evaluate('document.querySelector("#memoryDialog").close()');

  await setTextValue('#composerInput', '支付回调怎么验签？');
  await evaluate('document.querySelector("#sendBtn").click()');

  await waitFor(
    () => evaluate('!!document.querySelector(".verify-badge.verified")'),
    20000,
    100,
  );

  const answerState = await evaluate(`(() => {
    const body = document.querySelector('.msg.assistant .msg-body');
    return {
      badge: document.querySelector('.verify-badge').textContent.trim(),
      answer: body ? body.textContent : '',
      citations: document.querySelectorAll('.msg.assistant .cite').length,
      evidence: document.querySelectorAll('.sn-evidence-item').length,
      hasTrace: !!document.querySelector('[data-msg-action="trace"]'),
      memoryUsed: !!document.querySelector('.sn-memory-used'),
    };
  })()`);
  assert.equal(answerState.badge, '已验证');
  assert.match(answerState.answer, /支付回调/);
  assert.ok(answerState.citations >= 1);
  assert.ok(answerState.evidence >= 1);
  assert.equal(answerState.hasTrace, true);
  assert.equal(answerState.memoryUsed, true, '回答应展示本次使用的记忆');

  // "记住" opens the memory dialog prefilled with the answer.
  await evaluate('document.querySelector("[data-msg-action=remember]").click()');
  await waitFor(
    () => evaluate(`
      document.querySelector('#memoryDialog').open
      && document.querySelector('#memoryContent').value.length > 0
    `),
    15000,
    50,
  );
  await evaluate('document.querySelector("#memoryDialog").close()');

  // "记住：..." in chat writes a memory without calling the model.
  await setTextValue('#composerInput', '记住：支付回调统一使用 HMAC-SHA256。');
  await evaluate('document.querySelector("#sendBtn").click()');
  await waitFor(
    () => evaluate(`[...document.querySelectorAll('.msg.assistant .msg-body')]
      .some((node) => node.textContent.includes('已记住'))`),
    8000,
    80,
  );
  await evaluate('document.querySelector("[data-msg-action=open-memory]").click()');
  await waitFor(
    () => evaluate(`document.querySelector('#memoryDialog').open
      && document.querySelector('#memoryList').textContent.includes('HMAC-SHA256')`),
    8000,
    80,
  );
  await evaluate('document.querySelector("#memoryDialog").close()');

  // A not-found answer offers retry actions with the searched keywords.
  await setTextValue('#composerInput', '量子引力在火星上的测量结果是什么？');
  await evaluate('document.querySelector("#sendBtn").click()');
  await waitFor(
    () => evaluate('!!document.querySelector(".sn-suggestions")'),
    115000,
    100,
  );
  await evaluate('document.querySelector(".sn-suggestions [data-suggestion=keywords]").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#composerInput").value || "").trim().length > 0'),
    3000,
    50,
  );
  const keywordValue = await evaluate('document.querySelector("#composerInput").value');
  assert.ok(keywordValue.trim().length > 0, '“换个关键词”应填入检索词');
  await setTextValue('#composerInput', '');

  // Clicking a citation opens the source and highlights the cited block.
  await evaluate('document.querySelector(".msg.assistant .cite[data-file]").click()');
  await waitFor(
    () => evaluate(`
      (document.querySelector('#previewToolbar').textContent || '').includes('auth.md')
      && document.querySelectorAll('#previewViewport .md-hit, #previewViewport .sn-line.hit').length >= 1
    `),
    10000,
    80,
  );

  await evaluate('document.querySelector("[data-msg-action=trace]").click()');
  await waitFor(() => evaluate('document.querySelector("#traceDialog").open'), 15000, 50);
  await waitFor(
    () => evaluate('document.querySelectorAll("#traceBody .sn-trace-step").length >= 4'),
    15000,
    50,
  );
  const traceState = await evaluate(`(() => ({
    steps: document.querySelectorAll('#traceBody .sn-trace-step').length,
    text: document.querySelector('#traceBody').textContent,
  }))()`);
  assert.ok(traceState.steps >= 4);
  assert.match(traceState.text, /retrieve/);
  assert.match(traceState.text, /verify/);

  // Reload restores the session from the Run log (Interaction kernel).
  await browser.cdp.send('Page.reload');
  await waitFor(() => evaluate('document.readyState === "complete"'), 115000, 100);
  await waitFor(
    () => evaluate('document.querySelectorAll(".msg.assistant .msg-body").length >= 1'),
    115000,
    100,
  );
  const restored = await evaluate(`
    [...document.querySelectorAll('.msg.assistant .msg-body')]
      .map((node) => node.textContent).join('\\n')
  `);
  assert.match(restored, /支付回调/);
  assert.ok(
    await evaluate('document.querySelectorAll(".msg.user").length >= 1'),
    '用户问题也应从会话恢复',
  );

  assert.deepEqual(errors, []);
});
