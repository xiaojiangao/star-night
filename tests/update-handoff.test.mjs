import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createUpdaterJob,
  launchUpdater,
  prepareUpdaterRuntime,
  readUpdaterJob,
} from '../src/core/update-handoff.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';
import {
  findPendingTransaction,
  findRecoveryRequiredTransaction,
  runUpdaterJob,
  verifyJobInstaller,
} from '../src/updater.js';

const roots = [];
const repoRoot = path.resolve(import.meta.dirname, '..');

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-handoff-'));
  roots.push(root);
  return root;
}

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    product: 'StartNight',
    version: '0.1.1',
    sequence: 1,
    publishedAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    minCurrentVersion: '0.1.0',
    artifacts: [{
      name: 'StartNight-0.1.1-setup.exe',
      bytes: 4,
      sha256: 'a'.repeat(64),
      thumbprint: 'ABC',
      ok: true,
    }],
    schemaCompatibility: {
      minCurrent: 0,
      maxCurrent: 10,
      strategy: 'additive',
      rollbackReadable: true,
      expectedSchemaVersion: 1,
    },
    ...overrides,
  };
}

function jobFor(root, overrides = {}) {
  const signedManifest = manifest();
  return {
    fromVersion: '0.1.0',
    manifest: signedManifest,
    manifestRaw: Buffer.from(JSON.stringify(signedManifest)).toString('base64'),
    manifestSignature: Buffer.from('signature').toString('base64'),
    manifestCertificate: Buffer.from('certificate').toString('base64'),
    installer: path.join(root, 'StartNight-0.1.1-setup.exe'),
    installDir: path.join(root, 'StartNight'),
    updaterDir: path.join(root, 'updater'),
    projectRoots: [path.join(root, 'project')],
    trustedThumbprints: ['ABC'],
    mainPid: 12,
    ...overrides,
  };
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

test('updater runtime is copied outside the app with its module graph', () => {
  const root = tempRoot();
  const fakeExe = path.join(root, 'StartNight.exe');
  writeFileSync(fakeExe, 'fake electron binary');
  const updaterDir = path.join(root, 'localappdata', 'updater');
  const runtime = prepareUpdaterRuntime({
    execPath: fakeExe,
    sourceRoot: repoRoot,
    updaterDir,
  });
  assert.ok(existsSync(runtime.runtimeExe));
  assert.ok(existsSync(runtime.updaterScript));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'update-handoff.js')));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'update-verifier.js')));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'db.js')));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'audit-log.js')));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'file-lock.js')));
  assert.ok(existsSync(path.join(runtime.runtimeDir, 'src', 'core', 'windows-install.js')));
  assert.equal(JSON.parse(readFileSync(path.join(runtime.runtimeDir, 'package.json'), 'utf8')).type, 'module');
  const original = readFileSync(runtime.runtimeExe, 'utf8');
  const again = prepareUpdaterRuntime({ execPath: fakeExe, sourceRoot: repoRoot, updaterDir });
  assert.equal(readFileSync(again.runtimeExe, 'utf8'), original);
});

test('updater job records paths and trusted publishers; launch uses detached node mode', () => {
  const root = tempRoot();
  const job = createUpdaterJob(jobFor(root));
  assert.equal(job.toVersion, '0.1.1');
  assert.equal(job.fromVersion, '0.1.0');
  assert.equal(job.trustedThumbprints.length, 1);
  const jobFile = path.join(root, 'job.json');
  writeFileSync(jobFile, `${JSON.stringify(job, null, 2)}\n`);
  assert.equal(readUpdaterJob(jobFile).installer, path.resolve(job.installer));

  let invoked = null;
  const child = new EventEmitter();
  child.pid = 999;
  child.unref = () => {};
  const launched = launchUpdater({
    runtime: { runtimeExe: path.join(root, 'runtime.exe'), runtimeDir: root, updaterScript: path.join(root, 'updater.js') },
    jobFile,
    logFile: path.join(root, 'updater.log'),
    spawnImpl: (exe, args, options) => {
      invoked = { exe, args, options };
      return child;
    },
  });
  assert.equal(launched.pid, 999);
  assert.equal(invoked.options.detached, true);
  assert.equal(invoked.options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.deepEqual(invoked.args.slice(1), ['--job', jobFile]);
});

test('job installer verification rejects a filename that does not match the manifest', () => {
  const root = tempRoot();
  const job = jobFor(root, { installer: path.join(root, 'other-setup.exe') });
  assert.throws(
    () => verifyJobInstaller(job, { verifyArtifact: () => ({ version: '0.1.1' }) }),
    /不一致/,
  );
});

test('pending and recovery-required transactions block a new job', async () => {
  const root = tempRoot();
  const baseDir = path.join(root, 'updater');
  const job = createUpdaterJob(jobFor(root, { updaterDir: baseDir }));
  const jobFile = path.join(root, 'job.json');
  writeFileSync(jobFile, `${JSON.stringify(job, null, 2)}\n`);
  const store = createUpdateTransactionStore({ baseDir });
  const transaction = store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: job.installDir,
    installer: job.installer,
    oldFingerprint: 'old',
  });
  assert.equal(findPendingTransaction(baseDir).id, transaction.id);
  assert.equal(findRecoveryRequiredTransaction(baseDir), null);

  let factoryCalled = false;
  const result = await runUpdaterJob(jobFile, {
    installerFactory: () => {
      factoryCalled = true;
      return {
        run: async ({ transactionId }) => ({
          transactionId,
          phase: 'COMMITTED',
          committed: true,
          rolledBack: false,
          recoveryRequired: false,
        }),
      };
    },
    verifyArtifact: () => ({ version: '0.1.1' }),
    verifyManifest: () => ({ valid: true }),
  });
  assert.equal(factoryCalled, true);
  assert.equal(result.committed, true);
  assert.equal(result.transactionId, transaction.id);

  const recoveryStore = createUpdateTransactionStore({ baseDir: path.join(root, 'recovery') });
  const recovery = recoveryStore.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: job.installDir,
    installer: job.installer,
  });
  recoveryStore.transition(recovery.id, 'FAILED');
  recoveryStore.patch(recovery.id, {
    phase: 'RECOVERY_REQUIRED',
  }, { allowPhase: true });
  assert.equal(findRecoveryRequiredTransaction(path.join(root, 'recovery')).id, recovery.id);
});

test('updater job factory receives complete install parameters', async () => {
  const root = tempRoot();
  const job = createUpdaterJob(jobFor(root));
  const jobFile = path.join(root, 'job.json');
  writeFileSync(jobFile, `${JSON.stringify(job, null, 2)}\n`);
  let options = null;
  const result = await runUpdaterJob(jobFile, {
    verifyArtifact: () => ({ version: '0.1.1' }),
    verifyManifest: () => ({ valid: true }),
    installerFactory: (input) => {
      options = input;
      return {
        run: async ({ allowIrreversible }) => ({
          transactionId: 'tx',
          phase: allowIrreversible ? 'COMMITTED' : 'FAILED',
          committed: allowIrreversible,
          rolledBack: false,
          recoveryRequired: false,
        }),
      };
    },
  });
  assert.equal(result.phase, 'FAILED');
  assert.equal(options.fromVersion, '0.1.0');
  assert.equal(options.toVersion, '0.1.1');
  assert.deepEqual(options.projectRoots, [path.resolve(job.projectRoots[0])]);
  assert.equal(options.schemaCompatibility.strategy, 'additive');
  assert.equal(typeof options.onTransaction, 'function');
});
