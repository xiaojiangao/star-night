import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

let server = null;
let browser = null;
let root = '';
let oldHome;

function setValue(selector, value, kind = 'textarea') {
  const prototype = kind === 'input' ? 'HTMLInputElement' : 'HTMLTextAreaElement';
  return `(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    const setter = Object.getOwnPropertyDescriptor(${prototype}.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`;
}

before(async () => {
  const exe = findBrowser();
  if (!exe) return;
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-history-ui-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs', '接口说明.md'), [
    '# 接口说明',
    '支付回调验签未完成，需要在本期收口。',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src', 'auth.ts'), [
    'export async function login(user: string, password: string) {',
    '  return { accessToken: `token:${user}` };',
    '}',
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
  if (server) await new Promise((resolve) => server.close(resolve));
  if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
  else process.env.STARTNIGHT_HOME = oldHome;
  if (root) rmSync(root, { recursive: true, force: true });
});

async function openProject(evaluate) {
  await waitFor(() => evaluate('!!document.querySelector("#projectSwitchBtn")'), 20000, 80);
  await evaluate('document.querySelector("#projectSwitchBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#rootInput")'), 10000, 60);
  await evaluate(setValue('#rootInput', root, 'input'));
  await evaluate('document.querySelector("#rootOpenBtn").click()');
  await waitFor(
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/接口说明.md")'),
    30000,
    100,
  );
}

