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
let skipReason = '';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-task-plan-ui-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\nTASK-PLAN-MARKER\n');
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

test('D5-2-2 UI：生成、确认、执行并展示结构化报告', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;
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
    () => evaluate(`[...document.querySelectorAll('#fileTree [data-file]')].some((el) => el.dataset.file === 'docs/a.md')`),
    30000,
    100,
  );
  await waitFor(() => evaluate('!!document.querySelector("#commandTrigger")'), 15000, 80);
  await evaluate('document.querySelector("#commandTrigger").click()');
  await waitFor(
    () => evaluate(`[...document.querySelectorAll('.palette-item')]
      .some((item) => item.textContent.includes('任务规划'))`),
    8000,
    60,
  );
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('.palette-item')]
      .find((entry) => entry.textContent.includes('任务规划'));
    item.click();
    return true;
  })()`);
  await waitFor(() => evaluate('document.querySelector("#taskPlanDialog")?.open === true'), 8000, 60);

  await evaluate(`(() => {
    const input = document.querySelector('#taskPlanQuestion');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(TASK)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#taskPlanGenerate').click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector("#taskPlanResult")'), 15000, 80);
  const text = await evaluate('document.querySelector("#taskPlanResult").innerText');
  assert.match(text, /仅规划/);
  assert.match(text, /规划假设/);
  assert.match(text, /未完成/);
  assert.match(text, /接口/);
  assert.match(text, /预算/);
  assert.match(text, /完成条件/);
  assert.match(text, /未执行|不执行/);

  await evaluate(`(() => {
    const input = document.querySelector('#taskPlanAdjustment');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '增加测试报告检查');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#taskPlanReplan').click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector("#taskPlanResult")?.innerText.includes("测试报告")'),
    15000,
    80,
  );

  await evaluate('document.querySelector("#taskExecuteBtn").click()');
  await waitFor(() => evaluate('!!document.querySelector("#taskExecutionResult")'), 20000, 100);
  await waitFor(() => evaluate('!!document.querySelector("#taskReport")'), 10000, 100);
  const executionText = await evaluate('document.querySelector("#taskExecutionResult").innerText');
  assert.match(executionText, /执行结果/);
  assert.match(executionText, /结构化报告/);
  assert.match(executionText, /完整性/);
  assert.match(executionText, /Run /);
  assert.deepEqual(errors.filter((error) => !/404|Failed to load resource/.test(error)), []);
});
