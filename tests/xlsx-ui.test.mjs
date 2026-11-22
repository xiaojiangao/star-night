import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';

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

const workbook = makeXlsx({
  sharedStrings: ['项目', '金额', 'Q4 预算'],
  sheets: [
    {
      name: '预算总览',
      rows: `
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><f>SUM(B3:B4)</f><v>156000</v></c></row>`,
    },
    { name: '空表', rows: '' },
  ],
});

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-xlsx-ui-'));
  oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/report.xlsx'), workbook);
  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  closeProject(project);

  server = createServer({ watch: false });
  const port = await listen(server);
  browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await closeServer(server);
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

test('D2-2 UI：Sheet tabs、公式展示、引用切换 Sheet 并高亮', async (t) => {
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
      .some((el) => el.dataset.file === 'docs/report.xlsx')`),
    30000,
    100,
  );
  await evaluate(`(() => {
    const row = [...document.querySelectorAll('#fileTree [data-file]')]
      .find((el) => el.dataset.file === 'docs/report.xlsx');
    row.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".xlsx-preview")'), 15000, 80);
  assert.equal(await evaluate('document.querySelectorAll(".sheet-tab").length'), 2);
  assert.match(await evaluate('document.querySelector(".sheet-tab.active").innerText'), /预算总览/);
  assert.match(await evaluate('document.querySelector(".xlsx-preview").innerText'), /SUM\(B3:B4\)/);
  assert.match(await evaluate('document.querySelector(".xlsx-preview").innerText'), /未重算/);
  assert.match(await evaluate('document.querySelector(".sn-note.sn-bad")?.innerText || ""'), /部分内容未索引/);

  await evaluate('document.querySelector("[data-xlsx-tab=\\"1\\"]").click()');
  await waitFor(
    () => evaluate('document.querySelector(".sheet-tab.active")?.innerText.includes("空表")'),
    8000,
    80,
  );

  await evaluate(`(() => {
    const input = document.querySelector('#composerInput');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, 'docs/report.xlsx 写了什么？');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#sendBtn').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('[...document.querySelectorAll(".cite[data-locator^=\\"xlsx:\\"]")].length > 0'),
    30000,
    100,
  );
  const citeLocators = await evaluate(
    '[...document.querySelectorAll(".cite[data-locator^=\\"xlsx:\\"]")].map((el) => el.dataset.locator)',
  );
  assert.ok(citeLocators.some((locator) => locator.startsWith('xlsx:预算总览!')));
  await evaluate(`(() => {
    const cites = [...document.querySelectorAll('.cite[data-locator^="xlsx:"]')];
    const target = cites.find((el) => el.dataset.locator === 'xlsx:预算总览!A2:B2')
      || cites.find((el) => el.dataset.locator.startsWith('xlsx:预算总览!'))
      || cites[0];
    target.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".sheet-tab.active")?.innerText.includes("预算总览")'),
    10000,
    80,
  );
  await waitFor(
    () => evaluate('document.querySelectorAll(".xlsx-cell.hit, .xlsx-row.hit").length > 0'),
    10000,
    80,
  );
  const hit = await evaluate(`(() => ({
    sheet: document.querySelector('.sheet-tab.active')?.innerText || '',
    hits: [...document.querySelectorAll('.xlsx-cell.hit, .xlsx-row.hit')]
      .map((el) => el.dataset.anchor),
  }))()`);
  assert.match(hit.sheet, /预算总览/);
  assert.ok(hit.hits.some((anchor) => anchor.startsWith('xlsx:预算总览!')));

  // A cell-level citation must resolve to the exact cell, not only the sheet.
  await evaluate(`(() => {
    const button = document.createElement('button');
    button.className = 'cite';
    button.dataset.file = 'docs/report.xlsx';
    button.dataset.locator = 'xlsx:预算总览!B2';
    document.querySelector('#messages').appendChild(button);
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.xlsx-cell.hit[data-anchor="xlsx:预算总览!B2"]')`),
    10000,
    80,
  );
  assert.equal(
    await evaluate(`document.querySelectorAll('.xlsx-cell.hit[data-anchor="xlsx:预算总览!B2"]').length`),
    1,
  );
  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});
