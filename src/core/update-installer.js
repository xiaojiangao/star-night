import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import {
  applicationFingerprint,
  assertSafeInstallBoundary,
  backupApplication,
  inspectApplication,
  readApplicationVersion,
  restoreApplication,
} from './application-backup.js';
import { checkSchemaCompatibility, inspectProjectDatabase } from './update-database.js';
import {
  healthPolicy,
  startHealthApplication,
  stopHealthApplication,
  waitForApplicationHealth,
} from './update-health.js';
import {
  DEFAULT_HEALTH_CHECK_POLICY,
  UpdateTransactionError,
  createUpdateTransactionStore,
  hashFileSync,
} from './update-transaction.js';
import { windowsInstall as defaultWindowsInstall } from './windows-install.js';

export const DEFAULT_UPDATE_POLICY = Object.freeze({
  installTimeoutMs: 10 * 60 * 1000,
  mainExitTimeoutMs: 5 * 60 * 1000,
  health: DEFAULT_HEALTH_CHECK_POLICY,
});

export class UpdateInstallError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'UpdateInstallError';
    this.code = code;
    this.details = details;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

export async function waitForProcessExit(pid, {
  timeoutMs = 60_000,
  isAlive = processAlive,
  wait = sleep,
} = {}) {
  if (!pid || !isAlive(pid)) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await wait(250);
    if (!isAlive(pid)) return true;
  }
  return !isAlive(pid);
}

async function stopPid(pid, { isAlive = processAlive, wait = sleep } = {}) {
  if (!pid || !isAlive(pid)) return;
  try { process.kill(pid); } catch { /* ignore */ }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && isAlive(pid)) await wait(50);
  if (isAlive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }
}

