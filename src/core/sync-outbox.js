import { randomUUID } from 'node:crypto';

/**
 * Outbound sync operations. Sync-ready writes enqueue an op in the same
 * transaction as the entity change, so a crash cannot leave "entity written,
 * op lost". `seq` is monotonic and defines per-project order.
 */
export class SyncOutbox {
  constructor({ db, projectId }) {
    if (!db) throw new Error('SyncOutbox 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
  }

  enqueue({
    entityType,
    entityId,
    op,
    payload = {},
    stateVersion = 1,
  }) {
    if (!entityType || !entityId || !op) {
      throw new Error('sync op 需要 entityType / entityId / op。');
    }
    const result = this.db.prepare(`
      INSERT INTO sync_ops
        (op_id, project_id, entity_type, entity_id, op, payload, state_version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      this.projectId,
      entityType,
      entityId,
      op,
      JSON.stringify(payload),
      stateVersion,
      Date.now(),
    );
    return Number(result.lastInsertRowid);
  }

  pending(limit = 200) {
    return this.db.prepare(`
      SELECT * FROM sync_ops
      WHERE project_id = ? AND synced_at IS NULL
      ORDER BY seq ASC
      LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      seq: row.seq,
      opId: row.op_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      op: row.op,
      payload: safeParse(row.payload),
      stateVersion: row.state_version,
      createdAt: row.created_at,
    }));
  }

  markSynced(seq) {
    this.db.prepare(`
      UPDATE sync_ops SET synced_at = ?
      WHERE seq = ? AND project_id = ? AND synced_at IS NULL
    `).run(Date.now(), seq, this.projectId);
  }

  countPending() {
    return this.db.prepare(`
      SELECT COUNT(*) AS count FROM sync_ops
      WHERE project_id = ? AND synced_at IS NULL
    `).get(this.projectId).count;
  }
}

function safeParse(value) {
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}
