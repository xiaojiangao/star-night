#!/usr/bin/env node

import {
  closeSync,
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
import { fileURLToPath } from 'node:url';

import { createUpdateInstaller } from './core/update-installer.js';
import { createUpdateTransactionStore } from './core/update-transaction.js';
import {
  createUpdaterJob,
  readUpdaterJob,
} from './core/update-handoff.js';
import {
  compareVersions,
  parseUpdateManifest,
  selectInstaller,
  validateManifestWindow,
  verifyManifestSignature,
  verifyUpdateArtifact,
} from './core/update-verifier.js';

const TERMINAL_PHASES = new Set([
  'COMMITTED',
  'ROLLBACK_VERIFIED',
  'RECOVERY_REQUIRED',
  'FAILED',
]);

function atomicWriteJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  const fd = openSync(temp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
}

export function findPendingTransaction(baseDir) {
  const directory = path.join(baseDir, 'transactions');
  if (!existsSync(directory)) return null;
  const store = createUpdateTransactionStore({ baseDir });
  const pending = [];
  for (const id of readdirSync(directory)) {
    // A corrupt journal must block a new update rather than be skipped.
    const journal = store.read(id);
    if (!TERMINAL_PHASES.has(journal.phase)) pending.push(journal);
  }
  pending.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  return pending[0] ?? null;
}

export function findRecoveryRequiredTransaction(baseDir) {
  const directory = path.join(baseDir, 'transactions');
  if (!existsSync(directory)) return null;
  const store = createUpdateTransactionStore({ baseDir });
  for (const id of readdirSync(directory)) {
    const journal = store.read(id);
    if (journal.phase === 'RECOVERY_REQUIRED') return journal;
  }
  return null;
}

export function verifyJobManifest(job, {
  verifyManifest = verifyManifestSignature,
  parseManifest = parseUpdateManifest,
} = {}) {
  const manifestRaw = Buffer.from(job.manifestRaw, 'base64');
  const signature = Buffer.from(job.manifestSignature, 'base64');
  const certificate = Buffer.from(job.manifestCertificate, 'base64');
  verifyManifest({
    manifest: manifestRaw,
    signature,
    certificate,
    trustedThumbprints: job.trustedThumbprints,
  });
  const manifest = parseManifest(manifestRaw.toString('utf8'));
  if (manifest.version !== job.toVersion) {
    throw new Error('已签名 manifest 版本与 Updater 任务不一致。');
  }
  if (compareVersions(manifest.version, job.fromVersion) <= 0) {
    throw new Error('Updater 任务不是版本升级。');
  }
  validateManifestWindow(manifest, { currentVersion: job.fromVersion });
  return manifest;
}

export function verifyJobInstaller(job, {
  verifyArtifact = verifyUpdateArtifact,
} = {}) {
  const manifest = job.signedManifest ?? job.manifest;
  const installer = selectInstaller(manifest);
  if (path.basename(job.installer) !== installer.name) {
    throw new Error(`安装包名 ${path.basename(job.installer)} 与 manifest 的 ${installer.name} 不一致。`);
  }
  const verified = verifyArtifact({
    artifactFile: job.installer,
    manifest,
    trustedThumbprints: job.trustedThumbprints,
  });
  return { installer, verified };
}

function installArgsFromJob(job) {
  return {
    installDir: job.installDir,
    updaterDir: job.updaterDir,
    installer: job.installer,
    fromVersion: job.fromVersion,
    toVersion: job.toVersion,
    projectRoots: job.projectRoots,
    schemaCompatibility: job.manifest.schemaCompatibility,
    trustedThumbprints: job.trustedThumbprints,
    mainPid: job.mainPid,
  };
}

export async function runUpdaterJob(jobFile, {
  verifyArtifact = verifyUpdateArtifact,
  verifyManifest = verifyManifestSignature,
  installerFactory = createUpdateInstaller,
  recoverOnly = false,
  mainPidOverride = null,
} = {}) {
  const job = readUpdaterJob(jobFile);
  const store = createUpdateTransactionStore({ baseDir: job.updaterDir });
  const jobCopy = path.join(job.updaterDir, 'job.json');

  const blocked = findRecoveryRequiredTransaction(job.updaterDir);
  if (blocked) {
    throw new Error(`事务 ${blocked.id} 处于 RECOVERY_REQUIRED，必须先人工恢复，不能开始新更新。`);
  }
  const pending = findPendingTransaction(job.updaterDir);
  if (pending) {
    const journal = store.read(pending.id);
    const pendingJobFile = path.join(journal._dir, 'job.json');
    const recoveryJob = existsSync(pendingJobFile)
      ? readUpdaterJob(pendingJobFile)
      : job;
    const signedManifest = verifyJobManifest(recoveryJob, { verifyManifest });
    const installer = installerFactory({
      store,
      ...installArgsFromJob({
        ...recoveryJob,
        manifest: signedManifest,
        installDir: journal.installDir,
        installer: journal.installer,
        fromVersion: journal.fromVersion,
        toVersion: journal.toVersion,
        mainPid: mainPidOverride,
      }),
    });
    return installer.run({
      transactionId: pending.id,
      allowIrreversible: recoveryJob.allowIrreversible === true,
    });
  }
  if (recoverOnly) {
    return {
      transactionId: null,
      phase: 'NO_PENDING_TRANSACTION',
      committed: false,
      rolledBack: false,
      recoveryRequired: false,
      error: null,
    };
  }

  const signedManifest = verifyJobManifest(job, { verifyManifest });
  const { verified } = verifyJobInstaller({ ...job, signedManifest }, { verifyArtifact });
  if (verified.version !== signedManifest.version) {
    throw new Error('安装包校验版本与任务版本不一致。');
  }
  atomicWriteJson(jobCopy, { ...job, manifest: signedManifest });
  const installer = installerFactory({
    store,
    ...installArgsFromJob({ ...job, manifest: signedManifest }),
    onTransaction: async (journal) => {
      atomicWriteJson(path.join(journal._dir, 'job.json'), {
        ...job,
        manifest: signedManifest,
      });
    },
  });
  return installer.run({ allowIrreversible: job.allowIrreversible === true });
}

function parseArgs(argv) {
  const args = { jobFile: null, recover: false, mainPid: null };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--job') args.jobFile = argv[++index];
    else if (argv[index] === '--recover') args.recover = true;
    else if (argv[index] === '--main-pid') args.mainPid = Number(argv[++index]) || null;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.jobFile) {
    console.error('Updater: 缺少 --job <file>。');
    process.exitCode = 2;
    return;
  }
  let result;
  try {
    result = await runUpdaterJob(args.jobFile, {
      recoverOnly: args.recover,
      mainPidOverride: args.mainPid,
    });
  } catch (error) {
    const job = (() => {
      try { return readUpdaterJob(args.jobFile); } catch { return null; }
    })();
    if (job) {
      atomicWriteJson(path.join(job.updaterDir, 'updater-result.json'), {
        phase: 'ERROR',
        error: { code: error.code ?? 'UPDATER_ERROR', message: error.message },
        finishedAt: Date.now(),
      });
    }
    console.error(`Updater 失败：${error.message}`);
    process.exitCode = 1;
    return;
  }
  const job = readUpdaterJob(args.jobFile);
  atomicWriteJson(path.join(job.updaterDir, 'updater-result.json'), {
    ...result,
    journal: undefined,
    finishedAt: Date.now(),
  });
  console.log(JSON.stringify({
    phase: result.phase,
    committed: result.committed,
    rolledBack: result.rolledBack,
    recoveryRequired: result.recoveryRequired,
    transactionId: result.transactionId,
  }));
  if (result.committed || result.phase === 'NO_PENDING_TRANSACTION') process.exitCode = 0;
  else if (result.rolledBack) process.exitCode = 20;
  else if (result.recoveryRequired) process.exitCode = 30;
  else process.exitCode = 1;
}

const isMain = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((error) => {
    console.error(`Updater 未处理错误：${error.message}`);
    process.exitCode = 1;
  });
}

export { createUpdaterJob };
