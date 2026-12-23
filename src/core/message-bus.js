import { redactStructuredSecrets } from './secrets.js';
import {
  OutboxService,
  enqueueOutboxEvent,
  withTransaction,
} from './outbox.js';
import { runInTransaction } from './transaction.js';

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
 * outbox with AT-LEAST-ONCE delivery:
 *   1. subscribers are notified;
 *   2. bus_events and the published mark are written in a transaction.
 * If step 2 fails after a subscriber already ran, the outbox row stays pending
 * and a retry notifies the subscriber again. Side-effecting subscribers must
 * be idempotent on event.eventId; use createIdempotentConsumer() for DB-backed
 * consumers.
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
    this.localSequence = 0;
  }

  subscribe(handler) {
    this.subscribers.add(handler);
    return () => this.subscribers.delete(handler);
  }

  publish(type, payload = {}, { dedupeKey = null } = {}) {
    payload = redactStructuredSecrets(payload);
    validate(type, payload);
    const event = {
      type,
      ...payload,
      taint: payload.taint ?? 'trusted',
      at: Date.now(),
    };

    if (!this.db) {
      this.localSequence += 1;
      const local = {
        ...event,
        eventId: event.eventId ?? `local-${this.localSequence}`,
      };
      this._remember(local);
      this._notify(local);
      return local;
    }

    const outboxId = enqueueOutboxEvent(this.db, {
      projectId: this.projectId,
      topic: type,
      payload,
      dedupeKey,
    });
    this.relayPending();
    return {
      ...event,
      eventId: outboxId == null ? null : String(outboxId),
    };
  }

  /**
   * Deliver pending outbox rows in id order. Delivery is AT-LEAST-ONCE: if the
   * post-notify transaction fails, the row stays pending and subscribers are
   * notified again on retry. Deduplicate side effects on event.eventId.
   */
  relayPending({ limit = 100 } = {}) {
    if (!this.outbox) return 0;
    const pending = this.outbox.pending(limit);
    let delivered = 0;

    for (const row of pending) {
      const payload = row.payload || {};
      const eventKey = String(row.id);
      const event = {
        type: row.topic,
        ...payload,
        eventId: eventKey,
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
        payload = redactStructuredSecrets(JSON.parse(row.payload || '{}'));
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

function isThenable(value) {
  return value != null
    && (typeof value === 'object' || typeof value === 'function')
    && typeof value.then === 'function';
}

function isAsyncFunction(value) {
  if (typeof value !== 'function') return false;
  const tag = Object.prototype.toString.call(value);
  return tag === '[object AsyncFunction]' || tag === '[object AsyncGeneratorFunction]';
}

function asyncConsumerError(message, handlerInvoked) {
  const error = new Error(message);
  error.code = 'CONSUMER_ASYNC_UNSUPPORTED';
  error.handlerInvoked = handlerInvoked;
  return error;
}

/**
 * Wrap a subscriber so its DB-backed side effects run at most once per
 * eventId for a named consumer.
 *
 * The handler MUST be synchronous. AsyncFunction handlers are rejected BEFORE
 * invocation. A plain function that returns a Promise/Thenable is detected
 * only after it has already been invoked; that post-call check prevents the
 * consumption record from being written, but it CANNOT undo or prevent any
 * side effects the handler already started. Do not use async handlers here.
 *
 * External side effects still need their own idempotency key derived from
 * event.eventId (or a compensation step); this helper does not provide
 * exactly-once delivery across external systems.
 */
export function createIdempotentConsumer({
  db,
  projectId,
  consumer,
  handler,
  now = Date.now,
} = {}) {
  if (!db) throw new Error('幂等消费者需要数据库连接。');
  if (!projectId) throw new Error('幂等消费者需要 projectId。');
  if (typeof consumer !== 'string' || !consumer.trim()) {
    throw new Error('幂等消费者需要 consumer 名称。');
  }
  if (typeof handler !== 'function') {
    throw new Error('幂等消费者需要 handler。');
  }
  return (event) => {
    const eventId = event?.eventId == null ? '' : String(event.eventId);
    if (!eventId) throw new Error('幂等消费者需要 event.eventId。');
    if (isAsyncFunction(handler)) {
      throw asyncConsumerError(
        'createIdempotentConsumer 不支持 AsyncFunction；Handler 未被调用。',
        false,
      );
    }
    return runInTransaction(db, () => {
      const existing = db.prepare(`
        SELECT 1 AS found FROM bus_event_consumptions
        WHERE project_id = ? AND consumer = ? AND event_key = ?
        LIMIT 1
      `).get(projectId, consumer, eventId);
      if (existing) return { skipped: true, eventId };
      const result = handler(event);
      if (isThenable(result)) {
        const error = asyncConsumerError(
          '同步 Handler 返回了 Promise/Thenable；Handler 已被调用，调用后检查不能保证其没有产生副作用。',
          true,
        );
        try {
          Promise.resolve(result).catch(() => {});
        } catch {
          // Ignore a faulty thenable; the explicit error below is the source of truth.
        }
        throw error;
      }
      db.prepare(`
        INSERT INTO bus_event_consumptions (project_id, consumer, event_key, created_at)
        VALUES (?, ?, ?, ?)
      `).run(projectId, consumer, eventId, now());
      return { skipped: false, eventId, result };
    });
  };
}
