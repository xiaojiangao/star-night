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

test('ROUTER-007：设计文档在哪 → 打开使用上一次文件搜索结果', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-007-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'design.md'), '# 设计\n\n这是系统设计文档。\n');
  writeFileSync(path.join(root, 'docs', 'ops.md'), '# 运维\n\n发布记录。\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const search = await ask(base, root, '设计文档在哪', 'session-search');
    assert.equal(search.intent, 'file-search');
    assert.equal(search.verification.status, 'verified');
    assert.match(search.answer, /docs\/design\.md/);
    assert.doesNotMatch(search.answer, /docs\/ops\.md/);

    const opened = await ask(base, root, '打开', 'session-search');
    assert.equal(opened.intent, 'file-open');
    assert.equal(opened.verification.status, 'verified');
    assert.equal(opened.action.path, 'docs/design.md');

    const otherSession = await ask(base, root, '打开', 'session-other');
    assert.equal(otherSession.verification.status, 'not_found');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-007：多次命中后“打开”进入消歧，不擅自打开', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-007-multi-'));
  mkdirSync(path.join(root, 'a'), { recursive: true });
  mkdirSync(path.join(root, 'b'), { recursive: true });
  writeFileSync(path.join(root, 'a', 'design.md'), '# 设计\n\n设计文档 A。\n');
  writeFileSync(path.join(root, 'b', 'design.md'), '# 设计\n\n设计文档 B。\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const search = await ask(base, root, '设计文档在哪', 'session-multi');
    assert.equal(search.intent, 'file-search');
    assert.match(search.answer, /a\/design\.md/);
    assert.match(search.answer, /b\/design\.md/);

    const opened = await ask(base, root, '打开', 'session-multi');
    assert.equal(opened.verification.status, 'ambiguous');
    assert.equal(opened.action, null);
    assert.deepEqual(opened.candidates.sort(), ['a/design.md', 'b/design.md']);

    const picked = await ask(base, root, '第一个', 'session-multi');
    assert.equal(picked.verification.status, 'verified');
    assert.equal(picked.action.path, 'a/design.md');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
