import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createServer, startServer } from '../src/server.js';
import { SCHEMA_VERSION } from '../src/core/db.js';
import {
  healthPolicy,
  startHealthApplication,
  stopHealthApplication,
  UpdateHealthError,
  waitForApplicationHealth,
} from '../src/core/update-health.js';

const roots = [];

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-health-'));
  roots.push(root);
  return root;
}

function installApp(version = '0.1.1') {
  const root = tempRoot();
  const installDir = path.join(root, 'StartNight');
  mkdirSync(installDir, { recursive: true });
  writeFileSync(path.join(installDir, 'StartNight.exe'), 'exe');
  mkdirSync(path.join(installDir, 'resources', 'app'), { recursive: true });
  writeFileSync(
    path.join(installDir, 'resources', 'app', 'package.json'),
    JSON.stringify({ version }),
  );
  return { root, installDir };
}

test.after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup on Windows.
    }
  }
});

test('health requires repeated API success for the expected version and schema', async () => {
  let clock = 0;
  let calls = 0;
  const result = await waitForApplicationHealth({
    baseUrl: 'http://127.0.0.1:1',
    projectRoot: 'D:\\project',
    expectedVersion: '0.1.1',
    expectedSchemaVersion: 7,
    policy: {
      startupTimeoutMs: 100,
      healthSuccesses: 3,
      healthIntervalMs: 10,
      crashWindowMs: 50,
      maxRetries: 2,
    },
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    healthToken: 'probe-token',
    isAlive: () => true,
    fetchImpl: async (url, options) => {
      calls += 1;
      assert.equal(options.headers['x-startnight-health-token'], 'probe-token');
      return {
        ok: true,
        json: async () => ({
          ok: true,
          name: 'StartNight',
          version: '0.1.1',
          database: { ok: true, schemaVersion: 7 },
        }),
      };
    },
    databaseProbe: () => ({ valid: true, version: 7 }),
  });
  assert.equal(result.healthy, true);
  assert.equal(result.attempts, 3);
  assert.equal(calls, 3);
  assert.equal(clock, 50);
});

test('health rejects version/schema mismatch, early exit and an unhealthy database', async () => {
  const base = {
    baseUrl: 'http://127.0.0.1:1',
    projectRoot: 'D:\\project',
    policy: {
      startupTimeoutMs: 100,
      healthSuccesses: 1,
      healthIntervalMs: 1,
      crashWindowMs: 1,
      maxRetries: 0,
    },
    sleep: async () => {},
    isAlive: () => true,
  };
  await assert.rejects(
    () => waitForApplicationHealth({
      ...base,
      expectedVersion: '0.1.2',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ ok: true, name: 'StartNight', version: '0.1.1', database: {} }),
      }),
    }),
    (error) => error.code === 'APP_VERSION_MISMATCH',
  );
  await assert.rejects(
    () => waitForApplicationHealth({
      ...base,
      expectedVersion: '0.1.1',
      expectedSchemaVersion: 8,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ ok: true, name: 'StartNight', version: '0.1.1', database: { schemaVersion: 7 } }),
      }),
    }),
    (error) => error.code === 'APP_SCHEMA_MISMATCH',
  );
  await assert.rejects(
    () => waitForApplicationHealth({
      ...base,
      expectedVersion: '0.1.1',
      isAlive: () => false,
      fetchImpl: async () => { throw new Error('should not fetch'); },
    }),
    (error) => error.code === 'APP_EXITED',
  );
  await assert.rejects(
    () => waitForApplicationHealth({
      ...base,
      expectedVersion: '0.1.1',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ ok: true, name: 'StartNight', version: '0.1.1', database: { ok: true } }),
      }),
      databaseProbe: () => ({ valid: false, integrity: 'malformed' }),
    }),
    (error) => error.code === 'DATABASE_UNHEALTHY',
  );
});

test('health times out when API never reaches the success threshold', async () => {
  let clock = 0;
  await assert.rejects(
    () => waitForApplicationHealth({
      baseUrl: 'http://127.0.0.1:1',
      projectRoot: 'D:\\project',
      expectedVersion: '0.1.1',
      policy: {
        startupTimeoutMs: 100,
        healthSuccesses: 3,
        healthIntervalMs: 10,
        crashWindowMs: 50,
        maxRetries: 0,
      },
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      isAlive: () => true,
      fetchImpl: async () => {
        throw new Error('connection refused');
      },
    }),
    (error) => error.code === 'HEALTH_TIMEOUT',
  );
});

