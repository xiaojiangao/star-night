import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Electron safeStorage Windows probe', { skip: process.platform !== 'win32' }, (t) => {
  let electronPath;
  try {
    electronPath = require('electron');
  } catch {
    t.skip('Electron is not installed');
    return;
  }

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const result = spawnSync(electronPath, [
    '--no-sandbox',
    'scripts/safe-storage-probe.mjs',
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });

  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `probe exit ${result.status}: ${result.stderr}`);
  const report = JSON.parse(result.stdout);
  assert.equal(report.probe, 'safe-storage');
  assert.equal(report.platform, 'win32');
  assert.equal(report.status, 'PASS');
  assert.equal(report.isEncryptionAvailable, true);
  assert.deepEqual(report.checks, {
    windowsPlatform: true,
    encryptionAvailable: true,
    encrypted: true,
    decrypted: true,
    ciphertextOmitsPlaintext: true,
    tamperRejected: true,
  });
  assert.ok(report.cipherLength > 0);
  assert.ok(report.secretLength > 0);
  assert.equal('secret' in report, false);
  assert.equal('cipher' in report, false);
});
