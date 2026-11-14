import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { createWriteScheduler } from '../src/core/write-scheduler.js';

test('DBW-02：交互写入插到后台索引写入之前，尾延迟可观测', async () => {
  const scheduler = createWriteScheduler();
  const order = [];
  const background = [];
  try {
    for (let i = 0; i < 12; i += 1) {
      background.push(scheduler.background(async () => {
        await delay(4);
        order.push(`index-${i}`);
        return i;
      }));
    }
    const interactive = scheduler.interactive(async () => {
      await delay(1);
      order.push('interaction');
      return 'ok';
    });

    assert.equal(await interactive, 'ok');
    // 交互任务必须在头一个后台任务之后、其余后台任务之前完成。
    assert.equal(order[0], 'index-0');
    assert.equal(order[1], 'interaction');
    assert.ok(order.length < 12, '交互任务不应等待整批索引写完');

    await Promise.all(background);
    assert.equal(order.length, 13);
    assert.equal(order[2], 'index-1');
    await scheduler.idle();

    const metrics = scheduler.metrics();
    assert.equal(metrics.queued, 0);
    assert.equal(metrics.running, false);
    assert.equal(metrics.lanes.interaction.completed, 1);
    assert.equal(metrics.lanes.index.completed, 12);
    assert.ok(metrics.lanes.interaction.waitP95Ms < 200);
    assert.ok(metrics.lanes.index.waitP95Ms >= 0);
  } finally {
    scheduler.close();
  }
});

test('DBW-02：后台写入队列满时施加背压，不静默丢弃索引写入或完成标记', async () => {
  const scheduler = createWriteScheduler({ maxQueue: 2 });
  const order = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  try {
    const first = scheduler.background(async () => {
      await gate;
      order.push(1);
    });
    const second = scheduler.background(() => order.push(2));
    const third = scheduler.background(() => order.push(3));
    const doneMarker = scheduler.background(() => order.push('done'));

    release();
    await Promise.all([first, second, third, doneMarker]);
    assert.deepEqual(order, [1, 2, 3, 'done'], '队列满时不能丢弃后台写入');
    await scheduler.idle();
    assert.equal(scheduler.metrics().queued, 0);
  } finally {
    scheduler.close();
  }
});

test('DBW-02：同一写入调度器串行执行，前一个任务失败不阻塞后续任务', async () => {
  const scheduler = createWriteScheduler();
  const seen = [];
  try {
    const failed = scheduler.background(async () => {
      seen.push('first');
      throw new Error('boom');
    });
    const next = scheduler.interactive(async () => {
      seen.push('second');
      return 2;
    });
    await assert.rejects(failed, /boom/);
    assert.equal(await next, 2);
    assert.deepEqual(seen, ['first', 'second']);
    await scheduler.idle();
    assert.equal(scheduler.metrics().running, false);
  } finally {
    scheduler.close();
  }
});
