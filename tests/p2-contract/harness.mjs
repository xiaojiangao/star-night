import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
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

function isPlainJsonObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertNoLoneSurrogate(text, label) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = text.charCodeAt(index + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) {
        fail('JCS_LONE_SURROGATE', `${label} contains a lone high surrogate`);
      }
      index += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      fail('JCS_LONE_SURROGATE', `${label} contains a lone low surrogate`);
    }
  }
}

function escapeJcsString(text, label) {
  assertNoLoneSurrogate(text, label);
  let escaped = '"';
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xD800 && code <= 0xDBFF) {
      escaped += text[index] + text[index + 1];
      index += 1;
      continue;
    }
    switch (code) {
      case 0x22: escaped += '\\"'; break;
      case 0x5C: escaped += '\\\\'; break;
      case 0x08: escaped += '\\b'; break;
      case 0x09: escaped += '\\t'; break;
      case 0x0A: escaped += '\\n'; break;
      case 0x0C: escaped += '\\f'; break;
      case 0x0D: escaped += '\\r'; break;
      default:
        escaped += code < 0x20
          ? `\\u${code.toString(16).padStart(4, '0')}`
          : text[index];
    }
  }
  return `${escaped}"`;
}

function canonicalize(value, pathLabel, stack) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return escapeJcsString(value, pathLabel);
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      fail('JCS_NON_FINITE', `${pathLabel} must be a finite number`);
    }
    return JSON.stringify(value);
  }
  if (type !== 'object') {
    fail('JCS_UNSUPPORTED_TYPE', `${pathLabel} has unsupported type ${type}`);
  }
  if (stack.has(value)) fail('JCS_CYCLE', `${pathLabel} contains a cycle`);
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getOwnPropertySymbols(value).length > 0) {
        fail('JCS_UNSUPPORTED_TYPE', `${pathLabel} has symbol properties`);
      }
      const length = value.length;
      const descriptors = Object.getOwnPropertyDescriptors(value);
      const allowed = new Set(['length']);
      for (let index = 0; index < length; index += 1) allowed.add(String(index));
      for (const name of Object.getOwnPropertyNames(value)) {
        if (!allowed.has(name)) {
          fail('JCS_UNSUPPORTED_TYPE', `${pathLabel} has unsupported array property ${name}`);
        }
        const descriptor = descriptors[name];
        if (name === 'length') {
          if (!descriptor || !('value' in descriptor)) {
            fail('JCS_UNSUPPORTED_TYPE', `${pathLabel}.length must be a data property`);
          }
          continue;
        }
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
          fail('JCS_UNSUPPORTED_TYPE', `${pathLabel}[${name}] must be an enumerable data property`);
        }
      }
      const items = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = descriptors[String(index)];
        if (!descriptor) {
          fail('JCS_UNSUPPORTED_TYPE', `${pathLabel}[${index}] is a sparse array hole`);
        }
        items.push(canonicalize(descriptor.value, `${pathLabel}[${index}]`, stack));
      }
      return `[${items.join(',')}]`;
    }
    if (!isPlainJsonObject(value)) {
      fail('JCS_UNSUPPORTED_TYPE', `${pathLabel} is not a plain JSON object`);
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('JCS_UNSUPPORTED_TYPE', `${pathLabel} has symbol properties`);
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Object.getOwnPropertyNames(value);
    for (const key of keys) {
      const descriptor = descriptors[key];
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
        fail('JCS_UNSUPPORTED_TYPE', `${pathLabel}.${key} must be an enumerable data property`);
      }
    }
    keys.sort();
    const members = keys.map((key) => {
      assertNoLoneSurrogate(key, `${pathLabel} key`);
      return `${escapeJcsString(key, `${pathLabel} key`)}:${canonicalize(descriptors[key].value, `${pathLabel}.${key}`, stack)}`;
    });
    return `{${members.join(',')}}`;
  } finally {
    stack.delete(value);
  }
}

export function canonicalJson(value) {
  return canonicalize(value, 'value', new Set());
}

export function jcsDigest(value) {
  return `sha256-jcs-v1:${createHash('sha256').update(canonicalJson(value)).digest('hex')}`;
}

