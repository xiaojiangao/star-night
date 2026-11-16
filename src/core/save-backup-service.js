import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';

import {
  identityFromRow,
  identityFromStat,
  compareFileIdentity,
} from './file-identity.js';
import { runInTransaction } from './transaction.js';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function stableEqual(a, b) {
  return a.size === b.size
    && a.mtimeNs === b.mtimeNs
    && a.ctimeNs === b.ctimeNs
    && a.dev === b.dev
    && a.ino === b.ino;
}

/**
 * File fsync does not persist a newly linked directory entry. Directory fsync
 * is best-effort: Windows cannot fsync a directory, so the evidence records
 * `dir_fsync = 'unsupported'` instead of pretending it succeeded.
 */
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

export class SaveBackupError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SaveBackupError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new SaveBackupError(code, message, details);
}

/**
 * C3.1.2: backup from the verified handle, before the Save Approval is
 * consumed. The backup is not a filesystem snapshot; its evidence level is
 * `content-verified`.
 */
export class SaveBackupService {
  constructor({
    db,
    projectId,
    root,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
  }) {
    if (!db) throw new Error('SaveBackupService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.now = now;
    this.idFactory = idFactory;
  }

  prepare({ transactionId, hooks = null } = {}) {
    const row = this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(transactionId);
    if (!row) fail('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (row.status !== 'verified') {
      fail('TRANSACTION_NOT_VERIFIED', '只有已验证事务可以准备备份。');
    }
    const document = this.db.prepare(
      'SELECT * FROM documents WHERE id = ?',
    ).get(row.document_id);
    if (!document) fail('DOCUMENT_NOT_FOUND', '备份目标文档不存在。');

    const reusable = this._reusableBackup(row);
    if (reusable) return reusable;

    const adopted = this._adoptOrphan(row);
    if (adopted) return adopted;

    const absolute = path.join(this.root, document.rel_path);
    const id = this.idFactory();
    const at = this.now();
    let fd = null;
    try {
      fd = openSync(absolute, 'r');
      const before = fstatSync(fd, { bigint: true });
      if ((Number(before.mode) & 0o200) === 0) {
        fail('FILE_READ_ONLY', '目标文件是只读的，拒绝保存。');
      }
      const expected = identityFromRow(row, 'base');
      const actual = identityFromStat(before, {
        contentHash: row.base_content_hash,
        path: document.rel_path,
        capturedAt: at,
      });
      if (expected) {
        const compared = compareFileIdentity(expected, actual);
        if (!compared.match) {
          fail(
            compared.reason === 'file-object-changed' ? 'FILE_IDENTITY_CHANGED' : 'EXTERNAL_CHANGE',
            compared.reason === 'file-object-changed'
              ? '备份目标路径指向了另一个文件对象。'
              : '备份目标内容与审批绑定的基础内容不一致。',
          );
        }
      }
      if (row.base_content_hash && actual.contentHash !== row.base_content_hash) {
        fail('EXTERNAL_CHANGE', '备份目标内容与审批绑定的基础内容不一致。');
      }

      const buffer = readFileSync(fd);
      if (typeof hooks?.afterRead === 'function') hooks.afterRead({ buffer });
      const after = fstatSync(fd, { bigint: true });
      if (!stableEqual(before, after) || buffer.length !== Number(before.size)) {
        fail('EXTERNAL_CHANGE', '读取期间文件发生变化，备份无效。');
      }
      if (row.base_size != null && buffer.length !== Number(row.base_size)) {
        fail('EXTERNAL_CHANGE', '读取长度与审批绑定的基础长度不一致。');
      }
      const contentHash = sha256(buffer);
      if (contentHash !== row.base_content_hash) {
        fail('EXTERNAL_CHANGE', '备份内容 Hash 与审批绑定的基础 Hash 不一致。');
      }

      // No writable handle is kept; the read-only handle is closed before the
      // backup is linked to its final name.
      closeSync(fd);
      fd = null;

      const dir = path.join(this.root, '.startnight', 'save-backups', transactionId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const finalPath = path.join(dir, `${contentHash}.bin`);
      const tempPath = path.join(dir, `.${contentHash}.${process.pid}.${id}.tmp`);
      const out = openSync(tempPath, 'w', 0o600);
      try {
        writeSync(out, buffer);
        fsyncSync(out);
      } finally {
        closeSync(out);
      }
      try {
        linkSync(tempPath, finalPath);
      } catch (error) {
        if (error.code !== 'EEXIST') {
          if (['EPERM', 'EXDEV', 'ENOTSUP', 'EINVAL'].includes(error.code)) {
            fail('UNSUPPORTED_REPLACE', '当前文件系统不支持安全备份放置。');
          }
          throw error;
        }
        const existingHash = sha256(readFileSync(finalPath));
        if (existingHash !== contentHash) {
          fail('SAVE_BACKUP_CONFLICT', '备份目标已存在且内容不一致。');
        }
      }
      const fsyncAfterLink = fsyncDirectory(dir);
      try {
        unlinkSync(tempPath);
      } catch { /* ignore */ }
      const fsyncAfterUnlink = fsyncDirectory(dir);
      const dirFsync = fsyncAfterLink.ok && fsyncAfterUnlink.ok ? 'ok' : 'unsupported';
      const dirFsyncError = fsyncAfterLink.error || fsyncAfterUnlink.error || null;

      if (typeof hooks?.afterBackupWrite === 'function') {
        hooks.afterBackupWrite({ finalPath });
      }
      const verifyBuffer = readFileSync(finalPath);
      const verifyHash = sha256(verifyBuffer);
      if (verifyHash !== contentHash || verifyBuffer.length !== buffer.length) {
        fail('SAVE_BACKUP_CORRUPT', '备份写入后回读校验失败。');
      }

      this._transaction(() => {
        this.db.prepare(`
          INSERT INTO file_save_backups
            (id, transaction_id, document_id, content_hash, evidence,
             source_scheme, source_file_id, backup_path, bytes, created_at,
             status, failure_reason, base_identity_hash, base_content_hash,
             backup_hash, updated_at, dir_fsync, dir_fsync_error, recovered)
          VALUES (?, ?, ?, ?, 'content-verified', ?, ?, ?, ?, ?, 'ready', NULL, ?, ?, ?, ?, ?, ?, 0)
        `).run(
          id, transactionId, row.document_id, contentHash,
          actual.scheme, actual.fileId ?? null,
          path.relative(this.root, finalPath), buffer.length, at,
          row.base_identity_hash ?? null, row.base_content_hash,
          contentHash, at, dirFsync, dirFsyncError,
        );
        this.db.prepare(
          "UPDATE edit_transactions SET backup_evidence = 'content-verified' WHERE id = ?",
        ).run(transactionId);
      });
      return this.get(id);
    } catch (error) {
      this._recordFailure({
        id,
        transactionId,
        documentId: row.document_id,
        baseContentHash: row.base_content_hash,
        baseIdentityHash: row.base_identity_hash ?? null,
        reason: error.message,
      });
      throw error;
    } finally {
      if (fd != null) {
        try { closeSync(fd); } catch { /* ignore */ }
      }
    }
  }

  /**
   * Re-verify a ready backup before it is used as recovery evidence.
   */
  verify(id) {
    const row = this.db.prepare(
      'SELECT * FROM file_save_backups WHERE id = ?',
    ).get(id);
    if (!row) fail('BACKUP_NOT_FOUND', '备份记录不存在。');
    if (row.status !== 'ready') fail('BACKUP_NOT_READY', `备份状态不是 ready：${row.status}`);
    const absolute = path.join(this.root, row.backup_path);
    if (!existsSync(absolute)) fail('BACKUP_MISSING', '备份文件不存在。');
    const buffer = readFileSync(absolute);
    const hash = sha256(buffer);
    if (hash !== row.content_hash || hash !== row.backup_hash || buffer.length !== Number(row.bytes)) {
      fail('BACKUP_CORRUPT', '备份文件与记录不一致。');
    }
    return this._view(row);
  }

  get(id) {
    const row = this.db.prepare(
      'SELECT * FROM file_save_backups WHERE id = ?',
    ).get(id);
    if (!row) fail('BACKUP_NOT_FOUND', '备份记录不存在。');
    return this._view(row);
  }

  abandon(id, reason = '保存意图未提交') {
    const row = this.db.prepare(
      'SELECT * FROM file_save_backups WHERE id = ?',
    ).get(id);
    if (!row || row.status !== 'ready') return null;
    this.db.prepare(`
      UPDATE file_save_backups
      SET status = 'abandoned', failure_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(reason, this.now(), id);
    return this.get(id);
  }

  _reusableBackup(row) {
    const existing = this.db.prepare(`
      SELECT * FROM file_save_backups
      WHERE transaction_id = ? AND status = 'ready'
      ORDER BY created_at DESC LIMIT 1
    `).get(row.id);
    if (!existing) return null;
    if (this._isValidFor(existing, row)) return this._view(existing);
    // The record no longer matches this transaction's binding: do not reuse,
    // and quarantine the old file so orphan adoption cannot resurrect it.
    const absolute = path.join(this.root, existing.backup_path);
    if (existsSync(absolute)) {
      const quarantine = path.join(
        path.dirname(absolute),
        `quarantine-${this.idFactory()}.bin`,
      );
      try { renameSync(absolute, quarantine); } catch { /* keep in place */ }
    }
    this.db.prepare(`
      UPDATE file_save_backups
      SET status = 'superseded', failure_reason = 'reuse-validation-failed', updated_at = ?
      WHERE id = ? AND status = 'ready'
    `).run(this.now(), existing.id);
    return null;
  }

  _isValidFor(existing, row) {
    if (existing.evidence !== 'content-verified') return false;
    if (existing.base_content_hash !== row.base_content_hash) return false;
    if (existing.base_identity_hash !== (row.base_identity_hash ?? null)) return false;
    const absolute = path.join(this.root, existing.backup_path);
    if (!existsSync(absolute)) return false;
    const buffer = readFileSync(absolute);
    const hash = sha256(buffer);
    if (hash !== existing.content_hash || hash !== row.base_content_hash) return false;
    if (buffer.length !== Number(existing.bytes)) return false;
    if (row.base_size != null && buffer.length !== Number(row.base_size)) return false;
    return true;
  }

  /**
   * Crash between `link(temp → final)` and the DB ready row: adopt the file
   * only when its hash/length match the transaction binding; otherwise move it
   * to quarantine and record failure. File existence alone is never enough.
   */
  _adoptOrphan(row) {
    const dir = path.join(this.root, '.startnight', 'save-backups', row.id);
    const finalPath = path.join(dir, `${row.base_content_hash}.bin`);
    if (!existsSync(finalPath)) return null;
    const buffer = readFileSync(finalPath);
    const hash = sha256(buffer);
    const lengthOk = row.base_size == null || buffer.length === Number(row.base_size);
    if (hash !== row.base_content_hash || !lengthOk) {
      const quarantine = path.join(dir, `quarantine-${this.idFactory()}.bin`);
      try { renameSync(finalPath, quarantine); } catch { /* keep in place */ }
      this._recordFailure({
        id: this.idFactory(),
        transactionId: row.id,
        documentId: row.document_id,
        baseContentHash: row.base_content_hash,
        baseIdentityHash: row.base_identity_hash ?? null,
        reason: 'orphan backup does not match transaction binding (quarantined)',
      });
      return null;
    }
    const id = this.idFactory();
    const now = this.now();
    this._transaction(() => {
      this.db.prepare(`
        INSERT INTO file_save_backups
          (id, transaction_id, document_id, content_hash, evidence,
           source_scheme, source_file_id, backup_path, bytes, created_at,
           status, failure_reason, base_identity_hash, base_content_hash,
           backup_hash, updated_at, dir_fsync, dir_fsync_error, recovered)
        VALUES (?, ?, ?, ?, 'content-verified', ?, ?, ?, ?, ?, 'ready', NULL, ?, ?, ?, ?, 'unknown', NULL, 1)
      `).run(
        id, row.id, row.document_id, hash,
        row.base_identity_scheme ?? 'hash-only', row.base_file_id ?? null,
        path.relative(this.root, finalPath), buffer.length, now,
        row.base_identity_hash ?? null, row.base_content_hash, hash, now,
      );
      this.db.prepare(
        "UPDATE edit_transactions SET backup_evidence = 'content-verified' WHERE id = ?",
      ).run(row.id);
    });
    return this.get(id);
  }

  _recordFailure({ id, transactionId, documentId, baseContentHash, baseIdentityHash, reason }) {
    try {
      this._transaction(() => {
        this.db.prepare(`
          INSERT INTO file_save_backups
            (id, transaction_id, document_id, content_hash, evidence,
             source_scheme, source_file_id, backup_path, bytes, created_at,
             status, failure_reason, base_identity_hash, base_content_hash,
             backup_hash, updated_at, dir_fsync, dir_fsync_error, recovered)
          VALUES (?, ?, ?, '', 'content-verified', NULL, NULL, '', 0, ?,
                  'failed', ?, ?, ?, NULL, ?, NULL, NULL, 0)
        `).run(
          id, transactionId, documentId, this.now(),
          reason, baseIdentityHash, baseContentHash, this.now(),
        );
      });
    } catch {
      // The original failure remains the primary error.
    }
  }

  _transaction(fn) {
    return runInTransaction(this.db, fn);
  }

  _view(row) {
    return {
      id: row.id,
      transactionId: row.transaction_id,
      documentId: row.document_id,
      contentHash: row.content_hash,
      evidence: row.evidence,
      sourceScheme: row.source_scheme,
      sourceFileId: row.source_file_id,
      backupPath: row.backup_path,
      bytes: row.bytes,
      createdAt: row.created_at,
      status: row.status,
      failureReason: row.failure_reason,
      baseIdentityHash: row.base_identity_hash,
      baseContentHash: row.base_content_hash,
      backupHash: row.backup_hash,
      dirFsync: row.dir_fsync ?? null,
      dirFsyncError: row.dir_fsync_error ?? null,
      recovered: row.recovered === 1,
      identitySupport: row.source_scheme === 'hash-only' ? 'hash-only' : 'strong',
    };
  }
}

export function createSaveBackupService(options) {
  return new SaveBackupService(options);
}
