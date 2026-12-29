import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SteeringController,
  runWithRetry,
  runOfficeGoldenPipeline,
} from '../src/core/tools/index.js';

test('runWithRetry retries transient ToolResult failures and succeeds within maxRetries', async () => {
  let attempts = 0;
  const result = await runWithRetry(async () => {
    attempts += 1;
    if (attempts < 3) {
      return { ok: false, error: { code: 'E_TRANSIENT', message: 'temporary network blip' } };
    }
    return { ok: true, data: 'recovered' };
  }, { maxRetries: 3, backoffMs: 1 });

  assert.equal(attempts, 3);
  assert.equal(result.ok, true);
  assert.equal(result.data, 'recovered');
});

test('runWithRetry stops after exhausting retries and returns the final failure', async () => {
  let attempts = 0;
  const result = await runWithRetry(async () => {
    attempts += 1;
    return { ok: false, error: { code: 'E_TRANSIENT', message: 'persistent failure' } };
  }, { maxRetries: 2, backoffMs: 1 });

  assert.equal(attempts, 3);
  assert.equal(result.ok, false);
  assert.equal(result.error.message, 'persistent failure');
});

test('SteeringController supports pause, resume, and abort transitions', () => {
  const controller = new SteeringController();
  assert.equal(typeof controller.pause, 'function');
  assert.equal(typeof controller.resume, 'function');
  assert.equal(typeof controller.abort, 'function');

  controller.pause();
  assert.equal(controller.isPaused, true);
  controller.resume();
  assert.equal(controller.isPaused, false);
  controller.abort();
  assert.equal(controller.isAborted, true);
});

test('runOfficeGoldenPipeline returns structured step result for a failed source extraction', async () => {
  const res = await runOfficeGoldenPipeline({
    bridge: {
      invoke: async (capability) => ({
        ok: false,
        capability,
        error: { code: 'E_MISSING_DEPENDENCY', message: 'mock source unavailable' },
      }),
    },
    config: { sourceCsv: 'missing.csv' },
    ctx: { workspaceRoot: '/tmp' },
  });

  assert.equal(res.ok, false);
  assert.equal(res.stepResults.length, 1);
  assert.equal(res.stepResults[0].capability, 'csv.read');
  assert.equal(res.stepResults[0].ok, false);
});
