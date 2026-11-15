import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { hashFileSync } from './update-transaction.js';

export class ApplicationBackupError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ApplicationBackupError';
    this.code = code;
  }
}

function walk(rootInput, { skipRelative = [] } = {}) {
  const root = path.resolve(rootInput);
  const skip = new Set(skipRelative.map((item) => path.posix.normalize(item)));
  const files = [];
  const stack = ['.'];
  while (stack.length) {
    const relative = stack.pop();
    const absolute = relative === '.' ? root : path.join(root, relative);
    const entries = readdirSync(absolute, { withFileTypes: true });
    for (const entry of entries) {
      const childRelative = relative === '.'
        ? entry.name
        : `${relative}/${entry.name}`;
      const posixRelative = childRelative.replace(/\\/g, '/');
      if (skip.has(posixRelative)) continue;
      if (entry.isSymbolicLink()) {
        throw new ApplicationBackupError('SYMLINK_UNSUPPORTED', `应用目录含符号链接：${posixRelative}`);
      }
      if (entry.isDirectory()) {
        stack.push(childRelative);
      } else if (entry.isFile()) {
        files.push(posixRelative);
      } else {
        throw new ApplicationBackupError('SPECIAL_FILE_UNSUPPORTED', `应用目录含特殊文件：${posixRelative}`);
      }
    }
  }
  return files.sort();
}

export function applicationFingerprint(installDir) {
  const root = path.resolve(installDir);
  if (!existsSync(root)) return null;
  const hash = createHash('sha256');
  let count = 0;
  for (const relative of walk(root)) {
    const file = path.join(root, relative);
    const stat = statSync(file);
    hash.update(relative);
    hash.update('\0');
    hash.update(String(stat.size));
    hash.update('\0');
    hash.update(hashFileSync(file));
    hash.update('\0');
    count += 1;
  }
  return {
    fingerprint: hash.digest('hex'),
    fileCount: count,
    version: readApplicationVersion(root),
  };
}

export function inspectApplication(installDir) {
  try {
    return applicationFingerprint(installDir);
  } catch {
    return null;
  }
}

export function readApplicationVersion(installDir) {
  const root = path.resolve(installDir);
  for (const relative of [
    'resources/app/package.json',
    'resources/app.asar.unpacked/package.json',
    'package.json',
  ]) {
    const file = path.join(root, relative);
    if (!existsSync(file)) continue;
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof pkg.version === 'string') return pkg.version;
    } catch {
      // Try the next known layout.
    }
  }
  return null;
}

export function assertSafeInstallBoundary({ installDir, updaterDir, projectRoots = [] }) {
  const install = path.resolve(installDir);
  if (updaterDir) {
    const updater = path.resolve(updaterDir);
    const relative = path.relative(install, updater);
    if (!relative || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
      throw new ApplicationBackupError(
        'UPDATER_INSIDE_INSTALL',
        'Updater 必须位于应用目录之外，否则无法替换自身。',
      );
    }
  }
  for (const rootInput of projectRoots) {
    const root = path.resolve(rootInput);
    if (root === install) {
      throw new ApplicationBackupError(
        'PROJECT_IS_INSTALL_DIR',
        '项目根目录就是应用安装目录，拒绝自动更新以免回滚用户数据。',
      );
    }
    const relative = path.relative(install, root);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      throw new ApplicationBackupError(
        'PROJECT_INSIDE_INSTALL',
        '项目目录位于应用安装目录内，拒绝自动更新。',
      );
    }
  }
}

/**
 * Copy the installed application into the transaction's verified backup area.
 * User project data, ~/.startnight and SQLite databases are outside the app
 * directory by construction and are never included.
 */
export function backupApplication({
  store,
  transactionId,
  installDir,
  skipRelative = [],
}) {
  const root = path.resolve(installDir);
  if (!existsSync(root)) {
    throw new ApplicationBackupError('INSTALL_DIR_MISSING', '应用安装目录不存在。');
  }
  const journal = store.read(transactionId);
  const backupRoot = path.join(journal._dir, 'backup');
  mkdirSync(backupRoot, { recursive: true });
  const entries = [];
  for (const relative of walk(root, { skipRelative })) {
    const source = path.join(root, relative);
    const target = path.join(backupRoot, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    const sourceStat = statSync(source);
    const targetStat = statSync(target);
    const hash = hashFileSync(target);
    if (sourceStat.size !== targetStat.size || hash !== hashFileSync(source)) {
      throw new ApplicationBackupError('BACKUP_COPY_CHANGED', `备份复制后校验失败：${relative}`);
    }
    entries.push({
      path: relative,
      bytes: targetStat.size,
      sha256: hash,
    });
  }
  if (!entries.length) {
    throw new ApplicationBackupError('BACKUP_EMPTY', '应用目录为空，拒绝更新。');
  }
  const { manifest, manifestHash } = store.writeBackupManifest(transactionId, { files: entries });
  return { manifest, manifestHash, backupRoot };
}

export function verifyApplicationDirectory(installDir, manifest) {
  const root = path.resolve(installDir);
  if (!existsSync(root)) {
    throw new ApplicationBackupError('APP_DIR_MISSING', '应用目录不存在。');
  }
  const actual = new Set(walk(root));
  const expected = new Set(manifest.files.map((entry) => entry.path));
  if (actual.size !== expected.size) {
    throw new ApplicationBackupError(
      'APP_FILE_COUNT',
      `应用目录文件数与备份不一致（${actual.size} != ${expected.size}）。`,
    );
  }
  for (const entry of manifest.files) {
    const file = path.join(root, entry.path);
    if (!expected.has(entry.path) || !existsSync(file)) {
      throw new ApplicationBackupError('APP_FILE_MISSING', `应用文件缺失：${entry.path}`);
    }
    const stat = statSync(file);
    if (stat.size !== entry.bytes || hashFileSync(file) !== entry.sha256) {
      throw new ApplicationBackupError('APP_FILE_CHANGED', `应用文件与备份不一致：${entry.path}`);
    }
  }
  return true;
}

/**
 * Restore the application directory from the verified backup. The current
 * (failed) application is moved aside, never deleted in place. A failure at
 * any point attempts to put the previous directory back.
 */
export function restoreApplication({ store, transactionId, installDir }) {
  const journal = store.read(transactionId);
  const verified = store.verifyBackup(transactionId);
  const root = path.resolve(installDir);
  const backupRoot = path.join(journal._dir, 'backup');
  const stage = `${root}.startnight-restore-${transactionId}`;
  const failed = `${root}.startnight-failed-${transactionId}`;
  let movedCurrent = false;

  rmSync(stage, { recursive: true, force: true });
  rmSync(failed, { recursive: true, force: true });
  try {
    mkdirSync(stage, { recursive: true });
    for (const entry of verified.manifest.files) {
      const source = path.join(backupRoot, entry.path);
      const target = path.join(stage, entry.path);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
    verifyApplicationDirectory(stage, verified.manifest);
    if (existsSync(root)) {
      renameSync(root, failed);
      movedCurrent = true;
    }
    renameSync(stage, root);
    verifyApplicationDirectory(root, verified.manifest);
    return {
      restored: true,
      installDir: root,
      failedDir: movedCurrent ? failed : null,
      manifest: verified.manifest,
    };
  } catch (error) {
    try {
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
      if (movedCurrent && existsSync(failed) && !existsSync(root)) {
        renameSync(failed, root);
      }
    } catch {
      throw new ApplicationBackupError(
        'RESTORE_ROLLBACK_FAILED',
        `恢复失败且无法还原原安装目录：${error.message}`,
      );
    }
    throw error;
  }
}
