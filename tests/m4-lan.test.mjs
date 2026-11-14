import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  loadOrCreateLanToken,
  tokenFingerprint,
  verifyLanToken,
} from '../src/core/lan-access.js';
import { startServer } from '../src/server.js';

test('M4：局域网令牌生成/校验/持久化', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-lan-'));
  try {
    const filePath = path.join(dir, 'lan-token');
    const token = loadOrCreateLanToken({ filePath });
    assert.ok(token.startsWith('snlan_'));
    assert.equal(verifyLanToken(token, token), true);
    assert.equal(verifyLanToken(token, `${token}x`), false);
    assert.equal(verifyLanToken(token, ''), false);
    assert.equal(loadOrCreateLanToken({ filePath }), token);
    assert.match(tokenFingerprint(token), /^[a-f0-9]{12}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('M4：局域网只开放同步接口，无令牌/错误路径被拒绝', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-lan-root-'));
  const tokenFile = path.join(root, 'lan-token');
  const started = await startServer({
    port: 0,
    root,
    watch: false,
    lan: true,
    lanTokenFile: tokenFile,
  });
  const lanBase = `http://127.0.0.1:${started.lanPort}`;
  const primary = `http://127.0.0.1:${started.port}`;
  try {
    assert.ok(started.lanToken);
    const unauthorized = await fetch(`${lanBase}/api/sync/export`);
    assert.equal(unauthorized.status, 401);

    const forbidden = await fetch(`${lanBase}/api/status`, {
      headers: { authorization: `Bearer ${started.lanToken}` },
    });
    assert.equal(forbidden.status, 403);

    const ping = await fetch(`${lanBase}/api/lan/ping`, {
      headers: { authorization: `Bearer ${started.lanToken}` },
    });
    assert.equal(ping.status, 200);
    assert.equal((await ping.json()).ok, true);

    const exported = await fetch(`${lanBase}/api/sync/export`, {
      headers: { authorization: `Bearer ${started.lanToken}` },
    });
    assert.equal(exported.status, 200);
    const pkg = await exported.json();
    assert.equal(pkg.kind, 'startnight.sync');

    const localInfo = await fetch(`${primary}/api/lan`);
    assert.equal(localInfo.status, 200);
    const info = await localInfo.json();
    assert.equal(info.enabled, true);
    assert.equal(info.token, started.lanToken);
    assert.equal(info.tokenFingerprint, tokenFingerprint(started.lanToken));
  } finally {
    await new Promise((resolve) => started.server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
