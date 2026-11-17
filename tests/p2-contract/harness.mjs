import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export class ContractError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ContractError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function fail(code, message, details) {
  throw new ContractError(code, message, details);
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function payloadHash(toolName, args, schemaVersion) {
  const body = canonicalJson({
    tool_name: toolName,
    arguments: args,
    tool_schema_version: schemaVersion,
  });
  return `sha256-jcs-v1:${createHash('sha256').update(body).digest('hex')}`;
}

function hasLoneSurrogate(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
      index += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
  }
  return false;
}

export function normalizeCallId(providerCallId, turnId, rawIndex) {
  if (providerCallId === undefined || providerCallId === null || providerCallId === '') {
    return `local:${turnId}:${rawIndex}`;
  }
  if (typeof providerCallId !== 'string') fail('PROVIDER_PROTOCOL_ERROR', 'native call id must be string');
  if (hasLoneSurrogate(providerCallId)) fail('PROVIDER_PROTOCOL_ERROR', 'invalid unicode in call id');
  return `provider:${Buffer.from(providerCallId, 'utf8').toString('base64url')}`;
}

export function duplicateReport(calls) {
  const groups = new Map();
  calls.forEach((call, index) => {
    if (call.providerCallId === undefined || call.providerCallId === null || call.providerCallId === '') return;
    const key = call.providerCallId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(index);
  });
  return {
    duplicates: [...groups.entries()]
      .filter(([, indexes]) => indexes.length > 1)
      .map(([providerCallId, indexes]) => ({ providerCallId, indexes })),
    candidates: calls.map((call, index) => ({ ...call, rawIndex: index })),
  };
}

export function normalizeArguments(value) {
  if (value === undefined || value === null) return {};
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // explicit error below
    }
  }
  fail('TOOL_CALL_ARGUMENTS', 'arguments must be a JSON object');
}

export function mapToolNames(tools) {
  const toWire = new Map();
  const fromWire = new Map();
  for (const tool of tools) {
    const wire = String(tool.name).replace(/\./g, '_');
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(wire)) fail('TOOL_NAME_INVALID', 'invalid wire tool name');
    if (fromWire.has(wire) && fromWire.get(wire) !== tool.name) {
      fail('TOOL_NAME_COLLISION', 'tool name collision', { wire });
    }
    toWire.set(tool.name, wire);
    fromWire.set(wire, tool.name);
  }
  return { toWire, fromWire };
}

export function kernelReceipt(existing, candidate, snapshot) {
  const schemaVersion = snapshot.get(candidate.name);
  if (!schemaVersion) fail('TOOL_SCHEMA_VERSION_REQUIRED', 'schema version required');
  const hash = payloadHash(candidate.name, candidate.arguments, schemaVersion);
  const prior = existing.get(candidate.callId);
  if (!prior) return { action: 'insert', payloadHash: hash };
  if (prior.algorithm !== 'sha256-jcs-v1') {
    fail('TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED', 'unsupported hash algorithm');
  }
  if (prior.payloadHash === hash) return { action: 'idempotent', payloadHash: hash };
  fail('TOOL_CALL_IDENTITY_CONFLICT', 'same identity different payload');
}

export function finishReasonDecision(reason, toolCalls) {
  const calls = toolCalls === null ? null : Array.isArray(toolCalls) ? toolCalls : [];
  if (reason === 'tool_use') {
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
      fail('PROVIDER_PROTOCOL_ERROR', 'tool_use requires non-empty tool_calls');
    }
    return { action: 'deliver_tool_calls' };
  }
  if (reason === 'end') {
    if (calls && calls.length) fail('PROVIDER_PROTOCOL_ERROR', 'end must not carry tool_calls');
    return { action: 'end' };
  }
  if (reason === 'max_tokens') {
    if (calls === null) fail('PROVIDER_PROTOCOL_ERROR', 'tool_calls=null is invalid');
    if (calls.length) fail('TOOL_CALL_INCOMPLETE', 'max_tokens with tool_calls');
    return { action: 'allow_text_partial' };
  }
  if (reason === 'refusal') {
    if (calls && calls.length) fail('PROVIDER_PROTOCOL_ERROR', 'refusal must not carry tool_calls');
    return { action: 'refusal' };
  }
  if (reason === 'timeout' || reason === 'canceled' || reason === 'error') {
    if (calls && calls.length) fail('PROVIDER_PROTOCOL_ERROR', 'terminal error must not carry tool_calls');
    return { action: reason };
  }
  fail('PROVIDER_PROTOCOL_ERROR', 'unknown finish_reason');
}

