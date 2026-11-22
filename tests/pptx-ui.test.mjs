import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';
import { makePptx } from './helpers/pptx-fixture.mjs';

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

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-ui-'));
  oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/deck.pptx'), makePptx({
    slides: [{
      title: '项目汇报',
      body: 'Q4 预算 156000',
      image: true,
      chart: true,
    }],
  }));
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  closeProject(project);
  server = createServer({ watch: false });
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('F-04 UI：文件树显示 PPTX 部分索引标记', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate } = browser;
  await waitFor(() => evaluate('!!document.querySelector("#projectSwitchBtn")'), 15000, 80);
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
    () => evaluate(`[...document.querySelectorAll('#fileTree [data-file]')]
      .some((el) => el.dataset.file === 'docs/deck.pptx')`),
    30000,
    100,
  );
  const badge = await evaluate(`(() => {
    const row = [...document.querySelectorAll('#fileTree [data-file]')]
      .find((el) => el.dataset.file === 'docs/deck.pptx');
    const badge = row.querySelector('.sn-badge-warn');
    return {
      text: badge?.textContent || '',
      title: badge?.getAttribute('title') || '',
    };
  })()`);
  assert.equal(badge.text.trim(), '部分');
  assert.match(badge.title, /图片/);
  assert.match(badge.title, /图表/);
});
