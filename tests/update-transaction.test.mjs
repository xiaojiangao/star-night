import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  createUpdateTransactionStore,
  DEFAULT_HEALTH_CHECK_POLICY,
  UPDATE_PHASES,
} from '../src/core/update-transaction.js';

const roots = [];

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-tx-'));
  roots.push(root);
  return root;
}

function setup(overrides = {}) {
  const baseDir = path.join(tempRoot(), 'updater');
  const installDir = path.join(tempRoot(), 'install');
  mkdirSync(installDir, { recursive: true });
  const store = createUpdateTransactionStore({ baseDir, ...overrides });
  const journal = store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir,
    installer: path.join(baseDir, 'StartNight-0.1.1-setup.exe'),
    oldFingerprint: 'old-app-fingerprint',
    newFingerprint: 'new-app-fingerprint',
  });
  return { baseDir, installDir, store, journal };
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function writeBackupFile(journal, relative, value) {
  const file = path.join(journal._dir, 'backup', relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value);
  return { path: relative, bytes: Buffer.byteLength(value), sha256: sha256(value) };
}

function errorCode(fn, code) {
  assert.throws(fn, (error) => error?.code === code);
}

test.after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Windows may still hold a handle briefly; temp cleanup is best effort.
    }
  }
});

test('journal is persisted atomically and invalid transitions are rejected', () => {
  const { store, journal } = setup();
  assert.equal(journal.phase, 'RECEIVED');
  assert.ok(existsSync(path.join(journal._dir, 'transaction.json')));
  assert.equal(existsSync(path.join(journal._dir, `transaction.json.${process.pid}.tmp`)), false);

  const next = store.transition(journal.id, 'BACKUP_PENDING', { attempts: 2 });
  assert.equal(next.phase, 'BACKUP_PENDING');
  assert.equal(next.attempts, 2);
  assert.equal(store.read(journal.id).phase, 'BACKUP_PENDING');

  errorCode(() => store.transition(journal.id, 'COMMITTED'), 'PHASE_TRANSITION');
  assert.equal(store.read(journal.id).phase, 'BACKUP_PENDING');

  const idempotent = store.transition(journal.id, 'BACKUP_PENDING', { attempts: 3 });
  assert.equal(idempotent.attempts, 3);
  errorCode(
    () => store.patch(journal.id, { phase: 'COMMITTED' }),
    'JOURNAL_RESERVED',
  );
});

test('corrupt or identity-mismatched journal is not trusted', () => {
  const { store, journal } = setup();
  writeFileSync(path.join(journal._dir, 'transaction.json'), '{"id":"other","phase":"COMMITTED"}');
  errorCode(() => store.read(journal.id), 'JOURNAL_INVALID');
});

test('updater and install locks are exclusive and separate from the DB migration lock', () => {
  const { store, journal, baseDir, installDir } = setup();
  errorCode(() => store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.2',
    installDir,
    installer: path.join(baseDir, 'other-setup.exe'),
  }), 'UPDATER_LOCKED');

  errorCode(() => store.acquireInstallLock(installDir, 'another-owner'), 'INSTALL_DIR_LOCKED');

  store.acquireDatabaseMigrationLock(journal.id);
  errorCode(() => store.acquireDatabaseMigrationLock('other-owner'), 'DB_MIGRATION_LOCKED');
  store.releaseDatabaseMigrationLock(journal.id);

  store.releaseTransaction(journal.id);
  assert.equal(existsSync(store.lockFile), false);
  assert.equal(existsSync(store.installLockFile(installDir)), false);
  assert.ok(existsSync(path.join(baseDir, 'locks', 'database-migration.lock')) === false);
});

test('stale locks left by a dead process are reclaimed', () => {
  const { store, journal, installDir, baseDir } = setup();
  store.releaseTransaction(journal.id);

  const installLock = store.installLockFile(installDir);
  writeFileSync(installLock, JSON.stringify({ owner: 'dead', pid: 999_999, at: Date.now() }));
  writeFileSync(store.lockFile, JSON.stringify({ owner: 'dead', pid: 999_999, at: Date.now() }));

  const next = store.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.2',
    installDir,
    installer: path.join(baseDir, 'other-setup.exe'),
  });
  assert.equal(next.phase, 'RECEIVED');
  store.releaseTransaction(next.id);
});

test('backup manifest proves file contents and is never silently overwritten', () => {
  const { store, journal } = setup();
  const a = writeBackupFile(journal, 'StartNight.exe', 'binary-a');
  const b = writeBackupFile(journal, 'resources/app.asar', 'binary-b');

  const { manifest, manifestHash } = store.writeBackupManifest(journal.id, { files: [a, b] });
  assert.equal(manifest.files.length, 2);
  assert.match(manifestHash, /^[0-9a-f]{64}$/);
  assert.equal(store.verifyBackup(journal.id).valid, true);
  assert.equal(store.read(journal.id).backup.manifestHash, manifestHash);

  errorCode(
    () => store.writeBackupManifest(journal.id, { files: [a] }),
    'BACKUP_EXISTS',
  );

  const pathTraversal = { path: '../outside.exe', bytes: 1, sha256: sha256('x') };
  errorCode(
    () => store.writeBackupManifest(journal.id, { files: [pathTraversal] }),
    'PATH_ESCAPE',
  );

  writeFileSync(path.join(journal._dir, 'backup', 'StartNight.exe'), 'tampered');
  errorCode(() => store.verifyBackup(journal.id), 'BACKUP_FILE_CHANGED');
});

