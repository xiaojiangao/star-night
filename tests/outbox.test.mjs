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
import { runInTransaction } from '../src/core/transaction.js';
import { enqueueOutboxEvent, OutboxService } from '../src/core/outbox.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { addCitation, addStep, createRun, finishRun, getTrace, listRuns } from '../src/core/trace.js';
import { listLoopEvents, recordLoopEvent } from '../src/core/loop.js';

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

test('OUTBOX-04：幂等消费者只支持同步 Handler，失败不写消费记录', async () => {
  await withProject(async ({ project }) => {
    const db = project.db;
    const projectId = project.projectId;
    db.exec('CREATE TABLE test_consumer_effects (event_key TEXT PRIMARY KEY)');
    const consumptions = (eventKey) => db.prepare(`
      SELECT COUNT(*) AS n FROM bus_event_consumptions
      WHERE project_id = ? AND consumer = 'sync-test' AND event_key = ?
    `).get(projectId, eventKey).n;
    const effects = (eventKey) => db.prepare(
      'SELECT COUNT(*) AS n FROM test_consumer_effects WHERE event_key = ?',
    ).get(eventKey).n;
    const makeConsumer = (handler) => createIdempotentConsumer({
      db,
      projectId,
      consumer: 'sync-test',
      handler,
    });

    const syncConsumer = makeConsumer((event) => {
      db.prepare(
        'INSERT INTO test_consumer_effects (event_key) VALUES (?)',
      ).run(event.eventId);
      return 'ok';
    });
    const first = syncConsumer({ eventId: 'evt-sync-1' });
    assert.equal(first.skipped, false);
    assert.equal(first.result, 'ok');
    const second = syncConsumer({ eventId: 'evt-sync-1' });
    assert.equal(second.skipped, true);
    assert.equal(effects('evt-sync-1'), 1);
    assert.equal(consumptions('evt-sync-1'), 1);

    const throwingConsumer = makeConsumer((event) => {
      db.prepare(
        'INSERT INTO test_consumer_effects (event_key) VALUES (?)',
      ).run(event.eventId);
      throw new Error('handler boom');
    });
    assert.throws(
      () => throwingConsumer({ eventId: 'evt-throw-1' }),
      /handler boom/,
    );
    assert.equal(consumptions('evt-throw-1'), 0);
    assert.equal(effects('evt-throw-1'), 0);

    let promiseInvoked = false;
    const promiseConsumer = makeConsumer(() => {
      promiseInvoked = true;
      return Promise.resolve('late');
    });
    assert.throws(
      () => promiseConsumer({ eventId: 'evt-promise-1' }),
      (error) => error.code === 'CONSUMER_ASYNC_UNSUPPORTED'
        && error.handlerInvoked === true,
    );
    assert.equal(consumptions('evt-promise-1'), 0);
    // Post-call detection cannot prevent side effects already started by a plain function.
    assert.equal(promiseInvoked, true);

    const thenableConsumer = makeConsumer(() => ({
      then(resolve) { resolve('late'); },
    }));
    assert.throws(
      () => thenableConsumer({ eventId: 'evt-thenable-1' }),
      (error) => error.code === 'CONSUMER_ASYNC_UNSUPPORTED'
        && error.handlerInvoked === true,
    );
    assert.equal(consumptions('evt-thenable-1'), 0);

    // Nested: joins the outer transaction and commits with it.
    runInTransaction(db, () => {
      const nested = syncConsumer({ eventId: 'evt-nested-1' });
      assert.equal(nested.skipped, false);
    });
    assert.equal(consumptions('evt-nested-1'), 1);
    assert.equal(effects('evt-nested-1'), 1);

    // Nested failure rolls back with the outer transaction.
    assert.throws(
      () => runInTransaction(db, () => {
        throwingConsumer({ eventId: 'evt-nested-fail-1' });
      }),
      /handler boom/,
    );
    assert.equal(consumptions('evt-nested-fail-1'), 0);
    assert.equal(effects('evt-nested-fail-1'), 0);
  });
});

