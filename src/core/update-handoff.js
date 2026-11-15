import { spawn } from 'node:child_process';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { hashFileSync } from './update-transaction.js';

export const UPDATER_MODULES = Object.freeze([
  'src/updater.js',
  'src/core/application-backup.js',
  'src/core/audit-log.js',
  'src/core/db.js',
  'src/core/file-lock.js',
  'src/core/update-database.js',
  'src/core/update-health.js',
  'src/core/update-handoff.js',
  'src/core/update-installer.js',
  'src/core/update-transaction.js',
  'src/core/update-verifier.js',
  'src/core/windows-install.js',
]);

export class UpdateHandoffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateHandoffError';
    this.code = code;
  }
}

function atomicWriteJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  const fd = openSync(temp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
}

/**
 * The updater cannot live inside the directory it replaces. Copy the current
 * Electron binary and the small updater module graph to a stable sibling
 * directory before handing over.
 */
export function prepareUpdaterRuntime({
  execPath,
  sourceRoot,
  updaterDir,
  copyFile = copyFileSync,
} = {}) {
  if (!execPath || !sourceRoot || !updaterDir) {
    throw new UpdateHandoffError('HANDOFF_ARGS', '准备 Updater 缺少可执行文件、源码或目标目录。');
  }
  const runtimeDir = path.join(path.resolve(updaterDir), 'runtime');
  const runtimeExe = path.join(runtimeDir, 'startnight-updater.exe');
  mkdirSync(runtimeDir, { recursive: true });
  const sourceExe = path.resolve(execPath);
  if (!existsSync(sourceExe)) {
    throw new UpdateHandoffError('UPDATER_EXE_MISSING', '找不到当前可执行文件。');
  }
  const sourceDir = path.dirname(sourceExe);
  const sourceExeName = path.basename(sourceExe);
  // ELECTRON_RUN_AS_NODE still needs the Electron runtime files next to the
  // copied executable (ICU data, V8 snapshot, DLLs). Copy top-level files but
  // not the application's resources directory.
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === sourceExeName) continue;
    const source = path.join(sourceDir, entry.name);
    const target = path.join(runtimeDir, entry.name);
    if (existsSync(target) && hashFileSync(source) === hashFileSync(target)) continue;
    const temp = `${target}.${process.pid}.tmp`;
    copyFile(source, temp);
    renameSync(temp, target);
  }
  if (!existsSync(runtimeExe) || hashFileSync(sourceExe) !== hashFileSync(runtimeExe)) {
    const temp = `${runtimeExe}.${process.pid}.tmp`;
    copyFile(sourceExe, temp);
    renameSync(temp, runtimeExe);
  }
  for (const relative of UPDATER_MODULES) {
    const source = path.join(path.resolve(sourceRoot), relative);
    const target = path.join(runtimeDir, relative);
    if (!existsSync(source)) {
      throw new UpdateHandoffError('UPDATER_MODULE_MISSING', `Updater 模块缺失：${relative}`);
    }
    mkdirSync(path.dirname(target), { recursive: true });
    copyFile(source, target);
  }
  atomicWriteJson(path.join(runtimeDir, 'package.json'), {
    name: 'startnight-updater-runtime',
    private: true,
    type: 'module',
  });
  return {
    runtimeDir,
    runtimeExe,
    updaterScript: path.join(runtimeDir, 'src', 'updater.js'),
    updaterDir: path.resolve(updaterDir),
  };
}

export function createUpdaterJob({
  fromVersion,
  manifest,
  installer,
  installDir,
  updaterDir,
  projectRoots = [],
  trustedThumbprints = [],
  mainPid = null,
  allowIrreversible = false,
  manifestRaw,
  manifestSignature,
  manifestCertificate,
} = {}) {
  if (!fromVersion || !manifest || !installer || !installDir || !updaterDir) {
    throw new UpdateHandoffError('JOB_ARGS', 'Updater 任务参数不完整。');
  }
  if (!Array.isArray(trustedThumbprints) || !trustedThumbprints.length) {
    throw new UpdateHandoffError('TRUST_REQUIRED', 'Updater 任务缺少受信任发布者指纹。');
  }
  if (!manifestRaw || !manifestSignature || !manifestCertificate) {
    throw new UpdateHandoffError('SIGNED_MANIFEST_REQUIRED', 'Updater 任务缺少已签名 manifest 原始字节。');
  }
  return {
    schemaVersion: 1,
    createdAt: Date.now(),
    fromVersion,
    toVersion: manifest.version,
    installer: path.resolve(installer),
    installDir: path.resolve(installDir),
    updaterDir: path.resolve(updaterDir),
    projectRoots: projectRoots.map((root) => path.resolve(root)),
    trustedThumbprints,
    manifest,
    manifestRaw,
    manifestSignature,
    manifestCertificate,
    mainPid,
    allowIrreversible,
  };
}

export function writeUpdaterJob(jobFile, job) {
  atomicWriteJson(path.resolve(jobFile), job);
  return path.resolve(jobFile);
}

export function launchUpdater({
  runtime,
  jobFile,
  logFile,
  extraArgs = [],
  spawnImpl = spawn,
} = {}) {
  if (!runtime?.runtimeExe || !runtime?.updaterScript) {
    throw new UpdateHandoffError('RUNTIME_REQUIRED', 'Updater 运行时未准备好。');
  }
  const job = path.resolve(jobFile);
  if (!existsSync(job)) {
    throw new UpdateHandoffError('JOB_MISSING', 'Updater 任务文件不存在。');
  }
  mkdirSync(path.dirname(logFile), { recursive: true });
  const logFd = openSync(logFile, 'a');
  let child;
  try {
    child = spawnImpl(runtime.runtimeExe, [runtime.updaterScript, '--job', job, ...extraArgs], {
      cwd: runtime.runtimeDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_NO_ASAR: '1',
        STARTNIGHT_UPDATER: '1',
      },
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
  } catch (error) {
    closeSync(logFd);
    throw new UpdateHandoffError('UPDATER_SPAWN_FAILED', error.message);
  } finally {
    try { closeSync(logFd); } catch { /* ignore */ }
  }
  child.unref?.();
  return { pid: child.pid, jobFile: job };
}

export function readUpdaterJob(jobFile) {
  let job;
  try {
    job = JSON.parse(readFileSync(jobFile, 'utf8'));
  } catch (error) {
    throw new UpdateHandoffError('JOB_INVALID', `Updater 任务不可读：${error.message}`);
  }
  if (
    job?.schemaVersion !== 1
    || !job.manifest
    || !job.installer
    || !job.installDir
    || !job.manifestRaw
    || !job.manifestSignature
    || !job.manifestCertificate
    || !Array.isArray(job.trustedThumbprints)
    || !job.trustedThumbprints.length
  ) {
    throw new UpdateHandoffError('JOB_INVALID', 'Updater 任务字段无效。');
  }
  return job;
}
