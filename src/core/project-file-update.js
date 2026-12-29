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

function assertSafeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512
    || path.isAbsolute(value) || value.includes('\\0')) {
    fail('BAD_PATH', '文件路径必须是项目内的相对路径。');
  }
  const segments = value.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => SENSITIVE_SEGMENTS.has(segment.toLowerCase())
    || /^\\.env(?:\\.|$)/i.test(segment)
    || /(?:^|\\.)(?:pem|key|p12|pfx)$/i.test(segment))) {
    fail('SENSITIVE_PATH', '不允许通过代码编辑工具修改凭据或内部目录。');
  }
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
  if (typeof expectedContentHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedContentHash)) {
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
  const actualHash = sha256(before);
  if (actualHash !== expectedContentHash.toLowerCase()) {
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
