import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';

import { MockToolProvider } from '../src/core/provider.js';
import { startServer } from '../src/server.js';
import { findBrowser, launchBrowser, waitFor } from './helpers/browser.mjs';

let server = null;
let browser = null;
let root = '';
let skipReason = '';
let proposalInfo = null;

async function jsonRequest(base, method, pathname, body = null) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

function providerFor(body) {
  const question = String(body?.question ?? '');
  if (question.includes('document.verify_edit')) {
    const match = /事务\s+([^\s，。]+)/.exec(question);
    return new MockToolProvider({
      script: [
        { toolCalls: [{ callId: `ui-verify-${Date.now()}`, name: 'document.verify_edit', arguments: { transactionId: match?.[1] } }] },
        { text: 'verified' },
      ],
    });
  }
  if (question.includes('参数：transactionId=')) {
    const tx = /transactionId=([^\s]+)/.exec(question)?.[1];
    const version = /expectedVersionId=([^\s]+)/.exec(question)?.[1];
    const hash = /contentHash=([^\s]+)/.exec(question)?.[1];
    return new MockToolProvider({
      script: [
        {
          toolCalls: [{
            callId: `ui-save-${Date.now()}`,
            name: 'document.save',
            arguments: { transactionId: tx, expectedVersionId: version, contentHash: hash },
          }],
        },
        { text: 'saved' },
      ],
    });
  }
  return new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: `ui-apply-${Date.now()}`,
          name: 'document.apply_edit',
          arguments: {
            proposalId: proposalInfo.proposalId,
            proposalHash: proposalInfo.proposalHash,
            acceptedOperationIds: proposalInfo.acceptedOperationIds,
          },
        }],
      },
      { text: 'apply requested' },
    ],
  });
}

before(async () => {
  const exe = findBrowser();
  if (!exe) {
    skipReason = '未找到 Edge/Chrome，可通过 EDGE_PATH 指定';
    return;
  }
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-3-ui-'));
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  mkdirSync(process.env.STARTNIGHT_HOME, { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-3-ui',
    singleInstanceOwned: true,
    agentToolProviderFactory: ({ body }) => providerFor(body),
  });
  server = info;
  const base = `http://127.0.0.1:${info.port}`;
  const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
    root,
    file: 'src/A.java',
    mode: 'edit',
  });
  assert.equal(opened.status, 200);
  const proposed = await jsonRequest(base, 'POST', '/api/documents/proposals', {
    root,
    sessionId: opened.body.session.sessionId,
    rationale: 'INT-F04.3 UI',
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 7,
      before: 'class A',
      after: 'class B',
    }],
  });
  assert.equal(proposed.status, 200);
  proposalInfo = {
    proposalId: proposed.body.proposal.proposalId,
    proposalHash: proposed.body.proposal.proposalHash,
    acceptedOperationIds: [proposed.body.proposal.operations[0].id],
  };
  browser = await launchBrowser(exe, `http://127.0.0.1:${info.port}/react/`);
});

after(async () => {
  if (browser) await browser.close();
  if (server) await server.shutdown();
  if (root) rmSync(root, { recursive: true, force: true });
});

