import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { captureFileIdentity, identityHash } from './file-identity.js';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * B3.3: independent business-proof verification.
 *
 * It never trusts the Handler's success claim. It reads the durable
 * transaction, Version, Receipt, FileIdentity and the actual file bytes.
 */
export class ResultVerifier {
  constructor({ db, projectId, root, editService = null } = {}) {
    if (!db) throw new Error('ResultVerifier 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.editService = editService;
  }

  verify({ tool, args = {}, content = null } = {}) {
    if (tool === 'document.apply_edit') return this._apply(args, content);
    if (tool === 'document.verify_edit') return this._verifyRecord(args, content);
    if (tool === 'document.save') return this._save(args, content);
    return { status: 'verified', checks: [] };
  }

  _result(status, checks) {
    return {
      status,
      checks,
      verifiedAt: Date.now(),
    };
  }

  _transaction(id) {
    return this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(id);
  }

  _apply(args, content) {
    const row = this._transaction(args.transactionId ?? content?.transactionId);
    if (!row) return this._result('unknown', [{ name: 'transaction', ok: false, detail: '不存在' }]);
    if (['preparing', 'saving', 'save_failed'].includes(row.status)) {
      return this._result('recovery_required', [
        { name: 'transaction', ok: false, detail: row.status },
      ]);
    }
    if (!['applied', 'verified', 'saved'].includes(row.status)) {
      return this._result('verification_failed', [
        { name: 'transaction', ok: false, detail: row.status },
      ]);
    }
    const checks = [];
    const workingPath = row.working_snapshot_path
      ? path.join(this.root, '.startnight', row.working_snapshot_path)
      : null;
    if (!workingPath || !existsSync(workingPath)) {
      checks.push({ name: 'working_copy', ok: false, detail: '缺失' });
      return this._result('verification_incomplete', checks);
    }
    const workingHash = sha256(readFileSync(workingPath));
    checks.push({ name: 'working_hash', ok: workingHash === row.working_content_hash });
    const call = row.apply_tool_call_id
      ? this.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(row.apply_tool_call_id)
      : null;
    checks.push({
      name: 'apply_tool_call',
      ok: call?.status === 'succeeded',
      detail: call?.status ?? 'missing',
    });
    const ok = checks.every((check) => check.ok);
    return this._result(ok ? 'verified' : 'verification_failed', checks);
  }

  _verifyRecord(args, content) {
    const order = ['verified', 'verification_failed', 'verification_incomplete'];
    if (content?.status && order.includes(content.status)) {
      // Re-read the durable verification record rather than trusting content.
      const record = this.db.prepare(`
        SELECT status FROM edit_verifications
        WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1
      `).get(args.transactionId);
      if (!record) {
        return this._result('verification_incomplete', [
          { name: 'verification_record', ok: false, detail: 'missing' },
        ]);
      }
      // Content and durable record must agree. A handler claiming verified while
      // the durable record is missing/failed/different is not a success.
      if (content.status === 'verified') {
        if (record.status === 'verified') {
          return this._result('verified', [{ name: 'verification_record', ok: true }]);
        }
        if (record.status === 'failed') {
          return this._result('verification_failed', [
            { name: 'verification_record', ok: false, detail: 'failed' },
          ]);
        }
        return this._result('verification_incomplete', [
          { name: 'verification_record', ok: false, detail: record.status },
        ]);
      }
      if (content.status === 'verification_failed' && record.status === 'failed') {
        return this._result('verification_failed', [
          { name: 'verification_record', ok: false, detail: 'failed' },
        ]);
      }
      return this._result('verification_incomplete', [
        { name: 'verification_record', ok: false, detail: 'content/record mismatch' },
      ]);
    }
    return this._result('verification_incomplete', [
      { name: 'verification_record', ok: false, detail: 'missing' },
    ]);
  }

  _save(args, content) {
    const row = this._transaction(args.transactionId);
    if (!row) return this._result('unknown', [{ name: 'transaction', ok: false, detail: '不存在' }]);
    if (['saving', 'save_failed', 'verified', 'preparing'].includes(row.status)) {
      return this._result('recovery_required', [
        { name: 'transaction', ok: false, detail: row.status },
      ]);
    }
    if (row.status !== 'saved') {
      return this._result('verification_failed', [
        { name: 'transaction', ok: false, detail: row.status },
      ]);
    }
    const checks = [];
    const version = row.saved_version_id
      ? this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(row.saved_version_id)
      : null;
    checks.push({ name: 'version', ok: Boolean(version && version.content_hash === row.working_content_hash) });
    const receipt = this.db.prepare(`
      SELECT * FROM document_save_receipts
      WHERE transaction_id = ? AND status = 'saved'
      ORDER BY created_at DESC LIMIT 1
    `).get(row.id);
    if (!receipt) {
      checks.push({ name: 'receipt', ok: false, detail: 'missing' });
      return this._result('verification_incomplete', checks);
    }
    checks.push({ name: 'receipt', ok: true });
    const document = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(row.document_id);
    const targetPath = document ? path.join(this.root, document.rel_path) : null;
    if (!targetPath || !existsSync(targetPath)) {
      checks.push({ name: 'target_file', ok: false, detail: 'missing' });
      return this._result('verification_incomplete', checks);
    }
    const buffer = readFileSync(targetPath);
    const diskHash = sha256(buffer);
    checks.push({ name: 'file_hash', ok: diskHash === row.working_content_hash });
    checks.push({
      name: 'receipt_hash',
      ok: Boolean(receipt && receipt.content_hash === diskHash),
    });
    if (receipt?.result_identity_hash) {
      const actual = captureFileIdentity(targetPath, { contentHash: diskHash });
      checks.push({
        name: 'result_identity',
        ok: identityHash(actual) === receipt.result_identity_hash,
      });
    } else {
      checks.push({ name: 'result_identity', ok: false, detail: 'missing' });
    }
    const ok = checks.every((check) => check.ok);
    return this._result(ok ? 'verified' : 'verification_failed', checks);
  }
}

export function createResultVerifier(options) {
  return new ResultVerifier(options);
}