export function validateOpenAIChoice(data) {
  if (!data || !Array.isArray(data.choices) || data.choices.length !== 1) {
    fail('PROVIDER_PROTOCOL_ERROR', 'choices must contain exactly one element');
  }
  const choice = data.choices[0];
  if (!choice || typeof choice !== 'object' || !choice.message || typeof choice.message !== 'object') {
    fail('PROVIDER_PROTOCOL_ERROR', 'invalid choice structure');
  }
  if (choice.message.role !== 'assistant') fail('PROVIDER_PROTOCOL_ERROR', 'role must be assistant');
  if (choice.message.content !== null && typeof choice.message.content !== 'string') {
    fail('PROVIDER_PROTOCOL_ERROR', 'content must be string or null');
  }
  const rawCalls = choice.message.tool_calls;
  if (rawCalls === null) fail('PROVIDER_PROTOCOL_ERROR', 'tool_calls=null is invalid');
  if (rawCalls !== undefined && !Array.isArray(rawCalls)) {
    fail('PROVIDER_PROTOCOL_ERROR', 'tool_calls must be an array');
  }
  for (const call of rawCalls ?? []) {
    if (!call || call.type !== 'function' || !call.function
      || typeof call.function.name !== 'string' || !call.function.name
      || typeof call.function.arguments !== 'string') {
      fail('PROVIDER_PROTOCOL_ERROR', 'invalid tool_call structure');
    }
  }
  const normalized = {
    tool_calls: 'tool_use',
    stop: 'end',
    length: 'max_tokens',
    content_filter: 'refusal',
  }[choice.finish_reason] ?? choice.finish_reason;
  finishReasonDecision(normalized, rawCalls ?? []);
  return { role: 'assistant', content: choice.message.content ?? '', toolCalls: rawCalls ?? [] };
}

export function capabilityDecision(provider, model, conditions = {}) {
  const layers = [provider, model];
  let unsupported = false;
  let unknown = false;
  for (const layer of layers) {
    if (layer.value === 'unsupported') unsupported = true;
    if (layer.value === 'unknown' || layer.conflict || layer.error) unknown = true;
  }
  if (unsupported) return { value: 'unsupported' };
  if (unknown) return { value: 'unavailable' };
  if (!conditions.localityAllowed || !conditions.protocolSupported || !conditions.withinBudget) {
    return { value: 'unavailable' };
  }
  return { value: 'supported' };
}

function isLoopback(address) {
  return address === '::1'
    || address === 'localhost'
    || /^127\.\d+\.\d+\.\d+$/.test(address);
}

export function classifyEndpoint({
  url,
  envProxy = false,
  proxyConfig = false,
  resolution = [],
  pinnedAddress = null,
  peerAddress = null,
  redirectTo = null,
} = {}) {
  if (envProxy || proxyConfig) fail('LOCAL_ONLY', 'proxy not allowed for local-only');
  if (redirectTo && !isLoopback(new URL(redirectTo).hostname)) {
    fail('LOCAL_ONLY', 'redirect to non-loopback');
  }
  const parsed = new URL(url);
  if (!isLoopback(parsed.hostname)) fail('LOCAL_ONLY', 'non-loopback endpoint');
  if (!resolution.length || !resolution.every(isLoopback)) {
    fail('LOCAL_ONLY', 'resolution contains non-loopback address');
  }
  if (!pinnedAddress || !resolution.includes(pinnedAddress)) {
    fail('LOCAL_ONLY', 'missing pinned address');
  }
  if (peerAddress && peerAddress !== pinnedAddress) {
    fail('LOCAL_ONLY', 'socket peer mismatch');
  }
  return { value: 'local', pinnedAddress };
}

export function parseRetryAfter(value, {
  now = Date.now(),
  remainingMs = Infinity,
  clockUntrusted = false,
} = {}) {
  if (clockUntrusted) return { action: 'stop', reason: 'retry_after_clock_untrusted' };
  if (/^\d+$/.test(String(value))) {
    const waitMs = Number(value) * 1000;
    if (waitMs > 10000 || waitMs > remainingMs) {
      return { action: 'stop', reason: 'retry_after_too_long', waitMs };
    }
    return { action: 'retry', waitMs };
  }
  const at = Date.parse(String(value));
  if (!Number.isFinite(at)) return { action: 'stop', reason: 'retry_after_invalid' };
  if (at <= now) return { action: 'stop', reason: 'retry_after_expired' };
  const waitMs = at - now;
  if (waitMs > 10000 || waitMs > remainingMs) {
    return { action: 'stop', reason: 'retry_after_too_long', waitMs };
  }
  return { action: 'retry', waitMs };
}

