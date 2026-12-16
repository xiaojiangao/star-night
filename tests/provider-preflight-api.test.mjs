import test from 'node:test';
import assert from 'node:assert/strict';

import { createServer } from '../src/server.js';

function fakeRouter() {
  return {
    route(options) {
      return { provider: 'deepseek', model: options.model };
    },
    create() {
      return {
        client: {
          async generate() {
            return {
              text: 'STARNIGHT_ROUND12_PREFLIGHT_OK',
              usage: {
                provider: 'deepseek',
                model: 'deepseek-chat',
                inputTokens: 20,
                outputTokens: 8,
              },
            };
          },
        },
      };
    },
  };
}

test('local provider preflight API uses the configured router and returns safe metadata only', async () => {
  const server = createServer({
    providerServices: {
      providerConfig: {},
      modelRouter: fakeRouter(),
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/providers/preflight`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-chat' }),
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.preflight.servedModel, 'deepseek-chat');
    assert.equal(body.preflight.totalTokens, 28);
    assert.equal(JSON.stringify(body).includes('apiKey'), false);
  } finally {
    await server.shutdown();
  }
});

test('provider preflight API rejects invalid token budgets without contacting provider', async () => {
  let contacted = false;
  const router = fakeRouter();
  router.create = () => {
    contacted = true;
    return { client: { generate: async () => ({}) } };
  };
  const server = createServer({
    providerServices: {
      providerConfig: {},
      modelRouter: router,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/providers/preflight`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-chat', maxTokens: 9000 }),
    });
    assert.equal(response.status, 400);
    assert.equal(contacted, false);
  } finally {
    await server.shutdown();
  }
});
