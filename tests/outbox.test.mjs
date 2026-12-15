import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createIdempotentConsumer, createMessageBus } from '../src/core/message-bus.js';
import { enqueueOutboxEvent } from '../src/core/outbox.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-outbox-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'auth.md'), '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n');
  return root;
}

async function withProject(fn) {
  const root = makeProject();
  const project = openProject(root);
  try {
    return await fn({ root, project });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('OUTBOX-03：至少一次投递下订阅者按 eventId 幂等消费', async () => {
  await withProject(async ({ project }) => {
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    let sideEffects = 0;
    bus.subscribe(createIdempotentConsumer({
      db: project.db,
      projectId: project.projectId,
      consumer: 'test-consumer',
      handler: () => { sideEffects += 1; },
    }));

    const published = bus.publish(
      'work.accepted',
      { agentRunId: 'run-1', acceptanceId: 'a1', decision: 'accepted' },
      { dedupeKey: 'work.accepted:a1' },
    );
    assert.ok(published.eventId, 'publish 应返回稳定 eventId');
    assert.equal(sideEffects, 1);

    const row = project.db.prepare(
      "SELECT id, status FROM outbox_events WHERE topic = 'work.accepted' LIMIT 1",
    ).get();
    assert.equal(row.status, 'published');
    assert.equal(published.eventId, String(row.id));

    // 模拟“订阅者副作用已执行，但 bus_events/已发布事务失败”后的重试。
    project.db.prepare("DELETE FROM bus_events WHERE type = 'work.accepted'").run();
    project.db.prepare(`
      UPDATE outbox_events SET status = 'pending', published_at = NULL WHERE id = ?
    `).run(row.id);
    assert.equal(bus.relayPending(), 1);
    assert.equal(sideEffects, 1, '同一 eventId 不得重复执行副作用');
    assert.equal(
      project.db.prepare(
        "SELECT COUNT(*) AS n FROM bus_event_consumptions WHERE consumer = 'test-consumer'",
      ).get().n,
      1,
    );
    assert.equal(
      project.db.prepare(
        "SELECT COUNT(*) AS n FROM bus_events WHERE type = 'work.accepted'",
      ).get().n,
      1,
    );
  });
});

test('OUTBOX-01/02：事件入 Outbox、投递幂等、崩溃后补发', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const received = [];
    bus.subscribe((event) => received.push(event));

    bus.publish('run.test', { runId: 'r1', sequence: 1 });
    bus.publish('run.test', { runId: 'r1', sequence: 2 });
    assert.deepEqual(received.map((event) => event.sequence), [1, 2]);
    assert.equal(received[0].runId, 'r1');

    const published = project.db.prepare(`
      SELECT COUNT(*) AS count FROM outbox_events WHERE status = 'published'
    `).get().count;
    assert.equal(published, 2);
    const log = project.db.prepare(
      'SELECT COUNT(*) AS count FROM bus_events WHERE type = ?',
    ).get('run.test').count;
    assert.equal(log, 2);

    // Relaying again must not duplicate delivery.
    assert.equal(bus.relayPending(), 0);
    assert.equal(received.length, 2);

    // M0-C 消息幂等：即便 outbox 行被错误地重置为 pending，已写入
    // bus_events 的事件也不会再次通知订阅者或重复落库。
    project.db.prepare(`
      UPDATE outbox_events SET status = 'pending', published_at = NULL
      WHERE topic = 'run.test'
    `).run();
    const replay = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const replayed = [];
    replay.subscribe((event) => replayed.push(event));
    assert.equal(replay.relayPending(), 0);
    assert.equal(replayed.length, 0);
    assert.equal(project.db.prepare(
      "SELECT COUNT(*) AS count FROM bus_events WHERE type = 'run.test'",
    ).get().count, 2);

    // Simulate a crash: an event is pending with no consumer.
    enqueueOutboxEvent(project.db, {
      projectId: project.projectId,
      topic: 'run.recovered',
      payload: { runId: 'r2', taint: 'mixed' },
    });
    const restarted = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const recovered = [];
    restarted.subscribe((event) => recovered.push(event));
    assert.equal(restarted.relayPending(), 1);
    assert.equal(recovered[0].type, 'run.recovered');
    assert.equal(recovered[0].taint, 'mixed');
    assert.equal(
      project.db.prepare(
        "SELECT status FROM outbox_events WHERE topic = 'run.recovered'",
      ).get().status,
      'published',
    );

    // A failing subscriber keeps the event pending for retry.
    enqueueOutboxEvent(project.db, {
      projectId: project.projectId,
      topic: 'run.retry',
      payload: { runId: 'r3' },
    });
    const broken = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    broken.subscribe(() => { throw new Error('subscriber down'); });
    assert.equal(broken.relayPending(), 0);
    const pending = project.db.prepare(
      "SELECT status, attempts FROM outbox_events WHERE topic = 'run.retry'",
    ).get();
    assert.equal(pending.status, 'pending');
    assert.equal(pending.attempts, 1);

    const healthy = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const retried = [];
    healthy.subscribe((event) => retried.push(event));
    assert.equal(healthy.relayPending(), 1);
    assert.equal(retried[0].type, 'run.retry');

    // run.finished is written in the same transaction as the Run status.
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      messageBus: healthy,
    });
    const run = project.db.prepare('SELECT status FROM runs WHERE id = ?').get(result.runId);
    assert.equal(run.status, 'completed');
    const finished = project.db.prepare(`
      SELECT status, payload FROM outbox_events
      WHERE topic = 'run.finished' AND json_extract(payload, '$.runId') = ?
    `).get(result.runId);
    assert.ok(finished);
    assert.equal(finished.status, 'published');
  });
});