export function retryPlan(status, { attempt = 0, cumulativeWaitMs = 0, remainingMs = Infinity } = {}) {
  if (status === 'auth' || status === 'bad_request') return { action: 'stop', reason: status };
  if (status !== '429' && status !== '5xx') return { action: 'stop', reason: 'not_retryable' };
  if (attempt >= 2) return { action: 'stop', reason: 'max_retries' };
  const waitMs = attempt === 0 ? 500 : 1000;
  if (cumulativeWaitMs + waitMs > 20000 || waitMs > remainingMs) {
    return { action: 'stop', reason: 'budget' };
  }
  return { action: 'retry', waitMs, nextAttempt: attempt + 1 };
}

export class CircuitBreaker {
  constructor({ threshold = 3, windowMs = 60000, cooldownMs = 30000, probeTtlMs = 30000 } = {}) {
    this.threshold = threshold;
    this.windowMs = windowMs;
    this.cooldownMs = cooldownMs;
    this.probeTtlMs = probeTtlMs;
    this.state = 'closed';
    this.generation = 0;
    this.failures = [];
    this.cooldownUntil = 0;
    this.probe = null;
    this.key = null;
  }

  recordSuccess(now = Date.now(), generation = this.generation) {
    if (generation !== this.generation) return { applied: false };
    if (this.state === 'half-open') {
      this.state = 'closed';
      this.failures = [];
      this.generation += 1;
      this.probe = null;
    }
    return { applied: true, state: this.state };
  }

  recordFailure(now = Date.now(), generation = this.generation) {
    if (generation !== this.generation) return { applied: false };
    if (this.state === 'half-open') {
      this.open(now);
      return { applied: true, state: this.state };
    }
    this.failures = this.failures.filter((at) => now - at <= this.windowMs);
    this.failures.push(now);
    if (this.failures.length >= this.threshold) this.open(now);
    return { applied: true, state: this.state };
  }

  open(now) {
    this.state = 'open';
    this.generation += 1;
    this.cooldownUntil = now + this.cooldownMs;
    this.probe = null;
  }

  acquireProbe(requestId, now = Date.now()) {
    if (this.state === 'open' && now >= this.cooldownUntil) {
      this.state = 'half-open';
      this.generation += 1;
    }
    if (this.state !== 'half-open' || this.probe) return null;
    this.probe = {
      token: `${requestId}:${this.generation}`,
      requestId,
      generation: this.generation,
      expiresAt: now + this.probeTtlMs,
    };
    return this.probe;
  }

  completeProbe(token, success, now = Date.now()) {
    if (!this.probe || this.probe.token !== token) return { applied: false };
    const generation = this.probe.generation;
    this.probe = null;
    if (success) return this.recordSuccess(now, generation);
    return this.recordFailure(now, generation);
  }

  expireProbe(now = Date.now()) {
    if (!this.probe || now < this.probe.expiresAt) return false;
    this.probe = null;
    this.open(now);
    return true;
  }
}

export class TurnState {
  constructor() {
    this.state = 'prepared';
    this.generation = 0;
    this.response = null;
    this.toolCalls = [];
  }

  acquireSend(worker) {
    if (this.state !== 'prepared') return { won: false };
    this.state = 'requested';
    this.generation += 1;
    return { won: true, worker, generation: this.generation };
  }

  markResponseReceived(response) {
    this.state = 'response_received';
    this.response = response;
  }

  persistResponse(response) {
    this.response = response;
    this.state = 'response_persisted';
  }

  persistToolCalls(calls, receipt) {
    if (this.state !== 'response_persisted') fail('TURN_STATE_INVALID', 'response not persisted');
    receipt(calls);
    this.toolCalls = calls;
    this.state = 'toolcalls_persisted';
  }

  recover() {
    if (this.state === 'prepared') return { action: 'can_cas' };
    if (this.state === 'requested' || this.state === 'response_received') return { action: 'unknown' };
    if (this.state === 'response_persisted') return { action: 'continue_response' };
    return { action: 'p1' };
  }
}

