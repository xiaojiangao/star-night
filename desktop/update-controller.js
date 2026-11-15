import {
  existsSync,
  readFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  createUpdaterJob,
  launchUpdater,
  prepareUpdaterRuntime,
  readUpdaterJob,
  writeUpdaterJob,
} from '../src/core/update-handoff.js';

export class UpdateControllerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateControllerError';
    this.code = code;
  }
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

export function loadUpdateConfiguration({ configFile, env = process.env } = {}) {
  let fileConfig = {};
  if (configFile && existsSync(configFile)) {
    try {
      fileConfig = JSON.parse(readFileSync(configFile, 'utf8'));
    } catch (error) {
      throw new UpdateControllerError('UPDATE_CONFIG_INVALID', `更新配置不是合法 JSON：${error.message}`);
    }
  }
  const manifestUrl = env.STARTNIGHT_UPDATE_MANIFEST_URL || fileConfig.manifestUrl;
  const signatureUrl = env.STARTNIGHT_UPDATE_SIGNATURE_URL || fileConfig.signatureUrl;
  const certificateFile = env.STARTNIGHT_UPDATE_CERT_FILE || fileConfig.certificateFile;
  const trustedThumbprints = normalizeList(
    env.STARTNIGHT_UPDATE_TRUSTED_THUMBPRINTS ?? fileConfig.trustedThumbprints,
  );
  if (!manifestUrl && !signatureUrl && !certificateFile && !trustedThumbprints.length) {
    return null;
  }
  if (!manifestUrl || !signatureUrl || !certificateFile || !trustedThumbprints.length) {
    throw new UpdateControllerError(
      'UPDATE_CONFIG_REQUIRED',
      '更新配置必须同时提供 manifestUrl、signatureUrl、certificateFile、trustedThumbprints。',
    );
  }
  const base = configFile ? path.dirname(path.resolve(configFile)) : process.cwd();
  return {
    manifestUrl,
    signatureUrl,
    certificateFile: path.isAbsolute(certificateFile)
      ? certificateFile
      : path.resolve(base, certificateFile),
    trustedThumbprints,
  };
}

export function updaterPaths({ appDataDir, installDir }) {
  const updaterDir = path.join(appDataDir, 'StartNight', 'updater');
  return {
    updaterDir,
    jobFile: path.join(updaterDir, 'job.json'),
    logFile: path.join(updaterDir, 'updater.log'),
    installDir,
  };
}

export async function installDownloadedUpdate({
  service,
  currentVersion,
  installDir,
  updaterDir,
  runtimeSourceRoot,
  execPath,
  projectRoots,
  trustedThumbprints,
  mainPid,
  prepareRuntime = prepareUpdaterRuntime,
  launch = launchUpdater,
} = {}) {
  const state = service.state();
  if (state.state !== 'READY' || !state.download?.file || !state.manifest) {
    throw new UpdateControllerError('UPDATE_NOT_READY', '更新包尚未下载并校验完成。');
  }
  if (!state.manifest.schemaCompatibility) {
    throw new UpdateControllerError(
      'SCHEMA_COMPATIBILITY_REQUIRED',
      '更新 manifest 未声明数据库兼容策略，拒绝自动安装。',
    );
  }
  if (!state.manifestRaw || !state.manifestSignature || !state.manifestCertificate) {
    throw new UpdateControllerError(
      'SIGNED_MANIFEST_REQUIRED',
      '更新状态缺少已签名 manifest 原始字节，拒绝交接给 Updater。',
    );
  }
  const runtime = prepareRuntime({
    execPath,
    sourceRoot: runtimeSourceRoot,
    updaterDir,
  });
  const job = createUpdaterJob({
    fromVersion: currentVersion,
    manifest: state.manifest,
    installer: state.download.file,
    installDir,
    updaterDir,
    projectRoots,
    trustedThumbprints,
    mainPid,
    manifestRaw: state.manifestRaw,
    manifestSignature: state.manifestSignature,
    manifestCertificate: state.manifestCertificate,
  });
  const jobFile = writeUpdaterJob(path.join(updaterDir, 'job.json'), job);
  const launched = launch({
    runtime,
    jobFile,
    logFile: path.join(updaterDir, 'updater.log'),
  });
  service.markHandoff({
    latestVersion: state.latestVersion,
    updater: { pid: launched.pid, jobFile, updaterDir },
  });
  return { jobFile, pid: launched.pid, updaterDir, runtime };
}

export async function launchInterruptedRecovery({
  updaterDir,
  runtimeSourceRoot,
  execPath,
  mainPid,
  prepareRuntime = prepareUpdaterRuntime,
  launch = launchUpdater,
} = {}) {
  const jobFile = path.join(updaterDir, 'job.json');
  if (!existsSync(jobFile)) {
    throw new UpdateControllerError('RECOVERY_JOB_MISSING', '找不到上次更新任务，无法自动恢复。');
  }
  // Validate before spawning; a corrupt job must not start an updater.
  readUpdaterJob(jobFile);
  const runtime = prepareRuntime({
    execPath,
    sourceRoot: runtimeSourceRoot,
    updaterDir,
  });
  const launched = launch({
    runtime,
    jobFile,
    logFile: path.join(updaterDir, 'updater.log'),
    extraArgs: ['--recover', '--main-pid', String(mainPid)],
  });
  return { jobFile, pid: launched.pid, updaterDir, runtime };
}
