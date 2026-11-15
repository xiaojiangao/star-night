import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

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
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m4-editor-'));
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'note.txt'), 'alpha\nbeta\n');
  server = createServer();
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('M4 UI：打开文本编辑器、手动编辑、保存、脏状态关闭保护', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate } = browser;
  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    input.value = ${JSON.stringify(root)};
    document.querySelector('#rootOpenBtn').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelectorAll("#fileTree [data-file]").length >= 1'),
    30000,
    120,
  );
  await evaluate('document.querySelector("#fileTree [data-file]").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#previewToolbar")?.textContent || "").includes("note.txt")'),
    10000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.preview-toolbar button')]
      .find((node) => node.textContent.trim() === '编辑');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".workspace-editor .editor-textarea")'), 15000, 80);
  const initial = await evaluate(`(() => ({
    value: document.querySelector('.workspace-editor .editor-textarea').value,
    sessionId: document.querySelector('.workspace-editor').dataset.sessionId,
    version: document.querySelector('.workspace-editor').dataset.versionNumber,
  }))()`);
  assert.equal(initial.value, 'alpha\nbeta\n');
  assert.ok(initial.sessionId);

  await evaluate(`(() => {
    const textarea = document.querySelector('.workspace-editor .editor-textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, 'alpha edited\\nbeta\\n');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".editor-state")?.textContent.includes("未保存")'),
    5000,
    50,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.editor-actions button')]
      .find((node) => node.textContent.trim() === '保存');
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".editor-state")?.textContent.includes("已保存")'),
    15000,
    80,
  );
  assert.equal(readFileSync(path.join(root, 'note.txt'), 'utf8'), 'alpha edited\nbeta\n');
  const saved = await evaluate(`(() => ({
    version: document.querySelector('.workspace-editor').dataset.versionNumber,
    state: document.querySelector('.editor-state').textContent,
  }))()`);
  assert.ok(Number(saved.version) >= 2);

  // Dirty close protection: cancel keeps the tab, confirm closes it.
  await evaluate(`(() => {
    const textarea = document.querySelector('.workspace-editor .editor-textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(textarea, 'dirty\\n');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    window.confirm = () => false;
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".editor-state")?.textContent.includes("未保存")'),
    5000,
    50,
  );
  await evaluate('document.querySelector(".tab.active .tab-close").click()');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(await evaluate('document.querySelectorAll(".tab").length'), 1);
  await evaluate('window.confirm = () => true');
  await evaluate('document.querySelector(".tab.active .tab-close").click()');
  await waitFor(() => evaluate('document.querySelectorAll(".tab").length === 0'), 5000, 50);
  assert.equal(readFileSync(path.join(root, 'note.txt'), 'utf8'), 'alpha edited\nbeta\n');
});
