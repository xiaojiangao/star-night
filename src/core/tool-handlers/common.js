import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const TEXT_EXTENSIONS = new Set([
  '.txt', '.log', '.md', '.markdown', '.mdx', '.json', '.jsonc',
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.java', '.kt', '.kts',
  '.py', '.rb', '.go', '.rs', '.cs', '.cpp', '.cc', '.c', '.h', '.hpp',
  '.xml', '.html', '.htm', '.css', '.scss', '.less', '.yaml', '.yml',
  '.toml', '.ini', '.conf', '.properties', '.gradle', '.sql', '.sh',
  '.ps1', '.bat', '.cmd', '.csv', '.tsv',
]);

export function handlerError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function isTextPath(relPath) {
  return TEXT_EXTENSIONS.has(path.extname(String(relPath ?? '')).toLowerCase());
}

const SENSITIVE_PATH = /(^|\/)(?:\.env(?:\..*)?|id_rsa|id_dsa|credentials|secrets?|.*\.(?:pem|key|p12|pfx|jks))$/i;

export function isSensitivePath(relPath) {
  return SENSITIVE_PATH.test(normalizeRelPath(relPath));
}

export function hashBuffer(buffer) {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
}

export function readTextFile(absolutePath, maxBytes) {
  const stat = statSync(absolutePath);
  if (!stat.isFile()) throw handlerError('NOT_A_FILE', '目标不是文件。');
  if (stat.size > maxBytes) {
    throw handlerError('FILE_TOO_LARGE', `文件超过 ${maxBytes} 字节读取上限。`);
  }
  const buffer = readFileSync(absolutePath);
  const probe = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (probe.includes(0)) {
    throw handlerError('UNSUPPORTED_FORMAT', '二进制文件不能作为文本读取。');
  }
  return {
    buffer,
    text: buffer.toString('utf8'),
    stat,
    contentHash: hashBuffer(buffer),
  };
}

export function indexedPaths(db, projectId) {
  const rows = db.prepare(`
    SELECT COALESCE(display_path, rel_path) AS path
    FROM files WHERE project_id = ?
  `).all(projectId);
  return new Set(rows.map((row) => String(row.path ?? '').toLowerCase()));
}

export function documentInfo(db, projectId, relPath) {
  const row = db.prepare(`
    SELECT id, current_version_id, current_version_number, current_hash
    FROM documents
    WHERE project_id = ? AND rel_path = ?
    LIMIT 1
  `).get(projectId, relPath);
  if (!row) return null;
  return {
    documentId: row.id,
    versionId: row.current_version_id,
    versionNumber: row.current_version_number,
    contentHash: row.current_hash,
  };
}

export function normalizeRelPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

export function globToRegExp(glob) {
  if (!glob) return null;
  const escaped = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function lineAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

export function previewAt(text, index, maxChars = 200) {
  const start = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const end = text.indexOf('\n', index);
  const line = text.slice(start, end < 0 ? text.length : end).trim();
  return line.length > maxChars ? `${line.slice(0, maxChars)}…` : line;
}

export function sourceRefForFile(relPath) {
  return `file:${normalizeRelPath(relPath)}`;
}