function assertSafePayloadNumbers(value, label, seen = new Set()) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('JCS_NON_FINITE', `${label} must be a finite number`);
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
      fail('TOOL_CALL_PAYLOAD_INVALID', `${label} exceeds the IEEE-754 safe integer range; encode it as a string`);
    }
    return;
  }
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = descriptors[String(index)];
      if (descriptor && 'value' in descriptor) {
        assertSafePayloadNumbers(descriptor.value, `${label}[${index}]`, seen);
      }
    }
    return;
  }
  if (isPlainJsonObject(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      const descriptor = descriptors[key];
      if (descriptor && 'value' in descriptor) {
        assertSafePayloadNumbers(descriptor.value, `${label}.${key}`, seen);
      }
    }
  }
}

export function payloadHash(toolName, args, schemaVersion) {
  if (typeof toolName !== 'string' || toolName.length === 0) {
    fail('TOOL_CALL_PAYLOAD_INVALID', 'tool_name must be a non-empty string');
  }
  if (typeof schemaVersion !== 'string' || schemaVersion.length === 0) {
    fail('TOOL_CALL_PAYLOAD_INVALID', 'tool_schema_version must be a non-empty string');
  }
  if (typeof args === 'string') {
    fail('TOOL_CALL_ARGUMENTS', 'arguments must be a JSON object, not a JSON string');
  }
  if (!isPlainJsonObject(args)) {
    fail('TOOL_CALL_ARGUMENTS', 'arguments must be a JSON object');
  }
  assertSafePayloadNumbers(args, 'arguments');
  return jcsDigest({
    tool_name: toolName,
    arguments: args,
    tool_schema_version: schemaVersion,
  });
}

export function historicalHashDecision(record) {
  const algorithm = record?.payload_hash_algorithm ?? null;
  if (algorithm !== 'sha256-jcs-v1'
    || typeof record.payload_hash !== 'string'
    || !record.payload_hash.startsWith('sha256-jcs-v1:')) {
    return {
      action: 'reject',
      code: 'TOOL_CALL_HASH_ALGORITHM_UNSUPPORTED',
      algorithm,
      recomputed: false,
    };
  }
  return {
    action: 'compare',
    algorithm,
    payload_hash: record.payload_hash,
    recomputed: false,
  };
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
    this.settledRequests = new Set();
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
    if (now >= this.probe.expiresAt) {
      return { applied: false, reason: 'probe_expired' };
    }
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

  settleRequest({
    requestId,
    outcome,
    now = Date.now(),
    generation = this.generation,
    errorClass = null,
  } = {}) {
    if (typeof requestId !== 'string' || requestId.length === 0) {
      return { applied: false, reason: 'invalid_request' };
    }
    if (!['success', 'failure'].includes(outcome)) {
      return { applied: false, reason: 'invalid_outcome' };
    }
    if (this.settledRequests.has(requestId)) {
      return { applied: false, reason: 'already_settled' };
    }
    if (generation !== this.generation) {
      return { applied: false, reason: 'generation_mismatch' };
    }
    this.settledRequests.add(requestId);
    if (outcome === 'success') {
      this.recordSuccess(now, generation);
      return { applied: true, settled: true, counted: false, state: this.state };
    }
    if (NON_COUNTING_ERROR_CLASSES.has(errorClass)) {
      return { applied: true, settled: true, counted: false, state: this.state };
    }
    this.recordFailure(now, generation);
    return { applied: true, settled: true, counted: true, state: this.state };
  }
}

const NON_COUNTING_ERROR_CLASSES = new Set(['auth', 'parameter', 'parameters', 'protocol']);

export class CircuitBreakerRegistry {
  constructor(options = {}) {
    this.options = { ...options };
    this.breakers = new Map();
  }

  static key({ provider, endpoint, protocol } = {}) {
    for (const [name, value] of [
      ['provider', provider],
      ['endpoint', endpoint],
      ['protocol', protocol],
    ]) {
      if (typeof value !== 'string' || value.length === 0) {
        fail('CIRCUIT_KEY_INVALID', `${name} must be a non-empty string`);
      }
    }
    return JSON.stringify([provider, endpoint, protocol]);
  }

