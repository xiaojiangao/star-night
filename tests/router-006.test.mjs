import test from 'node:test';
import assert from 'node:assert/strict';
import {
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

test('ROUTER-006：会话最近打开与“上次未完成”不猜测', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-006-'));
  writeFileSync(path.join(root, 'a.md'), '# A\n\nA-MARKER\n');
  writeFileSync(path.join(root, 'b.md'), '# B\n\nB-MARKER\n');

  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const before = await ask(base, root, '我上次打开是哪个', 'session-open');
    assert.equal(before.verification.status, 'not_found');

    const opened = await ask(base, root, '打开 a.md', 'session-open');
    assert.equal(opened.action.path, 'a.md');

    const recalled = await ask(base, root, '我上次打开是哪个', 'session-open');
    assert.equal(recalled.intent, 'session-recall');
    assert.equal(recalled.verification.status, 'verified');
    assert.match(recalled.answer, /a\.md/);

    const other = await ask(base, root, '我上次打开是哪个', 'session-other');
    assert.equal(other.verification.status, 'not_found');

    const unfinished = await ask(base, root, '打开我上次未完成的', 'session-open');
    assert.equal(unfinished.verification.status, 'partial');
    assert.match(unfinished.answer, /没有“未完成”状态记录/);
    assert.match(unfinished.answer, /a\.md/);

    // UI preview opens are tracked through the dedicated endpoint.
    const uiOpen = await fetch(`${base}/api/session/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, path: 'b.md', sessionId: 'session-open' }),
    });
    assert.equal(uiOpen.status, 200);
    const afterUi = await ask(base, root, '上次打开的是哪个文件', 'session-open');
    assert.match(afterUi.answer, /b\.md/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
