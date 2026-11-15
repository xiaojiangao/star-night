import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

export const DEFAULT_HEALTH_CHECK_POLICY = Object.freeze({
  startupTimeoutMs: 30_000,
  healthSuccesses: 3,
  healthIntervalMs: 1_000,
  crashWindowMs: 15_000,
  maxRetries: 2,
});

export const UPDATE_PHASES = Object.freeze([
  'RECEIVED',
  'BACKUP_PENDING',
  'BACKUP_VERIFIED',
  'INSTALLING',
  'STARTING_NEW',
  'HEALTH_CHECK',
  'COMMITTED',
  'ROLLING_BACK',
  'RESTORING_APP',
  'STARTING_OLD',
  'ROLLBACK_VERIFIED',
  'RECOVERY_REQUIRED',
  'FAILED',
]);

const TRANSITIONS = new Map([
  ['RECEIVED', new Set(['BACKUP_PENDING', 'FAILED'])],
  ['BACKUP_PENDING', new Set(['BACKUP_VERIFIED', 'FAILED'])],
  ['BACKUP_VERIFIED', new Set(['INSTALLING', 'FAILED'])],
  ['INSTALLING', new Set(['STARTING_NEW', 'ROLLING_BACK', 'FAILED'])],
  ['STARTING_NEW', new Set(['HEALTH_CHECK', 'ROLLING_BACK', 'FAILED'])],
  ['HEALTH_CHECK', new Set(['COMMITTED', 'ROLLING_BACK', 'FAILED'])],
  ['ROLLING_BACK', new Set(['RESTORING_APP', 'RECOVERY_REQUIRED', 'FAILED'])],
  ['RESTORING_APP', new Set(['STARTING_OLD', 'RECOVERY_REQUIRED', 'FAILED'])],
  ['STARTING_OLD', new Set(['ROLLBACK_VERIFIED', 'RECOVERY_REQUIRED', 'FAILED'])],
  ['COMMITTED', new Set()],
  ['ROLLBACK_VERIFIED', new Set()],
  ['RECOVERY_REQUIRED', new Set()],
  ['FAILED', new Set()],
]);

export class UpdateTransactionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateTransactionError';
    this.code = code;
  }
}

function fsyncDir(dir) {
  let fd;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    // Directory fsync is not supported on every Windows/Node combination.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function renameWithRetry(source, target) {
  let lastError = null;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  throw lastError;
}

