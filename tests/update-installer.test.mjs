import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applicationFingerprint,
  assertSafeInstallBoundary,
  backupApplication,
  readApplicationVersion,
  restoreApplication,
} from '../src/core/application-backup.js';
import { checkSchemaCompatibility, inspectProjectDatabase } from '../src/core/update-database.js';
import { UpdateHealthError } from '../src/core/update-health.js';
import {
  UpdateInstallError,
  UpdateInstaller,
  runInstallerProcess,
} from '../src/core/update-installer.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';

const roots = [];

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-install-'));
  roots.push(root);
  return root;
}

function writeApp(installDir, version, marker = version) {
  mkdirSync(path.join(installDir, 'resources', 'app'), { recursive: true });
  writeFileSync(path.join(installDir, 'StartNight.exe'), `exe-${marker}`);
  writeFileSync(
    path.join(installDir, 'resources', 'app', 'package.json'),
    JSON.stringify({ name: 'startnight', version }),
  );
  writeFileSync(path.join(installDir, 'resources', 'app', 'main.js'), `main-${marker}`);
}

function setupApp(version = '0.1.0') {
  const root = tempRoot();
  const installDir = path.join(root, 'StartNight');
  const updaterDir = path.join(root, 'updater');
  const projectRoot = path.join(root, 'project');
  mkdirSync(projectRoot, { recursive: true });
  writeApp(installDir, version);
  const store = createUpdateTransactionStore({
    baseDir: path.join(updaterDir, 'state'),
  });
  return { root, installDir, updaterDir, projectRoot, store };
}

function compatibility(overrides = {}) {
  return {
    minCurrent: 0,
    maxCurrent: 10,
    strategy: 'additive',
    rollbackReadable: true,
    expectedSchemaVersion: 1,
    ...overrides,
  };
}

function orchestratorFor(ctx, overrides = {}) {
  const calls = { install: 0, starts: [], waits: [], stops: 0 };
  let nextPid = 50_000;
  const base = {
    store: ctx.store,
    installDir: ctx.installDir,
    updaterDir: ctx.updaterDir,
    installer: path.join(ctx.root, 'StartNight-0.1.1-setup.exe'),
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    projectRoots: [ctx.projectRoot],
    schemaCompatibility: compatibility(),
    trustedThumbprints: ['ABC'],
    windowsInstall: {
      capture: () => ({
        snapshot: {
          registryKey: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\test',
          capturedAt: new Date(0).toISOString(),
          values: [],
        },
        hash: 'snapshot-hash',
      }),
      verifySignatures: () => [{ status: 'Valid' }],
      verifyAfterUpdate: () => ({
        snapshot: {
          registryKey: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\test',
          values: [
            { name: 'DisplayName', value: 'StartNight 0.1.1' },
            { name: 'DisplayVersion', value: '0.1.1' },
          ],
        },
        signatures: [{ status: 'Valid' }],
      }),
      restore: () => ({ restored: true }),
      verifyAfterRollback: () => ({ snapshot: {}, signatures: [{ status: 'Valid' }] }),
      assertNoUninstallerRunning: () => ({ running: false }),
    },
    policy: {
      installTimeoutMs: 5_000,
      mainExitTimeoutMs: 100,
      health: {
        startupTimeoutMs: 5_000,
        healthSuccesses: 1,
        healthIntervalMs: 1,
        crashWindowMs: 1,
        maxRetries: 0,
      },
    },
    isAlive: () => true,
    wait: async () => {},
    inspectDb: () => ({ valid: true, version: 1, exists: true }),
    runInstaller: async () => {
      calls.install += 1;
      writeApp(ctx.installDir, '0.1.1');
      return { code: 0 };
    },
    startHealth: async (args) => {
      const pid = nextPid;
      nextPid += 1;
      calls.starts.push({ pid, args });
      return {
        pid,
        port: 12345,
        baseUrl: `http://127.0.0.1:${pid}`,
        child: { pid },
      };
    },
    stopHealth: async () => { calls.stops += 1; },
    waitHealth: async ({ expectedVersion }) => {
      calls.waits.push(expectedVersion);
      return { healthy: true, attempts: 1, response: { name: 'StartNight', version: expectedVersion } };
    },
    ...overrides,
  };
  writeFileSync(base.installer, 'fake setup');
  return { installer: new UpdateInstaller(base), calls };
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

test('application backup and restore are content-addressed and never touch project data', () => {
  const ctx = setupApp('0.1.0');
  const transaction = ctx.store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: ctx.installDir,
    installer: path.join(ctx.root, 'setup.exe'),
  });
  mkdirSync(path.join(ctx.projectRoot, '.startnight'), { recursive: true });
  writeFileSync(path.join(ctx.projectRoot, '.startnight', 'startnight.db'), 'user-db');
  const before = applicationFingerprint(ctx.installDir);
  assert.equal(before.version, '0.1.0');

  const backup = backupApplication({
    store: ctx.store,
    transactionId: transaction.id,
    installDir: ctx.installDir,
  });
  assert.ok(backup.manifest.files.some((entry) => entry.path === 'StartNight.exe'));
  assert.ok(!backup.manifest.files.some((entry) => entry.path.includes('.startnight')));
  assert.equal(ctx.store.verifyBackup(transaction.id).valid, true);

  writeApp(ctx.installDir, '0.1.1');
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.1');
  const restored = restoreApplication({
    store: ctx.store,
    transactionId: transaction.id,
    installDir: ctx.installDir,
  });
  assert.equal(restored.restored, true);
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.0');
  assert.equal(applicationFingerprint(ctx.installDir).fingerprint, before.fingerprint);
  assert.equal(
    readFileSync(path.join(ctx.projectRoot, '.startnight', 'startnight.db'), 'utf8'),
    'user-db',
  );
});