test('headless health launch reads an ephemeral port and can be stopped', async () => {
  const { root, installDir } = installApp();
  const portFile = path.join(root, 'port.json');
  const logFile = path.join(root, 'health.log');
  let spawned = null;
  const handle = await startHealthApplication({
    installDir,
    projectRoot: root,
    portFile,
    logFile,
    spawnImpl: (exe, args, options) => {
      assert.equal(exe, path.join(installDir, 'StartNight.exe'));
      assert.deepEqual(args.slice(0, 2), ['--health-check', '--port-file']);
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
      assert.equal(options.env.STARTNIGHT_HEALTH_CHECK, '1');
      assert.match(options.env.STARTNIGHT_HEALTH_CHECK_TOKEN, /^[0-9a-f-]{36}$/);
      const child = new EventEmitter();
      child.pid = 123;
      child.exitCode = null;
      child.killed = false;
      child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        child.emit('exit', 0, null);
      };
      spawned = child;
      const target = args[args.indexOf('--port-file') + 1];
      setTimeout(() => {
        writeFileSync(target, JSON.stringify({ port: 43210, version: '0.1.1' }));
      }, 0);
      return child;
    },
  });
  assert.equal(handle.port, 43210);
  assert.equal(handle.baseUrl, 'http://127.0.0.1:43210');
  assert.match(handle.healthToken, /^[0-9a-f-]{36}$/);
  assert.ok(existsSync(logFile));
  await stopHealthApplication(handle.child);
  assert.equal(spawned.killed, true);
});

test('headless launch times out if the app never writes a port', async () => {
  const { root, installDir } = installApp();
  const child = new EventEmitter();
  child.pid = 124;
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    child.emit('exit', 0, null);
  };
  await assert.rejects(
    () => startHealthApplication({
      installDir,
      projectRoot: root,
      portFile: path.join(root, 'port-timeout.json'),
      logFile: path.join(root, 'health-timeout.log'),
      startupTimeoutMs: 30,
      sleep: async () => {},
      spawnImpl: () => child,
    }),
    (error) => error.code === 'APP_START_TIMEOUT',
  );
});

test('health policy accepts zero retries and rejects invalid thresholds', () => {
  assert.equal(healthPolicy({ maxRetries: 0 }).maxRetries, 0);
  assert.throws(
    () => healthPolicy({ healthSuccesses: 0 }),
    (error) => error.code === 'HEALTH_POLICY_INVALID',
  );
});

test('/api/health?probeRoot= opens the project database and reports its schema', async () => {
  const root = tempRoot();
  const previous = process.env.STARTNIGHT_HEALTH_CHECK_TOKEN;
  process.env.STARTNIGHT_HEALTH_CHECK_TOKEN = 'probe-token';
  const server = createServer();
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const unauthorized = await fetch(`http://127.0.0.1:${port}/api/health?probeRoot=${encodeURIComponent(root)}`);
    assert.equal(unauthorized.status, 403);
    const response = await fetch(`http://127.0.0.1:${port}/api/health?probeRoot=${encodeURIComponent(root)}`, {
      headers: { 'x-startnight-health-token': 'probe-token' },
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.database.ok, true);
    assert.equal(data.database.integrity, 'ok');
    assert.equal(data.database.schemaVersion, SCHEMA_VERSION);
    assert.equal(data.schemaVersion, SCHEMA_VERSION);
    assert.equal(data.version, '0.1.0');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (previous === undefined) delete process.env.STARTNIGHT_HEALTH_CHECK_TOKEN;
    else process.env.STARTNIGHT_HEALTH_CHECK_TOKEN = previous;
  }
});

test('/api/health probe returns 503 when a project database is corrupt', async () => {
  const root = tempRoot();
  mkdirSync(path.join(root, '.startnight'), { recursive: true });
  writeFileSync(path.join(root, '.startnight', 'startnight.db'), 'not a sqlite database');
  const previous = process.env.STARTNIGHT_HEALTH_CHECK_TOKEN;
  process.env.STARTNIGHT_HEALTH_CHECK_TOKEN = 'probe-token';
  const server = createServer();
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health?probeRoot=${encodeURIComponent(root)}`, {
      headers: { 'x-startnight-health-token': 'probe-token' },
    });
    assert.equal(response.status, 503);
    const data = await response.json();
    assert.equal(data.ok, false);
    assert.equal(data.database.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (previous === undefined) delete process.env.STARTNIGHT_HEALTH_CHECK_TOKEN;
    else process.env.STARTNIGHT_HEALTH_CHECK_TOKEN = previous;
  }
});
