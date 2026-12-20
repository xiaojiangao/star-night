import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  registerToolsIpc,
  TOOLS_IPC_CHANNELS,
} from '../desktop/tools-ipc-bridge.js';
import { installCrashRecovery } from '../desktop/crash-recovery.js';

function createFakeIpcMain() {
  const handlers = new Map();
  return {
    handle(channel, fn) {
      handlers.set(channel, fn);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
    async invoke(channel, ...args) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`No handler for ${channel}`);
      return fn({}, ...args);
    },
    handlers,
  };
}

test('registerToolsIpc blocks fs.delete_file in auto mode unless confirmed', async () => {
  const ipcMain = createFakeIpcMain();
  let invoked = false;
  let confirmed = false;

  const { dispose } = registerToolsIpc({
    ipcMain,
    bridge: {
      listToolSchemas: () => [],
      invoke: async () => {
        invoked = true;
        return { ok: true };
      },
    },
    confirmHighRisk: async () => confirmed,
  });

  const blocked = await ipcMain.invoke(TOOLS_IPC_CHANNELS.INVOKE, {
    toolName: 'fs.delete_file',
    args: { path: '/tmp/secret.txt' },
    executionMode: 'auto',
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, 'USER_CANCELLED');
  assert.equal(invoked, false);

  confirmed = true;
  const allowed = await ipcMain.invoke(TOOLS_IPC_CHANNELS.INVOKE, {
    toolName: 'fs.delete_file',
    args: { path: '/tmp/secret.txt' },
    executionMode: 'auto',
  });
  assert.equal(allowed.ok, true);
  assert.equal(invoked, true);

  dispose();
  assert.equal(ipcMain.handlers.size, 0);
});

test('registerToolsIpc blocks L3 confidential egress without confirmHighRisk callback', async () => {
  const ipcMain = createFakeIpcMain();
  const { dispose } = registerToolsIpc({
    ipcMain,
    bridge: {
      listToolSchemas: () => [],
      invoke: async () => ({ ok: true }),
    },
  });

  const res = await ipcMain.invoke(TOOLS_IPC_CHANNELS.INVOKE, {
    toolName: 'browser.fill_and_submit',
    args: { confidentialEgress: true },
    executionMode: 'auto',
  });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'CONFIRMATION_REQUIRED');
  dispose();
});

test('registerToolsIpc validates MCP configs before saving', async () => {
  const ipcMain = createFakeIpcMain();
  let saved = null;
  const { dispose } = registerToolsIpc({
    ipcMain,
    bridge: { listToolSchemas: () => [], invoke: async () => ({ ok: true }) },
    mcpConfigPath: '/tmp/mock-mcp.json',
    mcpStore: {
      loadMcpConfigs: async () => [],
      saveMcpConfigs: async (_p, cfgs) => {
        saved = cfgs;
      },
      validateMcpConfig: (cfg) => ({ ok: Boolean(cfg.id && cfg.url) }),
    },
  });

  const bad = await ipcMain.invoke(TOOLS_IPC_CHANNELS.MCP_SAVE, [{ id: '', url: '' }]);
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'INVALID_MCP_CONFIG');
  assert.equal(saved, null);

  const ok = await ipcMain.invoke(TOOLS_IPC_CHANNELS.MCP_SAVE, [
    { id: 'gh', url: 'https://api.githubcopilot.com/mcp/' },
  ]);
  assert.equal(ok.ok, true);
  assert.equal(saved.length, 1);
  dispose();
});

test('installCrashRecovery writes JSONL crash entries and throttles reloads', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-crash-test-'));
  const listeners = new Map();
  const fakeApp = {
    on(event, fn) {
      listeners.set(event, fn);
    },
    off(event) {
      listeners.delete(event);
    },
  };

  let reloads = 0;
  const fakeWebContents = {
    id: 1,
    getURL: () => 'app://renderer/index.html',
    reload: () => {
      reloads += 1;
    },
  };

  const recovery = installCrashRecovery({ app: fakeApp, userDataDir: dir });
  try {
    const handler = listeners.get('render-process-gone');
    await handler({}, fakeWebContents, { reason: 'crashed', exitCode: 1 });
    await handler({}, fakeWebContents, { reason: 'crashed', exitCode: 1 });
    await handler({}, fakeWebContents, { reason: 'crashed', exitCode: 1 });

    assert.equal(reloads, 2);
    const content = await fs.readFile(recovery.logPath, 'utf8');
    const lines = content.trim().split('\n');
    assert.equal(lines.length, 3);
    assert.match(lines[0], /render-process-gone/);
  } finally {
    recovery.dispose();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