async function createTaskViaApi(evaluate, question) {
  await evaluate(`(async () => {
    const planResponse = await fetch('/api/task-plan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: ${JSON.stringify(root)}, question: ${JSON.stringify(question)} }),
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

test('D5-3-3 UI：任务历史列表、详情、续跑预览/确认与刷新恢复', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate, errors } = browser;
  await openProject(evaluate);

  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate(setValue('#taskPlanQuestion', TASK));
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 20000, 100);
  await waitFor(() => evaluate('!!document.querySelector("#taskOpenHistoryBtn")'), 10000, 60);

  await evaluate('document.querySelector("#taskOpenHistoryBtn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(() => evaluate('document.querySelectorAll("#taskHistoryList .task-history-item").length === 1'), 10000, 60);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  const detailText = await evaluate('document.querySelector("#taskHistoryDetail").innerText');
  assert.match(detailText, /计划与步骤/);
  assert.match(detailText, /Evidence/);
  assert.match(detailText, /结构化报告/);
  assert.match(detailText, /尝试链/);
  assert.match(detailText, /最新尝试 Trace/);

  await evaluate('document.querySelector("#taskContinueBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskContinuationPreview")'), 15000, 100);
  const previewText = await evaluate('document.querySelector("#taskContinuationPreview").innerText');
  assert.match(previewText, /复用/);
  assert.match(previewText, /执行/);
  assert.match(previewText, /跳过/);
  assert.match(previewText, /确认哈希/);
  const hashText = await evaluate('document.querySelector("#taskContinuationHash").innerText');
  assert.match(hashText, /[a-f0-9]{64}/);
  await evaluate('document.querySelector("#taskContinuationConfirm").click()');
  await waitFor(() => evaluate('!document.querySelector("#taskContinuationPreview")'), 30000, 100);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryList")?.innerText.includes("2 次尝试")'),
    15000,
    100,
  );
  const afterContinue = await evaluate('document.querySelector("#taskHistoryDetail").innerText');
  assert.match(afterContinue, /2 次尝试|第 2 次尝试/);

  await evaluate('location.reload()');
  await waitFor(() => evaluate('!!document.querySelector("#commandTrigger")'), 30000, 100);
  await waitFor(
    () => evaluate('[...document.querySelectorAll("#fileTree [data-file]")].some((el) => el.dataset.file === "docs/接口说明.md")'),
    30000,
    100,
  );
  await openCommand(evaluate, '任务历史');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryList .task-history-item")'), 15000, 100);
  await evaluate('document.querySelector("#taskHistoryList .task-history-item").click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("尝试链")'),
    15000,
    100,
  );
  const restored = await evaluate('document.querySelector("#taskHistoryDetail").innerText');
  assert.match(restored, /结构化报告/);
  assert.match(restored, /2 次尝试|第 2 次尝试/);
  await evaluate('document.querySelector("#taskHistoryDialog .sn-dialog-head .icon-btn").click()');

  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});

test('Slice 3.1 UI：执行后不能重复执行，失败不保留旧结果', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate(setValue('#taskPlanQuestion', `${TASK} 补充检查登录流程。`));
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 20000, 100);
  assert.equal(await evaluate('!!document.querySelector("#taskReport")'), true);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteBtn")'), false);
  assert.equal(await evaluate('!!document.querySelector("#taskOpenHistoryBtnTop")'), true);

  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open !== true'), 5000, 40);
  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  assert.equal(
    await evaluate('!!document.querySelector("#taskExecuteBtn")'),
    false,
    '重新打开已执行计划时不能再执行',
  );

  await evaluate(`(() => {
    window.__startnightFetch = window.fetch;
    window.__fakeAttempt = false;
    window.fetch = (input, init) => {
      const url = String(input);
      if (url.includes('/api/task-execute')) {
        return Promise.resolve(new Response(JSON.stringify({ error: 'forced execute failure' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        }));
      }
      if (window.__fakeAttempt && url.includes('/api/task?')) {
        return Promise.resolve(new Response(JSON.stringify({
          latestAttempt: { runId: 'failed-run', status: 'failed' },
        }), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      return window.__startnightFetch(input, init);
    };
    return true;
  })()`);
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  assert.equal(await evaluate('!!document.querySelector("#taskExecutionResult")'), false);
  assert.equal(await evaluate('!!document.querySelector("#taskReport")'), false);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskPlanDialog")?.innerText.includes("forced execute failure")'),
    8000,
    60,
  );
  assert.equal(await evaluate('!!document.querySelector("#taskReport")'), false);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteFailedNotice")'), false);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteBtn")'), true);

  // When the failed request did create a Run, the dialog must surface it.
  await evaluate('window.__fakeAttempt = true');
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecuteFailedNotice")'), 8000, 60);
  const failedStatus = await evaluate('document.querySelector("#taskExecutionStatus").innerText');
  assert.match(failedStatus, /已执行 · 失败/);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteBtn")'), false);
  assert.equal(await evaluate('!!document.querySelector("#taskOpenHistoryBtnTop")'), true);
  await evaluate('window.fetch = window.__startnightFetch');
  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
});

test('D5-3-3 UI：切换任务时丢弃旧任务的续跑预览', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  await createTaskViaApi(evaluate, '补充检查部署与回滚流程。');
  await openCommand(evaluate, '任务历史');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(() => evaluate('document.querySelectorAll("#taskHistoryList .task-history-item").length >= 2'), 15000, 100);
  await evaluate('document.querySelectorAll("#taskHistoryList .task-history-item")[0].click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await evaluate(`(() => {
    window.__snFetch = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/task-continuation/preview')
      ? new Promise((resolve) => setTimeout(() => resolve(window.__snFetch(input, init)), 700))
      : window.__snFetch(input, init);
    return true;
  })()`);
  await evaluate('document.querySelector("#taskContinueBtn").click()');
  await evaluate('document.querySelectorAll("#taskHistoryList .task-history-item")[1].click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await evaluate('new Promise((resolve) => setTimeout(resolve, 1100))');
  assert.equal(
    await evaluate('!!document.querySelector("#taskContinuationPreview")'),
    false,
    '旧任务的续跑预览不能显示在新任务下',
  );
  await evaluate('window.fetch = window.__snFetch');
  await evaluate('document.querySelector("#taskHistoryDialog .sn-dialog-head .icon-btn").click()');
});

test('D5-3-3 UI：落后到达的旧执行响应不能覆盖新计划', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate(setValue('#taskPlanQuestion', '检查发布清单与回滚步骤，整理成报告。'));
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);

  await evaluate(`(() => {
    window.__snFetch = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/task-execute')
      ? new Promise((resolve) => setTimeout(() => resolve(new Response(JSON.stringify({
        runId: 'stale-run',
        taskId: 'stale-task',
        status: 'partial',
        steps: [],
        missingSources: [],
        deliverable: { status: 'partial' },
      }), { status: 200, headers: { 'content-type': 'application/json' } })), 700))
      : window.__snFetch(input, init);
    return true;
  })()`);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskExecuteBtn")?.innerText.includes("执行中")'),
    5000,
    40,
  );
  await evaluate('document.querySelector("#taskPlanReset").click()');
  await waitFor(() => evaluate('!document.querySelector("#taskPlanResult")'), 5000, 40);
  await evaluate('new Promise((resolve) => setTimeout(resolve, 1100))');
  assert.equal(
    await evaluate('!!document.querySelector("#taskExecutionResult")'),
    false,
    '旧计划的执行结果不能出现在已清空/新计划的界面上',
  );
  assert.equal(await evaluate('document.querySelector("#taskPlanGenerate").disabled'), false);
  await evaluate('window.fetch = window.__snFetch');
  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
});

test('D5-3-3 UI：计划生成期间不能执行旧计划', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate(setValue('#taskPlanQuestion', '检查发布清单与回滚步骤，整理成报告。'));
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  await evaluate(setValue('#taskPlanAdjustment', '增加回滚演练检查', 'input'));

  await evaluate(`(() => {
    window.__snFetch = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/task-plan')
      ? new Promise((resolve) => setTimeout(() => resolve(window.__snFetch(input, init)), 700))
      : window.__snFetch(input, init);
    return true;
  })()`);
  await evaluate('document.querySelector("#taskPlanReplan").click()');
  await waitFor(() => evaluate('document.querySelector("#taskExecuteBtn")?.disabled === true'), 3000, 40);
  await evaluate('new Promise((resolve) => setTimeout(resolve, 1100))');
  await waitFor(() => evaluate('document.querySelector("#taskExecuteBtn")?.disabled === false'), 8000, 60);
  assert.equal(await evaluate('!!document.querySelector("#taskExecutionResult")'), false);
  await evaluate('window.fetch = window.__snFetch');
  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
});

test('D5-3-3 UI：刷新任务列表不会把选择拉回旧任务', async (t) => {
  if (!browser) {
    t.skip('未找到 Edge/Chrome，可通过 EDGE_PATH 指定');
    return;
  }
  const { evaluate } = browser;
  await openCommand(evaluate, '任务历史');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(() => evaluate('document.querySelectorAll("#taskHistoryList .task-history-item").length >= 2'), 15000, 100);
  const secondId = await evaluate('document.querySelectorAll("#taskHistoryList .task-history-item")[1].dataset.taskId');
  await evaluate('document.querySelectorAll("#taskHistoryList .task-history-item")[0].click()');
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await evaluate(`(() => {
    window.__snFetch = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/tasks')
      ? new Promise((resolve) => setTimeout(() => resolve(window.__snFetch(input, init)), 700))
      : window.__snFetch(input, init);
    return true;
  })()`);
  await evaluate('document.querySelector("#taskHistoryRefresh").click()');
  await evaluate('document.querySelectorAll("#taskHistoryList .task-history-item")[1].click()');
  await evaluate('new Promise((resolve) => setTimeout(resolve, 1200))');
  assert.equal(
    await evaluate('document.querySelector("#taskHistoryList .task-history-item.selected")?.dataset.taskId'),
    secondId,
    '刷新结果不能覆盖用户后来选择的任务',
  );
  await evaluate('window.fetch = window.__snFetch');
  await evaluate('document.querySelector("#taskHistoryDialog .sn-dialog-head .icon-btn").click()');
});
