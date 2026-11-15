#!/usr/bin/env node

/**
 * B3.4 smoke test: launch the packaged/dev Electron app in headless health
 * mode, read its ephemeral port, probe /api/health?probeRoot= and exit.
 * Run: node scripts/smoke-health-mode.mjs
 */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronExe = process.env.STARTNIGHT_SMOKE_EXE
  ? path.resolve(process.env.STARTNIGHT_SMOKE_EXE)
  : require('electron');
const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-health-smoke-'));
const projectRoot = path.join(root, 'project');
const portFile = path.join(root, 'port.json');
const logFile = path.join(root, 'electron.log');
const healthToken = 'smoke-health-token';
mkdirSync(projectRoot, { recursive: true });

const args = [
  ...(process.env.STARTNIGHT_SMOKE_EXE ? [] : [path.resolve('desktop/main.js')]),
  '--health-check',
  '--port-file', portFile,
  '--root', projectRoot,
];
const child = spawn(electronExe, args, {
  cwd: process.env.STARTNIGHT_SMOKE_EXE
    ? path.dirname(electronExe)
    : path.resolve('.'),
  env: {
    ...process.env,
    STARTNIGHT_HOME: path.join(root, 'home'),
    STARTNIGHT_HEALTH_CHECK_TOKEN: healthToken,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});

let output = '';
child.stdout.on('data', (chunk) => { output += chunk; });
child.stderr.on('data', (chunk) => { output += chunk; });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

try {
  const deadline = Date.now() + 30_000;
  let info = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Electron 提前退出：${child.exitCode}\n${output}`);
    }
    if (existsSync(portFile)) {
      try {
        const text = readFileSync(portFile, 'utf8').trim();
        if (text) {
          info = JSON.parse(text);
          break;
        }
      } catch {
        // Port file is mid-write.
      }
    }
    await sleep(100);
  }
  if (!info) throw new Error(`30s 内未写出健康端口。\n${output}`);

  const response = await fetch(
    `http://127.0.0.1:${info.port}/api/health?probeRoot=${encodeURIComponent(projectRoot)}`,
    { headers: { 'x-startnight-health-token': healthToken } },
  );
  const health = await response.json();
  if (response.status !== 200 || health.ok !== true || health.database?.ok !== true) {
    throw new Error(`健康检查失败：HTTP ${response.status} ${JSON.stringify(health)}\n${output}`);
  }
  console.log(JSON.stringify({
    electronPid: child.pid,
    port: info.port,
    appVersion: info.version,
    healthVersion: health.version,
    schemaVersion: health.database.schemaVersion,
    database: health.database,
    providers: health.providers.map((provider) => provider.name),
  }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  child.kill();
  await sleep(500);
  if (child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup; Electron may still be releasing file handles.
  }
}
