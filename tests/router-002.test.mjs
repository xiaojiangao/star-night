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

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function ask(base, root, question) {
  const response = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root, question, provider: 'mock' }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('ROUTER-002：同名文件不任意选择，返回候选并要求消歧', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-002-'));
  mkdirSync(path.join(root, 'one'), { recursive: true });
  mkdirSync(path.join(root, 'two'), { recursive: true });
  writeFileSync(path.join(root, 'one', 't.md'), '# One\n\nONE-MARKER\n');
  writeFileSync(path.join(root, 'two', 't.md'), '# Two\n\nTWO-MARKER\n');

  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ambiguous = await ask(base, root, 't.md写了什么？');
    assert.equal(ambiguous.intent, 'file-content');
    assert.equal(ambiguous.verification.status, 'ambiguous');
    assert.equal(ambiguous.verification.dimensions.targetBinding.status, 'ambiguous');
    assert.deepEqual(ambiguous.candidates.sort(), ['one/t.md', 'two/t.md']);
    assert.equal(ambiguous.evidence.length, 0);
    assert.match(ambiguous.answer, /one\/t\.md/);
    assert.match(ambiguous.answer, /two\/t\.md/);
    assert.match(ambiguous.answer, /完整相对路径/);
    const ambiguousTrace = await fetch(
      `${base}/api/trace?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(ambiguous.runId)}`,
    ).then((response) => response.json());
    assert.ok(ambiguousTrace.loops.some((event) => event.to === 'route'));
    assert.ok(ambiguousTrace.loops.some((event) => (
      event.to === 'tool' && event.payload?.tool === 'FileDiscovery'
    )));
    assert.ok(ambiguousTrace.loops.some((event) => (
      event.payload?.result?.status === 'ambiguous'
    )));

    const exact = await ask(base, root, 'one/t.md写了什么？');
    assert.equal(exact.intent, 'file-content');
    assert.equal(exact.verification.status, 'verified');
    assert.equal(exact.target, 'one/t.md');
    assert.equal(exact.verification.dimensions.targetBinding.status, 'valid');
    assert.deepEqual(exact.evidence.map((item) => item.file), ['one/t.md']);
    assert.match(exact.answer, /one\/t\.md/);
    assert.doesNotMatch(exact.answer, /two\/t\.md/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