export function runInstallerProcess({
  installer,
  installDir,
  timeoutMs = DEFAULT_UPDATE_POLICY.installTimeoutMs,
  logFile,
  spawnImpl = spawn,
} = {}) {
  const file = path.resolve(installer);
  if (!existsSync(file)) {
    return Promise.reject(new UpdateInstallError('INSTALLER_MISSING', '更新安装包不存在。'));
  }
  if (/["\r\n]/.test(installDir)) {
    return Promise.reject(new UpdateInstallError('INSTALL_PATH_INVALID', '安装目录包含非法字符。'));
  }
  mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'a');
  return new Promise((resolve, reject) => {
    let child;
    try {
      // electron-builder NSIS: /S silent, /D=<dir> must be the final argument.
      child = spawnImpl(file, ['/S', `/D=${path.resolve(installDir)}`], {
        windowsHide: true,
        detached: false,
        stdio: ['ignore', fd, fd],
      });
    } catch (error) {
      closeSync(fd);
      reject(new UpdateInstallError('INSTALLER_SPAWN_FAILED', error.message));
      return;
    }
    let settled = false;
    let timer = null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { closeSync(fd); } catch { /* ignore */ }
      if (error) reject(error);
      else resolve(result);
    };
    child.once('error', (error) => {
      finish(new UpdateInstallError('INSTALLER_SPAWN_FAILED', error.message));
    });
    child.once('exit', (code, signal) => {
      if (code === 0) {
        finish(null, { code, signal, pid: child.pid });
      } else {
        finish(new UpdateInstallError(
          'INSTALLER_FAILED',
          `安装器退出码 ${code ?? 'null'}${signal ? `，信号 ${signal}` : ''}。`,
          { code, signal },
        ));
      }
    });
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish(new UpdateInstallError('INSTALLER_TIMEOUT', '安装器执行超时。'));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

export class UpdateInstaller {
  constructor({
    store,
    installDir,
    updaterDir,
    installer,
    fromVersion,
    toVersion,
    projectRoots = [],
    schemaCompatibility,
    trustedThumbprints = [],
    mainPid = null,
    policy = {},
    windowsInstall = null,
    now = () => Date.now(),
    inspectApp = inspectApplication,
    fingerprintApp = applicationFingerprint,
    backupApp = backupApplication,
    restoreApp = restoreApplication,
    checkSchema = checkSchemaCompatibility,
    inspectDb = inspectProjectDatabase,
    startHealth = startHealthApplication,
    stopHealth = stopHealthApplication,
    waitHealth = waitForApplicationHealth,
    runInstaller = runInstallerProcess,
    isAlive = processAlive,
    wait = sleep,
    onTransaction = null,
  } = {}) {
    if (!store) throw new UpdateInstallError('STORE_REQUIRED', '更新需要事务存储。');
    if (!installDir || !installer || !fromVersion || !toVersion) {
      throw new UpdateInstallError('UPDATE_ARGS_REQUIRED', '更新参数不完整。');
    }
    this.store = store;
    this.installDir = path.resolve(installDir);
    this.updaterDir = updaterDir ? path.resolve(updaterDir) : null;
    this.installer = path.resolve(installer);
    this.fromVersion = fromVersion;
    this.toVersion = toVersion;
    this.projectRoots = projectRoots.map((root) => path.resolve(root));
    this.schemaCompatibility = schemaCompatibility;
    this.trustedThumbprints = trustedThumbprints;
    this.windowsInstall = windowsInstall ?? defaultWindowsInstall;
    this.mainPid = mainPid;
    this.policy = {
      ...DEFAULT_UPDATE_POLICY,
      ...policy,
      health: healthPolicy({ ...DEFAULT_UPDATE_POLICY.health, ...(policy.health ?? {}) }),
    };
    this.now = now;
    this.inspectApp = inspectApp;
    this.fingerprintApp = fingerprintApp;
    this.backupApp = backupApp;
    this.restoreApp = restoreApp;
    this.checkSchema = checkSchema;
    this.inspectDb = inspectDb;
    this.startHealth = startHealth;
    this.stopHealth = stopHealth;
    this.waitHealth = waitHealth;
    this.runInstaller = runInstaller;
    this.isAlive = isAlive;
    this.wait = wait;
    this.onTransaction = onTransaction;
  }

  async run({ transactionId = null, allowIrreversible = false } = {}) {
    let journal;
    if (transactionId) {
      journal = this.store.read(transactionId);
      if (['COMMITTED', 'ROLLBACK_VERIFIED', 'RECOVERY_REQUIRED', 'FAILED'].includes(journal.phase)) {
        return this._result(journal);
      }
      if (!(await this._waitMainExit())) {
        throw new UpdateInstallError('MAIN_STILL_RUNNING', '主应用未退出，无法接管更新事务。');
      }
      try {
        this.store.acquireLock(journal.id);
        this.store.acquireInstallLock(journal.installDir, journal.id);
      } catch (error) {
        this.store.releaseLock(journal.id);
        throw new UpdateInstallError(error.code ?? 'LOCK_FAILED', error.message);
      }
    } else {
      if (!(await this._waitMainExit())) {
        throw new UpdateInstallError('MAIN_STILL_RUNNING', '主应用未退出，取消安装。');
      }
      const old = this.inspectApp(this.installDir);
      if (!old) {
        throw new UpdateInstallError('INSTALL_DIR_MISSING', '应用安装目录不存在或不可读。');
      }
      if (old.version && old.version !== this.fromVersion) {
        throw new UpdateInstallError(
          'CURRENT_VERSION_MISMATCH',
          `安装目录版本 ${old.version} 与请求的 ${this.fromVersion} 不一致。`,
        );
      }
      journal = this.store.begin({
        fromVersion: this.fromVersion,
        toVersion: this.toVersion,
        installDir: this.installDir,
        installer: this.installer,
        oldFingerprint: old.fingerprint,
        newFingerprint: null,
      });
      await this.onTransaction?.(journal);
    }
    this.transactionId = journal.id;
    try {
      const result = await this._advance(journal.id, { allowIrreversible });
      if (['COMMITTED', 'ROLLBACK_VERIFIED', 'RECOVERY_REQUIRED', 'FAILED'].includes(result.phase)) {
        this.store.releaseTransaction(journal.id);
      }
      return result;
    } catch (error) {
      return this._handleFailure(journal.id, error, { allowIrreversible });
    }
  }

  async _advance(transactionId, options) {
    const journal = this.store.read(transactionId);
    switch (journal.phase) {
      case 'COMMITTED':
        return this._result(journal, { committed: true });
      case 'ROLLBACK_VERIFIED':
        return this._result(journal, { rolledBack: true });
      case 'RECOVERY_REQUIRED':
        return this._result(journal, { recoveryRequired: true });
      case 'FAILED':
        return this._result(journal, { failed: true });
      case 'RECEIVED': {
        const preflight = this._preflight(options);
        this.store.transition(transactionId, 'BACKUP_PENDING', {
          policy: {
            rollbackPolicy: preflight.rollbackAllowed ? 'app-rollback' : 'recovery-only',
          },
          schemaBefore: preflight.databases.map((db) => ({
            root: db.root,
            version: db.version,
            exists: db.exists,
          })),
        });
        return this._advance(transactionId, options);
      }
      case 'BACKUP_PENDING': {
        let verified = false;
        try {
          this.store.verifyBackup(transactionId);
          verified = true;
        } catch {
          verified = false;
        }
        if (!verified) {
          this.backupApp({
            store: this.store,
            transactionId,
            installDir: this.installDir,
          });
          this.store.verifyBackup(transactionId);
        }
        this.store.transition(transactionId, 'BACKUP_VERIFIED');
        return this._advance(transactionId, options);
      }
      case 'BACKUP_VERIFIED':
        return this._install(transactionId);
      case 'INSTALLING':
        return this._resumeInstalling(transactionId);
      case 'STARTING_NEW':
      case 'HEALTH_CHECK':
        return this._healthNew(transactionId);
      case 'ROLLING_BACK':
      case 'RESTORING_APP':
        return this._rollback(transactionId);
      case 'STARTING_OLD':
        return this._healthOld(transactionId);
      default:
        throw new UpdateInstallError('PHASE_UNSUPPORTED', `无法处理更新阶段 ${journal.phase}。`);
    }
  }

  _preflight({ allowIrreversible }) {
    if (!this.projectRoots.length) {
      throw new UpdateInstallError(
        'PROJECT_ROOT_REQUIRED',
        '自动更新至少需要一个已存在的项目目录用于数据库兼容检查。',
      );
    }
    if (!Array.isArray(this.trustedThumbprints) || !this.trustedThumbprints.length) {
      throw new UpdateInstallError('TRUST_NOT_CONFIGURED', '自动更新缺少受信任发布者指纹。');
    }
    this.windowsInstall.assertNoUninstallerRunning({ installDir: this.installDir });
    assertSafeInstallBoundary({
      installDir: this.installDir,
      updaterDir: this.updaterDir,
      projectRoots: this.projectRoots,
    });
    if (!existsSync(this.installer)) {
      throw new UpdateInstallError('INSTALLER_MISSING', '更新安装包不存在。');
    }
    if (path.extname(this.installer).toLowerCase() !== '.exe') {
      throw new UpdateInstallError('INSTALLER_TYPE', '自动安装只接受 setup.exe。');
    }
    const installerRelative = path.relative(this.installDir, this.installer);
    if (installerRelative && !installerRelative.startsWith('..') && !path.isAbsolute(installerRelative)) {
      throw new UpdateInstallError('INSTALLER_INSIDE_INSTALL', '安装包不能位于将被替换的应用目录内。');
    }
    const compatibility = this.checkSchema({
      compatibility: this.schemaCompatibility,
      projectRoots: this.projectRoots,
    });
    if (compatibility.requiresConfirmation && !allowIrreversible) {
      throw new UpdateInstallError(
        'IRREVERSIBLE_CONFIRMATION_REQUIRED',
        '该更新包含不可逆数据库变更，需要显式确认后才能继续。',
      );
    }
    return compatibility;
  }

  async _waitMainExit() {
    if (!this.mainPid) return true;
    return waitForProcessExit(this.mainPid, {
      timeoutMs: this.policy.mainExitTimeoutMs,
      isAlive: this.isAlive,
      wait: this.wait,
    });
  }

  async _install(transactionId) {
    const journal = this.store.read(transactionId);
    if (!(await this._waitMainExit())) {
      throw new UpdateInstallError('MAIN_STILL_RUNNING', '主应用未退出，取消安装。');
    }
    // Capture what Windows believes is installed before NSIS touches the
    // registry, uninstaller or shortcuts. Files alone are not installation
    // state. A retry after a crash must keep the original snapshot.
    let windowsBefore;
    if (journal.windowsInstall?.snapshotFile) {
      if (!existsSync(journal.windowsInstall.snapshotFile)) {
        throw new UpdateInstallError('WINDOWS_SNAPSHOT_MISSING', '事务的 Windows 安装元数据快照文件丢失。');
      }
      if (hashFileSync(journal.windowsInstall.snapshotFile) !== journal.windowsInstall.snapshotHash) {
        throw new UpdateInstallError('WINDOWS_SNAPSHOT_CHANGED', 'Windows 安装元数据快照被修改。');
      }
      windowsBefore = {
        snapshot: { registryKey: journal.windowsInstall.registryKey, capturedAt: journal.windowsInstall.capturedAt },
        hash: journal.windowsInstall.snapshotHash,
      };
    } else {
      windowsBefore = this.windowsInstall.capture({
        store: this.store,
        transactionId,
        installDir: this.installDir,
        trustedThumbprints: this.trustedThumbprints,
      });
    }
    this.store.transition(transactionId, 'INSTALLING', {
      installStartedAt: this.now(),
      windowsBefore: {
        registryKey: windowsBefore.snapshot.registryKey,
        snapshotHash: windowsBefore.hash,
        capturedAt: windowsBefore.snapshot.capturedAt,
      },
      error: null,
    });
    await this.runInstaller({
      installer: this.installer,
      installDir: this.installDir,
      installerDir: journal._dir,
      timeoutMs: this.policy.installTimeoutMs,
      logFile: path.join(journal._dir, 'updater.log'),
    });
    const installed = this.inspectApp(this.installDir);
    if (!installed || installed.version !== this.toVersion) {
      throw new UpdateInstallError(
        'INSTALL_NOT_APPLIED',
        `安装后版本为 ${installed?.version ?? 'unknown'}，预期 ${this.toVersion}。`,
      );
    }
    if (journal.oldFingerprint && installed.fingerprint === journal.oldFingerprint) {
      throw new UpdateInstallError('INSTALL_NOT_APPLIED', '安装器没有改变应用文件。');
    }
    this.windowsInstall.verifySignatures({
      installDir: this.installDir,
      trustedThumbprints: this.trustedThumbprints,
    });
    const windowsAfter = this.windowsInstall.verifyAfterUpdate({
      installDir: this.installDir,
      expectedVersion: this.toVersion,
      trustedThumbprints: this.trustedThumbprints,
    });
    this.store.transition(transactionId, 'STARTING_NEW', {
      newFingerprint: installed.fingerprint,
      installFinishedAt: this.now(),
      windowsAfter: {
        registryKey: windowsAfter.snapshot.registryKey,
        displayName: windowsAfter.snapshot.values.find((v) => v.name === 'DisplayName')?.value ?? null,
        displayVersion: windowsAfter.snapshot.values.find((v) => v.name === 'DisplayVersion')?.value ?? null,
        signatures: windowsAfter.signatures,
      },
    });
    return this._healthNew(transactionId);
  }

  async _resumeInstalling(transactionId) {
    const journal = this.store.read(transactionId);
    const observed = this.inspectApp(this.installDir);
    if (!observed) {
      throw new UpdateInstallError('APP_STATE_UNKNOWN', '无法确认安装目录状态，需要人工恢复。');
    }
    if (observed.version === this.toVersion) {
      this.windowsInstall.verifySignatures({
        installDir: this.installDir,
        trustedThumbprints: this.trustedThumbprints,
      });
      const windowsAfter = this.windowsInstall.verifyAfterUpdate({
        installDir: this.installDir,
        expectedVersion: this.toVersion,
        trustedThumbprints: this.trustedThumbprints,
      });
      this.store.transition(transactionId, 'STARTING_NEW', {
        newFingerprint: observed.fingerprint,
        windowsAfter: {
          registryKey: windowsAfter.snapshot.registryKey,
          displayVersion: windowsAfter.snapshot.values.find((v) => v.name === 'DisplayVersion')?.value ?? null,
          signatures: windowsAfter.signatures,
        },
      });
      return this._healthNew(transactionId);
    }
    if (observed.version === this.fromVersion) {
      // The installer did not complete. Retry once from a clean old state.
      if (journal.attempts > 2) {
        throw new UpdateInstallError('INSTALL_RETRY_EXHAUSTED', '安装重试次数用尽。');
      }
      this.store.patch(transactionId, { attempts: journal.attempts + 1 });
      return this._install(transactionId);
    }
    throw new UpdateInstallError('APP_STATE_UNKNOWN', '安装目录版本既非旧版也非新版，需要人工恢复。');
  }

  async _healthNew(transactionId) {
    const journal = this.store.read(transactionId);
    const attempts = this.policy.health.maxRetries + 1;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const previous = this.store.read(transactionId);
      if (previous.health?.pid) {
        await stopPid(previous.health.pid, { isAlive: this.isAlive, wait: this.wait });
      }
      if (this.store.read(transactionId).phase === 'STARTING_NEW') {
        this.store.transition(transactionId, 'HEALTH_CHECK');
      }
      let handle = null;
      try {
        handle = await this.startHealth({
          installDir: this.installDir,
          projectRoot: this.projectRoots[0] ?? this.installDir,
          portFile: path.join(journal._dir, `health-port-${attempt}.json`),
          logFile: path.join(journal._dir, 'updater.log'),
          startupTimeoutMs: this.policy.health.startupTimeoutMs,
        });
        this.store.patch(transactionId, {
          health: {
            pid: handle.pid,
            attempt,
            startedAt: this.now(),
            port: handle.port,
          },
        });
        const health = await this.waitHealth({
          baseUrl: handle.baseUrl,
          projectRoot: this.projectRoots[0] ?? this.installDir,
          expectedVersion: this.toVersion,
          expectedSchemaVersion: this.schemaCompatibility?.expectedSchemaVersion ?? null,
          healthToken: handle.healthToken,
          isAlive: () => this.isAlive(handle.pid),
          databaseProbe: () => this.inspectDb(this.projectRoots[0] ?? this.installDir),
          policy: this.policy.health,
        });
        const schemaAfter = this.projectRoots.map((root) => {
          const db = this.inspectDb(root);
          return { root, version: db.version, valid: db.valid };
        });
        await this.stopHealth(handle.child ?? handle);
        this.store.transition(transactionId, 'COMMITTED', {
          schemaAfter,
          health: {
            ...this.store.read(transactionId).health,
            healthy: true,
            response: health.response,
            finishedAt: this.now(),
          },
          error: null,
        });
        return this._result(this.store.read(transactionId), { committed: true });
      } catch (error) {
        lastError = error;
        if (handle) {
          try { await this.stopHealth(handle.child ?? handle); } catch { /* ignore */ }
        }
        this.store.patch(transactionId, {
          health: {
            pid: null,
            attempt,
            healthy: false,
            error: { code: error.code ?? 'HEALTH_FAILED', message: error.message },
            finishedAt: this.now(),
          },
        });
        if (error.code === 'APP_VERSION_MISMATCH' || error.code === 'APP_SCHEMA_MISMATCH') break;
      }
    }
    throw new UpdateInstallError(
      'HEALTH_CHECK_FAILED',
      `新版本健康检查失败：${lastError?.message ?? 'unknown'}`,
      { causeCode: lastError?.code ?? null },
    );
  }

  async _rollback(transactionId) {
    let journal = this.store.read(transactionId);
    if (journal.phase === 'ROLLBACK_VERIFIED') return this._result(journal, { rolledBack: true });
    if (journal.phase !== 'ROLLING_BACK') {
      this.store.transition(transactionId, 'ROLLING_BACK', {
        rollbackStartedAt: this.now(),
      });
      journal = this.store.read(transactionId);
    }
    if (journal.health?.pid) {
      await stopPid(journal.health.pid, { isAlive: this.isAlive, wait: this.wait });
    }
    if (!(await this._waitMainExit())) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: {
          code: 'MAIN_STILL_RUNNING',
          message: '主应用未退出，拒绝在运行中的应用目录上执行回滚。',
        },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    try {
      this.windowsInstall.assertNoUninstallerRunning({ installDir: this.installDir });
    } catch (error) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: { code: error.code ?? 'UNINSTALL_IN_PROGRESS', message: error.message },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    try {
      this.store.verifyBackup(transactionId);
    } catch (error) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: {
          code: 'BACKUP_INVALID',
          message: `备份不可用，拒绝声称回滚成功：${error.message}`,
        },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    if (journal.phase !== 'RESTORING_APP') {
      this.store.transition(transactionId, 'RESTORING_APP');
    }
    try {
      this.restoreApp({
        store: this.store,
        transactionId,
        installDir: this.installDir,
      });
    } catch (error) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: { code: error.code ?? 'RESTORE_FAILED', message: error.message },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    const restored = this.inspectApp(this.installDir);
    if (!restored || restored.version !== this.fromVersion) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: {
          code: 'RESTORED_VERSION_MISMATCH',
          message: `恢复后版本 ${restored?.version ?? 'unknown'}，预期 ${this.fromVersion}。`,
        },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    try {
      this.windowsInstall.restore({
        store: this.store,
        transactionId,
        installDir: this.installDir,
      });
      this.windowsInstall.verifyAfterRollback({
        store: this.store,
        transactionId,
        installDir: this.installDir,
        trustedThumbprints: this.trustedThumbprints,
      });
    } catch (error) {
      this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
        error: {
          code: 'WINDOWS_METADATA_ROLLBACK_FAILED',
          message: `应用文件已恢复，但 Windows 安装状态未恢复：${error.message}`,
        },
        recoveryRequiredAt: this.now(),
      });
      return this._result(this.store.read(transactionId), { recoveryRequired: true });
    }
    this.store.transition(transactionId, 'STARTING_OLD', {
      restoredFingerprint: restored.fingerprint,
      restoredAt: this.now(),
      windowsRollback: {
        registryKey: this.store.read(transactionId).windowsInstall?.registryKey ?? null,
        verifiedAt: this.now(),
      },
    });
    return this._healthOld(transactionId);
  }

  async _healthOld(transactionId) {
    const journal = this.store.read(transactionId);
    const attempts = this.policy.health.maxRetries + 1;
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const previous = this.store.read(transactionId);
      if (previous.health?.rollbackPid) {
        await stopPid(previous.health.rollbackPid, { isAlive: this.isAlive, wait: this.wait });
      }
      let handle = null;
      try {
        handle = await this.startHealth({
          installDir: this.installDir,
          projectRoot: this.projectRoots[0] ?? this.installDir,
          portFile: path.join(journal._dir, `rollback-port-${attempt}.json`),
          logFile: path.join(journal._dir, 'updater.log'),
          startupTimeoutMs: this.policy.health.startupTimeoutMs,
        });
        this.store.patch(transactionId, {
          health: {
            ...this.store.read(transactionId).health,
            rollbackPid: handle.pid,
            rollbackAttempt: attempt,
          },
        });
        await this.waitHealth({
          baseUrl: handle.baseUrl,
          projectRoot: this.projectRoots[0] ?? this.installDir,
          expectedVersion: this.fromVersion,
          expectedSchemaVersion: null,
          healthToken: handle.healthToken,
          isAlive: () => this.isAlive(handle.pid),
          databaseProbe: () => this.inspectDb(this.projectRoots[0] ?? this.installDir),
          policy: this.policy.health,
        });
        await this.stopHealth(handle.child ?? handle);
        this.store.transition(transactionId, 'ROLLBACK_VERIFIED', {
          health: {
            ...this.store.read(transactionId).health,
            rollbackHealthy: true,
            rollbackFinishedAt: this.now(),
          },
        });
        return this._result(this.store.read(transactionId), { rolledBack: true });
      } catch (error) {
        lastError = error;
        if (handle) {
          try { await this.stopHealth(handle.child ?? handle); } catch { /* ignore */ }
        }
        this.store.patch(transactionId, {
          health: {
            ...this.store.read(transactionId).health,
            rollbackPid: null,
            rollbackAttempt: attempt,
            rollbackError: { code: error.code ?? 'HEALTH_FAILED', message: error.message },
          },
        });
      }
    }
    this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
      error: {
        code: 'ROLLBACK_HEALTH_FAILED',
        message: `旧版本恢复后健康检查失败：${lastError?.message ?? 'unknown'}`,
      },
      recoveryRequiredAt: this.now(),
    });
    return this._result(this.store.read(transactionId), { recoveryRequired: true });
  }

  async _handleFailure(transactionId, error, options) {
    let journal;
    try {
      journal = this.store.read(transactionId);
    } catch {
      throw error;
    }
    const code = error?.code ?? 'UPDATE_FAILED';
    if (['COMMITTED', 'ROLLBACK_VERIFIED', 'RECOVERY_REQUIRED'].includes(journal.phase)) {
      return this._result(journal, {
        committed: journal.phase === 'COMMITTED',
        rolledBack: journal.phase === 'ROLLBACK_VERIFIED',
        recoveryRequired: journal.phase === 'RECOVERY_REQUIRED',
      });
    }
    const installStarted = ['INSTALLING', 'STARTING_NEW', 'HEALTH_CHECK', 'ROLLING_BACK', 'RESTORING_APP', 'STARTING_OLD']
      .includes(journal.phase);
    if (!installStarted) {
      try {
        this.store.transition(transactionId, 'FAILED', {
          error: { code, message: error.message },
          failedAt: this.now(),
        });
      } catch {
        this.store.patch(transactionId, {
          error: { code, message: error.message },
          failedAt: this.now(),
        });
      }
      this.store.releaseTransaction(transactionId);
      return {
        phase: 'FAILED',
        committed: false,
        rolledBack: false,
        recoveryRequired: false,
        error: { code, message: error.message },
      };
    }
    try {
      this.store.patch(transactionId, {
        error: { code, message: error.message },
        failedAt: this.now(),
      });
    } catch {
      // The transition below still records the recovery-required state.
    }
    if (journal.policy?.rollbackPolicy === 'recovery-only') {
      try {
        this.store.transition(transactionId, 'RECOVERY_REQUIRED', {
          error: { code, message: error.message },
          recoveryRequiredAt: this.now(),
        });
      } catch {
        this.store.patch(transactionId, {
          error: { code, message: error.message },
          recoveryRequiredAt: this.now(),
        });
      }
      this.store.releaseTransaction(transactionId);
      return {
        phase: 'RECOVERY_REQUIRED',
        committed: false,
        rolledBack: false,
        recoveryRequired: true,
        error: { code, message: error.message },
      };
    }
    const result = await this._rollback(transactionId);
    this.store.releaseTransaction(transactionId);
    return {
      ...result,
      error: { code, message: error.message },
    };
  }

  _result(journal, flags = {}) {
    return {
      transactionId: journal.id,
      phase: journal.phase,
      fromVersion: journal.fromVersion,
      toVersion: journal.toVersion,
      committed: flags.committed ?? journal.phase === 'COMMITTED',
      rolledBack: flags.rolledBack ?? journal.phase === 'ROLLBACK_VERIFIED',
      recoveryRequired: flags.recoveryRequired ?? journal.phase === 'RECOVERY_REQUIRED',
      error: journal.error ?? null,
      journal,
    };
  }
}

export function createUpdateInstaller(options) {
  return new UpdateInstaller(options);
}

export { createUpdateTransactionStore, UpdateTransactionError };