test('OUTBOX-05：AsyncFunction Handler 在调用前被拒绝，重试可转同步 Handler', async () => {
  await withProject(async ({ project }) => {
    const db = project.db;
    const projectId = project.projectId;
    db.exec('CREATE TABLE test_async_effects (event_key TEXT PRIMARY KEY)');
    const consumptions = () => db.prepare(`
      SELECT COUNT(*) AS n FROM bus_event_consumptions
      WHERE project_id = ? AND consumer = 'async-test'
    `).get(projectId).n;
    let invoked = false;
    const asyncConsumer = createIdempotentConsumer({
      db,
      projectId,
      consumer: 'async-test',
      handler: async () => {
        invoked = true;
      },
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      assert.throws(
        () => asyncConsumer({ eventId: 'evt-async-1' }),
        (error) => error.code === 'CONSUMER_ASYNC_UNSUPPORTED'
          && error.handlerInvoked === false,
      );
      assert.equal(invoked, false, 'AsyncFunction 不能被启动');
      assert.equal(consumptions(), 0);
    }

    const syncConsumer = createIdempotentConsumer({
      db,
      projectId,
      consumer: 'async-test',
      handler: (event) => {
        db.prepare(
          'INSERT INTO test_async_effects (event_key) VALUES (?)',
        ).run(event.eventId);
      },
    });
    const processed = syncConsumer({ eventId: 'evt-async-1' });
    assert.equal(processed.skipped, false);
    assert.equal(consumptions(), 1);
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM test_async_effects').get().n,
      1,
    );
  });
});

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

test('OUTBOX-SEC：事件写入、投递和历史读取都递归脱敏', async () => {
  await withProject(async ({ project }) => {
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const received = [];
    bus.subscribe((event) => received.push(event));
    const payload = {
      question: '检查 api_key=outbox-inline-secret-123',
      metadata: {
        authorization: 'Bearer outbox-auth-secret-456',
        nested: { credential: 'outbox-credential-secret-789' },
      },
    };
    const published = bus.publish('run.secret.test', payload);
    const serializedEvent = JSON.stringify({ published, received });
    for (const secret of [
      'outbox-inline-secret-123',
      'outbox-auth-secret-456',
      'outbox-credential-secret-789',
    ]) {
      assert.equal(serializedEvent.includes(secret), false);
    }

    const row = project.db.prepare(
      "SELECT payload FROM outbox_events WHERE topic = 'run.secret.test' ORDER BY id DESC LIMIT 1",
    ).get();
    for (const secret of [
      'outbox-inline-secret-123',
      'outbox-auth-secret-456',
      'outbox-credential-secret-789',
    ]) {
      assert.equal(row.payload.includes(secret), false);
    }
    const replayed = bus.replay({ limit: 10000 })
      .find((event) => event.type === 'run.secret.test');
    assert.equal(replayed.metadata.authorization, '[REDACTED]');
    assert.equal(replayed.metadata.nested.credential, '[REDACTED]');
    assert.match(replayed.question, /REDACTED/);

    const legacyPayload = {
      metadata: { api_key: 'legacy-outbox-secret-012' },
    };
    project.db.prepare(`
      INSERT INTO outbox_events (project_id, topic, payload, status, created_at)
      VALUES (?, 'run.legacy.secret', ?, 'pending', ?)
    `).run(project.projectId, JSON.stringify(legacyPayload), Date.now());
    const pending = new OutboxService({
      db: project.db,
      projectId: project.projectId,
    }).pending(10000).find((event) => event.topic === 'run.legacy.secret');
    assert.equal(JSON.stringify(pending).includes('legacy-outbox-secret-012'), false);
    assert.equal(pending.payload.metadata.api_key, '[REDACTED]');
  });
});