test('missing, duplicate, or manifest-mismatched backup files fail verification', () => {
  const { store, journal } = setup();
  const a = writeBackupFile(journal, 'StartNight.exe', 'binary-a');
  const b = writeBackupFile(journal, 'resources/app.asar', 'binary-b');
  store.writeBackupManifest(journal.id, { files: [a, b] });

  errorCode(
    () => store.writeBackupManifest(journal.id, { files: [a, a], allowOverwrite: true }),
    'BACKUP_DUPLICATE',
  );

  const manifestFile = path.join(journal._dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  manifest.files[1].sha256 = sha256('different');
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  errorCode(() => store.verifyBackup(journal.id), 'BACKUP_MANIFEST_CHANGED');

  const backupFile = path.join(journal._dir, 'backup', 'resources', 'app.asar');
  rmSync(backupFile);
  writeFileSync(manifestFile, `${JSON.stringify({
    ...manifest,
    files: [manifest.files[0], b],
  }, null, 2)}\n`);
  writeFileSync(
    path.join(journal._dir, 'backup.sha256'),
    `${sha256(readFileSync(manifestFile))}\n`,
  );
  errorCode(() => store.verifyBackup(journal.id), 'BACKUP_FILE_MISSING');
});

test('recovery reconciles phase with observed application fingerprint and backup proof', () => {
  const { store, journal } = setup();
  assert.equal(store.recover(journal.id).action, 'backup');

  store.transition(journal.id, 'BACKUP_PENDING');
  assert.equal(store.recover(journal.id).action, 'backup');

  const a = writeBackupFile(journal, 'StartNight.exe', 'binary-a');
  store.writeBackupManifest(journal.id, { files: [a] });
  const installable = store.recover(journal.id);
  assert.equal(installable.action, 'install');
  assert.equal(installable.nextPhase, 'INSTALLING');

  store.transition(journal.id, 'BACKUP_VERIFIED');
  assert.equal(store.recover(journal.id).action, 'install');

  store.transition(journal.id, 'INSTALLING');
  assert.equal(
    store.recover(journal.id, { inspectApp: () => ({ fingerprint: 'old-app-fingerprint' }) }).action,
    'install',
  );
  assert.equal(
    store.recover(journal.id, { inspectApp: () => ({ fingerprint: 'new-app-fingerprint' }) }).action,
    'health-check',
  );
  assert.equal(
    store.recover(journal.id, { inspectApp: () => ({ fingerprint: 'unexpected' }) }).action,
    'recovery-required',
  );
  assert.equal(
    store.recover(journal.id, { inspectApp: () => null }).action,
    'manual',
  );

  store.transition(journal.id, 'STARTING_NEW');
  assert.equal(store.recover(journal.id).action, 'health-check');
  store.transition(journal.id, 'HEALTH_CHECK');
  assert.equal(store.recover(journal.id).action, 'health-check');
  store.transition(journal.id, 'COMMITTED');
  assert.equal(store.recover(journal.id).action, 'none');
});

test('rollback recovery is idempotent and never reports verified without an old-app check', () => {
  const { store, journal } = setup();
  store.transition(journal.id, 'BACKUP_PENDING');
  store.transition(journal.id, 'BACKUP_VERIFIED');
  store.transition(journal.id, 'INSTALLING');
  store.transition(journal.id, 'STARTING_NEW');
  store.transition(journal.id, 'HEALTH_CHECK');
  store.transition(journal.id, 'ROLLING_BACK');
  assert.equal(store.recover(journal.id).action, 'restore');
  store.transition(journal.id, 'RESTORING_APP');
  assert.equal(store.recover(journal.id).action, 'restore');
  store.transition(journal.id, 'STARTING_OLD');
  assert.equal(store.recover(journal.id).action, 'start-old');
  store.transition(journal.id, 'ROLLBACK_VERIFIED');
  assert.equal(store.recover(journal.id).action, 'none');

  const failedBase = path.join(tempRoot(), 'failed');
  const failed = createUpdateTransactionStore({ baseDir: failedBase });
  const failedJournal = failed.begin({
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installDir: path.join(tempRoot(), 'install-failed'),
    installer: path.join(failedBase, 'setup.exe'),
  });
  failed.transition(failedJournal.id, 'FAILED');
  assert.equal(failed.recover(failedJournal.id).action, 'manual');
});

test('phase set and health-check policy are explicit', () => {
  assert.ok(UPDATE_PHASES.includes('RECOVERY_REQUIRED'));
  assert.equal(DEFAULT_HEALTH_CHECK_POLICY.startupTimeoutMs, 30_000);
  assert.equal(DEFAULT_HEALTH_CHECK_POLICY.healthSuccesses, 3);
  assert.equal(DEFAULT_HEALTH_CHECK_POLICY.crashWindowMs, 15_000);
  assert.equal(DEFAULT_HEALTH_CHECK_POLICY.maxRetries, 2);
});