function atomicWriteText(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  const fd = openSync(temp, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameWithRetry(temp, file);
  fsyncDir(path.dirname(file));
}

function atomicWriteJson(file, value) {
  atomicWriteText(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function hashFileSync(file) {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes;
    while ((bytes = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

function safeRelative(value) {
  const normalized = String(value ?? '').replace(/\\/g, '/');
  const relative = path.posix.normalize(normalized);
  if (
    !relative
    || relative.startsWith('..')
    || path.posix.isAbsolute(relative)
    || /^[a-zA-Z]:/.test(relative)
    || relative === '.'
  ) {
    throw new UpdateTransactionError('PATH_ESCAPE', `备份路径越界：${value}`);
  }
  return relative;
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readLock(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

class FileLock {
  constructor(file, { now, staleLockMs }) {
    this.file = file;
    this.now = now;
    this.staleLockMs = staleLockMs;
  }

  isStale(lock) {
    return !lock
      || !processAlive(lock.pid)
      || this.now() - Number(lock.at || 0) > this.staleLockMs;
  }

  acquire(owner) {
    mkdirSync(path.dirname(this.file), { recursive: true });
    if (existsSync(this.file)) {
      if (!this.isStale(readLock(this.file))) {
        throw new UpdateTransactionError('LOCKED', `锁已被占用：${this.file}`);
      }
      rmSync(this.file, { force: true });
    }
    let fd;
    try {
      fd = openSync(this.file, 'wx', 0o600);
    } catch {
      throw new UpdateTransactionError('LOCKED', `无法获取锁：${this.file}`);
    }
    try {
      writeSync(fd, `${JSON.stringify({ owner, pid: process.pid, at: this.now() })}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDir(path.dirname(this.file));
  }

  release(owner) {
    if (!existsSync(this.file)) return;
    const lock = readLock(this.file);
    if (lock?.owner === owner) rmSync(this.file, { force: true });
  }
}

function transactionDir(baseDir, id) {
  return path.join(baseDir, 'transactions', id);
}

function journalFile(baseDir, id) {
  return path.join(transactionDir(baseDir, id), 'transaction.json');
}

export class UpdateTransactionStore {
  constructor({ baseDir, now = () => Date.now(), staleLockMs = 15 * 60 * 1000 } = {}) {
    if (!baseDir) throw new UpdateTransactionError('BASE_REQUIRED', 'Updater 需要状态目录。');
    this.baseDir = path.resolve(baseDir);
    this.now = now;
    this.staleLockMs = staleLockMs;
    this.lockFile = path.join(this.baseDir, 'updater.lock');
    this.updaterLock = new FileLock(this.lockFile, { now: this.now, staleLockMs });
    this.migrationLock = new FileLock(
      path.join(this.baseDir, 'locks', 'database-migration.lock'),
      { now: this.now, staleLockMs },
    );
  }

  installLockFile(installDir) {
    const key = createHash('sha256')
      .update(path.resolve(installDir).toLowerCase())
      .digest('hex')
      .slice(0, 24);
    return path.join(this.baseDir, 'locks', `install-${key}.lock`);
  }

  acquireLock(transactionId) {
    try {
      this.updaterLock.acquire(transactionId);
    } catch (error) {
      throw new UpdateTransactionError('UPDATER_LOCKED', `已有 Updater 事务正在执行：${error.message}`);
    }
    return { transactionId, lockFile: this.lockFile };
  }

  releaseLock(transactionId) {
    this.updaterLock.release(transactionId);
  }

  acquireInstallLock(installDir, transactionId) {
    const lock = new FileLock(this.installLockFile(installDir), {
      now: this.now,
      staleLockMs: this.staleLockMs,
    });
    try {
      lock.acquire(transactionId);
    } catch (error) {
      throw new UpdateTransactionError('INSTALL_DIR_LOCKED', `安装目录被占用：${error.message}`);
    }
  }

  releaseInstallLock(installDir, transactionId) {
    const lock = new FileLock(this.installLockFile(installDir), {
      now: this.now,
      staleLockMs: this.staleLockMs,
    });
    lock.release(transactionId);
  }

  acquireDatabaseMigrationLock(owner) {
    try {
      this.migrationLock.acquire(owner);
    } catch (error) {
      throw new UpdateTransactionError('DB_MIGRATION_LOCKED', `数据库迁移锁被占用：${error.message}`);
    }
  }

  releaseDatabaseMigrationLock(owner) {
    this.migrationLock.release(owner);
  }

  begin({
    fromVersion,
    toVersion,
    installDir,
    installer,
    oldFingerprint = null,
    newFingerprint = null,
  } = {}) {
    if (!fromVersion || !toVersion || !installDir || !installer) {
      throw new UpdateTransactionError('TRANSACTION_ARGS', '更新事务参数不完整。');
    }
    const id = randomUUID();
    this.acquireLock(id);
    try {
      this.acquireInstallLock(installDir, id);
    } catch (error) {
      this.releaseLock(id);
      throw error;
    }
    const dir = transactionDir(this.baseDir, id);
    try {
      mkdirSync(path.join(dir, 'backup'), { recursive: true });
      const now = this.now();
      const journal = {
        schemaVersion: 1,
        id,
        phase: 'RECEIVED',
        fromVersion,
        toVersion,
        installDir: path.resolve(installDir),
        installer: path.resolve(installer),
        oldFingerprint,
        newFingerprint,
        createdAt: now,
        updatedAt: now,
        attempts: 1,
        backup: null,
        health: null,
        error: null,
      };
      atomicWriteJson(journalFile(this.baseDir, id), journal);
      journal._dir = dir;
      return journal;
    } catch (error) {
      this.releaseInstallLock(installDir, id);
      this.releaseLock(id);
      throw error;
    }
  }

  releaseTransaction(id) {
    const journal = this.read(id);
    this.releaseInstallLock(journal.installDir, id);
    this.releaseLock(id);
  }

  read(id) {
    const file = journalFile(this.baseDir, id);
    if (!existsSync(file)) throw new UpdateTransactionError('TRANSACTION_NOT_FOUND', '找不到更新事务。');
    let journal;
    try {
      journal = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new UpdateTransactionError('JOURNAL_INVALID', 'transaction.json 不可读。');
    }
    if (!journal || journal.id !== id || !UPDATE_PHASES.includes(journal.phase)) {
      throw new UpdateTransactionError('JOURNAL_INVALID', 'transaction.json 字段无效。');
    }
    return { ...journal, _dir: transactionDir(this.baseDir, id) };
  }

  patch(id, patch = {}, { allowPhase = false } = {}) {
    const current = this.read(id);
    const reserved = ['id', 'schemaVersion', 'createdAt'];
    if (!allowPhase) reserved.push('phase');
    for (const key of reserved) {
      if (key in patch) throw new UpdateTransactionError('JOURNAL_RESERVED', `不能通过 patch 修改 ${key}。`);
    }
    const next = { ...current, ...patch, updatedAt: this.now() };
    delete next._dir;
    atomicWriteJson(journalFile(this.baseDir, id), next);
    return { ...next, _dir: current._dir };
  }

  transition(id, to, patch = {}) {
    if (!UPDATE_PHASES.includes(to)) {
      throw new UpdateTransactionError('PHASE_UNKNOWN', `未知阶段：${to}`);
    }
    const current = this.read(id);
    const allowed = TRANSITIONS.get(current.phase);
    if (current.phase !== to && !allowed?.has(to)) {
      throw new UpdateTransactionError('PHASE_TRANSITION', `不允许从 ${current.phase} 进入 ${to}。`);
    }
    return this.patch(id, { ...patch, phase: to }, { allowPhase: true });
  }

  writeBackupManifest(id, { files = [], allowOverwrite = false } = {}) {
    const dir = transactionDir(this.baseDir, id);
    const backupDir = path.join(dir, 'backup');
    const seen = new Set();
    const relativePaths = files.map((file) => {
      const relative = safeRelative(file.path);
      if (seen.has(relative)) {
        throw new UpdateTransactionError('BACKUP_DUPLICATE', `备份清单重复：${relative}`);
      }
      seen.add(relative);
      return relative;
    });
    if (existsSync(path.join(dir, 'manifest.json'))) {
      let valid = false;
      try {
        this.verifyBackup(id);
        valid = true;
      } catch {
        valid = false;
      }
      if (valid && !allowOverwrite) {
        throw new UpdateTransactionError('BACKUP_EXISTS', '已有有效备份，拒绝覆盖。');
      }
    }
    const entries = files.map((file, index) => {
      const relative = relativePaths[index];
      const absolute = path.join(backupDir, relative);
      if (!existsSync(absolute)) {
        throw new UpdateTransactionError('BACKUP_FILE_MISSING', `备份文件缺失：${relative}`);
      }
      const actualSize = statSync(absolute).size;
      const hash = hashFileSync(absolute);
      if (actualSize !== file.bytes || hash !== file.sha256) {
        throw new UpdateTransactionError('BACKUP_FILE_CHANGED', `备份文件与记录不一致：${relative}`);
      }
      return { path: relative, bytes: actualSize, sha256: hash };
    });
    const journal = this.read(id);
    const manifest = {
      transactionId: id,
      fromVersion: journal.fromVersion,
      toVersion: journal.toVersion,
      createdAt: this.now(),
      files: entries,
    };
    const manifestFile = path.join(dir, 'manifest.json');
    atomicWriteJson(manifestFile, manifest);
    const manifestHash = hashFileSync(manifestFile);
    atomicWriteText(path.join(dir, 'backup.sha256'), `${manifestHash}\n`);
    this.patch(id, {
      backup: {
        manifestHash,
        fileCount: entries.length,
        totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
      },
    });
    return { manifest, manifestHash };
  }

  verifyBackup(id) {
    const dir = transactionDir(this.baseDir, id);
    const manifestFile = path.join(dir, 'manifest.json');
    const manifestHashFile = path.join(dir, 'backup.sha256');
    if (!existsSync(manifestFile) || !existsSync(manifestHashFile)) {
      throw new UpdateTransactionError('BACKUP_INCOMPLETE', '缺少备份 manifest 或 backup.sha256。');
    }
    const expected = readFileSync(manifestHashFile, 'utf8').trim();
    const actual = hashFileSync(manifestFile);
    if (expected !== actual) {
      throw new UpdateTransactionError('BACKUP_MANIFEST_CHANGED', '备份 manifest hash 不一致。');
    }
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch {
      throw new UpdateTransactionError('BACKUP_MANIFEST_INVALID', '备份 manifest 不可读。');
    }
    if (manifest.transactionId !== id || !Array.isArray(manifest.files)) {
      throw new UpdateTransactionError('BACKUP_MANIFEST_INVALID', '备份 manifest 与事务不匹配。');
    }
    const seen = new Set();
    for (const entry of manifest.files) {
      const relative = safeRelative(entry.path);
      if (seen.has(relative)) {
        throw new UpdateTransactionError('BACKUP_MANIFEST_INVALID', `备份清单重复：${relative}`);
      }
      seen.add(relative);
      const absolute = path.join(dir, 'backup', relative);
      if (!existsSync(absolute)) {
        throw new UpdateTransactionError('BACKUP_FILE_MISSING', `备份文件缺失：${relative}`);
      }
      const stat = statSync(absolute);
      const hash = hashFileSync(absolute);
      if (stat.size !== entry.bytes || hash !== entry.sha256) {
        throw new UpdateTransactionError('BACKUP_FILE_CHANGED', `备份文件已变化：${relative}`);
      }
    }
    const journal = this.read(id);
    if (journal.backup?.manifestHash && journal.backup.manifestHash !== actual) {
      throw new UpdateTransactionError('BACKUP_MANIFEST_CHANGED', '备份 manifest 与事务日志不一致。');
    }
    return { valid: true, manifest };
  }

  /**
   * Read the journal and the observed application fingerprint together. The
   * journal alone is never trusted across a crash window.
   */
  recover(id, { inspectApp } = {}) {
    const journal = this.read(id);
    if (journal.phase === 'COMMITTED' || journal.phase === 'ROLLBACK_VERIFIED') {
      return { action: 'none', journal };
    }
    if (journal.phase === 'RECOVERY_REQUIRED' || journal.phase === 'FAILED') {
      return { action: 'manual', journal };
    }
    if (journal.phase === 'ROLLING_BACK') {
      return { action: 'restore', journal };
    }
    if (journal.phase === 'RESTORING_APP') {
      return { action: 'restore', journal };
    }
    if (journal.phase === 'STARTING_OLD') {
      return { action: 'start-old', journal };
    }
    if (journal.phase === 'STARTING_NEW' || journal.phase === 'HEALTH_CHECK') {
      return { action: 'health-check', journal };
    }
    if (journal.phase === 'RECEIVED') {
      return { action: 'backup', journal, nextPhase: 'BACKUP_PENDING' };
    }

    const observed = typeof inspectApp === 'function' ? inspectApp(journal) : null;
    const fingerprint = observed?.fingerprint
      ?? (typeof observed === 'string' ? observed : null);
    if (journal.phase === 'BACKUP_VERIFIED') {
      return { action: 'install', journal, observed, nextPhase: 'INSTALLING' };
    }
    if (journal.phase === 'INSTALLING') {
      if (fingerprint && journal.newFingerprint && fingerprint === journal.newFingerprint) {
        return { action: 'health-check', journal, observed, nextPhase: 'STARTING_NEW' };
      }
      if (fingerprint && journal.oldFingerprint && fingerprint === journal.oldFingerprint) {
        return { action: 'install', journal, observed, nextPhase: 'INSTALLING' };
      }
      return {
        action: fingerprint ? 'recovery-required' : 'manual',
        journal,
        observed,
        reason: fingerprint
          ? '应用指纹与事务记录不一致。'
          : '无法确认安装目录的实际状态。',
      };
    }
    if (journal.phase === 'BACKUP_PENDING') {
      try {
        this.verifyBackup(id);
        return { action: 'install', journal, observed, nextPhase: 'INSTALLING' };
      } catch {
        return { action: 'backup', journal, observed, nextPhase: 'BACKUP_PENDING' };
      }
    }
    return { action: 'manual', journal, observed };
  }
}

export function createUpdateTransactionStore(options) {
  return new UpdateTransactionStore(options);
}