test('TRACE-SEC：Run、Step 和 Citation 持久化前递归脱敏', async () => {
  await withProject(async ({ project }) => {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: '检查 api_key=trace-question-secret-123',
      model: 'test-model',
      verifySpec: { authorization: 'Bearer trace-spec-secret-456' },
    });
    addStep(project.db, {
      runId,
      ordinal: 0,
      kind: 'inspect',
      input: { metadata: { credential: 'trace-input-secret-789' } },
      output: { text: 'password=trace-output-secret-012' },
      checkpoint: { token: 'trace-checkpoint-secret-345' },
    });
    finishRun(project.db, {
      runId,
      status: 'completed',
      answer: 'token=trace-answer-secret-678',
      verification: { status: 'verified', details: { api_key: 'trace-verification-secret-901' } },
      claims: [{ statement: 'authorization=trace-claim-secret-234' }],
      assumption: 'credential=trace-assumption-secret-567',
    });

    addCitation(project.db, {
      runId,
      citation: {
        file: 'docs/evidence.md',
        quote: 'token=trace-citation-secret-890',
        supported: true,
        reason: 'credential=trace-citation-reason-secret-321',
      },
    });
    const run = project.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
    const step = project.db.prepare('SELECT * FROM steps WHERE run_id = ?').get(runId);
    const citation = project.db.prepare('SELECT quote, reason FROM citations WHERE run_id = ?').get(runId);
    const serialized = JSON.stringify({ run, step, citation });
    for (const secret of [
      'trace-question-secret-123',
      'trace-spec-secret-456',
      'trace-input-secret-789',
      'trace-output-secret-012',
      'trace-checkpoint-secret-345',
      'trace-answer-secret-678',
      'trace-verification-secret-901',
      'trace-claim-secret-234',
      'trace-assumption-secret-567',
      'trace-citation-secret-890',
      'trace-citation-reason-secret-321',
    ]) {
      assert.equal(serialized.includes(secret), false);
    }
    assert.match(run.question, /REDACTED/);
    assert.match(run.answer, /REDACTED/);
    assert.match(step.input, /REDACTED/);
    assert.match(step.output, /REDACTED/);
    assert.match(step.checkpoint, /REDACTED/);
    assert.match(citation.quote, /REDACTED/);
    assert.match(citation.reason, /REDACTED/);

    recordLoopEvent(project.db, {
      projectId: project.projectId,
      runId,
      to: 'completed',
      reason: 'token=loop-event-reason-secret-234',
      payload: { metadata: { authorization: 'Bearer loop-event-secret-567' } },
    });
    const loopRow = project.db.prepare(
      'SELECT reason, payload FROM loop_events WHERE run_id = ? ORDER BY id DESC LIMIT 1',
    ).get(runId);
    assert.equal(loopRow.reason.includes('loop-event-reason-secret-234'), false);
    assert.equal(loopRow.payload.includes('loop-event-secret-567'), false);
    const loopView = listLoopEvents(project.db, runId);
    assert.equal(loopView[0].payload.metadata.authorization, '[REDACTED]');
    project.db.prepare('UPDATE loop_events SET reason = ?, payload = ? WHERE run_id = ?')
      .run(
        'credential=legacy-loop-reason-secret-890',
        JSON.stringify({ token: 'legacy-loop-payload-secret-123' }),
        runId,
      );
    const legacyLoopView = listLoopEvents(project.db, runId);
    assert.equal(JSON.stringify(legacyLoopView).includes('legacy-loop-reason-secret-890'), false);
    assert.equal(JSON.stringify(legacyLoopView).includes('legacy-loop-payload-secret-123'), false);

    project.db.prepare(`
      UPDATE runs
      SET question = ?, answer = ?, verification = ?, claims = ?, assumption = ?, verify_spec = ?
      WHERE id = ?
    `).run(
      'api_key=legacy-trace-question-123',
      'token=legacy-trace-answer-456',
      JSON.stringify({ authorization: 'Bearer legacy-trace-verification-789' }),
      JSON.stringify([{ credential: 'legacy-trace-claim-012' }]),
      'password=legacy-trace-assumption-345',
      JSON.stringify({ api_key: 'legacy-trace-spec-678' }),
      runId,
    );
    project.db.prepare(
      'UPDATE steps SET input = ?, output = ?, checkpoint = ? WHERE run_id = ?',
    ).run(
      JSON.stringify({ authorization: 'Bearer legacy-step-input-901' }),
      JSON.stringify({ token: 'legacy-step-output-234' }),
      JSON.stringify({ credential: 'legacy-step-checkpoint-567' }),
      runId,
    );
    project.db.prepare(
      'UPDATE citations SET quote = ?, reason = ? WHERE run_id = ?',
    ).run('secret=legacy-citation-quote-890', 'token=legacy-citation-reason-123', runId);

    const trace = getTrace(project.db, runId);
    const runs = listRuns(project.db, project.projectId, 10);
    const legacyView = JSON.stringify({ trace, runs });
    for (const secret of [
      'legacy-trace-question-123',
      'legacy-trace-answer-456',
      'legacy-trace-verification-789',
      'legacy-trace-claim-012',
      'legacy-trace-assumption-345',
      'legacy-trace-spec-678',
      'legacy-step-input-901',
      'legacy-step-output-234',
      'legacy-step-checkpoint-567',
      'legacy-citation-quote-890',
      'legacy-citation-reason-123',
    ]) {
      assert.equal(legacyView.includes(secret), false);
    }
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
