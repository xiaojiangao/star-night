import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

import { ModelRouter } from '../src/core/model-router.js';
import { createResilientProvider } from '../src/core/provider-limiter.js';

test('CONC-04：Provider 429/5xx 退避重试、并发不超限、熔断后可恢复', async () => {
  let calls = 0;
  let failRemaining = 2;
  const provider = {
    name: 'flaky',
    async generate() {
      calls += 1;
      if (failRemaining > 0) {
        failRemaining -= 1;
        const err = new Error('429 rate limit');
        err.status = 429;
        throw err;
      }
      return { text: 'ok', usage: {} };
    },
  };
  const limiter = createResilientProvider(provider, {
    maxRetries: 3,
    baseDelayMs: 5,
    jitter: () => 0,
  });
  const result = await limiter.generate({});
  assert.equal(result.text, 'ok');
  assert.equal(calls, 3);
  assert.equal(limiter.stats.retries, 2);
  assert.equal(limiter.stats.failures, 0);

  let active = 0;
  let maxActive = 0;
  const slow = createResilientProvider({
    name: 'slow',
    async generate() {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(15);
      active -= 1;
      return { text: 'slow' };
    },
  }, { maxConcurrency: 1 });
  await Promise.all([slow.generate({}), slow.generate({}), slow.generate({})]);
  assert.equal(maxActive, 1, '并发不能超过 limiter 槽位');

  let now = 0;
  let broken = true;
  let breakerCalls = 0;
  const breaker = createResilientProvider({
    name: 'broken',
    async generate() {
      breakerCalls += 1;
      if (broken) throw Object.assign(new Error('503 unavailable'), { status: 503 });
      return { text: 'recovered' };
    },
  }, {
    maxRetries: 0,
    circuitThreshold: 2,
    cooldownMs: 100,
    now: () => now,
    jitter: () => 0,
  });
  await assert.rejects(() => breaker.generate({}), /503/);
  await assert.rejects(() => breaker.generate({}), /503/);
  await assert.rejects(
    () => breaker.generate({}),
    (err) => err.code === 'CIRCUIT_OPEN',
  );
  assert.equal(breakerCalls, 2, '熔断期间不再调用底层 Provider');
  now = 101;
  broken = false;
  assert.equal((await breaker.generate({})).text, 'recovered');
  assert.equal(breaker.stats.opened, 1);
});

test('CONC-04：ModelRouter 默认给 Provider 套上统一限流器', () => {
  const router = new ModelRouter();
  const { client } = router.create({ provider: 'mock' });
  assert.equal(client.name, 'mock');
  assert.ok(client.semaphore);
  assert.equal(typeof client.generate, 'function');
});

test('CONC-05/08：默认队列上限 1000；项目单写者串行处理 100 个交互写入', async () => {
  const { createLaneScheduler } = await import('../src/core/lane-scheduler.js');
  assert.equal(createLaneScheduler().maxQueue, 1000);
  const { createProjectStore } = await import('../src/core/project-store.js');
  const { createMemoryService } = await import('../src/core/memory-service.js');
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-conc-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const store = createProjectStore();
  const project = store.acquire(root);
  try {
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    const writes = Array.from({ length: 100 }, (_, index) => (
      project.writes.interactive(() => memory.propose({
        content: `并发写入 ${index}`,
        type: 'fact',
        memKey: `concurrent-${index}`,
      }))
    ));
    await Promise.all(writes);
    assert.equal(memory.list({ status: 'all', limit: 200 }).length, 100);
    const started = Date.now();
    const reads = Array.from({ length: 100 }, () => memory.list({ status: 'all', limit: 5 }));
    assert.equal(reads.length, 100);
    assert.ok(Date.now() - started < 500, '100 次读取不应出现明显阻塞');
    const metrics = project.writes.metrics();
    assert.equal(metrics.lanes.interaction.completed, 100);
  } finally {
    store.release(project);
    store.closeAll();
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
