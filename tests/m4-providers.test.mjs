import test from 'node:test';
import assert from 'node:assert/strict';

import { ModelRouter } from '../src/core/model-router.js';
import { createProvider } from '../src/core/provider.js';
import {
  AnthropicTransport,
  DEFAULT_ANTHROPIC_MODEL,
} from '../src/core/providers/anthropic.js';
import { ProviderHttpError } from '../src/core/providers/http.js';
import {
  OpenAICompatibleTransport,
} from '../src/core/providers/openai.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(events) {
  return new Response(
    `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`,
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}

const prompt = { system: '只引用证据', user: '支付回调怎么验签？' };

test('M4：Anthropic 原生 fetch 请求/响应映射与错误分类', async () => {
  let captured = null;
  const transport = new AnthropicTransport({
    apiKey: 'test-key',
    baseUrl: 'https://api.anthropic.com',
    model: DEFAULT_ANTHROPIC_MODEL,
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return jsonResponse({
        id: 'msg_1',
        model: 'claude-opus-5-5',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '使用 HMAC-SHA256。' }],
        usage: { input_tokens: 12, output_tokens: 8 },
      });
    },
  });
  const result = await transport.generate({ prompt });
  assert.equal(result.text, '使用 HMAC-SHA256。');
  assert.equal(result.usage.inputTokens, 12);
  assert.equal(captured.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(captured.init.headers['x-api-key'], 'test-key');
  assert.equal(captured.init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.system, '只引用证据');
  assert.deepEqual(body.messages, [{ role: 'user', content: '支付回调怎么验签？' }]);
  assert.equal(body.temperature, undefined, '当前 Messages API 不发送 temperature');
  assert.equal(body.stream, false);

  const refusal = new AnthropicTransport({
    apiKey: 'k',
    fetchImpl: async () => jsonResponse({
      stop_reason: 'refusal',
      stop_details: { category: 'cyber' },
      content: [],
    }),
  });
  await assert.rejects(
    () => refusal.generate({ prompt }),
    (err) => err instanceof ProviderHttpError && err.code === 'PROVIDER_REFUSAL',
  );

  const limited = new AnthropicTransport({
    apiKey: 'k',
    fetchImpl: async () => new Response('rate limited', { status: 429 }),
  });
  await assert.rejects(
    () => limited.generate({ prompt }),
    (err) => err.code === 'PROVIDER_RATE_LIMIT' && err.status === 429,
  );

  const noKey = new AnthropicTransport({ apiKey: '', authToken: '' });
  await assert.rejects(
    () => noKey.generate({ prompt }),
    (err) => err.code === 'PROVIDER_AUTH',
  );
});

test('M4：Anthropic SSE 流式解析', async () => {
  const transport = new AnthropicTransport({
    apiKey: 'k',
    fetchImpl: async () => sseResponse([
      {
        type: 'message_start',
        message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 0 } },
      },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '支付' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: '回调' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
      { type: 'message_stop' },
    ]),
  });
  const deltas = [];
  let usage = null;
  for await (const event of transport.generateStream({ prompt })) {
    if (event.delta) deltas.push(event.delta);
    if (event.usage) usage = event.usage;
  }
  assert.equal(deltas.join(''), '支付回调');
  assert.equal(usage.outputTokens, 2);
  assert.equal(usage.inputTokens, 10);
});

