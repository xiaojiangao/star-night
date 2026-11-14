function parseJson(value) {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Interaction kernel (M0-A): a session is the ordered view of Query Runs for a
 * project. This is enough to restore the conversation after a reload without
 * building a second message store; the Run log stays the source of truth.
 */
export class SessionService {
  constructor({ db, projectId }) {
    if (!db) throw new Error('SessionService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
  }

  recent({ limit = 10, since = 0 } = {}) {
    const rows = this.db.prepare(`
      SELECT id, question, model, status, answer, verification, claims, assumption,
             started_at, finished_at
      FROM runs
      WHERE project_id = ? AND started_at >= ?
      ORDER BY started_at DESC
      LIMIT ?
    `).all(this.projectId, Number(since) || 0, Math.min(Math.max(Number(limit) || 10, 1), 50));

    return rows.reverse().map((row) => ({
      id: row.id,
      question: row.question,
      model: row.model,
      status: row.status,
      answer: row.answer,
      verification: parseJson(row.verification),
      claims: parseJson(row.claims),
      assumption: row.assumption,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    }));
  }

  pendingClarifications({ limit = 5 } = {}) {
    return this.db.prepare(`
      SELECT * FROM clarifications
      WHERE project_id = ? AND status = 'pending'
      ORDER BY created_at DESC LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      id: row.id,
      question: row.question,
      card: parseJson(row.card),
      status: row.status,
      createdAt: row.created_at,
    })).reverse();
  }

  count() {
    return this.db.prepare(
      'SELECT COUNT(*) AS count FROM runs WHERE project_id = ?',
    ).get(this.projectId).count;
  }
}

export function createSessionService(options) {
  return new SessionService(options);
}