  get(parts) {
    const key = CircuitBreakerRegistry.key(parts);
    if (!this.breakers.has(key)) {
      this.breakers.set(key, new CircuitBreaker(this.options));
    }
    return this.breakers.get(key);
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

const TURN_RECORD_TRANSITIONS = new Map([
  ['prepared', new Set(['requested'])],
  ['requested', new Set(['unknown'])],
  ['unknown', new Set()],
]);

export class MockWorker {
  constructor(id) {
    this.id = id;
    this.sendCalls = 0;
    this.claimCalls = 0;
    this.handlerCalls = 0;
    this.usedRequestId = null;
    this.usedTurnId = null;
  }

  send(store, grant, identity) {
    const decision = store.consumeSend(grant, this, identity);
    if (!decision.allowed) return { sent: false, reason: decision.reason };
    this.sendCalls += 1;
    this.usedRequestId = identity.requestId;
    this.usedTurnId = identity.turnId;
    return {
      sent: true,
      requestId: identity.requestId,
      turnId: identity.turnId,
    };
  }

  claim(store, grant, identity) {
    const decision = store.validateGrant(grant, this, identity);
    if (!decision.allowed) return { claimed: false, reason: decision.reason };
    this.claimCalls += 1;
    return { claimed: true };
  }

  handle(store, grant, identity) {
    const decision = store.validateGrant(grant, this, identity);
    if (!decision.allowed) return { handled: false, reason: decision.reason };
    this.handlerCalls += 1;
    return { handled: true };
  }
}

export class MockTurnRecordStore {
  #grants;

  constructor(initial) {
    this.record = { ...initial };
    this.writes = [];
    this.#grants = new WeakMap();
  }

  read() {
    return { ...this.record };
  }

  compareAndSet({ expectedVersion, expectedState, nextState, worker, identity }) {
    if (expectedVersion !== this.record.version) {
      return { won: false, reason: 'version_mismatch', grant: null };
    }
    if (expectedState !== this.record.state) {
      return { won: false, reason: 'state_mismatch', grant: null };
    }
    if (identity
      && (identity.requestId !== this.record.requestId
        || identity.turnId !== this.record.turnId)) {
      return { won: false, reason: 'identity_mismatch', grant: null };
    }
    const allowed = TURN_RECORD_TRANSITIONS.get(this.record.state);
    if (!allowed || !allowed.has(nextState)) {
      return { won: false, reason: 'invalid_transition', grant: null };
    }
    if (nextState === 'requested' && (!worker || typeof worker.id !== 'string')) {
      return { won: false, reason: 'worker_required', grant: null };
    }
    const version = this.record.version + 1;
    this.record = {
      ...this.record,
      state: nextState,
      version,
      lastWorker: worker?.id ?? null,
    };
    this.writes.push({ version, state: nextState, worker: worker?.id ?? null });
    const grant = nextState === 'requested'
      ? Object.freeze({ granted: true, recordId: this.record.recordId, version })
      : null;
    if (grant) {
      this.#grants.set(grant, {
        worker,
        recordId: this.record.recordId,
        requestId: this.record.requestId,
        turnId: this.record.turnId,
        version,
        sendRemaining: 1,
      });
    }
    return { won: true, record: { ...this.record }, grant };
  }

  consumeSend(grant, worker, identity) {
    const decision = this.#validateGrant(grant, worker, identity);
    if (!decision.allowed) return decision;
    const metadata = this.#grants.get(grant);
    if (metadata.sendRemaining < 1) {
      return { allowed: false, reason: 'grant_consumed' };
    }
    metadata.sendRemaining -= 1;
    return { allowed: true };
  }

  validateGrant(grant, worker, identity) {
    return this.#validateGrant(grant, worker, identity);
  }

  #validateGrant(grant, worker, identity) {
    if (grant === null || typeof grant !== 'object') {
      return { allowed: false, reason: 'grant_not_issued' };
    }
    const metadata = this.#grants.get(grant);
    if (!metadata) return { allowed: false, reason: 'grant_not_issued' };
    if (metadata.worker !== worker) {
      return { allowed: false, reason: 'grant_worker_mismatch' };
    }
    if (!identity
      || identity.requestId !== metadata.requestId
      || identity.turnId !== metadata.turnId) {
      return { allowed: false, reason: 'grant_identity_mismatch' };
    }
    if (this.record.recordId !== metadata.recordId
      || this.record.state !== 'requested'
      || this.record.version !== metadata.version) {
      return { allowed: false, reason: 'grant_record_invalid' };
    }
    return { allowed: true };
  }

  markUnknown({ expectedVersion, worker }) {
    return this.compareAndSet({
      expectedVersion,
      expectedState: 'requested',
      nextState: 'unknown',
      worker,
      identity: {
        requestId: this.record.requestId,
        turnId: this.record.turnId,
      },
    });
  }
}

export function recoveryDecision(record) {
  if (record?.state === 'prepared') return { action: 'can_cas', retry: false };
  if (record?.state === 'requested') {
    return { action: 'unknown', reason: 'requested_without_send_proof', retry: false };
  }
  if (record?.state === 'unknown') {
    return { action: 'unknown', reason: 'safe_stop', retry: false };
  }
  return { action: 'stop', retry: false };
}