test('restore refuses a corrupted backup before moving the current app', () => {
  const ctx = setupApp('0.1.0');
  const transaction = ctx.store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: ctx.installDir,
    installer: path.join(ctx.root, 'setup.exe'),
  });
  backupApplication({
    store: ctx.store,
    transactionId: transaction.id,
    installDir: ctx.installDir,
  });
  writeApp(ctx.installDir, '0.1.1');
  writeFileSync(path.join(transaction._dir, 'backup', 'StartNight.exe'), 'tampered');
  assert.throws(
    () => restoreApplication({ store: ctx.store, transactionId: transaction.id, installDir: ctx.installDir }),
    (error) => error.code === 'BACKUP_FILE_CHANGED',
  );
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.1');
});

test('install boundary rejects updater inside app and project inside app', () => {
  const ctx = setupApp();
  assert.throws(
    () => assertSafeInstallBoundary({
      installDir: ctx.installDir,
      updaterDir: path.join(ctx.installDir, 'updater'),
      projectRoots: [ctx.projectRoot],
    }),
    (error) => error.code === 'UPDATER_INSIDE_INSTALL',
  );
  assert.throws(
    () => assertSafeInstallBoundary({
      installDir: ctx.installDir,
      updaterDir: ctx.updaterDir,
      projectRoots: [path.join(ctx.installDir, 'project')],
    }),
    (error) => error.code === 'PROJECT_INSIDE_INSTALL',
  );
});

test('schema preflight is read-only and classifies reversible vs irreversible updates', () => {
  const ctx = setupApp();
  const missing = inspectProjectDatabase(ctx.projectRoot);
  assert.equal(missing.exists, false);
  assert.equal(missing.valid, true);

  const additive = checkSchemaCompatibility({
    compatibility: compatibility(),
    projectRoots: [ctx.projectRoot],
  });
  assert.equal(additive.rollbackAllowed, true);
  assert.equal(additive.requiresConfirmation, false);

  const breaking = checkSchemaCompatibility({
    compatibility: compatibility({ strategy: 'breaking', rollbackReadable: false }),
    projectRoots: [ctx.projectRoot],
  });
  assert.equal(breaking.rollbackAllowed, false);
  assert.equal(breaking.requiresConfirmation, true);

  assert.throws(
    () => checkSchemaCompatibility({ compatibility: null, projectRoots: [ctx.projectRoot] }),
    (error) => error.code === 'SCHEMA_COMPATIBILITY_REQUIRED',
  );
});

test('successful update backs up, installs, health-checks, commits and keeps backup', async () => {
  const ctx = setupApp('0.1.0');
  const { installer, calls } = orchestratorFor(ctx);
  const result = await installer.run();

  assert.equal(result.committed, true);
  assert.equal(result.phase, 'COMMITTED');
  assert.equal(calls.install, 1);
  assert.equal(calls.waits[0], '0.1.1');
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.1');
  assert.equal(ctx.store.verifyBackup(result.transactionId).valid, true);
  assert.equal(existsSync(ctx.store.lockFile), false);

  const journal = ctx.store.read(result.transactionId);
  assert.equal(journal.phase, 'COMMITTED');
  assert.ok(journal.schemaAfter.length === 1);
  assert.equal(journal.policy.rollbackPolicy, 'app-rollback');
});