export function schemaSnapshot(toolDefinitions) {
  return toolDefinitions.map((tool) => {
    const visible = {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    };
    const contentDigest = `sha256-jcs-v1:${createHash('sha256').update(canonicalJson(visible)).digest('hex')}`;
    return {
      ...visible,
      schemaVersion: tool.schemaVersion,
      toolVersion: tool.toolVersion,
      snapshotId: tool.snapshotId,
      snapshotVersion: '1',
      contentDigest,
    };
  });
}

export function validateProviderRequest(request) {
  for (const key of ['request_id', 'run_id', 'turn_id', 'locality_policy']) {
    if (!request[key]) fail('PROVIDER_PROTOCOL_ERROR', `missing ${key}`);
  }
  if (!['local-only', 'cloud-allowed'].includes(request.locality_policy)) {
    fail('LOCALITY_POLICY_MISSING', 'unknown locality policy');
  }
  if (typeof request.deadline !== 'number' || !Number.isFinite(request.deadline)) {
    fail('PROVIDER_PROTOCOL_ERROR', 'deadline must be absolute epoch ms');
  }
  return request;
}

export function validateParameters(parameters = {}, { allowlist = [] } = {}) {
  const allowed = new Set(['temperature', 'max_output_tokens', 'stop', 'tool_choice']);
  for (const [key, value] of Object.entries(parameters)) {
    if (!allowed.has(key) && key !== 'provider_options') {
      fail('PROVIDER_BAD_REQUEST', `unknown parameter ${key}`);
    }
    if (key === 'temperature' && (typeof value !== 'number' || value < 0 || value > 2)) {
      fail('PROVIDER_BAD_REQUEST', 'temperature out of range');
    }
  }
  const options = parameters.provider_options ?? {};
  for (const key of Object.keys(options)) {
    if (!allowlist.includes(key)) fail('PROVIDER_BAD_REQUEST', `provider_options denied ${key}`);
  }
  return true;
}

export function validateUsage(usage = {}) {
  if (typeof usage.provider !== 'string' || !usage.provider) {
    fail('PROVIDER_PROTOCOL_ERROR', 'usage.provider required');
  }
  for (const key of ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'total_tokens']) {
    if (usage[key] !== undefined && (!Number.isInteger(usage[key]) || usage[key] < 0)) {
      fail('PROVIDER_PROTOCOL_ERROR', `${key} must be non-negative integer`);
    }
  }
  return true;
}

export function normalizeProviderError(code, providerCode = null) {
  const standard = /^(PROVIDER_|TOOL_|LOCALITY_)/.test(String(code));
  if (!standard) return { code: 'PROVIDER_PROTOCOL_ERROR', provider_code: code };
  return { code, provider_code: providerCode };
}

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (/api.?key|token|authorization|password|secret/i.test(key)) {
      result[key] = '[REDACTED]';
    } else if (key === 'proxy' && typeof item === 'string') {
      result[key] = item.replace(/\/\/[^@/]+@/, '//[REDACTED]@');
    } else {
      result[key] = redact(item);
    }
  }
  return result;
}

export function toolResultPayload(data, content) {
  return {
    data: { content, authority: 'data', trustedForInstructions: false },
    status: 'succeeded',
  };
}

export function deepSeekEvidence(overrides = {}) {
  return {
    provider_id: 'deepseek',
    adapter_version: 'p2-v2.3.3',
    endpoint_profile_id: 'profile-1',
    protocol_version: 'openai-compatible',
    requested_model: 'deepseek-chat',
    reported_model: 'deepseek-chat',
    model_version_fixed: false,
    capability_profile_version: '1',
    parameter_profile_hash: 'sha256-jcs-v1:abc',
    tool_schema_version: '1',
    observed_at: '2026-11-18T00:00:00Z',
    evidence_status: 'declared',
    ...overrides,
  };
}

export function providerOptionsAllowed(options = {}) {
  return Object.keys(options).length === 0;
}

export function recordCase(id, result, meta = {}) {
  const runDir = process.env.P2_RUN_DIR;
  if (!runDir) return;
  mkdirSync(runDir, { recursive: true });
  appendFileSync(path.join(runDir, 'cases.jsonl'), `${JSON.stringify({
    id,
    result,
    run_id: process.env.P2_RUN_ID ?? null,
    design_version: 'v2.3.3/e4f1559',
    test_commit: process.env.P2_TEST_COMMIT ?? '3861675+working-tree',
    environment: 'WSL Ubuntu Node v26.7.0; unshare -n; env -i',
    timestamp: new Date().toISOString(),
    ...meta,
  })}\n`);
}

export function readText(relativePath) {
  return readFileSync(path.resolve(relativePath), 'utf8');
}