function receiptFingerprint(receipts) {
  return JSON.stringify(
    receipts
      .map(({ receiptId, toolCallId }) => [receiptId, toolCallId])
      .sort((left, right) => {
        const leftKey = JSON.stringify(left);
        const rightKey = JSON.stringify(right);
        return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
      }),
  );
}

export class MockTransactionStore {
  constructor({ state = 'response_persisted' } = {}) {
    this.committed = {
      state,
      toolCalls: [],
      receipts: [],
      batchId: null,
      committed: false,
    };
    this.staging = null;
  }

  snapshot() {
    return structuredClone(this.committed);
  }

  begin({ batchId = null, failAt = null } = {}) {
    if (this.staging) {
      return {
        ok: false,
        stage: 'transaction_open',
        rolledBack: false,
        failureKind: 'transaction',
      };
    }
    this.staging = {
      batchId,
      failAt,
      toolCalls: [],
      receipts: [],
      marked: false,
    };
    return { ok: true };
  }

  insertToolCall({ toolCallId, receiptId }) {
    if (!this.staging) {
      return {
        ok: false,
        stage: 'no_transaction',
        rolledBack: false,
        failureKind: 'transaction',
      };
    }
    const index = this.staging.toolCalls.length + 1;
    if (this.staging.failAt === `insert:${index}`) {
      this.staging = null;
      return {
        ok: false,
        stage: `insert:${index}`,
        rolledBack: true,
        failureKind: 'transaction',
      };
    }
    this.staging.toolCalls.push({ toolCallId });
    this.staging.receipts.push({ receiptId, toolCallId });
    return { ok: true };
  }

  markToolCallsPersisted() {
    if (!this.staging) {
      return {
        ok: false,
        stage: 'no_transaction',
        rolledBack: false,
        failureKind: 'transaction',
      };
    }
    if (this.staging.failAt === 'mark_persisted') {
      this.staging = null;
      return {
        ok: false,
        stage: 'mark_persisted',
        rolledBack: true,
        failureKind: 'transaction',
      };
    }
    this.staging.marked = true;
    return { ok: true };
  }

  rollback() {
    this.staging = null;
    return { ok: true, rolledBack: true };
  }

  hasReceipt(receiptId) {
    return this.committed.receipts.some((receipt) => receipt.receiptId === receiptId);
  }

