import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { createLaneScheduler } from '../src/core/lane-scheduler.js';

test('CONC-01：批量任务占满通道时，交互请求不排队', async () => {
  const scheduler = createLaneScheduler();
  const events = [];
  let activeBatch = 0;
  let maxBatch = 0;
  const batch = [];
  try {
    for (let i = 0; i < 10; i += 1) {
      batch.push(scheduler.run('batch', async () => {
        activeBatch += 1;
        maxBatch = Math.max(maxBatch, activeBatch);
        await delay(30);
        activeBatch -= 1;
        events.push(`batch-${i}`);
      }));
    }

    const submittedAt = Date.now();
    let startedAt = null;
    await scheduler.run('interaction', async () => {
      startedAt = Date.now();
      await delay(5);
    });
    const waited = startedAt - submittedAt;

    assert.ok(waited < 200, `交互等待 ${waited}ms，超过 200ms`);
    assert.ok(events.length < 10, '交互请求不应等待全部批量任务结束');
    assert.equal(maxBatch, 2, 'batch 通道默认 2 个槽位');

    await Promise.all(batch);
    const metrics = scheduler.metrics();
    assert.equal(metrics.lanes.batch.queued, 0);
    assert.equal(metrics.lanes.batch.active, 0);
    assert.equal(metrics.lanes.interaction.waitP95Ms, 0);
    assert.ok(metrics.lanes.batch.waitP95Ms >= 0);
  } finally {
    scheduler.close();
  }
});

test('CONC-02：index 默认 1 槽位，交互繁忙时不接纳新的索引任务', async () => {
  const scheduler = createLaneScheduler();
  const events = [];
  try {
    const interaction = scheduler.run('interaction', async () => {
      events.push('interaction-start');
      await delay(40);
      events.push('interaction-end');
    });
    const index = scheduler.run('index', async () => {
      events.push('index-start');
    });
    assert.equal(scheduler.metrics().lanes.index.queued, 1);
    assert.equal(scheduler.metrics().lanes.index.active, 0);

    await interaction;
    await index;
    assert.deepEqual(events, [
      'interaction-start',
      'interaction-end',
      'index-start',
    ]);

    // index 只有 1 个槽位，后一个任务必须等前一个释放。
    let firstRunning = false;
    const first = scheduler.run('index', async () => {
      firstRunning = true;
      await delay(30);
      firstRunning = false;
    });
    await delay(1);
    let secondStartedWhileFirst = false;
    const second = scheduler.run('index', async () => {
      secondStartedWhileFirst = firstRunning;
    });
    assert.equal(scheduler.metrics().lanes.index.queued, 1);
    await Promise.all([first, second]);
    assert.equal(secondStartedWhileFirst, false);
    assert.equal(scheduler.metrics().lanes.index.active, 0);
  } finally {
    scheduler.close();
  }
});

test('CONC-01/02：关闭调度器时排队任务被拒绝，指标可读', async () => {
  const scheduler = createLaneScheduler({ maxQueue: 1 });
  const release = await scheduler.acquire('index');
  const queued = scheduler.acquire('index');
  assert.equal(scheduler.metrics().lanes.index.queued, 1);
  await assert.rejects(
    scheduler.acquire('index'),
    /队列已满/,
  );
  scheduler.close();
  await assert.rejects(queued, /关闭/);
  release();
  assert.equal(scheduler.metrics().closed, true);
});

test('DBW-04：低优先级不饿死，按等待时间公平推进', async () => {
  const scheduler = createLaneScheduler();
  const order = [];
  try {
    const release = await scheduler.acquire('index');
    const indexWaiter = scheduler.run('index', async () => {
      order.push('index-waiter');
    });
    const batch = [];
    for (let i = 0; i < 10; i += 1) {
      batch.push(scheduler.run('batch', async () => {
        await delay(2);
        order.push(`batch-${i}`);
      }));
    }
    await delay(1);
    release();
    await indexWaiter;
    // index waiter 早于所有 batch 入队，释放槽位后应先于 batch 执行。
    assert.equal(order[0], 'index-waiter');
    await Promise.all(batch);
    assert.equal(order.length, 11);
  } finally {
    scheduler.close();
  }
});