test('M4：OpenAI 兼容 fetch 与流式解析', async () => {
  let captured = null;
  const transport = new OpenAICompatibleTransport({
    apiKey: 'test-key',
    baseUrl: 'https://api.example.com/v1/',
    model: 'gpt-test',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return jsonResponse({
        model: 'gpt-test',
        choices: [{ message: { content: '使用 HMAC。' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3 },
      });
    },
  });
  const result = await transport.generate({ prompt });
  assert.equal(result.text, '使用 HMAC。');
  assert.equal(result.usage.outputTokens, 3);
  assert.equal(captured.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(captured.init.headers.authorization, 'Bearer test-key');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[1].content, '支付回调怎么验签？');

  const streamTransport = new OpenAICompatibleTransport({
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'local',
    fetchImpl: async () => sseResponse([
      { choices: [{ delta: { content: 'A' } }] },
      { choices: [{ delta: { content: 'B' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 2 } },
    ]),
  });
  const deltas = [];
  let usage = null;
  for await (const event of streamTransport.generateStream({ prompt })) {
    if (event.delta) deltas.push(event.delta);
    if (event.usage) usage = event.usage;
  }
  assert.equal(deltas.join(''), 'AB');
  assert.equal(usage.outputTokens, 2);
});

test('M4：Provider 工厂与三 Provider 路由', async () => {
  assert.equal(createProvider({ provider: 'anthropic', apiKey: 'k' }).name, 'anthropic');
  assert.equal(createProvider({ provider: 'openai', baseUrl: 'http://127.0.0.1:8000/v1' }).name, 'openai');
  assert.equal(createProvider({ provider: 'ollama' }).name, 'ollama');

  const router = new ModelRouter({
    anthropicApiKey: 'k',
    anthropicBaseUrl: 'https://api.anthropic.com',
    anthropicModel: 'claude-opus-5-5',
    openaiApiKey: 'k2',
    localOnly: false,
  });
  const claude = router.route({ provider: 'anthropic', confirmed: true });
  assert.equal(claude.model, 'claude-opus-5-5');
  assert.equal(claude.locality, 'cloud');
  assert.throws(
    () => router.route({ provider: 'anthropic', sensitivity: 'L2' }),
    (err) => err.code === 'CONFIRM_REQUIRED',
  );
  assert.equal(
    router.route({ provider: 'anthropic', sensitivity: 'L2', confirmed: true }).model,
    'claude-opus-5-5',
  );
  assert.throws(
    () => router.route({ provider: 'anthropic', sensitivity: 'L3', confirmed: true }),
    (err) => err.code === 'L3_EGRESS_DENIED',
  );
  const localOpenAI = new ModelRouter({
    openaiBaseUrl: 'http://127.0.0.1:8000/v1',
  });
  assert.equal(localOpenAI.route({ provider: 'openai' }).locality, 'local');
  assert.throws(
    () => new ModelRouter({
      localOnly: false,
      anthropicApiKey: '',
      anthropicAuthToken: '',
      anthropicBaseUrl: '',
    }).route({ provider: 'anthropic' }),
    (err) => err.code === 'CLOUD_NOT_CONFIGURED',
  );
  assert.ok(router.listProviders().find((item) => item.name === 'anthropic').configured);
  const { client } = router.create(claude);
  assert.equal(client.name, 'anthropic');
});

test('M4：DeepSeek 使用 OpenAI 兼容协议，默认 deepseek-flash', async () => {
  let captured = null;
  const provider = createProvider({
    provider: 'deepseek',
    apiKey: 'ds-key',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: 'DeepSeek 回答。' } }],
        usage: { prompt_tokens: 4, completion_tokens: 2 },
      });
    },
  });
  assert.equal(provider.name, 'deepseek');
  const result = await provider.generate({
    prompt,
    evidence: [],
  });
  assert.equal(result.text, 'DeepSeek 回答。');
  assert.equal(result.usage.provider, 'deepseek');
  assert.equal(captured.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(captured.init.headers.authorization, 'Bearer ds-key');
  assert.equal(JSON.parse(captured.init.body).model, 'deepseek-flash');

  const router = new ModelRouter({ deepseekApiKey: 'ds-key', localOnly: false });
  const route = router.route({ provider: 'deepseek', confirmed: true });
  assert.equal(route.provider, 'deepseek');
  assert.equal(route.model, 'deepseek-flash');
  assert.equal(route.locality, 'cloud');
  assert.throws(
    () => router.route({ provider: 'deepseek', sensitivity: 'L2' }),
    (err) => err.code === 'CONFIRM_REQUIRED',
  );
  assert.throws(
    () => new ModelRouter({ localOnly: false }).route({ provider: 'deepseek' }),
    (err) => err.code === 'CLOUD_NOT_CONFIGURED',
  );
});

test('M4：DeepSeek Anthropic 兼容端点使用 Bearer，模型自动归一', async () => {
  let captured = null;
  const transport = new AnthropicTransport({
    baseUrl: 'https://api.deepseek.com/anthropic',
    authToken: 'deepseek-token',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return jsonResponse({
        model: 'deepseek-flash',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'ok' }],
      });
    },
  });
  assert.equal(transport.model, 'deepseek-flash');
  await transport.generate({ prompt });
  assert.equal(captured.url, 'https://api.deepseek.com/anthropic/v1/messages');
  assert.equal(captured.init.headers.authorization, 'Bearer deepseek-token');
  assert.equal(captured.init.headers['x-api-key'], undefined);
  assert.equal(JSON.parse(captured.init.body).model, 'deepseek-flash');

  const router = new ModelRouter({
    anthropicBaseUrl: 'https://api.deepseek.com/anthropic',
    anthropicAuthToken: 'deepseek-token',
    localOnly: false,
  });
  const route = router.route({
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    confirmed: true,
  });
  assert.equal(route.model, 'deepseek-flash');
  const info = router.listProviders().find((item) => item.name === 'anthropic');
  assert.equal(info.configured, true);
  assert.match(info.label, /DeepSeek/);
});


test('DeepSeek provider forwards JSON response mode for deterministic probes', async () => {
  let requestBody = null;
  const provider = createProvider({
    provider: 'deepseek',
    apiKey: 'ds-key',
    fetchImpl: async (_url, init) => {
      requestBody = JSON.parse(init.body);
      return jsonResponse({
        model: 'deepseek-flash',
        choices: [{ message: { content: '{"probe":"STARNIGHT_ROUND12_PREFLIGHT_OK"}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 6 },
      });
    },
  });
  const result = await provider.generate({
    model: 'deepseek-flash',
    maxTokens: 64,
    responseFormat: { type: 'json_object' },
    prompt: {
      system: 'Return JSON only.',
      user: 'Return {"probe":"STARNIGHT_ROUND12_PREFLIGHT_OK"}.',
    },
  });
  assert.equal(JSON.parse(result.text).probe, 'STARNIGHT_ROUND12_PREFLIGHT_OK');
  assert.deepEqual(requestBody.response_format, { type: 'json_object' });
});