test('installer failure restores the old app and verifies it before claiming rollback', async () => {
  const ctx = setupApp('0.1.0');
  const { installer, calls } = orchestratorFor(ctx, {
    runInstaller: async () => {
      calls.install += 1;
      writeApp(ctx.installDir, '0.1.1-partial');
      throw new UpdateInstallError('INSTALLER_FAILED', '安装器退出码 1');
    },
    waitHealth: async ({ expectedVersion }) => {
      calls.waits.push(expectedVersion);
      return { healthy: true, attempts: 1, response: { version: expectedVersion } };
    },
  });
  const result = await installer.run();

  assert.equal(result.rolledBack, true);
  assert.equal(result.committed, false);
  assert.equal(result.phase, 'ROLLBACK_VERIFIED');
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.0');
  assert.deepEqual(calls.waits, ['0.1.0']);
  const journal = ctx.store.read(result.transactionId);
  assert.equal(journal.error.code, 'INSTALLER_FAILED');
  assert.equal(journal.health.rollbackHealthy, true);
});

test('new-version health failure rolls back; old-version failure becomes RECOVERY_REQUIRED', async () => {
  const ctx = setupApp('0.1.0');
  const { installer, calls } = orchestratorFor(ctx, {
    waitHealth: async ({ expectedVersion }) => {
      calls.waits.push(expectedVersion);
      if (expectedVersion === '0.1.1') {
        throw new UpdateHealthError('HEALTH_TIMEOUT', 'API 健康检查超时');
      }
      throw new UpdateHealthError('APP_EXITED', '旧版本也无法启动');
    },
  });
  const result = await installer.run();

  assert.equal(result.recoveryRequired, true);
  assert.equal(result.rolledBack, false);
  assert.equal(result.phase, 'RECOVERY_REQUIRED');
  assert.deepEqual(calls.waits, ['0.1.1', '0.1.0']);
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.0');
  assert.equal(ctx.store.verifyBackup(result.transactionId).valid, true);
  assert.equal(ctx.store.read(result.transactionId).error.code, 'ROLLBACK_HEALTH_FAILED');
});

test('corrupt backup during rollback becomes RECOVERY_REQUIRED, never a fake success', async () => {
  const ctx = setupApp('0.1.0');
  const { installer } = orchestratorFor(ctx, {
    waitHealth: async ({ expectedVersion }) => {
      if (expectedVersion === '0.1.1') {
        const [transactionId] = readdirSync(path.join(ctx.store.baseDir, 'transactions'));
        const journal = ctx.store.read(transactionId);
        writeFileSync(path.join(journal._dir, 'backup', 'StartNight.exe'), 'tampered');
        throw new UpdateHealthError('HEALTH_TIMEOUT', '健康检查超时');
      }
      return { healthy: true, attempts: 1, response: { version: expectedVersion } };
    },
  });
  const result = await installer.run();

  assert.equal(result.recoveryRequired, true);
  assert.equal(result.rolledBack, false);
  assert.equal(result.phase, 'RECOVERY_REQUIRED');
  assert.equal(ctx.store.read(result.transactionId).error.code, 'BACKUP_INVALID');
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.1');
});

test('irreversible schema policy requires explicit confirmation and never auto-rolls back', async () => {
  const ctx = setupApp('0.1.0');
  const { installer, calls } = orchestratorFor(ctx, {
    schemaCompatibility: compatibility({ strategy: 'breaking', rollbackReadable: false }),
    waitHealth: async () => {
      throw new UpdateHealthError('HEALTH_TIMEOUT', '健康检查超时');
    },
  });
  const refused = await installer.run();
  assert.equal(refused.phase, 'FAILED');
  assert.equal(refused.error.code, 'IRREVERSIBLE_CONFIRMATION_REQUIRED');
  assert.equal(calls.install, 0);
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.0');

  const ctx2 = setupApp('0.1.0');
  const second = orchestratorFor(ctx2, {
    schemaCompatibility: compatibility({ strategy: 'breaking', rollbackReadable: false }),
    waitHealth: async () => {
      throw new UpdateHealthError('HEALTH_TIMEOUT', '健康检查超时');
    },
  });
  const result = await second.installer.run({ allowIrreversible: true });
  assert.equal(result.recoveryRequired, true);
  assert.equal(result.rolledBack, false);
  assert.equal(readApplicationVersion(ctx2.installDir), '0.1.1');
});

