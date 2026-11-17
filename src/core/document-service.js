import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import { captureFileIdentity, compareFileIdentity, identityHash } from './file-identity.js';

export class DocumentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DocumentError';
    this.code = code;
  }
}

const TEXT_EXT = new Set(['txt', 'log', 'text', 'ini', 'env', 'csv', 'tsv']);
const MD_EXT = new Set(['md', 'markdown', 'mdx']);
const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx', 'py', 'go', 'rs',
  'java', 'kt', 'kts', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'rb',
  'sh', 'bash', 'ps1', 'sql', 'html', 'htm', 'css', 'scss', 'less',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'svg',
]);
const TABLE_EXT = new Set(['csv', 'tsv', 'xlsx']);
const PDF_EXT = new Set(['pdf']);
const DOCX_EXT = new Set(['docx']);
const PPTX_EXT = new Set(['pptx']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico']);

function extOf(relPath) {
  return path.extname(String(relPath ?? '')).slice(1).toLowerCase();
}

export function documentKind(relPath) {
  const ext = extOf(relPath);
  if (MD_EXT.has(ext)) return 'markdown';
  if (TABLE_EXT.has(ext)) return 'table';
  if (PDF_EXT.has(ext)) return 'pdf';
  if (DOCX_EXT.has(ext)) return 'docx';
  if (PPTX_EXT.has(ext)) return 'pptx';
  if (IMAGE_EXT.has(ext)) return 'image';
  if (CODE_EXT.has(ext)) return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function detectTextFormat(buffer) {
  let encoding = 'utf8';
  let bom = false;
  let body = buffer;
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    encoding = 'utf8';
    bom = true;
    body = buffer.subarray(3);
  } else if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    encoding = 'utf16le';
    bom = true;
    body = buffer.subarray(2);
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    encoding = 'utf16be';
    bom = true;
    const swapped = Buffer.alloc(body.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    body = swapped;
  }

  let text;
  if (encoding === 'utf16le') {
    text = body.toString('utf16le');
  } else if (encoding === 'utf16be') {
    text = body.toString('utf16le');
  } else {
    const probe = body.subarray(0, Math.min(body.length, 8192));
    if (!bom && probe.includes(0)) {
      return {
        isText: false,
        encoding: 'binary',
        bom: false,
        lineEnding: null,
        finalNewline: null,
        text: null,
      };
    }
    text = body.toString('utf8');
  }

  const crlf = (text.match(/\r\n/g) || []).length;
  const crOnly = (text.match(/\r(?!\n)/g) || []).length;
  const lfOnly = (text.match(/(?<!\r)\n/g) || []).length;
  let lineEnding = null;
  if (crlf && !crOnly && !lfOnly) lineEnding = 'CRLF';
  else if (!crlf && !crOnly && lfOnly) lineEnding = 'LF';
  else if (!crlf && crOnly && !lfOnly) lineEnding = 'CR';
  else if (crlf || crOnly || lfOnly) lineEnding = 'mixed';

  return {
    isText: true,
    encoding,
    bom,
    lineEnding,
    finalNewline: /(?:\r\n|\r|\n)$/.test(text),
    text,
  };
}

function encodeText(text, format = {}) {
  const body = Buffer.from(String(text ?? ''), format.encoding === 'utf16le' || format.encoding === 'utf16be' ? 'utf16le' : 'utf8');
  if (!format.bom) {
    if (format.encoding === 'utf16be') {
      const swapped = Buffer.alloc(body.length);
      for (let i = 0; i + 1 < body.length; i += 2) {
        swapped[i] = body[i + 1];
        swapped[i + 1] = body[i];
      }
      return swapped;
    }
    return body;
  }
  if (format.encoding === 'utf16le') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
  }
  if (format.encoding === 'utf16be') {
    const swapped = Buffer.alloc(body.length);
    for (let i = 0; i + 1 < body.length; i += 2) {
      swapped[i] = body[i + 1];
      swapped[i + 1] = body[i];
    }
    return Buffer.concat([Buffer.from([0xfe, 0xff]), swapped]);
  }
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]);
}

