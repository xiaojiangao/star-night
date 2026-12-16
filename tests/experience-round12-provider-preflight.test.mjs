import test from 'node:test';
import assert from 'node:assert/strict';

import { runDeepSeekProviderPreflight } from '../src/core/experience-round12-provider-preflight.js';

function fakeRouter({ servedModel = 'deepseek-flash', responseText = '{"probe":"STARNIGHT_ROUND12_PREFLIGHT_OK"}', provider = 'deepseek', usage = { inputTokens: 12, outputTokens: 5 } } = {}) {
  const calls = [];
  return {
    calls,
    listProfiles() { return { defaultProfileId: 'deepseek-profile' }; },
    route(options) {
      calls.push({ type: 'route', options });
      return { provider: 'deepseek', model: options.model };
    },
    create(route, options) {
      calls.push({ type: 'create', route, options });
      return {
        client: {
          async generate(args) {
            calls.push({ type: 'generate', args });
            return {
              text: responseText,
              usage: { provider, model: servedModel, ...usage },
            };
          },
        },
      };
    },
  };
}

test('DeepSeek preflight records exact served model, latency and token usage with fallback disabled', async () => {
  const router = fakeRouter();
  const result = await runDeepSeekProviderPreflight({ router, model: 'deepseek-flash' });
  assert.equal(result.requestedModel, 'deepseek-flash');
  assert.equal(result.servedModel, 'deepseek-flash');
  assert.equal(result.fallbackDisabled, true);
  assert.equal(result.totalTokens, 17);
  assert.equal(result.responseMatchesProbe, true);
  assert.equal(router.calls.find((call) => call.type === 'create').options.resilient, false);
  assert.deepEqual(router.calls.find((call) => call.type === 'generate').args.responseFormat, { type: 'json_object' });
  assert.equal(router.calls.find((call) => call.type === 'route').options.localOnly, false);
  assert.equal(router.calls.find((call) => call.type === 'route').options.profileId, 'deepseek-profile');
});

test('DeepSeek preflight rejects silent served-model substitution', async () => {
  await assert.rejects(
    () => runDeepSeekProviderPreflight({
      router: fakeRouter({ servedModel: 'deepseek-chat' }),
      model: 'deepseek-flash',
    }),
    (error) => error.code === 'PROVIDER_PREFLIGHT_MODEL_MISMATCH'
      && error.requestedModel === 'deepseek-flash'
      && error.servedModel === 'deepseek-chat',
  );
});

test('DeepSeek preflight rejects missing model identity and token usage', async () => {
  await assert.rejects(
    () => runDeepSeekProviderPreflight({
      router: fakeRouter({ servedModel: null }),
    }),
    (error) => error.code === 'PROVIDER_PREFLIGHT_SERVED_MODEL_MISSING',
  );
  await assert.rejects(
    () => runDeepSeekProviderPreflight({
      router: fakeRouter({ usage: { inputTokens: undefined, outputTokens: 5 } }),
    }),
    (error) => error.code === 'PROVIDER_PREFLIGHT_USAGE_MISSING',
  );
});

test('DeepSeek preflight rejects a wrong provider identity or malformed/non-matching structured probe', async () => {
  await assert.rejects(
    () => runDeepSeekProviderPreflight({ router: fakeRouter({ provider: 'openai' }) }),
    (error) => error.code === 'PROVIDER_PREFLIGHT_PROVIDER_MISMATCH',
  );
  await assert.rejects(
    () => runDeepSeekProviderPreflight({ router: fakeRouter({ responseText: 'STARNIGHT_ROUND12_PREFLIGHT_OK — and here is an explanation.' }) }),
    (error) => error.code === 'PROVIDER_PREFLIGHT_RESPONSE_MISMATCH',
  );
});
