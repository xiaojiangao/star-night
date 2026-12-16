import { performance } from 'node:perf_hooks';

function fail(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  throw error;
}

/**
 * One-shot DeepSeek preflight using the application's configured ModelRouter.
 * Resilience/fallback is disabled so the served model can never be silently
 * substituted during the experiment readiness check.
 */
export async function runDeepSeekProviderPreflight({
  router,
  providerClient = null,
  model = 'deepseek-flash',
  profileId = null,
  maxTokens = 64,
  signal = null,
} = {}) {
  if (!router || typeof router.route !== 'function' || typeof router.create !== 'function') {
    fail('PROVIDER_PREFLIGHT_ROUTER_REQUIRED', 'A configured ModelRouter is required.');
  }
  if (typeof model !== 'string' || !model.trim()) {
    fail('PROVIDER_PREFLIGHT_MODEL_REQUIRED', 'An exact requested model name is required.');
  }
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 2048) {
    fail('PROVIDER_PREFLIGHT_TOKEN_LIMIT_INVALID', 'maxTokens must be 1..2048.');
  }
  const selectedProfileId = profileId ?? router.listProfiles?.().defaultProfileId ?? null;
  const route = router.route({
    task: 'chat',
    provider: 'deepseek',
    profileId: selectedProfileId,
    model,
    sensitivity: 'L1',
    confirmed: true,
    localOnly: false,
  });
  if (route.provider !== 'deepseek' || route.model !== model) {
    fail('PROVIDER_PREFLIGHT_ROUTE_MISMATCH', 'ModelRouter did not preserve the requested DeepSeek route.');
  }
  const client = providerClient ?? router.create(route, { resilient: false }).client;
  if (!client || typeof client.generate !== 'function') {
    fail('PROVIDER_PREFLIGHT_CLIENT_INVALID', 'DeepSeek provider does not expose generate().');
  }
  const started = performance.now();
  const response = await client.generate({
    model,
    maxTokens,
    signal,
    responseFormat: { type: 'json_object' },
    prompt: {
      system: 'You are a provider connectivity probe. Return a json object only. Do not include markdown or prose.',
      user: 'Return this json object with the exact string value: {"probe":"STARNIGHT_ROUND12_PREFLIGHT_OK"}',
    },
  });
  const latencyMs = Number((performance.now() - started).toFixed(3));
  if (response?.usage?.provider !== 'deepseek') {
    fail('PROVIDER_PREFLIGHT_PROVIDER_MISMATCH', 'Response provider identity is not DeepSeek.');
  }
  const servedModel = response?.usage?.model;
  if (!servedModel) {
    fail('PROVIDER_PREFLIGHT_SERVED_MODEL_MISSING', 'Provider response did not identify the served model.');
  }
  if (servedModel !== model) {
    fail('PROVIDER_PREFLIGHT_MODEL_MISMATCH', 'Served model differs from the requested model.', {
      requestedModel: model,
      servedModel,
    });
  }
  const inputTokens = Number(response.usage.inputTokens);
  const outputTokens = Number(response.usage.outputTokens);
  if (!Number.isInteger(inputTokens) || inputTokens < 0
    || !Number.isInteger(outputTokens) || outputTokens < 0) {
    fail('PROVIDER_PREFLIGHT_USAGE_MISSING', 'Provider response did not return valid input/output token usage.');
  }
  if (typeof response.text !== 'string' || !response.text.trim()) {
    fail('PROVIDER_PREFLIGHT_EMPTY_RESPONSE', 'Provider returned an empty response.');
  }
  let probePayload = null;
  try {
    probePayload = JSON.parse(response.text);
  } catch {
    // Structured response mode should produce JSON; reject malformed output.
  }
  const responseMatchesProbe = probePayload?.probe === 'STARNIGHT_ROUND12_PREFLIGHT_OK';
  if (!responseMatchesProbe) {
    fail('PROVIDER_PREFLIGHT_RESPONSE_MISMATCH', 'DeepSeek did not return the exact preflight response.');
  }
  return {
    provider: 'deepseek',
    requestedModel: model,
    servedModel,
    fallbackDisabled: true,
    latencyMs,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    responseMatchesProbe,
  };
}
