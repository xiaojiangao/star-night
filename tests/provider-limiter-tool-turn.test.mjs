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
