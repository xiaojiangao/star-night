import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer, startServer } from '../src/server.js';
import { SCHEMA_VERSION } from '../src/core/db.js';

test('运维：/api/health 返回版本、迁移版本、Provider 配置与 LAN 状态', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-health-'));
  const server = createServer();
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.name, 'StartNight');
    assert.equal(data.schemaVersion, SCHEMA_VERSION);
    assert.equal(data.lan, false);
    assert.ok(Array.isArray(data.providers));
    assert.ok(data.providers.some((provider) => provider.name === 'mock'));
    assert.ok(data.uptimeSec >= 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('运维：shutdown 关闭监听并释放项目连接', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-shutdown-'));
  const started = await startServer({ port: 0, root, watch: false });
  try {
    const response = await fetch(`http://127.0.0.1:${started.port}/api/health`);
    assert.equal(response.status, 200);
    await started.shutdown();
    await assert.rejects(
      () => fetch(`http://127.0.0.1:${started.port}/api/health`),
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
