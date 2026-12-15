import {
  OutboxService,
  enqueueOutboxEvent,
  withTransaction,
} from './outbox.js';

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
 * MessageBus is the event spine. With a database it uses a transactional
 * outbox: events are enqueued first, delivered to subscribers, then recorded in
 * bus_events and marked published. Pending rows survive a crash and can be
 * relayed later.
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
    this.outbox = db ? new OutboxService({ db, projectId }) : null;
  }

  subscribe(handler) {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  publish(type, payload = {}, { dedupeKey = null } = {}) {
    validate(type, payload);
    const event = {
      type,
      ...payload,
      taint: payload.taint ?? 'trusted',
      at: Date.now(),
    };

    if (!this.db) {
      this._remember(event);
      this._notify(event);
      return event;
    }

    enqueueOutboxEvent(this.db, {
      projectId: this.projectId,
      topic: type,
      payload,
      dedupeKey,
    });
    this.relayPending();
    return event;
  }

  /** Deliver pending outbox rows in id order, exactly once per row. */
  relayPending({ limit = 100 } = {}) {
    if (!this.outbox) return 0;
    const pending = this.outbox.pending(limit);
    let delivered = 0;

    for (const row of pending) {
      const payload = row.payload || {};
      const eventKey = String(row.id);
      const event = {
        eventId: eventKey,
        type: row.topic,
        ...payload,
        taint: payload.taint ?? 'trusted',
        at: row.createdAt,
      };
      const alreadyDelivered = this.db.prepare(`
        SELECT 1 AS found FROM bus_events
        WHERE project_id = ? AND event_key = ?
        LIMIT 1
      `).get(this.projectId, eventKey);
      if (alreadyDelivered) {
        // M0-C 消息幂等：重放已消费事件时不再通知订阅者。
        this.outbox.markPublished(row.id);
        continue;
      }
      try {
        this._notify(event);
        withTransaction(this.db, () => {
          this.db.prepare(`
            INSERT INTO bus_events
              (project_id, run_id, trace_id, type, payload, taint, event_key, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            this.projectId,
            payload.runId ?? null,
            payload.traceId ?? payload.runId ?? null,
            row.topic,
            JSON.stringify(payload),
            event.taint,
            eventKey,
            row.createdAt,
          );
          this.outbox.markPublished(row.id);
        });
        this._remember(event);
        delivered += 1;
      } catch (err) {
        this.outbox.markFailed(row.id, err.message);
      }
    }
    return delivered;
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

  _remember(event) {
    this.events.push(event);
    if (this.events.length > this.maxEvents) this.events.shift();
  }

  _notify(event) {
    for (const handler of this.subscribers) {
      handler(event);
    }
  }
}

export function createMessageBus(options = {}) {
  return new MessageBus(options);
}
