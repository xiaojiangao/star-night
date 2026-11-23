import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';
import { makeDocx, paragraph } from './helpers/docx-fixture.mjs';
import { makeXlsx } from './helpers/xlsx-fixture.mjs';

let server = null;
let browser = null;
let root = '';
let otherRoot = '';
let oldHome;

before(async () => {
  const exe = findBrowser();
  if (!exe) return;
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-workbench-ui-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs', '需求说明.docx'), makeDocx([
    paragraph('交付范围', { style: 'Heading1' }),
    paragraph('本期交付范围包括登录鉴权与支付回调。'),
    paragraph('支付回调验签未完成，需要在本期收口。'),
  ].join('')));
  writeFileSync(path.join(root, 'docs', '预算表.xlsx'), makeXlsx({
    sharedStrings: ['项目', '金额', 'Q4 预算'],
    sheets: [{
      name: '预算总览',
      rows: `
        <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
        <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>156000</v></c></row>`,
    }],
  }));
  writeFileSync(path.join(root, 'docs', '接口说明.md'), [
    '# 接口说明',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
    '支付回调验签未完成。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src', 'auth.ts'), [
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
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
  if (otherRoot) rmSync(otherRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function openProject(evaluate) {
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
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/需求说明.docx")'),
    30000,
    100,
  );
}

async function closeTaskPlan(evaluate) {
  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open !== true'), 5000, 40);
}

test('工作台 Slice 1 UI：最近文档与任务，可一键审阅/继续并恢复', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate, errors } = browser;
  await openProject(evaluate);
  await waitFor(() => evaluate('!!document.querySelector("#workbenchHome")'), 15000, 80);

  const docsText = await evaluate('document.querySelector("#workbenchRecentDocs").innerText');
  assert.match(docsText, /需求说明\.docx/);
  assert.match(docsText, /预算表\.xlsx/);
  assert.match(docsText, /Office \/ PDF/);

  await evaluate('document.querySelector("[data-review-file=\\"docs/需求说明.docx\\"]").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  const seeded = await evaluate('document.querySelector("#taskPlanQuestion").value');
  assert.match(seeded, /需求说明\.docx/);
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 25000, 100);
  await closeTaskPlan(evaluate);

  await waitFor(() => evaluate('!!document.querySelector("#workbenchTaskList .workbench-task")'), 15000, 100);
  const taskText = await evaluate('document.querySelector("#workbenchTaskList").innerText');
  assert.match(taskText, /需求说明\.docx|审阅文件/);
  assert.match(taskText, /次尝试/);
  assert.match(taskText, /查看详情|继续执行/);

  await evaluate('document.querySelector("#workbenchTaskList .workbench-task .btn-ghost").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await evaluate('document.querySelector("#taskHistoryDialog .sn-dialog-head .icon-btn").click()');

  await evaluate('location.reload()');
  await waitFor(() => evaluate('!!document.querySelector("#workbenchHome")'), 30000, 100);
  await waitFor(() => evaluate('!!document.querySelector("#workbenchTaskList .workbench-task")'), 20000, 100);
  const restored = await evaluate('document.querySelector("#workbenchTaskList").innerText');
  assert.match(restored, /需求说明\.docx|审阅文件/);

  await evaluate('document.querySelector("#workbenchReviewProject").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  const projectQuestion = await evaluate('document.querySelector("#taskPlanQuestion").value');
  assert.match(projectQuestion, /审阅这个项目/);
  await closeTaskPlan(evaluate);

  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});

test('工作台 Slice 1 UI：切换项目时清空上一个项目的任务', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  otherRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-workbench-other-'));
  mkdirSync(path.join(otherRoot, 'docs'), { recursive: true });
  writeFileSync(path.join(otherRoot, 'docs', '其他说明.md'), '# 其他项目\n');

    await evaluate(`(() => {
      window.__snFetch = window.fetch;
      window.fetch = (input, init) => String(input).includes('/api/tasks?')
        ? new Promise((resolve) => setTimeout(() => resolve(window.__snFetch(input, init)), 800))
        : window.__snFetch(input, init);
      return true;
    })()`);
    await evaluate('document.querySelector("#projectSwitchBtn").click()');
    await waitFor(() => evaluate('!!document.querySelector("#rootInput")'), 10000, 60);
    await evaluate(`(() => {
      const input = document.querySelector('#rootInput');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(otherRoot)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rootOpenBtn').click();
      return true;
    })()`);
    await waitFor(
      () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/其他说明.md")'),
      30000,
      100,
    );
    await waitFor(() => evaluate('!!document.querySelector("#workbenchHome")'), 20000, 80);
    assert.equal(
      await evaluate('document.querySelectorAll("#workbenchTaskList .workbench-task").length'),
      0,
      '切换项目后不能显示上一个项目的任务',
    );
    const docs = await evaluate('document.querySelector("#workbenchRecentDocs").innerText');
    assert.doesNotMatch(docs, /需求说明\.docx/);
    await evaluate('new Promise((resolve) => setTimeout(resolve, 1100))');
    assert.equal(
      await evaluate('document.querySelectorAll("#workbenchTaskList .workbench-task").length'),
      0,
      '新项目没有任务时不应回填旧项目任务',
    );
  await evaluate('window.fetch = window.__snFetch');
});
