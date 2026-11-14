import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test('ARCH-07：澄清卡落库，刷新后仍可恢复；回答后不再重复提问', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m1-api-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\n支付回调使用 HMAC 验签。\n');
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const first = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({ root, question: '整理一下', provider: 'mock' }),
    });
    assert.equal(first.response.status, 200);
    assert.equal(first.data.runId, null);
    assert.equal(first.data.clarify.kind, 'ambiguous');
    assert.ok(first.data.clarify.options.length >= 2);
    assert.ok(first.data.clarify.preview, '等待确认期间应完成可逆检索');
    assert.ok(['ready', 'unavailable'].includes(first.data.clarify.preview.status));

    const session = await requestJson(
      `${base}/api/session?root=${encodeURIComponent(root)}&since=0`,
    );
    assert.equal(session.data.clarifications.length, 1);
    assert.equal(session.data.clarifications[0].card.id, first.data.clarify.id);

    // 回答澄清后，pending 消失；请求继续进入索引/问答流程。
    const answered = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '整理一下',
        clarifiedQuestion: '按文档结构整理',
        clarifyAnswer: first.data.clarify.options[0].id,
        provider: 'mock',
      }),
    });
    assert.ok([200, 202].includes(answered.response.status));
    const after = await requestJson(
      `${base}/api/session?root=${encodeURIComponent(root)}&since=0`,
    );
    assert.equal(after.data.clarifications.length, 0);
  } finally {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const status = await requestJson(
        `${base}/api/index/status?root=${encodeURIComponent(root)}`,
      ).catch(() => null);
      const state = status?.data?.job?.state;
      if (!state || state === 'done' || state === 'error' || state === 'idle') break;
      await delay(50);
    }
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  }
});
