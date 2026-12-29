import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveWorkspacePath } from './tool-gateway.js';

const MAX_CONTENT_BYTES = 512 * 1024;
const MAX_EXISTING_BYTES = 2 * 1024 * 1024;
const SENSITIVE_SEGMENTS = new Set([
  '.git', '.startnight', '.ssh', '.aws', '.azure', '.config',
]);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeExpectedHash(value) {
  const normalized = String(value ?? '').toLowerCase();
  return normalized.startsWith('sha256:') ? normalized.slice(7) : normalized;
}


function assertSafeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512
    || path.isAbsolute(value) || value.includes('\0')) {
    fail('BAD_PATH', '文件路径必须是项目内的相对路径。');
  }
  const segments = value.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment.toLowerCase())
    || /^\.env(?:\.|$)/i.test(segment)
    || /(?:^|\.)(?:pem|key|p12|pfx)$/i.test(segment))) {
    fail('SENSITIVE_PATH', '不允许通过代码编辑工具修改凭据或内部目录。');
  }
}

export function assertSafeProjectFilePath(value) {
  assertSafeRelativePath(value);
}

export async function updateProjectFileOnDisk({
  path: relativePath,
  content,
  expectedContentHash,
}, { workspaceRoot } = {}) {
  assertSafeRelativePath(relativePath);
  if (typeof content !== 'string') fail('UNSUPPORTED_CONTENT', '文件内容必须是 UTF-8 文本。');
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    fail('FILE_TOO_LARGE', '单次代码修改不能超过 512 KiB。');
  }
  if (typeof expectedContentHash !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(expectedContentHash)) {
    fail('EXPECTED_HASH_REQUIRED', '修改现有文件必须提供读取时获得的 SHA-256。');
  }

  const absolutePath = resolveWorkspacePath(workspaceRoot, relativePath);
  const rootReal = await fs.realpath(workspaceRoot);
  const targetReal = await fs.realpath(absolutePath).catch((error) => {
    if (error?.code === 'ENOENT') fail('FILE_NOT_FOUND', '待修改文件不存在。');
    throw error;
  });
  const relativeReal = path.relative(rootReal, targetReal);
  if (relativeReal === '..' || relativeReal.startsWith('..' + path.sep) || path.isAbsolute(relativeReal)) {
    fail('PATH_OUTSIDE_WORKSPACE', '待修改文件超出当前项目范围。');
  }

  const beforeStat = await fs.lstat(absolutePath);
  if (beforeStat.isSymbolicLink() || !beforeStat.isFile()) {
    fail('UNSUPPORTED_FILE_TYPE', '只允许修改普通文件，不允许符号链接或目录。');
  }
  if (beforeStat.size > MAX_EXISTING_BYTES) {
    fail('FILE_TOO_LARGE', '待修改文件超过 2 MiB，拒绝整文件替换。');
  }
  const before = await fs.readFile(absolutePath);
  const beforeText = before.toString('utf8');
  if (!Buffer.from(beforeText, 'utf8').equals(before)) {
    fail('UNSUPPORTED_ENCODING', '只允许修改 UTF-8 文本或代码文件。');
  }
  const actualHash = sha256(before);
  if (actualHash !== normalizeExpectedHash(expectedContentHash)) {
    fail('FILE_CHANGED', '文件自 Agent 读取后已发生变化，请重新读取并生成修改。');
  }

  const tempPath = path.join(path.dirname(absolutePath), `.starnight-write-${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(tempPath, 'wx', beforeStat.mode & 0o777);
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    const latestStat = await fs.lstat(absolutePath);
    if (latestStat.isSymbolicLink() || !latestStat.isFile()) {
      fail('FILE_CHANGED', '目标文件类型在修改期间发生变化。');
    }
    const latest = await fs.readFile(absolutePath);
    if (sha256(latest) !== actualHash) {
      fail('FILE_CHANGED', '文件在写入期间发生变化，已放弃覆盖。');
    }
    await fs.rename(tempPath, absolutePath);
  } finally {
    await handle?.close().catch(() => {});
    await fs.unlink(tempPath).catch(() => {});
  }

  const updated = Buffer.from(content, 'utf8');
  return {
    path: relativePath,
    previousContentHash: actualHash,
    contentHash: sha256(updated),
    sizeBytes: updated.length,
    changed: !updated.equals(before),
  };
}


/**
 * Update a bounded set of project files under one approval. All paths and
 * hashes are preflighted before the first write; if a later write fails,
 * already-applied files are restored with the same hash-CAS primitive.
 */
export async function updateProjectFilesOnDisk({ files }, { workspaceRoot, signal = null } = {}) {
  if (!Array.isArray(files) || files.length < 1 || files.length > 20) {
    fail('INVALID_BATCH', '批量修改必须包含 1 到 20 个文件。');
  }
  const rootReal = await fs.realpath(workspaceRoot);
  const seen = new Set();
  let totalBytes = 0;
  const snapshots = [];

  for (const item of files) {
    if (signal?.aborted) fail('TOOL_CANCELLED', '批量修改在预检期间已取消。');
    assertSafeRelativePath(item?.path);
    if (typeof item.content !== 'string') fail('UNSUPPORTED_CONTENT', '批量修改中的文件内容必须是 UTF-8 文本。');
    const sizeBytes = Buffer.byteLength(item.content, 'utf8');
    if (sizeBytes > MAX_CONTENT_BYTES) fail('FILE_TOO_LARGE', '单个文件修改不能超过 512 KiB。');
    totalBytes += sizeBytes;
    if (totalBytes > 2 * 1024 * 1024) fail('BATCH_TOO_LARGE', '批量修改的总新内容不能超过 2 MiB。');
    if (typeof item.expectedContentHash !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/i.test(item.expectedContentHash)) {
      fail('EXPECTED_HASH_REQUIRED', '批量修改中的每个文件都必须提供读取时的 SHA-256。');
    }

    const absolutePath = resolveWorkspacePath(workspaceRoot, item.path);
    const key = path.resolve(absolutePath).toLowerCase();
    if (seen.has(key)) fail('DUPLICATE_PATH', '批量修改中不能重复指定同一个文件。');
    seen.add(key);

    const targetReal = await fs.realpath(absolutePath).catch((error) => {
      if (error?.code === 'ENOENT') fail('FILE_NOT_FOUND', '待修改文件不存在：' + item.path);
      throw error;
    });
    const relativeReal = path.relative(rootReal, targetReal);
    if (relativeReal === '..' || relativeReal.startsWith('..' + path.sep) || path.isAbsolute(relativeReal)) {
      fail('PATH_OUTSIDE_WORKSPACE', '待修改文件超出当前项目范围：' + item.path);
    }
    const info = await fs.lstat(absolutePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      fail('UNSUPPORTED_FILE_TYPE', '只允许修改普通文件：' + item.path);
    }
    if (info.size > MAX_EXISTING_BYTES) fail('FILE_TOO_LARGE', '待修改文件超过 2 MiB：' + item.path);
    const before = await fs.readFile(absolutePath);
    const beforeText = before.toString('utf8');
    if (!Buffer.from(beforeText, 'utf8').equals(before)) {
      fail('UNSUPPORTED_ENCODING', '只允许修改 UTF-8 文本或代码文件：' + item.path);
    }
    const actualHash = sha256(before);
    if (actualHash !== normalizeExpectedHash(item.expectedContentHash)) {
      fail('FILE_CHANGED', '文件自 Agent 读取后已发生变化：' + item.path);
    }
    snapshots.push({ item, before: beforeText, actualHash, sizeBytes });
  }

  const applied = [];
  try {
    for (const snapshot of snapshots) {
      if (signal?.aborted) fail('TOOL_CANCELLED', '批量修改在写入期间已取消。');
      const updated = await updateProjectFileOnDisk(snapshot.item, { workspaceRoot });
      applied.push({ snapshot, updated });
      if (signal?.aborted) fail('TOOL_CANCELLED', '批量修改在写入期间已取消。');
    }
  } catch (cause) {
    const rollbackFailures = [];
    for (const entry of applied.reverse()) {
      try {
        await updateProjectFileOnDisk({
          path: entry.snapshot.item.path,
          content: entry.snapshot.before,
          expectedContentHash: entry.updated.contentHash,
        }, { workspaceRoot });
      } catch (rollbackError) {
        rollbackFailures.push({
          path: entry.snapshot.item.path,
          code: rollbackError?.code ?? 'ROLLBACK_FAILED',
          message: rollbackError?.message ?? String(rollbackError),
        });
      }
    }
    const error = new Error(rollbackFailures.length
      ? '批量修改失败，部分文件回滚也失败：' + rollbackFailures.map((item) => item.path).join(', ')
      : '批量修改失败，已回滚本次已完成的文件。');
    error.code = rollbackFailures.length ? 'BATCH_ROLLBACK_INCOMPLETE' : (cause?.code ?? 'BATCH_UPDATE_FAILED');
    error.cause = cause;
    error.rollbackFailures = rollbackFailures;
    throw error;
  }

  return {
    success: true,
    count: applied.length,
    totalBytes,
    updated: applied.map(({ updated }) => updated),
  };
}
