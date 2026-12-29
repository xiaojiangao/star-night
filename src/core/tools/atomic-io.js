/**
 * Workspace-safe path resolution, backup-first snapshots, and crash-safe atomic writes.
 * Keeps original Office templates safe against partial writes or path traversal.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { ERROR_CODES } from './contract.js';

export function resolveWorkspacePath(workspaceRoot, targetPath) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    const err = new Error('Missing workspace root');
    err.code = ERROR_CODES.E_INVALID_INPUT;
    throw err;
  }
  if (!targetPath || typeof targetPath !== 'string') {
    const err = new Error('Missing target file path');
    err.code = ERROR_CODES.E_INVALID_INPUT;
    throw err;
  }

  const rootResolved = path.resolve(workspaceRoot);
  const fullResolved = path.resolve(rootResolved, targetPath);
  const relative = path.relative(rootResolved, fullResolved);

  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    const err = new Error(`Path escapes workspace: ${targetPath}`);
    err.code = ERROR_CODES.E_PATH_DENIED;
    throw err;
  }

  return { absPath: fullResolved, relPath: relative.replace(/\\/g, '/') };
}

/**
 * Create a lightweight timestamped backup copy before modifying an existing file.
 * Callers can inject an external backup hook (e.g. `save-backup-service.js`) via registry.
 */
export async function createFileBackup(absPath, backupDir) {
  try {
    await fs.access(absPath);
  } catch {
    return null;
  }

  const id = `bak_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const targetDir = backupDir || path.join(path.dirname(absPath), '.startnight-backups');
  await fs.mkdir(targetDir, { recursive: true });
  const ext = path.extname(absPath);
  const base = path.basename(absPath, ext);
  const backupPath = path.join(targetDir, `${base}.${id}${ext}`);
  await fs.copyFile(absPath, backupPath);
  return { backupId: id, backupPath };
}

/**
 * Write content via a same-directory temp file followed by atomic rename.
 */
export async function writeFileAtomic(absPath, content) {
  const dir = path.dirname(absPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpName = `.${path.basename(absPath)}.tmp_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fs.writeFile(tmpPath, content);
    await fs.rename(tmpPath, absPath);
  } catch (err) {
    try {
      await fs.unlink(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}