  commit() {
    if (!this.staging) {
      return {
        ok: false,
        stage: 'no_transaction',
        rolledBack: false,
        failureKind: 'transaction',
      };
    }
    const staging = this.staging;
    if (!staging.marked) {
      this.staging = null;
      return {
        ok: false,
        stage: 'mark_missing',
        rolledBack: true,
        failureKind: 'transaction',
      };
    }

    const toolCallIds = new Set(staging.toolCalls.map((call) => call.toolCallId));
    const receiptIds = new Set(staging.receipts.map((receipt) => receipt.receiptId));
    const validStaging = toolCallIds.size === staging.toolCalls.length
      && receiptIds.size === staging.receipts.length
      && staging.receipts.length === staging.toolCalls.length
      && staging.receipts.every((receipt) => toolCallIds.has(receipt.toolCallId));
    if (!validStaging) {
      this.staging = null;
      return {
        ok: false,
        stage: 'invalid_staging',
        rolledBack: true,
        failureKind: 'transaction',
      };
    }

    for (const staged of staging.receipts) {
      const existing = this.committed.receipts.find(
        (receipt) => receipt.receiptId === staged.receiptId,
      );
      if (existing && existing.toolCallId !== staged.toolCallId) {
        this.staging = null;
        return {
          ok: false,
          stage: 'receipt_rebound',
          rolledBack: true,
          failureKind: 'transaction',
        };
      }
      if (existing && this.committed.batchId !== staging.batchId) {
        this.staging = null;
        return {
          ok: false,
          stage: 'batch_conflict',
          rolledBack: true,
          failureKind: 'transaction',
        };
      }
    }

    if (this.committed.committed) {
      if (this.committed.batchId !== staging.batchId) {
        this.staging = null;
        return {
          ok: false,
          stage: 'batch_conflict',
          rolledBack: true,
          failureKind: 'transaction',
        };
      }
      if (receiptFingerprint(this.committed.receipts) !== receiptFingerprint(staging.receipts)) {
        this.staging = null;
        return {
          ok: false,
          stage: 'identity_conflict',
          rolledBack: true,
          failureKind: 'transaction',
        };
      }
      this.staging = null;
      return {
        ok: true,
        duplicate: true,
        changed: false,
        receiptIds: this.committed.receipts.map((receipt) => receipt.receiptId).sort(),
      };
    }

    if (staging.failAt === 'commit') {
      this.staging = null;
      return {
        ok: false,
        stage: 'commit',
        rolledBack: true,
        failureKind: 'transaction',
      };
    }

    const next = {
      state: 'toolcalls_persisted',
      toolCalls: staging.toolCalls.map((call) => ({ ...call })),
      receipts: staging.receipts.map((receipt) => ({ ...receipt })),
      batchId: staging.batchId,
      committed: true,
    };
    this.committed = next;
    this.staging = null;
    return {
      ok: true,
      duplicate: false,
      changed: true,
      receiptIds: next.receipts.map((receipt) => receipt.receiptId).sort(),
    };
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

const DEEPSEEK_PARAMETER_PROFILE = Object.freeze({
  max_tokens: 4096,
  stream: false,
  temperature: 0,
  top_p: 1,
});

export function deepSeekParameterProfile() {
  return { ...DEEPSEEK_PARAMETER_PROFILE };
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
    parameter_profile_hash: jcsDigest(DEEPSEEK_PARAMETER_PROFILE),
    tool_schema_version: '1',
    observed_at: '2026-11-18T00:00:00Z',
    evidence_status: 'declared',
    ...overrides,
  };
}

export function providerOptionsAllowed(options = {}) {
  return Object.keys(options).length === 0;
}

const RECORDED_CASE_IDS = new Set();
let cachedPreflight = null;

const RESERVED_RECORD_KEYS = new Set([
  'case_id', 'run_id', 'run_purpose', 'formal_acceptance',
  'design_version', 'design_sha256', 'test_commit',
  'environment', 'observed_test_outcome', 'recording_status',
  'result', 'verification_status', 'actual',
  'timestamp', 'executor',
]);

const ALLOWED_META_KEYS = new Set([
  'name', 'verification_level', 'claim_scope',
  'preconditions', 'steps', 'expected', 'limitations',
  'mock_state_model', 'mock_transaction_model',
  'failure_class', 'evidence_paths', 'reviewer', 'review_status',
]);

const LEVELS = new Set(['static', 'mock']);
const SCOPES = new Set(['design_contract', 'mock_behavior', 'test_only_jcs_implementation']);
const VERIFICATION_STATUSES = new Set(['VERIFIED', 'NOT_VERIFIED', 'DEFERRED']);
const REVIEW_STATUSES = new Set(['PENDING', 'ACCEPTED', 'REJECTED']);
const FAILURE_CLASSES = new Set([
  '契约缺陷', '测试缺陷', '环境限制', '配置错误', '未执行', '待调查', 'none',
]);

let ioHooks = null;

export function setIoHooksForTests(hooks) {
  ioHooks = hooks;
}

export function resetIoHooks() {
  ioHooks = null;
}

function ioOpen(...args) {
  return (ioHooks?.openSync ?? openSync)(...args);
}

function ioWrite(...args) {
  return (ioHooks?.writeSync ?? writeSync)(...args);
}

function ioFsync(...args) {
  return (ioHooks?.fsyncSync ?? fsyncSync)(...args);
}

function ioClose(...args) {
  return (ioHooks?.closeSync ?? closeSync)(...args);
}

function ioAppend(...args) {
  return (ioHooks?.appendFileSync ?? appendFileSync)(...args);
}

export function resetPreflightCache() {
  cachedPreflight = null;
  RECORDED_CASE_IDS.clear();
}

export function loadPreflight() {
  if (cachedPreflight) return cachedPreflight;
  const file = process.env.P2_PREFLIGHT;
  if (!file) fail('P2_PREFLIGHT_MISSING', 'P2_PREFLIGHT must point to preflight.json');
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    fail('P2_PREFLIGHT_INVALID', `cannot read preflight: ${error.message}`);
  }
  for (const key of [
    'run_id', 'run_purpose', 'formal_acceptance', 'test_commit',
    'design_version', 'design_sha256', 'test_files_manifest_sha256',
    'evidence_dir', 'environment', 'executor',
  ]) {
    if (parsed[key] === undefined || parsed[key] === null || parsed[key] === '') {
      fail('P2_PREFLIGHT_INVALID', `preflight missing ${key}`);
    }
  }
  cachedPreflight = parsed;
  return parsed;
}