test('INT-F04.3：生产 UI 完成 Agent Apply → Verify → Save，并保留直连路径', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;

  await evaluate(`(() => {
    document.querySelector('#projectSwitchBtn').click();
    const input = document.querySelector('#rootInput');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(root)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  await evaluate('document.querySelector("#rootOpenBtn").click()');

  await waitFor(
    () => evaluate('!!document.querySelector(\'#fileTree [data-file="src/A.java"]\')'),
    30000,
    150,
  );
  await evaluate('document.querySelector(\'#fileTree [data-file="src/A.java"]\').click()');
  await waitFor(
    () => evaluate('(document.querySelector("#previewToolbar")?.textContent || "").includes("A.java")'),
    10000,
    80,
  );

  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.toolbar-actions button')]
      .find((node) => node.textContent.trim() === '编辑');
    button?.click();
    return Boolean(button);
  })()`);
  await waitFor(
    () => evaluate(`
      !!document.querySelector('.chat-head-actions button')
      && [...document.querySelectorAll('.chat-head-actions button')]
        .some((node) => node.textContent.trim() === 'Agent 编辑')
    `),
    10000,
    80,
  );

  const buttons = await evaluate(`(() => ({
    agent: [...document.querySelectorAll('.chat-head-actions button')]
      .some((node) => node.textContent.trim() === 'Agent 编辑'),
    manual: [...document.querySelectorAll('.chat-head-actions button')]
      .some((node) => node.textContent.trim() === '修改'),
  }))()`);
  assert.equal(buttons.agent, true);
  assert.equal(buttons.manual, true);

  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.chat-head-actions button')]
      .find((node) => node.textContent.trim() === 'Agent 编辑');
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('!!document.querySelector(".agent-edit-panel")'),
    5000,
    60,
  );
  const panel = await evaluate(`(() => ({
    title: document.querySelector('.agent-edit-panel')?.textContent || '',
    start: [...document.querySelectorAll('.agent-edit-panel button')]
      .some((node) => node.textContent.includes('启动 Agent 编辑')),
    directStillAvailable: [...document.querySelectorAll('.chat-head-actions button')]
      .some((node) => node.textContent.trim() === '修改'),
  }))()`);
  assert.match(panel.title, /Agent 编辑/);
  assert.equal(panel.start, true);
  assert.equal(panel.directStillAvailable, true);

  await evaluate(`(() => {
    const input = document.querySelector('.agent-edit-panel textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '把 class A 改成 class B');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('启动 Agent 编辑'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.agent-edit-panel button')]
        .some((node) => node.textContent.includes('批准 Apply'))
    `),
    15000,
    100,
  );

  const dbBeforeReload = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
  try {
    const runs = dbBeforeReload.prepare(
      'SELECT COUNT(*) AS count FROM agent_tool_runs',
    ).get().count;
    assert.equal(runs, 1);
  } finally {
    dbBeforeReload.close();
  }

  // Refresh recovery: restore the same Run/Wait from server state, no new Run.
  await evaluate('location.reload()');
  await waitFor(
    () => evaluate(`!!document.querySelector('#fileTree [data-file="src/A.java"]')`),
    30000,
    150,
  );
  await evaluate(`document.querySelector('#fileTree [data-file="src/A.java"]').click()`);
  await waitFor(
    () => evaluate('(document.querySelector("#previewToolbar")?.textContent || "").includes("A.java")'),
    10000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.toolbar-actions button')]
      .find((node) => node.textContent.trim() === '编辑');
    button?.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.chat-head-actions button')]
        .some((node) => node.textContent.trim() === 'Agent 编辑')
    `),
    10000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.chat-head-actions button')]
      .find((node) => node.textContent.trim() === 'Agent 编辑');
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.agent-edit-panel button')]
        .some((node) => node.textContent.includes('批准 Apply'))
    `),
    15000,
    100,
  );
  const dbAfterReload = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
  try {
    const runs = dbAfterReload.prepare(
      'SELECT COUNT(*) AS count FROM agent_tool_runs',
    ).get().count;
    assert.equal(runs, 1);
  } finally {
    dbAfterReload.close();
  }

  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('批准 Apply'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.agent-edit-panel button')]
        .some((node) => node.textContent.includes('启动 Agent 验证'))
    `),
    15000,
    100,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('启动 Agent 验证'));
    button.click();
    return true;
  })()`);
  try {
    await waitFor(
      () => evaluate(`
        [...document.querySelectorAll('.agent-edit-panel button')]
          .some((node) => node.textContent.includes('启动 Agent 保存'))
      `),
      15000,
      100,
    );
  } catch (error) {
    const debug = await evaluate(`(() => ({
      text: document.querySelector('.agent-edit-panel')?.textContent || '',
      bodies: [...document.querySelectorAll('.agent-edit-panel .edit-warning, .agent-edit-panel .verification-box, .agent-edit-panel .edit-transaction-actions')]
        .map((node) => node.textContent),
    }))()`);
    console.error('AGENT UI DEBUG', JSON.stringify(debug));
    console.error('BROWSER ERRORS', JSON.stringify(errors));
    throw error;
  }
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('启动 Agent 保存'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.agent-edit-panel button')]
        .some((node) => node.textContent.includes('批准 Save'))
    `),
    15000,
    100,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('批准 Save'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate('(document.querySelector(".agent-edit-panel")?.textContent || "").includes("保存完成")'),
    15000,
    100,
  );
  assert.equal(
    readFileSync(path.join(root, 'src', 'A.java'), 'utf8'),
    'class B { void x() {} }\n',
  );
  assert.deepEqual(errors, []);
});

test('INT-F04.3：UI 拒绝 Apply 后停止执行，不产生事务或文件写入', async (t) => {
  if (!browser) {
    t.skip(skipReason);
    return;
  }
  const { evaluate, errors } = browser;
  const base = `http://127.0.0.1:${server.port}`;
  const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
    root,
    file: 'src/A.java',
    mode: 'edit',
  });
  const proposed = await jsonRequest(base, 'POST', '/api/documents/proposals', {
    root,
    sessionId: opened.body.session.sessionId,
    rationale: 'INT-F04.3 reject',
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 7,
      before: 'class B',
      after: 'class C',
    }],
  });
  assert.equal(proposed.status, 200);
  proposalInfo = {
    proposalId: proposed.body.proposal.proposalId,
    proposalHash: proposed.body.proposal.proposalHash,
    acceptedOperationIds: [proposed.body.proposal.operations[0].id],
  };
  const before = readFileSync(path.join(root, 'src', 'A.java'), 'utf8');

  await evaluate(`(() => {
    localStorage.removeItem(${JSON.stringify(`startnight.agentEdit:${root}:src/A.java:run`)});
    localStorage.removeItem(${JSON.stringify(`startnight.agentEdit:${root}:src/A.java:stage`)});
    localStorage.removeItem(${JSON.stringify(`startnight.agentEdit:${root}:src/A.java:key`)});
    location.reload();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`!!document.querySelector('#fileTree [data-file="src/A.java"]')`),
    30000,
    150,
  );
  await evaluate(`document.querySelector('#fileTree [data-file="src/A.java"]').click()`);
  await waitFor(
    () => evaluate('(document.querySelector("#previewToolbar")?.textContent || "").includes("A.java")'),
    10000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.toolbar-actions button')]
      .find((node) => node.textContent.trim() === '编辑');
    button?.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.chat-head-actions button')]
        .some((node) => node.textContent.trim() === 'Agent 编辑')
    `),
    10000,
    80,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.chat-head-actions button')]
      .find((node) => node.textContent.trim() === 'Agent 编辑');
    button.click();
    return true;
  })()`);
  await waitFor(() => evaluate('!!document.querySelector(".agent-edit-panel")'), 5000, 60);
  await evaluate(`(() => {
    const input = document.querySelector('.agent-edit-panel textarea');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '把 class B 改成 class C');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const button = [...document.querySelectorAll('.agent-edit-panel button')]
      .find((node) => node.textContent.includes('启动 Agent 编辑'));
    button.click();
    return true;
  })()`);
  await waitFor(
    () => evaluate(`
      [...document.querySelectorAll('.agent-edit-panel button')]
        .some((node) => node.textContent.includes('批准 Apply'))
    `),
    15000,
    100,
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('.agent-edit-panel .edit-transaction-actions button')]
      .find((node) => node.textContent.trim() === '拒绝');
    button.click();
    return true;
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 800));

  const db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
  try {
    const wait = db.prepare(`
      SELECT status FROM agent_run_waits
      WHERE proposal_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(proposalInfo.proposalId);
    assert.equal(wait.status, 'denied');
    const transactions = db.prepare(
      'SELECT COUNT(*) AS count FROM edit_transactions WHERE proposal_id = ?',
    ).get(proposalInfo.proposalId).count;
    assert.equal(transactions, 0);
  } finally {
    db.close();
  }
  assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), before);
  assert.deepEqual(errors, []);
});
