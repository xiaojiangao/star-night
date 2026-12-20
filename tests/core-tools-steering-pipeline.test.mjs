import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SteeringController,
  runWithRetry,
  runOfficeGoldenPipeline,
} from '../src/core/tools/index.js';

test('runWithRetry retries transient failures and succeeds within maxRetries', async () => {
  let attempts = 0;
  const result = await runWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error('temporary network blip');
        err.transient = true;
        throw err;
      }
      return { ok: true, data: 'recovered' };
    },
    { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5 },
  );

  assert.equal(attempts, 3);
  assert.equal(result.ok, true);
  assert.equal(result.data, 'recovered');
});

test('runWithRetry stops after exhausting retries and returns failure', async () => {
  let attempts = 0;
  await assert.rejects(async () => {
    await runWithRetry(
      async () => {
        attempts += 1;
        throw new Error('persistent failure');
      },
      { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 5 },
    );
  });
  assert.ok(attempts >= 2);
});

test('SteeringController supports pause, resume, and cancel transitions', () => {
  const controller = new SteeringController();
  assert.equal(typeof controller.pause, 'function');
  assert.equal(typeof controller.resume, 'function');
  assert.equal(typeof controller.cancel, 'function');

  controller.pause('user paused');
  if (typeof controller.isPaused === 'function') {
    assert.equal(controller.isPaused(), true);
  } else if ('paused' in controller) {
    assert.equal(controller.paused, true);
  }

  controller.resume();
  if (typeof controller.isPaused === 'function') {
    assert.equal(controller.isPaused(), false);
  } else if ('paused' in controller) {
    assert.equal(controller.paused, false);
  }

  controller.cancel('user aborted');
  if (typeof controller.isCancelled === 'function') {
    assert.equal(controller.isCancelled(), true);
  } else if ('cancelled' in controller) {
    assert.equal(controller.cancelled, true);
  }
});

test('runOfficeGoldenPipeline returns structured result for missing input file', async () => {
  const res = await runOfficeGoldenPipeline({
    registry: {
      invoke: async (name) => ({ ok: false, error: { code: 'ENOENT', message: `mock missing for ${name}` } }),
    },
    inputPath: '/tmp/nonexistent-template.docx',
    outputPath: '/tmp/nonexistent-output.docx',
    kind: 'docx',
    data: { title: 'Demo' },
  });

  assert.equal(typeof res.ok, 'boolean');
  assert.ok(res.error || res.steps || res.data);
});