export function validateRecord(record) {
  const required = [
    'case_id', 'run_id', 'run_purpose', 'formal_acceptance',
    'design_version', 'design_sha256', 'test_commit', 'test_files_manifest_sha256',
    'environment', 'preconditions', 'steps', 'expected', 'actual',
    'observed_test_outcome', 'recording_status',
    'result', 'verification_status', 'verification_level', 'claim_scope',
    'limitations', 'mock_state_model', 'mock_transaction_model',
    'failure_class', 'evidence_paths', 'timestamp',
    'executor', 'reviewer', 'review_status',
  ];
  for (const key of required) {
    if (key === 'reviewer' && record[key] === null) continue;
    if (record[key] === undefined || record[key] === null || record[key] === '') {
      fail('EVIDENCE_FIELD_MISSING', `missing evidence field: ${key}`);
    }
  }
  if (!LEVELS.has(record.verification_level)) fail('EVIDENCE_ENUM_INVALID', 'invalid verification_level');
  if (!SCOPES.has(record.claim_scope)) fail('EVIDENCE_ENUM_INVALID', 'invalid claim_scope');
  if (!VERIFICATION_STATUSES.has(record.verification_status)) fail('EVIDENCE_ENUM_INVALID', 'invalid verification_status');
  if (!REVIEW_STATUSES.has(record.review_status)) fail('EVIDENCE_ENUM_INVALID', 'invalid review_status');
  if (!FAILURE_CLASSES.has(record.failure_class)) fail('EVIDENCE_ENUM_INVALID', 'invalid failure_class');
  if (!['PASS', 'FAIL'].includes(record.observed_test_outcome)) fail('EVIDENCE_ENUM_INVALID', 'invalid observed_test_outcome');
  if (record.recording_status !== 'PENDING') fail('EVIDENCE_ENUM_INVALID', 'case recording_status must be PENDING');
  if (!['PASS', 'FAIL', 'BLOCKED'].includes(record.result)) fail('EVIDENCE_ENUM_INVALID', 'invalid result');
  if (record.observed_test_outcome === 'PASS' && record.result === 'FAIL') {
    fail('EVIDENCE_RESULT_MISMATCH', 'observed PASS cannot be result FAIL');
  }
  if (record.result === 'PASS' && record.verification_status !== 'VERIFIED') {
    fail('EVIDENCE_RESULT_MISMATCH', 'PASS requires VERIFIED');
  }
  if (record.observed_test_outcome === 'FAIL' && record.result === 'PASS') {
    fail('EVIDENCE_RESULT_MISMATCH', 'observed FAIL cannot be result PASS');
  }
  if (['G1_DRYRUN', 'G1_SUPPLEMENT', 'G2_DRYRUN', 'G3_DRYRUN', 'G4_DRYRUN'].includes(record.run_purpose)
    && (record.result !== 'BLOCKED' || record.verification_status !== 'NOT_VERIFIED')) {
    fail('EVIDENCE_RESULT_MISMATCH', 'dry-run/supplement must be BLOCKED/NOT_VERIFIED');
  }
  if (record.run_purpose === 'G2_JCS_SELFTEST') {
    if (record.claim_scope !== 'test_only_jcs_implementation') {
      fail('EVIDENCE_CLAIM_SCOPE_INVALID', 'G2 JCS self-test requires claim_scope=test_only_jcs_implementation');
    }
    if (/^P2-C-\d+$/.test(record.case_id)) {
      fail('EVIDENCE_CASE_ID_INVALID', 'G2 JCS self-test must not reuse a P2-C case id');
    }
    if (record.observed_test_outcome === 'PASS'
      && (record.result !== 'PASS' || record.verification_status !== 'VERIFIED')) {
      fail('EVIDENCE_RESULT_MISMATCH', 'G2 JCS PASS must be PASS/VERIFIED');
    }
    if (record.observed_test_outcome === 'FAIL'
      && (record.result !== 'FAIL' || record.verification_status !== 'NOT_VERIFIED')) {
      fail('EVIDENCE_RESULT_MISMATCH', 'G2 JCS FAIL must be FAIL/NOT_VERIFIED');
    }
  }
  if (record.reviewer && record.reviewer === record.executor) {
    fail('EVIDENCE_REVIEWER_CONFLICT', 'executor and reviewer must differ');
  }
  if (!Array.isArray(record.evidence_paths) || record.evidence_paths.length === 0) {
    fail('EVIDENCE_FIELD_MISSING', 'evidence_paths must be a non-empty array');
  }
  return true;
}

