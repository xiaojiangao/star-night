#!/usr/bin/env node

/**
 * Local M4 UI smoke: real browser + real configured Ollama model.
 * This is intentionally separate from `npm test` because it needs a model and
 * a browser; run it on the machine where the UI is being accepted.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from '../tests/helpers/browser.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m4-ui-'));
const home = path.join(root, '.startnight-home');
process.env.STARTNIGHT_HOME = home;
mkdirSync(root, { recursive: true });
mkdirSync(home, { recursive: true });
// Real-model acceptance uses DeepSeek. Copy the user's encrypted provider
// profiles into the isolated home; no secret is read or printed here.
const realHome = process.env.STARTNIGHT_REAL_HOME || path.join(os.homedir(), '.startnight');
for (const name of ['providers.json', 'provider.key']) {
  const source = path.join(realHome, name);
  if (existsSync(source)) copyFileSync(source, path.join(home, name));
}
let deepseekProfile = null;
try {
  const config = JSON.parse(readFileSync(path.join(home, 'providers.json'), 'utf8'));
  deepseekProfile = (config.profiles || []).find((item) => item.provider === 'deepseek') || null;
} catch { /* no provider profile configured */ }
writeFileSync(path.join(root, 'note.txt'), 'alpha\nbeta\n');
const server = createServer();
const port = await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
const exe = findBrowser();
if (!exe) {
  console.error('未找到 Edge/Chrome，可通过 EDGE_PATH 指定。');
  server.close();
  process.exit(2);
}
const browser = await launchBrowser(exe, `http://127.0.0.1:${port}/`);
const { evaluate, cdp } = browser;
if (deepseekProfile) {
  await evaluate(`(() => {
    localStorage.setItem('startnight.provider', 'deepseek');
    localStorage.setItem('startnight.profileId', ${JSON.stringify(deepseekProfile.id)});
    localStorage.setItem('startnight.model', ${JSON.stringify(deepseekProfile.model || 'deepseek-chat')});
    location.reload();
    return true;
  })()`);
} else {
  await evaluate(`(() => {
    localStorage.setItem('startnight.provider', 'mock');
    localStorage.setItem('startnight.profileId', 'mock');
    localStorage.setItem('startnight.model', 'mock');
    location.reload();
    return true;
  })()`);
}
await waitFor(() => evaluate('!!document.querySelector("#projectSwitchBtn")'), 15000, 80);
const evidenceDir = process.env.STARTNIGHT_M4_EVIDENCE
  ? path.resolve(process.env.STARTNIGHT_M4_EVIDENCE)
  : null;
if (evidenceDir) mkdirSync(evidenceDir, { recursive: true });
async function capture(name) {
  if (!evidenceDir) return null;
  const image = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(evidenceDir, `${name}.png`);
  writeFileSync(file, Buffer.from(image.data, 'base64'));
  return file;
}
let summary = { status: 'FAIL' };
try {
  console.error('STEP open-project');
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
  console.error('STEP open-file');
  await evaluate('document.querySelector("#fileTree [data-file]").click()');
  await waitFor(
    () => evaluate('(document.querySelector("#previewToolbar")?.textContent || "").includes("note.txt")'),
    10000,
    80,
  );
  console.error('STEP edit-mode');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.preview-toolbar button')]
      .find((node) => node.textContent.trim() === '编辑');
    button.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".workspace-editor .editor-textarea")'), 15000, 80);
  console.error('STEP model');
  const modelUi = await evaluate(`(() => ({
    status: document.querySelector("#statusModel")?.textContent || "",
    provider: localStorage.getItem("startnight.provider") || "",
    profileId: localStorage.getItem("startnight.profileId") || "",
    model: localStorage.getItem("startnight.model") || "",
  }))()`);
  if (deepseekProfile && modelUi.provider !== 'deepseek') {
    throw new Error(`模型未切到 DeepSeek：${JSON.stringify(modelUi)}`);
  }
  if (!deepseekProfile && modelUi.provider !== 'mock') {
    throw new Error(`未配置 DeepSeek，且未回退到 Mock：${JSON.stringify(modelUi)}`);
  }
  console.error('MODEL_UI', JSON.stringify(modelUi));

  console.error('STEP edit-panel');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.chat-head button')]
      .find((node) => node.textContent.trim() === '修改');
    button.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".edit-instruction")'), 5000, 50);
  await evaluate(`(() => {
    const input = document.querySelector('.edit-instruction');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '把 alpha 改成 ALPHA，其他内容不变。');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  console.error('STEP generate');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.edit-actions button')]
      .find((node) => node.textContent.includes('生成修改提案'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('.edit-proposal') || !!document.querySelector('.edit-warning.error') || !!document.querySelector('.edit-cloud-confirm')`),
    180000,
    200,
  );
  if (await evaluate(`!!document.querySelector('.edit-cloud-confirm [data-action=confirm]')`)) {
    console.error('STEP confirm-cloud');
    await evaluate(`document.querySelector('.edit-cloud-confirm [data-action=confirm]').click()`);
    await waitFor(
      () => evaluate(`!!document.querySelector('.edit-proposal') || !!document.querySelector('.edit-warning.error')`),
      180000,
      200,
    );
  }
  const proposalState = await evaluate(`(() => ({
    proposal: !!document.querySelector('.edit-proposal'),
    error: document.querySelector('.edit-warning.error')?.textContent || '',
    items: document.querySelectorAll('.edit-item').length,
  }))()`);
  if (!proposalState.proposal) throw new Error(`AI 提案失败：${proposalState.error}`);
  const proposalScreenshot = await capture('m4-proposal');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.edit-proposal-actions button')]
      .find((node) => node.textContent.trim() === '全部接受');
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelectorAll(".edit-item.accepted").length >= 1'),
    15000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.edit-transaction-actions button')]
      .find((node) => node.textContent.includes('应用到工作副本'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('document.querySelector(".transaction-state")?.textContent.includes("applied")'),
    15000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.edit-transaction-actions button')]
      .find((node) => node.textContent.includes('独立验证'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`document.querySelectorAll('.verification-box li').length > 0`),
    30000,
    100,
  );
  const verifyState = await evaluate(`(() => ({
    failed: [...document.querySelectorAll('.verification-box li')].filter((node) => node.classList.contains('fail')).length,
    saveButton: [...document.querySelectorAll('.edit-transaction-actions button')]
      .some((node) => node.textContent.includes('保存到文件')),
  }))()`);
  if (verifyState.failed || !verifyState.saveButton) throw new Error('独立验证未通过');
  const verifyScreenshot = await capture('m4-verified');
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.edit-transaction-actions button')]
      .find((node) => node.textContent.includes('保存到文件'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`document.querySelector('.edit-transaction-actions')?.textContent.includes('saved')`),
    15000,
    100,
  );
  const finalText = readFileSync(path.join(root, 'note.txt'), 'utf8');
  const finalScreenshot = await capture('m4-saved');
  summary = {
    status: 'PASS',
    provider: modelUi.provider,
    model: modelUi.model,
    proposalItems: proposalState.items,
    file: finalText,
    version: await evaluate('document.querySelector(".workspace-editor")?.dataset.versionNumber'),
    screenshots: [proposalScreenshot, verifyScreenshot, finalScreenshot].filter(Boolean),
  };
  if (evidenceDir) writeFileSync(path.join(evidenceDir, 'RESULT.json'), `${JSON.stringify(summary, null, 2)}
`);
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  summary = { status: 'FAIL', error: error.message };
  console.error(JSON.stringify(summary, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
}
