import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { runProjectCommand } from '../src/core/project-command-runner.js';

const roots = [];
async function project() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'starnight-command-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test('runs a project command and captures output', async () => {
  const root = await project();
  const result = await runProjectCommand({ root, command: process.execPath, args: ['-e', 'process.stdout.write("build-ok")'] });
  assert.equal(result.success, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'build-ok');
  assert.equal(result.cwd, '.');
});

test('rejects working directories outside the project, including symlinks', async () => {
  const root = await project();
  const outside = await project();
  await symlink(outside, path.join(root, 'outside-link'), 'dir');
  await assert.rejects(
    runProjectCommand({ root, command: process.execPath, args: ['-e', '0'], cwd: '../' }),
    (error) => error.code === 'PROJECT_CWD_OUTSIDE_ROOT',
  );
  await assert.rejects(
    runProjectCommand({ root, command: process.execPath, args: ['-e', '0'], cwd: 'outside-link' }),
    (error) => error.code === 'PROJECT_CWD_OUTSIDE_ROOT',
  );
});

test('bounds captured output without killing a successful process', async () => {
  const root = await project();
  const result = await runProjectCommand({
    root, command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(20000))'], maxOutputBytes: 1024,
  });
  assert.equal(result.success, true);
  assert.equal(result.stdoutBytes, 1024);
  assert.equal(result.stdout.length, 1024);
  assert.equal(result.stdoutTruncated, true);
});

test('preserves non-zero exit code and stderr', async () => {
  const root = await project();
  const result = await runProjectCommand({
    root, command: process.execPath,
    args: ['-e', 'process.stderr.write("compile error"); process.exit(7)'],
  });
  assert.equal(result.success, false);
  assert.equal(result.exitCode, 7);
  assert.equal(result.stderr, 'compile error');
});

test('terminates a running command on cancellation', async () => {
  const root = await project();
  const controller = new AbortController();
  const pending = runProjectCommand({
    root, command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 100).unref?.();
  await assert.rejects(pending, (error) => error.code === 'TOOL_CANCELLED');
});

test('rejects malformed arguments before starting a process', async () => {
  const root = await project();
  await assert.rejects(
    runProjectCommand({ root, command: 'npm', args: ['run', 'build\n& whoami'] }),
    (error) => error.code === 'PROJECT_COMMAND_ARGS_INVALID',
  );
});


test('cancellation terminates the full descendant process tree', async () => {
  const root = await project();
  const controller = new AbortController();
  const pidFile = path.join(root, 'descendant.pid');
  const source = [
    "const { spawn } = require('node:child_process');",
    "const fs = require('node:fs');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    "fs.writeFileSync(process.argv[1], String(child.pid));",
    "setInterval(() => {}, 1000);",
  ].join('');
  const pending = runProjectCommand({
    root, command: process.execPath, args: ['-e', source, pidFile], signal: controller.signal,
  });
  let descendantPid = null;
  for (let i = 0; i < 100 && !existsSync(pidFile); i += 1) await delay(20);
  if (existsSync(pidFile)) descendantPid = Number(await readFile(pidFile, 'utf8'));
  assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, 'child process must start before cancellation');

  controller.abort();
  await assert.rejects(pending, (error) => error.code === 'TOOL_CANCELLED');
  let alive = true;
  for (let i = 0; i < 100; i += 1) {
    try {
      process.kill(descendantPid, 0);
      alive = true;
    } catch (error) {
      if (error?.code === 'ESRCH') {
        alive = false;
        break;
      }
      throw error;
    }
    await delay(30);
  }
  assert.equal(alive, false, 'descendant process must be terminated along with its parent');
});