export function validateReceipt(receipt) {
  const required = [
    'kind', 'case_id', 'run_id', 'run_purpose', 'test_commit',
    'test_files_manifest_sha256', 'recording_status', 'persisted_at',
    'evidence_paths',
  ];
  for (const key of required) {
    if (receipt[key] === undefined || receipt[key] === null || receipt[key] === '') {
      fail('EVIDENCE_FIELD_MISSING', `missing receipt field: ${key}`);
    }
  }
  if (receipt.kind !== 'recording_receipt') fail('EVIDENCE_RECEIPT_INVALID', 'invalid receipt kind');
  if (receipt.recording_status !== 'PASS') fail('EVIDENCE_RECEIPT_INVALID', 'receipt must be PASS');
  if (!Array.isArray(receipt.evidence_paths) || receipt.evidence_paths.length === 0) {
    fail('EVIDENCE_FIELD_MISSING', 'receipt evidence_paths must be a non-empty array');
  }
  return true;
}

function classifyFailure(error, stage) {
  const code = error?.code ?? '';
  if (code === 'ENOSPC' || code === 'EROFS') return '环境限制';
  if (code === 'EACCES' || code === 'EPERM') return '配置错误';
  if (code === 'EBADF' || code === 'EINVAL') return '测试缺陷';
  if (stage === 'receipt_write' || stage === 'case_write') return '测试缺陷';
  return '待调查';
}

function writeRecordingError(preflight, caseId, stage, error) {
  const record = {
    kind: 'recording_error',
    case_id: caseId,
    run_id: preflight.run_id,
    run_purpose: preflight.run_purpose,
    test_commit: preflight.test_commit,
    test_files_manifest_sha256: preflight.test_files_manifest_sha256,
    recording_attempt: 'FAILED',
    failure_class: classifyFailure(error, stage),
    failure_stage: stage,
    failure_reason: String(error?.message ?? error),
    error: String(error?.stack ?? error),
    timestamp: new Date().toISOString(),
  };
  try {
    const file = path.join(preflight.evidence_dir, 'recording-errors.jsonl');
    const fd = ioOpen(file, 'a');
    try {
      ioWrite(fd, `${JSON.stringify(record)}\n`);
      ioFsync(fd);
    } finally {
      ioClose(fd);
    }
  } catch {
    // Diagnostic sink may fail; the batch still fails via the thrown error.
  }
  return record;
}

