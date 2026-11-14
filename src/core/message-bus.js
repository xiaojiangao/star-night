const TYPE_PATTERN = /^[a-z][a-z0-9]*(\.[a-z0-9]+)+$/;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const TAINTS = new Set(['trusted', 'untrusted', 'mixed']);

function validate(type, payload) {
  if (typeof type !== 'string' || !TYPE_PATTERN.test(type)) {
    throw new Error(`消息类型不合法：${type}`);
  }
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('消息 payload 必须是对象。');
  }
  const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new Error(`消息超过 ${MAX_PAYLOAD_BYTES} 字节上限。`);
  }
  if (payload.taint != null && !TAINTS.has(payload.taint)) {
    throw new Error(`未知 taint：${payload.taint}`);
  }
}

/**
 * MessageBus is the in-process event spine, optionally backed by the project
 * database. Persisted events carry schema-validated type, run/trace ids and a
 * taint label, and can be replayed after a restart.
 */
export class MessageBus {
  constructor({
    db = null,
    projectId = null,
    maxEvents = 500,
  } = {}) {
    this.db = db;
    this.projectId = projectId;
    this.subscribers = new Set();
    this.events = [];
    this.maxEvents = maxEvents;
  }

  subscribe(handler) {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  publish(type, payload = {}) {
    validate(type, payload);
    const event = {
      type,
      ...payload,
      taint: payload.taint ?? 'trusted',
      at: Date.now(),
    };
    this.events.push(event);
    if (this.events.length > this.maxEvents) this.events.shift();

    if (this.db) {
      try {
        this.db.prepare(`
          INSERT INTO bus_events
            (project_id, run_id, trace_id, type, payload, taint, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          this.projectId,
          payload.runId ?? null,
          payload.traceId ?? payload.runId ?? null,
          type,
          JSON.stringify(payload),
          event.taint,
          event.at,
        );
      } catch {
        // Persistence is best-effort in M0-A; M0-B moves it into the outbox.
      }
    }

    for (const handler of this.subscribers) {
      try {
        handler(event);
      } catch {
        // A broken subscriber must not break the run.
      }
    }
    return event;
  }

  history() {
    return [...this.events];
  }

  replay({ runId = null, limit = 200 } = {}) {
    if (!this.db) return this.history();
    const rows = runId
      ? this.db.prepare(`
          SELECT * FROM bus_events
          WHERE project_id = ? AND run_id = ?
          ORDER BY id ASC
          LIMIT ?
        `).all(this.projectId, runId, limit)
      : this.db.prepare(`
          SELECT * FROM bus_events
          WHERE project_id = ?
          ORDER BY id ASC
          LIMIT ?
        `).all(this.projectId, limit);

    return rows.map((row) => {
      let payload = {};
      try {
        payload = JSON.parse(row.payload || '{}');
      } catch {
        payload = {};
      }
      return {
        type: row.type,
        ...payload,
        runId: row.run_id,
        traceId: row.trace_id,
        taint: row.taint,
        at: row.created_at,
      };
    });
  }
}

export function createMessageBus(options = {}) {
  return new MessageBus(options);
}
