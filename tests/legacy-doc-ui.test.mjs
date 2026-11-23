import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

const ROOT_DIR = import.meta.dirname;
const FIXTURE = path.join(ROOT_DIR, 'fixtures', 'legacy-doc-sample.doc');

let server = null;
let browser = null;
let root = '';
let oldHome;

before(async () => {
  const exe = findBrowser();
  if (!exe) return;
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-legacy-doc-ui-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  copyFileSync(FIXTURE, path.join(root, 'docs', 'legacy-sample.doc'));
  writeFileSync(path.join(root, 'docs', 'readme.md'), '# 说明\n\n普通 Markdown 内容。\n');
  writeFileSync(path.join(root, 'docs', 'unsupported.rtf'), '{\\rtf1\\ansi 不支持格式 RTF}');
  oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.shutdown();
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('旧版 Word UI：文件树可见、纯文本预览、未支持格式有状态', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate, errors } = browser;
  await waitFor(() => evaluate('!!document.querySelector("#projectSwitchBtn")'), 20000, 80);
  await evaluate('document.querySelector("#projectSwitchBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#rootInput")'), 10000, 60);
  await evaluate(`(() => {
    const input = document.querySelector('#rootInput');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(root)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#rootOpenBtn').click();
    return true;
  })()`);

  await waitFor(
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/legacy-sample.doc")'),
    30000,
    100,
  );
  await waitFor(
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/unsupported.rtf")'),
    30000,
    100,
  );
  await waitFor(
    () => evaluate('document.querySelector("#indexLabel")?.innerText.includes("已索引 2/3")'),
    30000,
    100,
  );

  const rtfRow = await evaluate('document.querySelector("[data-file=\\"docs/unsupported.rtf\\"]")?.innerText');
  assert.match(rtfRow, /未索引/);
  const rtfReason = await evaluate('document.querySelector("[data-file=\\"docs/unsupported.rtf\\"] .sn-badge-warn")?.title');
  assert.match(rtfReason, /不支持 \.rtf/);

  await evaluate('document.querySelector("[data-file=\\"docs/legacy-sample.doc\\"]").click()');
  await waitFor(
    () => evaluate('document.querySelector("#previewViewport")?.innerText.includes("LEGACY_DOC_MARKER")'),
    15000,
    80,
  );
  const docPreview = await evaluate('document.querySelector("#previewViewport").innerText');
  assert.match(docPreview, /旧版 Word：仅提取纯文本/);

  await evaluate('document.querySelector("[data-file=\\"docs/unsupported.rtf\\"]").click()');
  await waitFor(
    () => evaluate('document.querySelector("#previewViewport")?.innerText.includes("UNSUPPORTED_FORMAT")'),
    15000,
    80,
  );

  assert.deepEqual(errors.filter((error) => !/404|415|Failed to load resource/.test(error)), []);
});
