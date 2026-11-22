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
    slides: [
      {
        title: '项目汇报',
        body: 'Q4 目标与预算',
        table: [['项目', '金额'], ['Q4 预算', '156000'], ['模型调用', '60000']],
        notes: '备注：预算来自 Q4 计划。',
      },
      {
        title: '预算',
        body: 'Q4 预算 156000',
        image: true,
        chart: true,
      },
    ],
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
  if (server) await new Promise((resolve) => server.close(resolve));
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('D3-2 UI：PPTX 幻灯片导航、内容、warning 与引用高亮', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;
  await evaluate(`(() => {
    localStorage.setItem('startnight.provider', 'mock');
    localStorage.setItem('startnight.model', 'mock');
    localStorage.setItem('startnight.profileId', 'mock');
    location.reload();
    return true;
  })()`);
  await waitFor(() => evaluate('document.readyState === "complete"'), 15000, 80);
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
    return {
      text: row.querySelector('.sn-badge-warn')?.textContent || '',
      title: row.querySelector('.sn-badge-warn')?.getAttribute('title') || '',
    };
  })()`);
  assert.equal(badge.text.trim(), '部分');
  assert.match(badge.title, /图片/);

  await evaluate(`(() => {
    const row = [...document.querySelectorAll('#fileTree [data-file]')]
      .find((el) => el.dataset.file === 'docs/deck.pptx');
    row.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".pptx-preview")'), 15000, 80);
  assert.equal(await evaluate('document.querySelectorAll(".ppt-slide-tab").length'), 2);
  assert.match(await evaluate('document.querySelector(".ppt-slide-tab.active").innerText'), /项目汇报/);
  const firstSlide = await evaluate('document.querySelector(".pptx-slide").innerText');
  assert.match(firstSlide, /Q4 目标与预算/);
  assert.match(firstSlide, /Q4 预算/);
  assert.match(firstSlide, /模型调用/);
  assert.match(firstSlide, /备注：预算来自 Q4 计划/);
  assert.match(await evaluate('document.querySelector(".sn-note.sn-bad")?.innerText || ""'), /部分内容未提取/);

  await evaluate('document.querySelector("[data-pptx-slide=\\"1\\"]").click()');
  await waitFor(
    () => evaluate('document.querySelector(".ppt-slide-tab.active")?.innerText.includes("预算")'),
    8000,
    80,
  );
  assert.equal(await evaluate('document.querySelectorAll(".pptx-unsupported").length'), 2);

  await evaluate(`(() => {
    const input = document.querySelector('#composerInput');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, 'docs/deck.pptx 写了什么？');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#sendBtn').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('[...document.querySelectorAll(".cite[data-locator^=\\"pptx:\\"]")].length > 0'),
    30000,
    100,
  );
  const cites = await evaluate(
    '[...document.querySelectorAll(".cite[data-locator^=\\"pptx:\\"]")].map((el) => el.dataset.locator)',
  );
  assert.ok(cites.some((locator) => locator.startsWith('pptx:s1')));
  await evaluate(`(() => {
    const cites = [...document.querySelectorAll('.cite[data-locator^="pptx:"]')];
    const target = cites.find((el) => el.dataset.locator === 'pptx:s1:t3:r2')
      || cites.find((el) => el.dataset.locator.startsWith('pptx:s1:t3:r2'))
      || cites[0];
    target.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".ppt-slide-tab.active")?.innerText.includes("项目汇报")'),
    10000,
    80,
  );
  await waitFor(
    () => evaluate('document.querySelectorAll(".pptx-row.hit, .pptx-cell.hit, .pptx-shape.hit").length > 0'),
    10000,
    80,
  );

  await evaluate(`(() => {
    const button = document.createElement('button');
    button.className = 'cite';
    button.dataset.file = 'docs/deck.pptx';
    button.dataset.locator = 'pptx:s1:t3:r2:c2';
    document.querySelector('#messages').appendChild(button);
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.pptx-cell.hit[data-anchor="pptx:s1:t3:r2:c2"]')`),
    10000,
    80,
  );
  assert.equal(
    await evaluate(`document.querySelectorAll('.pptx-cell.hit[data-anchor="pptx:s1:t3:r2:c2"]').length`),
    1,
  );
  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});
