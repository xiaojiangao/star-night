import { createHash } from 'node:crypto';

import { runInTransaction } from './transaction.js';
import { redactStructuredSecrets } from './secrets.js';

function hash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

/**
 * SEC-08: append-only hash chain. Each entry hashes the previous entry, so
 * deleting or editing an old row breaks verification at the next entry.
 */
export class AuditLog {
  constructor({ db, projectId }) {
    this.db = db;
    this.projectId = projectId;
  }

  append(action, payload = {}) {
    // The hash chain is read-then-write. Holding a write transaction across
    // both steps prevents two processes from sealing the same prev_hash.
    return runInTransaction(this.db, () => {
      const last = this.db.prepare(`
        SELECT seq, hash FROM audit_log
        WHERE project_id = ? ORDER BY seq DESC LIMIT 1
      `).get(this.projectId);
      const prevHash = last?.hash ?? 'GENESIS';
      const createdAt = Date.now();
      const safePayload = redactStructuredSecrets(payload);
      const body = JSON.stringify({ action, payload: safePayload });
      const seal = hash(`${prevHash}|${action}|${body}|${createdAt}`);
      this.db.prepare(`
        INSERT INTO audit_log (project_id, action, payload, prev_hash, hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(this.projectId, action, body, prevHash, seal, createdAt);
      return { seq: last ? last.seq + 1 : 1, hash: seal };
    });
  }

  entries({ limit = 200 } = {}) {
    return this.db.prepare(`
      SELECT seq, action, payload, prev_hash, hash, created_at
      FROM audit_log WHERE project_id = ? ORDER BY seq ASC LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      seq: row.seq,
      action: row.action,
      payload: redactStructuredSecrets(safeParse(row.payload, {})),
      prevHash: row.prev_hash,
      hash: row.hash,
      createdAt: row.created_at,
    }));
  }

  verify() {
    return verifyAuditChain(this.db, this.projectId);
  }
}

export function verifyAuditChain(db, projectId) {
  const rows = db.prepare(`
    SELECT seq, action, payload, prev_hash, hash, created_at
    FROM audit_log WHERE project_id = ? ORDER BY seq ASC
  `).all(projectId);
  let previous = 'GENESIS';
  for (const row of rows) {
    if (row.prev_hash !== previous) {
      return {
        valid: false,
        count: rows.length,
        brokenAt: row.seq,
        reason: 'prev_hash 与上一条记录不一致',
      };
    }
    const expected = hash(`${previous}|${row.action}|${row.payload}|${row.created_at}`);
    if (expected !== row.hash) {
      return {
        valid: false,
        count: rows.length,
        brokenAt: row.seq,
        reason: '记录内容被修改',
      };
    }
    previous = row.hash;
  }
  return { valid: true, count: rows.length, brokenAt: null, reason: null };
}

export function exportAuditLog(db, projectId) {
  return {
    schemaVersion: 1,
    projectId,
    verification: verifyAuditChain(db, projectId),
    entries: new AuditLog({ db, projectId }).entries({ limit: 10000 }),
  };
}

function safeParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
