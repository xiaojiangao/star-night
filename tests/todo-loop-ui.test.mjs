import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

let server = null;
let browser = null;
let root = '';
let oldHome;

before(async () => {
  const exe = findBrowser();
  if (!exe) return;
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-todo-loop-ui-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs', '接口说明.md'), [
    '# 接口说明',
    '支付回调验签未完成，需要在本期收口。',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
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
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/接口说明.md")'),
    30000,
    100,
  );
  await waitFor(
    () => evaluate('document.querySelector("#indexLabel")?.innerText.includes("已索引")'),
    30000,
    100,
  );
}

async function createTaskViaApi(evaluate) {
  await evaluate(`(async () => {
    const planResponse = await fetch('/api/task-plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root: ${JSON.stringify(root)},
        question: '审阅这个项目，找出尚未完成的事项，检查接口实现风险，核对资料之间的不一致，按严重程度整理，并给出下一步处理建议。',
      }),
    });
    const data = await planResponse.json();
    await fetch('/api/task-execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root: ${JSON.stringify(root)},
        plan: data.plan,
        planHash: data.planHash,
        confirmed: true,
      }),
    });
    return true;
  })()`);
}

async function openCommand(evaluate, title) {
  await waitFor(() => evaluate('!!document.querySelector("#commandTrigger")'), 15000, 80);
  await evaluate('document.querySelector("#commandTrigger").click()');
  await waitFor(
    () => evaluate(`[...document.querySelectorAll('.palette-item')].some((item) => item.textContent.includes(${JSON.stringify(title)}))`),
    8000,
    60,
  );
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('.palette-item')]
      .find((entry) => entry.textContent.includes(${JSON.stringify(title)}));
    item.click();
    return true;
  })()`);
}

async function openHistory(evaluate) {
  await openCommand(evaluate, '任务历史');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryList .task-history-item")'), 15000, 100);
  await evaluate('document.querySelector("#taskHistoryList .task-history-item").click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryReport")'), 10000, 60);
}

async function closeHistory(evaluate) {
  await evaluate('document.querySelector("#taskHistoryDialog .sn-dialog-head .icon-btn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open !== true'), 5000, 40);
}

async function openTodos(evaluate) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await evaluate('document.querySelector("button[aria-label=\\"待办与提醒\\"]").click()');
    try {
      await waitFor(() => evaluate('document.querySelector("#todoDialog")?.open === true'), 3000, 60);
      return;
    } catch {
      // Headless browser can drop the first click while another dialog closes.
    }
  }
  throw new Error('待办对话框未能打开');
}

async function closeTodos(evaluate) {
  await evaluate('document.querySelector("#todoDialog .sn-dialog-foot .btn-ghost").click()');
  await waitFor(() => evaluate('document.querySelector("#todoDialog")?.open !== true'), 5000, 40);
}

test('Slice 3 UI：报告待办来源追溯、完成/删除与重复创建保护', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate, errors } = browser;
  await openProject(evaluate);
  await createTaskViaApi(evaluate);

  await openHistory(evaluate);
  await waitFor(() => evaluate('!!document.querySelector("[data-todo-entry]")'), 10000, 60);
  const entryText = await evaluate('document.querySelector("[data-todo-entry]").innerText');
  assert.equal(entryText, '转为待办');
  await evaluate('document.querySelector("[data-todo-entry]").click()');
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("已转待办")'),
    10000,
    60,
  );
  assert.equal(await evaluate('document.querySelector("[data-todo-entry]").disabled'), true);
  await closeHistory(evaluate);

  // Persisted duplicate protection after closing and reopening the report.
  // The action stays disabled until the persisted todo read completes.
  await evaluate(`(() => {
    window.__snFetch = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/todos?')
      ? new Promise((resolve) => setTimeout(() => resolve(window.__snFetch(input, init)), 900))
      : window.__snFetch(input, init);
    return true;
  })()`);
  await openHistory(evaluate);
  await waitFor(() => evaluate('!!document.querySelector("[data-todo-entry]")'), 10000, 60);
  assert.equal(
    await evaluate('document.querySelector("[data-todo-entry]").disabled'),
    true,
    '持久化待办读取完成前不能创建',
  );
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("已转待办")'),
    10000,
    60,
  );
  await evaluate('window.fetch = window.__snFetch');
  assert.equal(await evaluate('document.querySelector("[data-todo-entry]").disabled'), true);
  await closeHistory(evaluate);

  await openTodos(evaluate);
  await waitFor(() => evaluate('!!document.querySelector("[data-todo-source=\\"1\\"]")'), 10000, 60);
  const sourceText = await evaluate('document.querySelector("[data-todo-source=\\"1\\"]").innerText');
  assert.match(sourceText, /来自任务报告/);
  assert.match(sourceText, /支付回调验签未完成|未完成/);
  const filterSize = await evaluate(`(() => {
    const button = document.querySelector('#todoFilterOpen');
    return { width: button.offsetWidth, height: button.offsetHeight };
  })()`);
  assert.ok(filterSize.width >= 40, '筛选按钮不应逐字换行');
  assert.ok(filterSize.height <= 30, '筛选按钮高度应正常');
  const sourceTitle = await evaluate('document.querySelector("[data-todo-source=\\"1\\"] .sn-todo-main strong").innerText');
  assert.doesNotMatch(sourceTitle, /^#/, '待办标题不应保留 Markdown 标题符号');
  assert.equal(
    await evaluate('!!document.querySelector("[data-todo-source=\\"1\\"] [data-todo-note]")'),
    false,
    '来源待办不应重复展示备注文本',
  );
  const sourceTodoId = await evaluate('document.querySelector("[data-todo-source=\\"1\\"]").dataset.todoId');

  await evaluate('document.querySelector("[data-todo-source=\\"1\\"] [data-open-source]").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await closeHistory(evaluate);

  await openTodos(evaluate);
  await evaluate(`document.querySelector('[data-todo-id="${sourceTodoId}"] input[type="checkbox"]').click()`);
  await waitFor(
    () => evaluate(`!document.querySelector('[data-todo-id="${sourceTodoId}"]')`),
    10000,
    60,
  );
  await evaluate('document.querySelector("#todoFilterDone").click()');
  await waitFor(
    () => evaluate(`document.querySelector('[data-todo-id="${sourceTodoId}"]')?.dataset.todoStatus === "done"`),
    10000,
    60,
  );
  await closeTodos(evaluate);

  // Completed todos keep the entry marked as converted.
  await openHistory(evaluate);
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("已转待办")'),
    10000,
    60,
  );
  await closeHistory(evaluate);

  // Deleting the todo restores the report entry to creatable.
  await openTodos(evaluate);
  await evaluate(`document.querySelector('[data-todo-id="${sourceTodoId}"] [data-todo-remove]').click()`);
  await waitFor(
    () => evaluate(`!document.querySelector('[data-todo-id="${sourceTodoId}"]')`),
    10000,
    60,
  );
  await closeTodos(evaluate);

  await openHistory(evaluate);
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("转为待办")'),
    10000,
    60,
  );
  assert.equal(await evaluate('document.querySelector("[data-todo-entry]").disabled'), false);
  await closeHistory(evaluate);

  // Manual todos show a manual badge and no source entry.
  await openTodos(evaluate);
  await evaluate(`(() => {
    const input = document.querySelector('#todoTitleInput');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '手动待办 A');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#todoAddBtn').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('[...document.querySelectorAll("[data-todo-source=\\"0\\"]")].some((row) => row.innerText.includes("手动待办 A"))'),
    10000,
    60,
  );
  const manualText = await evaluate('[...document.querySelectorAll("[data-todo-source=\\"0\\"]")].find((row) => row.innerText.includes("手动待办 A")).innerText');
  assert.match(manualText, /手动/);
  assert.equal(await evaluate('!!document.querySelector("[data-todo-source=\\"0\\"] [data-open-source]")'), false);
  await closeTodos(evaluate);

  // A todo whose source task no longer exists must say so instead of silently
  // selecting another task.
  const orphanNotes = '[startnight:task=missing-task|run=missing-run|entry=U1]\n来源缺失';
  await evaluate(`(async () => {
    await fetch('/api/todos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root: ${JSON.stringify(root)},
        action: 'create',
        title: '失效来源待办',
        notes: ${JSON.stringify(orphanNotes)},
      }),
    });
    return true;
  })()`);
  await openTodos(evaluate);
  await waitFor(() => evaluate('!!document.querySelector("[data-source-task=\\"missing-task\\"]")'), 10000, 60);
  await evaluate('document.querySelector("[data-source-task=\\"missing-task\\"][data-open-source]").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("任务来源不可用")'),
    10000,
    60,
  );
  await closeHistory(evaluate);

  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});
