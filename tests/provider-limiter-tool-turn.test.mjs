import test from 'node:test';
import assert from 'node:assert/strict';

import { createResilientProvider } from '../src/core/provider-limiter.js';

test('ResilientProvider forwards tool turns through the shared limiter', async () => {
  const request = { system: 'system', messages: [], tools: [], signal: null };
  let received;
  const provider = createResilientProvider({
    name: 'deepseek',
    toolProtocol: 'openai',
    model: 'deepseek-chat',
    async generateToolTurn(options) {
      received = options;
      return { text: '', toolCalls: [], stopReason: 'end' };
    },
  }, { maxRetries: 0 });
  const result = await provider.generateToolTurn(request);
  assert.equal(received, request);
  assert.equal(result.stopReason, 'end');
  assert.equal(provider.toolProtocol, 'openai');
  assert.equal(provider.model, 'deepseek-chat');
});

test('ResilientProvider does not advertise tool calling for providers without it', () => {
  const provider = createResilientProvider({
    name: 'text-only',
    async generate() { return { text: 'ok' }; },
  });
  assert.equal(typeof provider.generateToolTurn, 'undefined');
});


test('ResilientProvider removes an aborted call from the semaphore queue', async () => {
  let releaseFirst;
  let calls = 0;
  const provider = createResilientProvider({
    name: 'queued-abort',
    async generate() {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      }
      return { text: 'ok' };
    },
  }, { maxConcurrency: 1, maxRetries: 0 });

  const first = provider.generate();
  const controller = new AbortController();
  const second = provider.generate({ signal: controller.signal });
  controller.abort(new Error('learning deadline exceeded'));

  await assert.rejects(second, /learning deadline exceeded/);
  releaseFirst({ text: 'first' });
  assert.equal((await first).text, 'first');
  assert.equal((await provider.generate()).text, 'ok');
  assert.equal(calls, 2);
});


test('ResilientProvider stops retry backoff when the request is aborted', async () => {
  const controller = new AbortController();
  let calls = 0;
  const provider = createResilientProvider({
    name: 'retry-abort',
    async generate() {
      calls += 1;
      const error = new Error('upstream unavailable');
      error.status = 503;
      throw error;
    },
  }, {
    maxRetries: 2,
    baseDelayMs: 1,
    sleep: () => new Promise(() => {}),
  });

  const pending = provider.generate({ signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error('learning deadline exceeded'));
  await assert.rejects(pending, /learning deadline exceeded/);
  assert.equal(calls, 1);
});
