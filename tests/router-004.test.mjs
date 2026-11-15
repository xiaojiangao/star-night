import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

async function ask(base, root, question, sessionId) {
  const response = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root, question, provider: 'mock', sessionId }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function makeProject(prefix, count = 6) {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  for (let i = 1; i <= count; i += 1) {
    const dir = path.join(root, `dir${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 't.md'), `# File ${i}\n\nMARKER-${i}\n`);
  }
  return root;
}

test('ROUTER-004：会话内序号、路径、取消与会话隔离', async () => {
  const root = makeProject('startnight-router-004-', 6);
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const firstRound = await ask(base, root, 't.md写了什么', 'session-a');
    assert.equal(firstRound.verification.status, 'ambiguous');
    assert.equal(firstRound.pendingDisambiguation.candidates.length, 6);

    const first = await ask(base, root, '第一个', 'session-a');
    assert.equal(first.verification.status, 'verified');
    assert.equal(first.target, 'dir1/t.md');
    assert.equal(first.searched.pendingResolution.index, 1);
    assert.deepEqual(first.evidence.map((item) => item.file), ['dir1/t.md']);
    assert.equal(first.verification.dimensions.targetBinding.status, 'valid');

    // A resolved selection remains usable as short-lived conversation context.
    const second = await ask(base, root, '那第二个呢', 'session-a');
    assert.equal(second.target, 'dir2/t.md');
    assert.equal(second.searched.pendingResolution.index, 2);
    assert.deepEqual(second.evidence.map((item) => item.file), ['dir2/t.md']);

    await ask(base, root, 't.md写了什么', 'session-a');
    const otherPick = await ask(base, root, '不是这个，第三个', 'session-a');
    assert.equal(otherPick.target, 'dir3/t.md');

    await ask(base, root, 't.md写了什么', 'session-a');
    const pathPick = await ask(base, root, 'dir6/t.md', 'session-a');
    assert.equal(pathPick.target, 'dir6/t.md');

    await ask(base, root, 't.md写了什么', 'session-a');
    const outOfRange = await ask(base, root, '第七个', 'session-a');
    assert.equal(outOfRange.verification.status, 'ambiguous');
    assert.match(outOfRange.answer, /候选只有 6 个/);

    const cancelled = await ask(base, root, '取消', 'session-a');
    assert.equal(cancelled.verification.status, 'cancelled');

    // A different session must not inherit session-a's pending candidates.
    const otherResponse = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root, question: '第一个', provider: 'mock', sessionId: 'session-b',
      }),
    });
    const otherSession = await otherResponse.json();
    assert.ok([200, 202].includes(otherResponse.status));
    assert.notEqual(otherSession.verification?.status, 'verified');
    assert.equal(otherSession.searched?.pendingResolution, undefined);

    // A new unrelated question closes the old pending list.
    await ask(base, root, 't.md写了什么', 'session-a');
    await ask(base, root, '项目中有哪些 md 文件？', 'session-a');
    const afterNewTopicResponse = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root, question: '第一个', provider: 'mock', sessionId: 'session-a',
      }),
    });
    const afterNewTopic = await afterNewTopicResponse.json();
    assert.ok([200, 202].includes(afterNewTopicResponse.status));
    assert.equal(afterNewTopic.searched?.pendingResolution, undefined);
    assert.notEqual(afterNewTopic.verification?.status, 'verified');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-004：候选按路径长度排序，不按 mtime 排序', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-004-length-'));
  mkdirSync(path.join(root, 'z'), { recursive: true });
  mkdirSync(path.join(root, 'a', 'deep', 'path'), { recursive: true });
  const shortPath = path.join(root, 'z', 't.md');
  const longPath = path.join(root, 'a', 'deep', 'path', 't.md');
  writeFileSync(shortPath, '# Short\n\nSHORT\n');
  writeFileSync(longPath, '# Long\n\nLONG\n');
  // Make the longer path the newest file; length ordering must ignore mtime.
  const now = new Date();
  utimesSync(shortPath, new Date(now.getTime() - 60_000), new Date(now.getTime() - 60_000));
  utimesSync(longPath, now, now);

  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ambiguous = await ask(base, root, 't.md写了什么', 'session-length');
    assert.equal(ambiguous.verification.status, 'ambiguous');
    assert.equal(ambiguous.pendingDisambiguation.candidates[0].path, 'z/t.md');
    assert.equal(ambiguous.pendingDisambiguation.candidates[1].path, 'a/deep/path/t.md');

    const first = await ask(base, root, '第一个', 'session-length');
    assert.equal(first.target, 'z/t.md');
    assert.deepEqual(first.evidence.map((item) => item.file), ['z/t.md']);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-004：消歧期间文件删除，不按旧序号盲读', async () => {
  const root = makeProject('startnight-router-004-stale-', 2);
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    await ask(base, root, 't.md写了什么', 'session-stale');
    rmSync(path.join(root, 'dir1', 't.md'));
    const result = await ask(base, root, '第一个', 'session-stale');
    assert.notEqual(result.verification.status, 'verified');
    assert.equal(result.evidence.length, 0);
    assert.match(result.answer, /已不可用|重新选择/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-004：消歧期间 Scope 变化，不继续读取旧候选', async () => {
  const root = makeProject('startnight-router-004-scope-', 2);
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    await ask(base, root, 't.md写了什么', 'session-scope');
    mkdirSync(path.join(root, '.startnight'), { recursive: true });
    writeFileSync(path.join(root, '.startnight', 'scope.json'), JSON.stringify({
      exclude: ['dir1'],
    }));
    const result = await ask(base, root, '第一个', 'session-scope');
    assert.notEqual(result.verification.status, 'verified');
    assert.equal(result.evidence.length, 0);
    assert.match(result.answer, /Scope|不可用|重新选择/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
