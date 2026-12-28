import { redactSecrets, redactStructuredSecrets } from './secrets.js';

export function withTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

export function enqueueOutboxEvent(db, {
  projectId = null,
  topic,
  payload = {},
  dedupeKey = null,
}) {
  payload = redactStructuredSecrets(payload);
  if (dedupeKey) {
    const existing = db.prepare(`
      SELECT id FROM outbox_events
      WHERE project_id = ? AND dedupe_key = ?
      LIMIT 1
    `).get(projectId, dedupeKey);
    if (existing) return Number(existing.id);
    const result = db.prepare(`
      INSERT OR IGNORE INTO outbox_events
        (project_id, topic, payload, status, dedupe_key, created_at)
      VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(projectId, topic, JSON.stringify(payload), dedupeKey, Date.now());
    if (Number(result.changes) === 1) return Number(result.lastInsertRowid);
    const raced = db.prepare(`
      SELECT id FROM outbox_events
      WHERE project_id = ? AND dedupe_key = ?
      LIMIT 1
    `).get(projectId, dedupeKey);
    return raced ? Number(raced.id) : null;
  }
  const result = db.prepare(`
    INSERT INTO outbox_events (project_id, topic, payload, status, created_at)
    VALUES (?, ?, ?, 'pending', ?)
  `).run(projectId, topic, JSON.stringify(payload), Date.now());
  return Number(result.lastInsertRowid);
}

export class OutboxService {
  constructor({ db, projectId }) {
    if (!db) throw new Error('OutboxService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
  }

  enqueue({ topic, payload = {} }) {
    return enqueueOutboxEvent(this.db, {
      projectId: this.projectId,
      topic,
      payload,
    });
  }

  pending(limit = 100) {
    return this.db.prepare(`
      SELECT * FROM outbox_events
      WHERE project_id = ? AND status = 'pending'
      ORDER BY id ASC
      LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      id: row.id,
      topic: row.topic,
      payload: redactStructuredSecrets(safeParse(row.payload)),
      attempts: row.attempts,
      createdAt: row.created_at,
    }));
  }

  markPublished(id) {
    this.db.prepare(`
      UPDATE outbox_events
      SET status = 'published', published_at = ?, last_error = NULL
      WHERE id = ? AND status = 'pending'
    `).run(Date.now(), id);
  }

  markFailed(id, error) {
    this.db.prepare(`
      UPDATE outbox_events
      SET attempts = attempts + 1, last_error = ?
      WHERE id = ? AND status = 'pending'
    `).run(redactSecrets(String(error)).slice(0, 1000), id);
  }
}

function safeParse(value) {
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}