test('main app that does not exit blocks installation before any app replacement', async () => {
  const ctx = setupApp('0.1.0');
  const { installer, calls } = orchestratorFor(ctx, {
    mainPid: 1234,
    isAlive: () => true,
    policy: {
      mainExitTimeoutMs: 1,
      health: { maxRetries: 0 },
    },
  });
  await assert.rejects(
    () => installer.run(),
    (error) => error.code === 'MAIN_STILL_RUNNING',
  );
  assert.equal(calls.install, 0);
  assert.equal(readApplicationVersion(ctx.installDir), '0.1.0');
  assert.equal(existsSync(path.join(ctx.store.baseDir, 'transactions')), false);
});

test('health retry starts the new version again and commits after the retry succeeds', async () => {
  const ctx = setupApp('0.1.0');
  let healthCalls = 0;
  const { installer, calls } = orchestratorFor(ctx, {
    policy: {
      health: {
        startupTimeoutMs: 5_000,
        healthSuccesses: 1,
        healthIntervalMs: 1,
        crashWindowMs: 1,
        maxRetries: 1,
      },
    },
    waitHealth: async ({ expectedVersion }) => {
      healthCalls += 1;
      if (healthCalls === 1) {
        throw new UpdateHealthError('HEALTH_TIMEOUT', 'first attempt failed');
      }
      return { healthy: true, attempts: 1, response: { version: expectedVersion } };
    },
  });
  const result = await installer.run();
  assert.equal(result.committed, true);
  assert.equal(healthCalls, 2);
  assert.equal(calls.starts.length, 2);
  assert.equal(calls.stops, 2);
});

test('restart after a crash in INSTALLING resumes from the installed version instead of reinstalling', async () => {
  const ctx = setupApp('0.1.0');
  const installerPath = path.join(ctx.root, 'StartNight-0.1.1-setup.exe');
  writeFileSync(installerPath, 'fake setup');
  const transaction = ctx.store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: ctx.installDir,
    installer: installerPath,
    oldFingerprint: applicationFingerprint(ctx.installDir).fingerprint,
  });
  ctx.store.transition(transaction.id, 'BACKUP_PENDING');
  backupApplication({
    store: ctx.store,
    transactionId: transaction.id,
    installDir: ctx.installDir,
  });
  ctx.store.transition(transaction.id, 'BACKUP_VERIFIED');
  ctx.store.transition(transaction.id, 'INSTALLING');
  writeApp(ctx.installDir, '0.1.1');
  // Simulate the previous updater having died: stale locks are reclaimable.
  ctx.store.releaseTransaction(transaction.id);

  let installedAgain = 0;
  const calls = { waits: [] };
  const { installer } = orchestratorFor(ctx, {
    runInstaller: async () => {
      installedAgain += 1;
      return { code: 0 };
    },
    waitHealth: async ({ expectedVersion }) => {
      calls.waits.push(expectedVersion);
      return { healthy: true, attempts: 1, response: { version: expectedVersion } };
    },
  });
  const result = await installer.run({ transactionId: transaction.id });
  assert.equal(result.committed, true);
  assert.equal(result.phase, 'COMMITTED');
  assert.equal(installedAgain, 0);
  assert.deepEqual(calls.waits, ['0.1.1']);
});

test('installer process runner distinguishes success, nonzero exit and timeout', async () => {
  const dir = tempRoot();
  const installer = path.join(dir, 'setup.exe');
  writeFileSync(installer, 'fake');
  const logFile = path.join(dir, 'install.log');

  const ok = await runInstallerProcess({
    installer,
    installDir: path.join(dir, 'app'),
    logFile,
    spawnImpl: () => {
      const child = new EventEmitter();
      child.pid = 1;
      child.kill = () => {};
      setTimeout(() => child.emit('exit', 0, null), 0);
      return child;
    },
  });
  assert.equal(ok.code, 0);

  await assert.rejects(
    () => runInstallerProcess({
      installer,
      installDir: path.join(dir, 'app'),
      logFile,
      spawnImpl: () => {
        const child = new EventEmitter();
        child.pid = 2;
        child.kill = () => {};
        setTimeout(() => child.emit('exit', 1, null), 0);
        return child;
      },
    }),
    (error) => error.code === 'INSTALLER_FAILED',
  );
});
