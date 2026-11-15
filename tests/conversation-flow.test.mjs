import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PendingDisambiguationStore } from '../src/core/pending-disambiguation.js';
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function close(server) {
  if (typeof server.shutdown === 'function') {
    await server.shutdown();
    return;
  }
  await new Promise((resolve) => server.close(resolve));
}

async function rawAsk(base, root, question, sessionId, provider = 'mock') {
  const response = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root, question, provider, sessionId }),
  });
  const body = await response.json();
  return { response, body };
}

async function ask(base, root, question, sessionId) {
  const { response, body } = await rawAsk(base, root, question, sessionId);
  assert.equal(response.status, 200, `${question} HTTP ${response.status}`);
  return body;
}

function makeSameNameProject(count = 6) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-conv-'));
  for (let i = 1; i <= count; i += 1) {
    const dir = path.join(root, `dir${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 't.md'), `# File ${i}\n\nMARKER-${i}\n`);
  }
  return root;
}

test('连续对话：歧义 → 第一/第二/第三 → 超范围 → 取消 → 不复用', async () => {
  const root = makeSameNameProject(6);
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const sid = 'conv-sequence';
  try {
    const firstRound = await ask(base, root, 't.md写了什么', sid);
    assert.equal(firstRound.verification.status, 'ambiguous');
    assert.deepEqual(
      firstRound.pendingDisambiguation.candidates.map((item) => item.path),
      ['dir1/t.md', 'dir2/t.md', 'dir3/t.md', 'dir4/t.md', 'dir5/t.md', 'dir6/t.md'],
    );

    const first = await ask(base, root, '第一个', sid);
    assert.equal(first.target, 'dir1/t.md');
    const second = await ask(base, root, '那第二个呢', sid);
    assert.equal(second.target, 'dir2/t.md');
    const third = await ask(base, root, '第三个呢', sid);
    assert.equal(third.target, 'dir3/t.md');

    const outOfRange = await ask(base, root, '第七个', sid);
    assert.equal(outOfRange.verification.status, 'ambiguous');
    assert.match(outOfRange.answer, /候选只有 6 个/);

    const cancelled = await ask(base, root, '取消', sid);
    assert.equal(cancelled.verification.status, 'cancelled');

    const afterCancel = await rawAsk(base, root, '第一个', sid);
    assert.ok([200, 202].includes(afterCancel.response.status));
    assert.equal(afterCancel.body.searched?.pendingResolution, undefined);
    assert.notEqual(afterCancel.body.verification?.status, 'verified');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test('连续对话：删除候选、Scope 变化、会话隔离', async () => {
  const root = makeSameNameProject(2);
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    await ask(base, root, 't.md写了什么', 'conv-delete');
    rmSync(path.join(root, 'dir1', 't.md'));
    const deleted = await ask(base, root, '第一个', 'conv-delete');
    assert.notEqual(deleted.verification.status, 'verified');
    assert.equal(deleted.evidence.length, 0);

    const root2 = makeSameNameProject(2);
    const server2 = createServer({ watch: false });
    const port2 = await listen(server2);
    const base2 = `http://127.0.0.1:${port2}`;
    try {
      await ask(base2, root2, 't.md写了什么', 'conv-scope');
      mkdirSync(path.join(root2, '.startnight'), { recursive: true });
      writeFileSync(path.join(root2, '.startnight', 'scope.json'), JSON.stringify({
        exclude: ['dir1'],
      }));
      const scoped = await ask(base2, root2, '第一个', 'conv-scope');
      assert.notEqual(scoped.verification.status, 'verified');
      assert.equal(scoped.evidence.length, 0);

      const otherSession = await rawAsk(base2, root2, '第一个', 'conv-other');
      assert.ok([200, 202].includes(otherSession.response.status));
      assert.equal(otherSession.body.searched?.pendingResolution, undefined);
    } finally {
      await close(server2);
      rmSync(root2, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    }
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test('连续对话：动作目标优先、字面文件名与 Trace', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-conv-open-'));
  writeFileSync(path.join(root, 't.md'), '# T\n\nT-MARKER\n');
  writeFileSync(path.join(root, '打开t.md'), '# Literal\n\nLITERAL-MARKER\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ambiguous = await ask(base, root, '打开t.md', 'conv-open');
    assert.equal(ambiguous.verification.status, 'verified');
    assert.equal(ambiguous.action.path, 't.md');

    const trace = await fetch(
      `${base}/api/trace?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(ambiguous.runId)}`,
    ).then((response) => response.json());
    assert.ok(trace.loops.some((event) => event.to === 'route'));
    assert.ok(trace.loops.some((event) => event.to === 'tool'));

    const literal = await ask(base, root, '打开 打开t.md', 'conv-open');
    assert.equal(literal.verification.status, 'verified');
    assert.equal(literal.action.path, '打开t.md');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test('连续对话：搜索设计文档 → 打开 → 最近打开 → 新话题清理', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-conv-search-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'design.md'), '# 设计\n\n这是设计文档。\n');
  writeFileSync(path.join(root, 'docs', 'other.md'), '# 其他\n\n运维记录。\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const sid = 'conv-search';
  try {
    const search = await ask(base, root, '设计文档在哪', sid);
    assert.equal(search.intent, 'file-search');
    assert.match(search.answer, /docs\/design\.md/);

    const opened = await ask(base, root, '打开', sid);
    assert.equal(opened.intent, 'file-open');
    assert.equal(opened.action.path, 'docs/design.md');

    const last = await ask(base, root, '我上次打开是哪个', sid);
    assert.match(last.answer, /docs\/design\.md/);

    const other = await ask(base, root, '我上次打开是哪个', 'conv-search-other');
    assert.equal(other.verification.status, 'not_found');

    // A new topic invalidates the last search context.
    await ask(base, root, '项目中有哪些 md 文件？', sid);
    const staleOpen = await ask(base, root, '打开', sid);
    assert.equal(staleOpen.verification.status, 'not_found');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test('连续对话：Pending TTL 到期后失效', () => {
  let clock = 1000;
  const store = new PendingDisambiguationStore({ ttlMs: 100, now: () => clock });
  const record = store.set({
    projectId: 'p1',
    sessionId: 's1',
    intent: 'file-open',
    target: 't.md',
    candidates: [{ path: 'a/t.md', status: 'CURRENT' }, { path: 'b/t.md', status: 'CURRENT' }],
  });
  assert.equal(store.getContext('p1', 's1').id, record.id);
  clock = 1200;
  assert.equal(store.getContext('p1', 's1'), null);
  assert.equal(store.get('p1', 's1'), null);
});
