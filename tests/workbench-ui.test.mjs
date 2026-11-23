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

async function closeTaskPlan(evaluate) {
  await evaluate('document.querySelector("#taskPlanDialog .sn-dialog-head .icon-btn").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open !== true'), 5000, 40);
}

test('工作台 UI：文档模板、任务、待办、修改建议与恢复', async (t) => {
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
  const planText = await evaluate('document.querySelector("#taskPlanResult").innerText');
  assert.match(planText, /范围：文件 docs\/需求说明\.docx/);
  assert.match(planText, /仅规划 · 未执行/);
  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 25000, 100);
  await waitFor(
    () => evaluate('document.querySelector("#taskExecutionStatus")?.innerText.includes("已执行")'),
    10000,
    60,
  );
  const execStatus = await evaluate('document.querySelector("#taskExecutionStatus").innerText');
  assert.match(execStatus, /部分完成|已完成|失败/);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteBtn")'), false, '执行后不能再次点击执行');
  assert.equal(await evaluate('!!document.querySelector("#taskOpenHistoryBtnTop")'), true);
  await waitFor(() => evaluate('document.querySelector("#taskPlanBody")?.scrollTop > 0'), 5000, 60);
  const executionText = await evaluate('document.querySelector("#taskExecutionResult").innerText');
  assert.doesNotMatch(executionText, /缺失 xlsx/);
  assert.doesNotMatch(executionText, /缺失 code/);
  await closeTaskPlan(evaluate);

  await waitFor(() => evaluate('!!document.querySelector("#workbenchTaskList .workbench-task")'), 15000, 100);
  const taskText = await evaluate('document.querySelector("#workbenchTaskList").innerText');
  assert.match(taskText, /需求说明\.docx|审阅文件/);
  assert.match(taskText, /次尝试/);
  assert.match(taskText, /查看详情|继续执行/);

  // A second task lets us verify todo feedback does not leak across reports.
  await createTaskViaApi(
    evaluate,
    '审阅文件 docs/需求说明.docx，找出尚未完成的事项，检查接口与实现风险，核对资料之间的不一致，按严重程度整理，并给出下一步处理建议。',
  );

  await evaluate('document.querySelector("#workbenchTaskList .workbench-task .btn-ghost").click()');
  await waitFor(() => evaluate('document.querySelector("#taskHistoryDialog")?.open === true'), 8000, 60);
  await waitFor(
    () => evaluate('document.querySelector("#taskHistoryDetail")?.innerText.includes("计划与步骤")'),
    15000,
    100,
  );
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryReport")'), 10000, 60);
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryNav")'), 5000, 60);
  await evaluate('document.querySelector("[data-history-jump=\\"report\\"]").click()');
  await waitFor(
    () => evaluate(`(() => {
      const body = document.querySelector('#taskHistoryDialog .sn-dialog-body');
      const report = document.querySelector('#taskHistoryReport');
      if (!body || !report) return false;
      const bodyRect = body.getBoundingClientRect();
      const reportRect = report.getBoundingClientRect();
      return reportRect.top < bodyRect.bottom && reportRect.bottom > bodyRect.top;
    })()`),
    5000,
    60,
  );
  await waitFor(() => evaluate('!!document.querySelector("[data-todo-entry]")'), 10000, 60);
  await evaluate('document.querySelector("[data-todo-entry]").click()');
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("已转待办")'),
    10000,
    60,
  );
  const todoCount = await evaluate(`(async () => {
    const response = await fetch('/api/todos?root=' + encodeURIComponent(${JSON.stringify(root)}));
    const data = await response.json();
    return data.todos.length;
  })()`);
  assert.ok(todoCount >= 1, '报告条目应能转为待办');

  const selectedBefore = await evaluate('document.querySelector("#taskHistoryList .task-history-item.selected")?.dataset.taskId');
  const otherId = await evaluate(`(() => {
    const items = [...document.querySelectorAll('#taskHistoryList .task-history-item')];
    return items.find((item) => item.dataset.taskId !== ${JSON.stringify(selectedBefore)})?.dataset.taskId || '';
  })()`);
  assert.ok(otherId, '应有两个可切换的任务');
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('#taskHistoryList .task-history-item')]
      .find((entry) => entry.dataset.taskId === ${JSON.stringify(otherId)});
    item.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`document.querySelector('#taskHistoryDetail')?.innerText.includes(${JSON.stringify(otherId.slice(0, 8))})`),
    15000,
    100,
  );
  await waitFor(() => evaluate('!!document.querySelector("#taskHistoryReport")'), 10000, 60);
  await waitFor(
    () => evaluate('document.querySelector("[data-todo-entry]")?.innerText.includes("转为待办")'),
    10000,
    60,
  );
  assert.equal(
    await evaluate('document.querySelector("[data-todo-entry]")?.disabled'),
    false,
    '切换任务后待办反馈必须重置',
  );

  await waitFor(() => evaluate('!!document.querySelector("[data-propose-entry]")'), 10000, 60);
  await evaluate('document.querySelector("[data-propose-entry]").click()');
  await waitFor(() => evaluate('document.querySelector("#changeProposalDialog")?.open === true'), 8000, 60);
  const proposalGoal = await evaluate('document.querySelector("#changeProposalDialog .sn-change-form textarea").value');
  const proposalFile = await evaluate('document.querySelector("#changeProposalDialog .sn-change-form input").value');
  assert.ok(proposalGoal.length > 0, '修改建议应预填目标');
  assert.ok(proposalFile.length > 0, '修改建议应预填目标文件');
  await evaluate('document.querySelector("#changeProposalDialog .sn-dialog-head .icon-btn").click()');

  await evaluate('location.reload()');
  await waitFor(() => evaluate('!!document.querySelector("#workbenchHome")'), 30000, 100);
  await waitFor(() => evaluate('!!document.querySelector("#workbenchTaskList .workbench-task")'), 20000, 100);
  const restored = await evaluate('document.querySelector("#workbenchTaskList").innerText');
  assert.match(restored, /需求说明\.docx|审阅文件/);
  assert.match(restored, /partial|completed|failed/i);
  assert.equal(await evaluate('!!document.querySelector("#taskExecuteBtn")'), false, '刷新后不应出现重复执行入口');

  await evaluate(`(() => {
    const select = document.querySelector('#workbenchDocSelect');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'docs/预算表.xlsx');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await evaluate(`(() => {
    const template = document.querySelector('#workbenchTemplateSelect');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(template, 'budget');
    template.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await evaluate('document.querySelector("#workbenchBuildReview").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  const budgetQuestion = await evaluate('document.querySelector("#taskPlanQuestion").value');
  assert.match(budgetQuestion, /预算表\.xlsx/);
  assert.match(budgetQuestion, /预算/);
  await closeTaskPlan(evaluate);

  await evaluate(`(() => {
    const zone = document.querySelector('#workbenchDropZone');
    const data = new DataTransfer();
    data.items.add(new File(['x'], '需求说明.docx'));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector("#workbenchDocSelect")?.value === "docs/需求说明.docx"'),
    5000,
    40,
  );
  await evaluate(`(() => {
    const template = document.querySelector('#workbenchTemplateSelect');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(template, 'contract');
    template.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await evaluate('document.querySelector("#workbenchBuildReview").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  const contractQuestion = await evaluate('document.querySelector("#taskPlanQuestion").value');
  assert.match(contractQuestion, /需求说明\.docx/);
  assert.match(contractQuestion, /合同/);
  const contractPlanText = await evaluate('document.querySelector("#taskPlanResult").innerText');
  assert.match(contractPlanText, /范围：文件 docs\/需求说明\.docx/);
  await closeTaskPlan(evaluate);

  // Reopening via the palette and generating again keeps the file scope.
  await openCommand(evaluate, '任务规划');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  await evaluate(`(() => {
    window.__planFetchDone = false;
    window.__snFetchPlan = window.fetch;
    window.fetch = (input, init) => String(input).includes('/api/task-plan')
      ? window.__snFetchPlan(input, init).then((response) => {
        window.__planFetchDone = true;
        return response;
      })
      : window.__snFetchPlan(input, init);
    return true;
  })()`);
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('window.__planFetchDone === true'), 15000, 40);
  await waitFor(
    () => evaluate('document.querySelector("#taskPlanGenerate")?.disabled === false'),
    5000,
    40,
  );
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 5000, 40);
  await evaluate('window.fetch = window.__snFetchPlan');
  const retainedPlanText = await evaluate('document.querySelector("#taskPlanResult").innerText');
  assert.match(retainedPlanText, /范围：文件 docs\/需求说明\.docx/);
  await closeTaskPlan(evaluate);

  await evaluate('document.querySelector("#workbenchReviewProject").click()');
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);
  const projectQuestion = await evaluate('document.querySelector("#taskPlanQuestion").value');
  assert.match(projectQuestion, /审阅这个项目/);
  await evaluate('document.querySelector("#taskPlanGenerate").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  const projectPlanText = await evaluate('document.querySelector("#taskPlanResult").innerText');
  assert.match(projectPlanText, /范围：整个项目/);
  const beforeCount = await evaluate(`(async () => {
    const response = await fetch('/api/tasks?root=' + encodeURIComponent(${JSON.stringify(root)}));
    const data = await response.json();
    return data.tasks.length;
  })()`);
  await evaluate(`(() => {
    const button = document.querySelector('#taskExecuteBtn');
    button.click();
    button.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 25000, 100);
  await waitFor(
    () => evaluate('document.querySelector("#taskExecutionStatus")?.innerText.includes("已执行")'),
    10000,
    60,
  );
  const afterCount = await evaluate(`(async () => {
    const response = await fetch('/api/tasks?root=' + encodeURIComponent(${JSON.stringify(root)}));
    const data = await response.json();
    return data.tasks.length;
  })()`);
  assert.equal(afterCount, beforeCount + 1, '连续点击执行只能创建一个初始 Run');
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