export function recordCase(caseId, outcome = {}, meta = {}) {
  const preflight = loadPreflight();
  if (!caseId) fail('EVIDENCE_FIELD_MISSING', 'case_id is required');
  if (RECORDED_CASE_IDS.has(caseId)) fail('EVIDENCE_DUPLICATE_CASE', `duplicate case_id: ${caseId}`);
  if (!outcome || !['PASS', 'FAIL'].includes(outcome.status)) {
    fail('EVIDENCE_ENUM_INVALID', 'outcome.status must be PASS or FAIL');
  }
  for (const key of Object.keys(meta)) {
    if (RESERVED_RECORD_KEYS.has(key)) fail('EVIDENCE_RESERVED_OVERRIDE', `meta cannot override ${key}`);
    if (!ALLOWED_META_KEYS.has(key)) fail('EVIDENCE_META_UNKNOWN', `unknown meta field: ${key}`);
  }
  for (const key of [
    'name', 'verification_level', 'claim_scope',
    'preconditions', 'steps', 'expected', 'limitations',
    'mock_state_model', 'mock_transaction_model',
  ]) {
    if (meta[key] === undefined || meta[key] === null || meta[key] === '') {
      fail('EVIDENCE_FIELD_MISSING', `missing meta field: ${key}`);
    }
  }

  const observed = outcome.status;
  const actual = outcome.actual ?? {
    test_outcome: observed,
    error: outcome.error
      ? { code: outcome.error.code ?? null, message: String(outcome.error.message ?? outcome.error) }
      : null,
  };
  const reviewer = meta.reviewer ?? null;
  if (!reviewer && meta.review_status && meta.review_status !== 'PENDING') {
    fail('EVIDENCE_REVIEW_STATUS_INVALID', 'review_status requires reviewer');
  }
  const definitiveOutcome = preflight.formal_acceptance
    || preflight.run_purpose === 'G2_JCS_SELFTEST';
  const result = definitiveOutcome
    ? (observed === 'PASS' ? 'PASS' : 'FAIL')
    : 'BLOCKED';
  const verificationStatus = definitiveOutcome
    ? (observed === 'PASS' ? 'VERIFIED' : 'NOT_VERIFIED')
    : 'NOT_VERIFIED';

  const record = {
    case_id: caseId,
    run_id: preflight.run_id,
    run_purpose: preflight.run_purpose,
    formal_acceptance: preflight.formal_acceptance,
    design_version: preflight.design_version,
    design_sha256: preflight.design_sha256,
    test_commit: preflight.test_commit,
    test_files_manifest_sha256: preflight.test_files_manifest_sha256,
    environment: preflight.environment,
    preconditions: meta.preconditions,
    steps: meta.steps,
    expected: meta.expected,
    actual,
    observed_test_outcome: observed,
    recording_status: 'PENDING',
    result,
    verification_status: verificationStatus,
    verification_level: meta.verification_level,
    claim_scope: meta.claim_scope,
    limitations: meta.limitations,
    mock_state_model: meta.mock_state_model,
    mock_transaction_model: meta.mock_transaction_model,
    failure_class: observed === 'PASS' ? 'none' : (meta.failure_class ?? '测试缺陷'),
    evidence_paths: meta.evidence_paths ?? ['cases.jsonl', 'recording-receipts.jsonl'],
    timestamp: new Date().toISOString(),
    executor: preflight.executor,
    reviewer,
    review_status: reviewer ? (meta.review_status ?? 'PENDING') : 'PENDING',
  };
  const receipt = {
    kind: 'recording_receipt',
    case_id: caseId,
    run_id: preflight.run_id,
    run_purpose: preflight.run_purpose,
    formal_acceptance: preflight.formal_acceptance,
    test_commit: preflight.test_commit,
    test_files_manifest_sha256: preflight.test_files_manifest_sha256,
    recording_status: 'PASS',
    persisted_at: new Date().toISOString(),
    evidence_paths: ['cases.jsonl', 'recording-receipts.jsonl'],
  };

  validateRecord(record);
  validateReceipt(receipt);

  const evidenceDir = preflight.evidence_dir;
  const casesFile = path.join(evidenceDir, 'cases.jsonl');
  const receiptsFile = path.join(evidenceDir, 'recording-receipts.jsonl');
  const caseLine = `${JSON.stringify(record)}\n`;
  const receiptLine = `${JSON.stringify(receipt)}\n`;
  let fd;
  let currentStage = 'mkdir';
  try {
    mkdirSync(evidenceDir, { recursive: true });
    currentStage = 'open';
    fd = ioOpen(casesFile, 'a');
    currentStage = 'case_write';
    ioWrite(fd, caseLine);
    currentStage = 'case_fsync';
    ioFsync(fd);
    ioClose(fd);
    fd = undefined;

    currentStage = 'receipt_open';
    fd = ioOpen(receiptsFile, 'a');
    currentStage = 'receipt_write';
    ioWrite(fd, receiptLine);
    currentStage = 'receipt_fsync';
    ioFsync(fd);
    ioClose(fd);
    fd = undefined;
  } catch (error) {
    writeRecordingError(preflight, caseId, currentStage, error);
    fail('EVIDENCE_WRITE_FAILED', `cannot write evidence at ${currentStage}: ${error.message}`);
  } finally {
    if (fd !== undefined) {
      try {
        ioClose(fd);
      } catch {
        // Closing a failed descriptor must not hide the original write error.
      }
    }
  }

  RECORDED_CASE_IDS.add(caseId);
  return record;
}

export async function runRecordedCase(caseId, meta, fn) {
  let outcome;
  try {
    await fn();
    outcome = {
      status: 'PASS',
      actual: { test_outcome: 'PASS', error: null },
    };
  } catch (error) {
    outcome = {
      status: 'FAIL',
      actual: {
        test_outcome: 'FAIL',
        error: { code: error?.code ?? null, message: error?.message ?? String(error) },
      },
      error,
    };
  }

  try {
    recordCase(caseId, outcome, meta);
  } catch (recordingError) {
    if (outcome.status === 'FAIL') {
      recordingError.message = `test failed and evidence recording failed: ${recordingError.message}`;
      recordingError.cause = outcome.error;
    }
    throw recordingError;
  }

  if (outcome.status === 'FAIL') throw outcome.error;
}

export function readText(relativePath) {
  return readFileSync(path.resolve(relativePath), 'utf8');
}