function fsyncDir(dir) {
  let fd;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    // Windows directory fsync is best-effort.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function atomicWriteFile(file, buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeSync(fd, buffer);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
  fsyncDir(path.dirname(file));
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

function atomicReplace(file, buffer, expectedHash, hooks = null) {
  const dir = path.dirname(file);
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeSync(fd, buffer);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    const current = sha256(readFileSync(file));
    if (current !== expectedHash) {
      throw new DocumentError('EXTERNAL_CHANGE', '文件已被外部修改，拒绝覆盖。');
    }
    // Test-only fault injection: the file is fully written and synced but not
    // yet renamed. Production callers never pass hooks.
    if (typeof hooks?.beforeReplace === 'function') hooks.beforeReplace(file);
    renameWithRetry(temp, file);
    fsyncDir(dir);
    if (typeof hooks?.afterReplace === 'function') hooks.afterReplace(file);
  } catch (error) {
    try { rmSync(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function fsyncDirectory(dir) {
  let fd = null;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: error.code || error.message };
  } finally {
    if (fd != null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function normalizeTextForSave(text, format = {}) {
  let value = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (format.lineEnding === 'CRLF') value = value.replace(/\n/g, '\r\n');
  else if (format.lineEnding === 'CR') value = value.replace(/\n/g, '\r');
  if (format.finalNewline && !/(?:\r\n|\r|\n)$/.test(value)) value += '\n';
  return encodeText(value, format);
}

function inside(root, absolute) {
  const relative = path.relative(root, absolute);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function assertSafeRelative(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new DocumentError('BAD_PATH', '文件路径不能为空。');
  }
  if (path.isAbsolute(relPath)) {
    throw new DocumentError('ABSOLUTE_PATH', '只允许工作区内的相对路径。');
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, '/'));
  if (normalized.startsWith('../') || normalized === '..' || normalized.startsWith('/')) {
    throw new DocumentError('PATH_OUTSIDE_WORKSPACE', '文件路径越出工作区。');
  }
  return normalized;
}

function resolveWorkspaceFile(rootInput, relPathInput) {
  const root = realpathSync(path.resolve(rootInput));
  const relPath = assertSafeRelative(relPathInput);
  const absolute = path.resolve(root, relPath);
  if (!inside(root, absolute)) {
    throw new DocumentError('PATH_OUTSIDE_WORKSPACE', '文件路径越出工作区。');
  }
  if (!existsSync(absolute)) {
    throw new DocumentError('DOCUMENT_NOT_FOUND', `文件不存在：${relPath}`);
  }
  const link = lstatSync(absolute);
  if (link.isSymbolicLink()) {
    throw new DocumentError('SYMLINK_DOCUMENT', '拒绝打开符号链接文件。');
  }
  if (!link.isFile()) {
    throw new DocumentError('NOT_A_FILE', `不是普通文件：${relPath}`);
  }
  const real = realpathSync(absolute);
  if (!inside(root, real)) {
    throw new DocumentError('PATH_OUTSIDE_WORKSPACE', '文件真实路径越出工作区。');
  }
  return { root, relPath, absolute: real };
}

function isWritable(file) {
  try {
    accessSync(file, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function versionView(row) {
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.document_id,
    versionNumber: row.version_number,
    parentVersionId: row.parent_version_id,
    contentHash: row.content_hash,
    bytes: row.bytes,
    encoding: row.encoding,
    bom: Boolean(row.bom),
    lineEnding: row.line_ending,
    finalNewline: row.final_newline == null ? null : Boolean(row.final_newline),
    format: row.format_json ? JSON.parse(row.format_json) : null,
    snapshotPath: row.snapshot_path,
    source: row.source,
    createdAt: row.created_at,
  };
}

function documentView(row) {
  if (!row) return null;
  return {
    documentId: row.id,
    id: row.id,
    projectId: row.project_id,
    relPath: row.rel_path,
    kind: row.kind,
    status: row.status,
    currentVersionId: row.current_version_id,
    currentVersionNumber: row.current_version_number,
    currentHash: row.current_hash,
    size: row.size,
    mtime: row.mtime,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sessionView(row) {
  if (!row) return null;
  return {
    sessionId: row.id,
    documentId: row.document_id,
    baseVersionId: row.base_version_id,
    initialVersionId: row.initial_version_id ?? row.base_version_id,
    mode: row.mode,
    dirty: Boolean(row.dirty),
    historyCursor: Number(row.history_cursor || 0),
    runId: row.run_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
  };
}

/**
 * M1 Document Core: stable document identity, version history, sessions,
 * snapshots, path rebinding and workspace confinement. It does not edit or
 * save document contents yet; those are M2/M3.
 */
export class DocumentService {
  constructor({
    db,
    projectId,
    root,
    now = () => Date.now(),
    maxTextBytes = 20 * 1024 * 1024,
    maxSnapshotBytes = 50 * 1024 * 1024,
  } = {}) {
    if (!db) throw new DocumentError('DB_REQUIRED', 'DocumentService 需要数据库连接。');
    if (!projectId) throw new DocumentError('PROJECT_REQUIRED', 'DocumentService 需要 projectId。');
    if (!root) throw new DocumentError('ROOT_REQUIRED', 'DocumentService 需要工作区根目录。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.now = now;
    this.maxTextBytes = maxTextBytes;
    this.maxSnapshotBytes = maxSnapshotBytes;
  }

  _transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }
  }

  _safePath(relPath) {
    return resolveWorkspaceFile(this.root, relPath);
  }

  _writeSnapshot(buffer, hash) {
    if (buffer.length > this.maxSnapshotBytes) return null;
    const relative = path.posix.join('documents', 'snapshots', hash);
    const absolute = path.join(this.root, '.startnight', relative);
    if (!existsSync(absolute)) atomicWriteFile(absolute, buffer);
    return relative;
  }

  _insertVersion(document, buffer, source, mtime = null, transactionId = null) {
    const hash = sha256(buffer);
    if (transactionId) {
      const existing = this.db.prepare(
        'SELECT * FROM document_versions WHERE transaction_id = ?',
      ).get(transactionId);
      if (existing) {
        if (existing.document_id !== document.id || existing.content_hash !== hash) {
          throw new DocumentError('VERSION_CONFLICT', '事务已有不同内容或不同文档的版本。');
        }
        return { version: existing, reused: true };
      }
    }
    const format = detectTextFormat(buffer);
    const number = Number(document.current_version_number || 0) + 1;
    const id = randomUUID();
    const at = this.now();
    const snapshotPath = this._writeSnapshot(buffer, hash);
    const formatJson = JSON.stringify({
      isText: format.isText,
      encoding: format.encoding,
      bom: format.bom,
      lineEnding: format.lineEnding,
      finalNewline: format.finalNewline,
    });
    this.db.prepare(`
      INSERT INTO document_versions
        (id, document_id, version_number, parent_version_id, content_hash, bytes,
         encoding, bom, line_ending, final_newline, format_json, snapshot_path, source, created_at,
         transaction_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      document.id,
      number,
      document.current_version_id || null,
      hash,
      buffer.length,
      format.encoding,
      format.bom ? 1 : 0,
      format.lineEnding,
      format.finalNewline == null ? null : (format.finalNewline ? 1 : 0),
      formatJson,
      snapshotPath,
      source,
      at,
      transactionId,
    );
    this.db.prepare(`
      UPDATE documents
      SET current_version_id = ?, current_version_number = ?, current_hash = ?,
          size = ?, mtime = ?, status = 'active', updated_at = ?
      WHERE id = ?
    `).run(
      id,
      number,
      hash,
      buffer.length,
      mtime ?? statSync(this._safePath(document.rel_path).absolute).mtimeMs,
      at,
      document.id,
    );
    return {
      version: this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(id),
      changed: true,
    };
  }

  _versionForContent(document, buffer, source) {
    const hash = sha256(buffer);
    const current = document.current_version_id
      ? this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(document.current_version_id)
      : null;
    if (current && current.content_hash === hash) return { version: current, changed: false };
    return this._insertVersion(document, buffer, source);
  }

  _findDocument(relPath) {
    return this.db.prepare(
      'SELECT * FROM documents WHERE project_id = ? AND rel_path = ?',
    ).get(this.projectId, relPath);
  }

  _documentById(documentId) {
    return this.db.prepare(
      'SELECT * FROM documents WHERE id = ? AND project_id = ?',
    ).get(documentId, this.projectId);
  }

  _ensureDocument(relPath, buffer, mtime) {
    const hash = sha256(buffer);
    const existing = this._findDocument(relPath);
    const kind = documentKind(relPath);
    const at = this.now();
    if (!existing) {
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO documents
          (id, project_id, rel_path, kind, current_version_id, current_version_number,
           current_hash, size, mtime, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, 'active', ?, ?)
      `).run(id, this.projectId, relPath, kind, hash, buffer.length, mtime, at, at);
      this.db.prepare(`
        INSERT INTO document_path_history (id, document_id, rel_path, from_at, to_at)
        VALUES (?, ?, ?, ?, NULL)
      `).run(randomUUID(), id, relPath, at);
      return this._documentById(id);
    }
    if (existing.status !== 'active') {
      this.db.prepare('UPDATE documents SET status = ?, updated_at = ? WHERE id = ?')
        .run('active', at, existing.id);
    }
    return this._documentById(existing.id);
  }

  open({ relPath, mode = 'read', runId = null } = {}) {
    const resolved = this._safePath(relPath);
    const stat = statSync(resolved.absolute);
    if (stat.size > this.maxTextBytes && documentKind(resolved.relPath) !== 'other') {
      // Binary documents may be large; text documents are bounded for reading.
      if (['text', 'markdown', 'code'].includes(documentKind(resolved.relPath))) {
        throw new DocumentError('DOCUMENT_TOO_LARGE', `文档超过 ${this.maxTextBytes} 字节限制。`);
      }
    }
    const buffer = readFileSync(resolved.absolute);
    const editable = isWritable(resolved.absolute);
    if (mode === 'edit' && !editable) {
      throw new DocumentError('DOCUMENT_READ_ONLY', '文件不可写。');
    }
    return this._transaction(() => {
      const document = this._ensureDocument(resolved.relPath, buffer, stat.mtimeMs);
      const { version, changed } = this._versionForContent(document, buffer, 'disk');
      const currentDocument = this._documentById(document.id);
      const sessionId = randomUUID();
      const at = this.now();
      this.db.prepare(`
        INSERT INTO document_sessions
          (id, document_id, base_version_id, initial_version_id, mode, dirty,
           history_cursor, run_id, created_at, updated_at, closed_at)
        VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NULL)
      `).run(sessionId, document.id, version.id, version.id, mode, runId ?? null, at, at);
      return {
        document: documentView(currentDocument),
        session: sessionView(this.db.prepare('SELECT * FROM document_sessions WHERE id = ?').get(sessionId)),
        version: versionView(version),
        changed,
        editable,
      };
    });
  }

  _session(sessionId) {
    const session = this.db.prepare('SELECT * FROM document_sessions WHERE id = ?').get(sessionId);
    if (!session || session.document_id == null) {
      throw new DocumentError('SESSION_NOT_FOUND', '找不到文档会话。');
    }
    const document = this._documentById(session.document_id);
    if (!document) throw new DocumentError('DOCUMENT_NOT_FOUND', '会话对应文档不存在。');
    return { session, document };
  }

  read(sessionId) {
    const { session, document } = this._session(sessionId);
    if (session.closed_at) throw new DocumentError('SESSION_CLOSED', '文档会话已关闭。');
    const resolved = this._safePath(document.rel_path);
    const buffer = readFileSync(resolved.absolute);
    const hash = sha256(buffer);
    const base = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(session.base_version_id);
    if (!base) throw new DocumentError('VERSION_NOT_FOUND', '会话基础版本不存在。');
    const format = detectTextFormat(buffer);
    const stale = hash !== base.content_hash;
    return {
      document: documentView(document),
      session: sessionView(session),
      baseVersion: versionView(base),
      observedHash: hash,
      observedBytes: buffer.length,
      observedMtime: statSync(resolved.absolute).mtimeMs,
      stale,
      editable: isWritable(resolved.absolute),
      format: {
        isText: format.isText,
        encoding: format.encoding,
        bom: format.bom,
        lineEnding: format.lineEnding,
        finalNewline: format.finalNewline,
      },
      content: format.isText && buffer.length <= this.maxTextBytes ? format.text : null,
    };
  }

  _formatFromVersion(version) {
    if (version?.format_json) {
      try { return JSON.parse(version.format_json); } catch { /* fall through */ }
    }
    return {
      isText: version?.encoding && version.encoding !== 'binary',
      encoding: version?.encoding || 'utf8',
      bom: Boolean(version?.bom),
      lineEnding: version?.line_ending || null,
      finalNewline: version?.final_newline == null ? null : Boolean(version.final_newline),
    };
  }

  _historyContent(session, seq) {
    if (seq === 0) {
      const initialId = session.initial_version_id || session.base_version_id;
      const version = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(initialId);
      if (!version?.snapshot_path) throw new DocumentError('UNDO_UNAVAILABLE', '初始版本没有可恢复快照。');
      return { version, buffer: readFileSync(path.join(this.root, '.startnight', version.snapshot_path)) };
    }
    const row = this.db.prepare(
      'SELECT * FROM document_session_history WHERE session_id = ? AND seq = ?',
    ).get(session.id, seq);
    if (!row?.snapshot_path) throw new DocumentError('UNDO_UNAVAILABLE', '该编辑历史没有可恢复快照。');
    const version = this.db.prepare('SELECT * FROM document_versions WHERE content_hash = ? ORDER BY created_at DESC LIMIT 1')
      .get(row.content_hash);
    return {
      version: version || { content_hash: row.content_hash, bytes: row.bytes },
      buffer: readFileSync(path.join(this.root, '.startnight', row.snapshot_path)),
    };
  }

  save({
    sessionId,
    content,
    expectedVersionId = null,
    expectedHash = null,
    transactionId = null,
    hooks = null,
    expectedIdentity = null,
    expectedSize = null,
    identitySupport = null,
    backupEvidence = null,
    replacementHooks = null,
    onDisplacedReady = null,
    onTempReady = null,
  } = {}) {
    const { session, document } = this._session(sessionId);
    if (session.closed_at) throw new DocumentError('SESSION_CLOSED', '文档会话已关闭。');
    if (session.mode !== 'edit') throw new DocumentError('DOCUMENT_READ_ONLY', '会话不是编辑模式。');
    const base = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(session.base_version_id);
    if (!base) throw new DocumentError('VERSION_NOT_FOUND', '会话基础版本不存在。');
    if (expectedVersionId && expectedVersionId !== base.id) {
      throw new DocumentError('VERSION_CONFLICT', '提案/编辑基于的版本已过期。');
    }
    if (expectedHash && expectedHash !== base.content_hash) {
      throw new DocumentError('VERSION_CONFLICT', '提案/编辑基于的内容 hash 已过期。');
    }
    const resolved = this._safePath(document.rel_path);
    const oldBuffer = readFileSync(resolved.absolute);
    if (sha256(oldBuffer) !== base.content_hash) {
      throw new DocumentError('EXTERNAL_CHANGE', '文件已被外部修改，请重新打开或先处理冲突。');
    }
    const format = this._formatFromVersion(base);
    let newBuffer;
    if (Buffer.isBuffer(content)) {
      newBuffer = content;
    } else if (format.isText) {
      newBuffer = normalizeTextForSave(content ?? '', format);
    } else {
      throw new DocumentError('UNSUPPORTED_CONTENT', '二进制文档必须提交 Buffer 内容。');
    }
    if (newBuffer.length > this.maxTextBytes && format.isText) {
      throw new DocumentError('DOCUMENT_TOO_LARGE', `文档超过 ${this.maxTextBytes} 字节限制。`);
    }
    const newHash = sha256(newBuffer);
    if (newHash === base.content_hash) {
      return {
        changed: false,
        version: versionView(base),
        session: sessionView(session),
      };
    }
    let replacement = null;
    if (transactionId) {
      replacement = this._linkAwayReplace({
        absolute: resolved.absolute,
        buffer: newBuffer,
        expectedHash: base.content_hash,
        expectedIdentity,
        expectedSize,
        transactionId,
        hooks: replacementHooks,
        onDisplacedReady,
        onTempReady,
      });
    } else {
      atomicReplace(resolved.absolute, newBuffer, base.content_hash, hooks);
      const writtenHash = sha256(readFileSync(resolved.absolute));
      if (writtenHash !== newHash) {
        try { atomicReplace(resolved.absolute, oldBuffer, writtenHash); } catch { /* keep evidence */ }
        throw new DocumentError('SAVE_VERIFY_FAILED', '保存后回读的文件 Hash 与预期不一致。');
      }
    }
    let version;
    let receiptId;
    try {
      version = this._transaction(() => {
        if (transactionId) {
          const intent = this.db.prepare(
            'SELECT id, document_id, status FROM edit_transactions WHERE id = ?',
          ).get(transactionId);
          if (!intent || intent.document_id !== document.id || intent.status !== 'saving') {
            throw new DocumentError('TRANSACTION_BINDING', 'Save Intent 与当前文档或状态不匹配。');
          }
        }
        const currentDocument = this._documentById(document.id);
        const inserted = this._insertVersion(currentDocument, newBuffer, 'save', Date.now(), transactionId).version;
        const at = this.now();
        const cursor = Number(session.history_cursor || 0);
        const nextSeq = cursor + 1;
        this.db.prepare('DELETE FROM document_session_history WHERE session_id = ? AND seq > ?')
          .run(sessionId, cursor);
        this.db.prepare(`
          INSERT INTO document_session_history
            (id, session_id, seq, content_hash, bytes, snapshot_path, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(randomUUID(), sessionId, nextSeq, newHash, newBuffer.length, inserted.snapshot_path, at);
        this.db.prepare(`
          UPDATE document_sessions
          SET base_version_id = ?, dirty = 0, history_cursor = ?, updated_at = ?
          WHERE id = ?
        `).run(inserted.id, nextSeq, at, sessionId);
        receiptId = randomUUID();
        this.db.prepare(`
          INSERT INTO document_save_receipts
            (id, session_id, document_id, version_id, content_hash, bytes, status,
             transaction_id, created_at, identity_support, backup_evidence,
             base_identity_hash, displaced_identity_hash, result_identity_hash)
          VALUES (?, ?, ?, ?, ?, ?, 'saved', ?, ?, ?, ?, ?, ?, ?)
        `).run(
          receiptId, sessionId, document.id, inserted.id, newHash, newBuffer.length,
          transactionId, at, identitySupport,
          backupEvidence,
          expectedIdentity ? identityHash(expectedIdentity) : null,
          replacement?.displacedIdentityHash ?? null,
          replacement?.resultIdentityHash ?? null,
        );
        return inserted;
      });
    } catch (error) {
      try {
        atomicReplace(resolved.absolute, oldBuffer, newHash);
      } catch (restoreError) {
        throw new DocumentError(
          'SAVE_RECOVERY_FAILED',
          `保存后数据库写入失败，且无法恢复旧文件：${error.message} / ${restoreError.message}`,
        );
      }
      throw new DocumentError('SAVE_FAILED', `保存事务失败，已恢复旧文件：${error.message}`);
    }
    return {
      changed: true,
      version: versionView(version),
      receiptId: receiptId ?? null,
      replacement,
      session: sessionView(this.db.prepare('SELECT * FROM document_sessions WHERE id = ?').get(sessionId)),
    };
  }

  /**
   * C3.1.4: complete a save whose file placement is already verified, without
   * touching the file again. Used only by recovery; idempotent by transaction.
   */
  completeSaveFromEvidence({
    transactionId,
    content,
    expectedHash,
    identitySupport = null,
    backupEvidence = null,
    baseIdentityHash = null,
    displacedIdentityHash = null,
    resultIdentityHash = null,
  }) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new DocumentError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (!['saving', 'save_failed'].includes(row.status)) {
      throw new DocumentError('TRANSACTION_STATE', `恢复不能完成该状态：${row.status}`);
    }
    if (!Buffer.isBuffer(content)) throw new DocumentError('UNSUPPORTED_CONTENT', '恢复内容必须是 Buffer。');
    if (sha256(content) !== row.working_content_hash || sha256(content) !== expectedHash) {
      throw new DocumentError('EXTERNAL_CHANGE', '工作副本内容与事务证据不一致。');
    }
    const existing = this.db.prepare(`
      SELECT * FROM document_save_receipts WHERE transaction_id = ? AND status = 'saved'
      ORDER BY created_at DESC LIMIT 1
    `).get(transactionId);
    if (existing) {
      return {
        changed: false,
        version: versionView(this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(existing.version_id)),
        receiptId: existing.id,
      };
    }
    const document = this._documentById(row.document_id);
    if (!document) throw new DocumentError('DOCUMENT_NOT_FOUND', '目标文档不存在。');
    const session = this.db.prepare('SELECT * FROM document_sessions WHERE id = ?').get(row.session_id);
    if (!session) throw new DocumentError('SESSION_NOT_FOUND', '文档会话不存在。');
    let receiptId = null;
    let version = null;
    this._transaction(() => {
      const intent = this.db.prepare(
        'SELECT id, document_id, status FROM edit_transactions WHERE id = ?',
      ).get(transactionId);
      if (!intent || intent.document_id !== document.id || !['saving', 'save_failed'].includes(intent.status)) {
        throw new DocumentError('TRANSACTION_BINDING', '恢复完成与事务状态不匹配。');
      }
      version = this._insertVersion(document, content, 'save', this.now(), transactionId).version;
      const at = this.now();
      const cursor = Number(session.history_cursor || 0);
      const nextSeq = cursor + 1;
      this.db.prepare('DELETE FROM document_session_history WHERE session_id = ? AND seq > ?')
        .run(session.id, cursor);
      this.db.prepare(`
        INSERT INTO document_session_history
          (id, session_id, seq, content_hash, bytes, snapshot_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), session.id, nextSeq, row.working_content_hash, content.length, version.snapshot_path, at);
      this.db.prepare(`
        UPDATE document_sessions
        SET base_version_id = ?, dirty = 0, history_cursor = ?, updated_at = ?
        WHERE id = ?
      `).run(version.id, nextSeq, at, session.id);
      receiptId = randomUUID();
      this.db.prepare(`
        INSERT INTO document_save_receipts
          (id, session_id, document_id, version_id, content_hash, bytes, status,
           transaction_id, created_at, identity_support, backup_evidence,
           base_identity_hash, displaced_identity_hash, result_identity_hash)
        VALUES (?, ?, ?, ?, ?, ?, 'saved', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        receiptId, session.id, document.id, version.id, row.working_content_hash,
        content.length, transactionId, at, identitySupport, backupEvidence,
        baseIdentityHash, displacedIdentityHash, resultIdentityHash,
      );
    });
    return { changed: true, version: versionView(version), receiptId };
  }

  /**
   * C3.1.3: move the target object into an exclusive displaced directory, then
   * place the new content with no-replace link. Never unlink the user path.
   */
  _linkAwayReplace({
    absolute,
    buffer,
    expectedHash,
    expectedIdentity = null,
    expectedSize = null,
    transactionId,
    hooks = null,
    onDisplacedReady = null,
    onTempReady = null,
  }) {
    const parent = path.join(this.root, '.startnight', 'displaced');
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const dir = path.join(parent, transactionId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const displacedPath = path.join(dir, 'original.bin');
    if (existsSync(displacedPath)) {
      throw new DocumentError('REPLACE_RECOVERY_REQUIRED', 'displaced 已存在，先处理旧证据。');
    }
    const targetDir = path.dirname(absolute);
    const targetStat = statSync(absolute);
    if ((targetStat.mode & 0o200) === 0) {
      throw new DocumentError('FILE_READ_ONLY', '目标文件是只读的，拒绝保存。');
    }
    const mode = targetStat.mode & 0o777;
    let moved = false;
    let linked = false;
    let restorable = false;
    let tempPath = null;
    let displacedIdentity = null;
    try {
      if (typeof hooks?.beforeRenameAway === 'function') {
        hooks.beforeRenameAway({ targetPath: absolute });
      }
      try {
        renameSync(absolute, displacedPath);
      } catch (error) {
        if (error.code === 'EXDEV') {
          throw new DocumentError('UNSUPPORTED_REPLACE', '跨卷替换不受支持。');
        }
        throw error;
      }
      moved = true;
      const targetFsync = fsyncDirectory(targetDir);
      const displacedFsync = fsyncDirectory(dir);
      if (typeof hooks?.afterRenameAway === 'function') {
        hooks.afterRenameAway({ targetPath: absolute, displacedPath });
      }
      const displacedStat = lstatSync(displacedPath);
      if (!displacedStat.isFile()) {
        throw new DocumentError(
          'REPLACE_NON_REGULAR',
          '被移走的对象不是普通文件；保留 displaced，进入人工恢复。',
        );
      }
      restorable = true;
      displacedIdentity = captureFileIdentity(displacedPath);
      const compared = expectedIdentity
        ? compareFileIdentity(expectedIdentity, displacedIdentity)
        : { match: displacedIdentity.contentHash === expectedHash, reason: 'content' };
      const sizeMatches = expectedSize == null
        || Number(displacedIdentity.size) === Number(expectedSize);
      if (!compared.match || !sizeMatches) {
        // An external object was at the target path. Move it back, never delete.
        try {
          if (typeof hooks?.beforeRestore === 'function') {
            hooks.beforeRestore({ targetPath: absolute, displacedPath });
          }
          linkSync(displacedPath, absolute);
          unlinkSync(displacedPath);
          fsyncDirectory(targetDir);
          fsyncDirectory(dir);
        } catch (restoreError) {
          if (restoreError.code === 'EEXIST') {
            throw new DocumentError('REPLACE_CONFLICT', '恢复外部文件时目标路径已被占用。');
          }
          throw new DocumentError('REPLACE_RECOVERY_REQUIRED', '无法恢复被移走的外部对象。');
        }
        throw new DocumentError(
          compared.reason === 'file-object-changed' ? 'FILE_IDENTITY_CHANGED' : 'EXTERNAL_CHANGE',
          compared.reason === 'file-object-changed'
            ? 'target 在替换前指向了另一个文件对象。'
            : 'target 在替换前内容已变化。',
        );
      }

      if (typeof onDisplacedReady === 'function') {
        onDisplacedReady({ displacedPath, displacedIdentity });
      }
      tempPath = `${absolute}.${transactionId}.startnight-tmp`;
      try { unlinkSync(tempPath); } catch { /* stale temp is private */ }
      const fd = openSync(tempPath, 'w', 0o600);
      try {
        writeSync(fd, buffer);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      try { chmodSync(tempPath, mode); } catch { /* best effort */ }
      const tempIdentity = captureFileIdentity(tempPath, { contentHash: sha256(buffer) });
      if (typeof onTempReady === 'function') {
        onTempReady({ tempPath, tempIdentity });
      }

      if (typeof hooks?.afterTempReady === 'function') {
        hooks.afterTempReady({ targetPath: absolute, tempPath });
      }
      if (typeof hooks?.beforeLinkTarget === 'function') {
        hooks.beforeLinkTarget({ targetPath: absolute, tempPath });
      }
      try {
        linkSync(tempPath, absolute);
        linked = true;
      } catch (linkError) {
        if (linkError.code === 'EEXIST') {
          throw new DocumentError('REPLACE_CONFLICT', 'target 在目标缺失窗口被外部创建。');
        }
        if (['EPERM', 'EXDEV', 'ENOTSUP', 'EINVAL'].includes(linkError.code)) {
          throw new DocumentError('UNSUPPORTED_REPLACE', '当前文件系统不支持安全放置。');
        }
        throw linkError;
      }
      fsyncDirectory(targetDir);
      if (typeof hooks?.afterLinkTarget === 'function') {
        hooks.afterLinkTarget({ targetPath: absolute, tempPath });
      }
      unlinkSync(tempPath);
      tempPath = null;
      fsyncDirectory(targetDir);

      const verifyBuffer = readFileSync(absolute);
      const verifyHash = sha256(verifyBuffer);
      if (verifyHash !== sha256(buffer)) {
        throw new DocumentError('SAVE_VERIFY_FAILED', '替换后回读内容与工作副本不一致。');
      }
      const resultIdentity = captureFileIdentity(absolute, { contentHash: verifyHash });
      const identityCompared = compareFileIdentity(tempIdentity, resultIdentity);
      if (!identityCompared.match) {
        throw new DocumentError('SAVE_VERIFY_FAILED', 'target 不是本次 temp 对象。');
      }
      if (typeof hooks?.afterPlacement === 'function') {
        hooks.afterPlacement({ targetPath: absolute, displacedPath });
      }
      return {
        displacedPath: path.relative(this.root, displacedPath),
        displacedIdentity,
        displacedIdentityHash: identityHash(displacedIdentity),
        resultIdentity,
        resultIdentityHash: identityHash(resultIdentity),
        dirFsync: targetFsync.ok && displacedFsync.ok ? 'ok' : 'unsupported',
      };
    } catch (error) {
      if (moved && restorable && !linked && !existsSync(absolute)) {
        try {
          linkSync(displacedPath, absolute);
          unlinkSync(displacedPath);
          fsyncDirectory(targetDir);
          fsyncDirectory(dir);
        } catch { /* keep displaced as evidence */ }
      }
      if (tempPath) {
        try { unlinkSync(tempPath); } catch { /* ignore */ }
      }
      throw error;
    }
  }

  _historyMax(sessionId) {
    const row = this.db.prepare(
      'SELECT COALESCE(MAX(seq), 0) AS seq FROM document_session_history WHERE session_id = ?',
    ).get(sessionId);
    return Number(row?.seq || 0);
  }

  undo(sessionId) {
    const { session } = this._session(sessionId);
    if (session.closed_at) throw new DocumentError('SESSION_CLOSED', '文档会话已关闭。');
    const cursor = Number(session.history_cursor || 0);
    if (cursor <= 0) throw new DocumentError('UNDO_EMPTY', '没有可撤销的编辑。');
    const next = cursor - 1;
    const { version, buffer } = this._historyContent(session, next);
    const at = this.now();
    this.db.prepare('UPDATE document_sessions SET history_cursor = ?, dirty = 1, updated_at = ? WHERE id = ?')
      .run(next, at, sessionId);
    const format = this._formatFromVersion(version);
    return {
      historyCursor: next,
      version: versionView(version),
      content: format.isText ? detectTextFormat(buffer).text : null,
      buffer,
    };
  }

  redo(sessionId) {
    const { session } = this._session(sessionId);
    if (session.closed_at) throw new DocumentError('SESSION_CLOSED', '文档会话已关闭。');
    const cursor = Number(session.history_cursor || 0);
    const max = this._historyMax(sessionId);
    if (cursor >= max) throw new DocumentError('REDO_EMPTY', '没有可重做的编辑。');
    const next = cursor + 1;
    const { version, buffer } = this._historyContent(session, next);
    const at = this.now();
    this.db.prepare('UPDATE document_sessions SET history_cursor = ?, dirty = ?, updated_at = ? WHERE id = ?')
      .run(next, next === max ? 0 : 1, at, sessionId);
    const format = this._formatFromVersion(version);
    return {
      historyCursor: next,
      version: versionView(version),
      content: format.isText ? detectTextFormat(buffer).text : null,
      buffer,
    };
  }

  snapshot(sessionId) {
    const { session, document } = this._session(sessionId);
    if (session.closed_at) throw new DocumentError('SESSION_CLOSED', '文档会话已关闭。');
    const base = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(session.base_version_id);
    if (!base) throw new DocumentError('VERSION_NOT_FOUND', '会话基础版本不存在。');
    if (base.snapshot_path) return versionView(base);
    const resolved = this._safePath(document.rel_path);
    const buffer = readFileSync(resolved.absolute);
    if (sha256(buffer) !== base.content_hash) {
      throw new DocumentError('SESSION_STALE', '磁盘内容已变化，拒绝静默快照；请重新打开或生成新版本。');
    }
    const snapshotPath = this._writeSnapshot(buffer, base.content_hash);
    if (!snapshotPath) throw new DocumentError('SNAPSHOT_TOO_LARGE', '文档超过快照大小限制。');
    this.db.prepare('UPDATE document_versions SET snapshot_path = ? WHERE id = ?')
      .run(snapshotPath, base.id);
    return versionView(this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(base.id));
  }

  versions(documentId) {
    const document = this._documentById(documentId);
    if (!document) throw new DocumentError('DOCUMENT_NOT_FOUND', '文档不存在。');
    return this.db.prepare(`
      SELECT * FROM document_versions WHERE document_id = ?
      ORDER BY version_number DESC
    `).all(documentId).map(versionView);
  }

  close(sessionId) {
    const { session } = this._session(sessionId);
    if (!session.closed_at) {
      const at = this.now();
      this.db.prepare('UPDATE document_sessions SET closed_at = ?, updated_at = ? WHERE id = ?')
        .run(at, at, sessionId);
    }
    return { sessionId, closed: true };
  }

  rebindPath(documentId, relPath) {
    const document = this._documentById(documentId);
    if (!document) throw new DocumentError('DOCUMENT_NOT_FOUND', '文档不存在。');
    const resolved = this._safePath(relPath);
    const other = this._findDocument(resolved.relPath);
    if (other && other.id !== documentId) {
      throw new DocumentError('PATH_IN_USE', '目标路径已绑定其他文档。');
    }
    const buffer = readFileSync(resolved.absolute);
    const hash = sha256(buffer);
    if (hash !== document.current_hash) {
      throw new DocumentError('REBIND_CONTENT_MISMATCH', '目标文件内容与文档当前版本不一致，拒绝静默改绑。');
    }
    return this._transaction(() => {
      const at = this.now();
      this.db.prepare(`
        UPDATE document_path_history SET to_at = ?
        WHERE document_id = ? AND to_at IS NULL
      `).run(at, documentId);
      this.db.prepare(`
        INSERT INTO document_path_history (id, document_id, rel_path, from_at, to_at)
        VALUES (?, ?, ?, ?, NULL)
      `).run(randomUUID(), documentId, resolved.relPath, at);
      this.db.prepare(`
        UPDATE documents SET rel_path = ?, kind = ?, status = 'active', updated_at = ?
        WHERE id = ?
      `).run(resolved.relPath, documentKind(resolved.relPath), at, documentId);
      return documentView(this._documentById(documentId));
    });
  }
}

export function createDocumentService(options) {
  return new DocumentService(options);
}

export { encodeText, sha256 as hashDocumentBuffer };
