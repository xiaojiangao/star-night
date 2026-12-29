/**
 * M5.1: trusted tool definitions and registration.
 *
 * This module deliberately does NOT execute handlers, read files, or touch the
 * database. It only owns immutable definitions, version lookup, handler
 * binding, enabled state, and startup completeness checks. Tool Runtime is a
 * separate M5.2 concern.
 */
import { validateSchema } from './tool-schema.js';

const TOOL_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const CAPABILITY = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;

export const TOOL_CATEGORIES = new Set(['workspace', 'search', 'document', 'project']);
export const TOOL_RISKS = new Set(['low', 'medium', 'high']);
export const TOOL_SIDE_EFFECTS = new Set([
  'none', 'read', 'proposal', 'session', 'write', 'exec', 'external',
]);
export const TOOL_REVERSIBILITY = new Set([
  'read-only', 'reversible', 'irreversible', 'unknown',
]);
export const TOOL_APPROVAL = new Set(['never', 'when-write', 'always', 'user-confirmed']);
export const TOOL_SCOPES = new Set(['project', 'collection', 'file', 'task']);
export const TOOL_VERIFICATION = new Set(['schema-only', 'business-proof']);
export const TOOL_AUDIT_OWNERS = new Set(['runtime', 'handler']);
export const TOOL_PROOF_KINDS = new Set([
  'proposal-hash',
  'version-record',
  'working-hash',
  'verification-record',
  'process-exit',
]);
const IDEMPOTENCY = new Set(['none', 'read-only', 'content-equal', 'call-id']);
const RECONCILIATION = new Set(['none', 'content-hash', 'state-query', 'manual']);
const COMPENSATION = new Set(['none', 'restore-snapshot', 'manual']);
const CAPABILITY_KEYS = new Set([
  'idempotency', 'reconciliation', 'compensation', 'exactlyOnce',
]);

export class ToolRegistryError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ToolRegistryError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new ToolRegistryError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function assertString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('TOOL_DEFINITION_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
}

function assertBoolean(value, label, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    fail('TOOL_DEFINITION_INVALID', `${label} 必须是 boolean。`, { field: label });
  }
  return value;
}

function assertPositiveInt(value, label, { maximum = 600000 } = {}) {
  if (!Number.isInteger(value) || value <= 0 || value > maximum) {
    fail('TOOL_DEFINITION_INVALID', `${label} 必须是 1..${maximum} 的整数。`, { field: label });
  }
  return value;
}

function parseVersion(version) {
  const match = typeof version === 'string' ? SEMVER.exec(version) : null;
  if (!match) {
    fail('TOOL_VERSION_INVALID', `版本必须是 x.y.z：${String(version)}`, { version });
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function assertStringArray(value, label, { allowEmpty = false, pattern = null } = {}) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    fail('TOOL_DEFINITION_INVALID', `${label} 必须是非空数组。`, { field: label });
  }
  const seen = new Set();
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || !item) {
      fail('TOOL_DEFINITION_INVALID', `${label}[${index}] 必须是非空字符串。`, { field: label });
    }
    if (pattern && !pattern.test(item)) {
      fail('TOOL_DEFINITION_INVALID', `${label}[${index}] 格式不合法：${item}`, { field: label });
    }
    if (seen.has(item)) {
      fail('TOOL_DEFINITION_INVALID', `${label} 重复：${item}`, { field: label });
    }
    seen.add(item);
  }
  return [...value];
}

function assertEnum(value, label, allowed) {
  if (!allowed.has(value)) {
    fail('TOOL_DEFINITION_INVALID', `${label} 不支持：${String(value)}`, { field: label });
  }
  return value;
}

function assertCapabilities(value) {
  if (!isPlainObject(value)) {
    fail('TOOL_DEFINITION_INVALID', 'capabilities 必须是对象。', { field: 'capabilities' });
  }
  for (const key of Object.keys(value)) {
    if (!CAPABILITY_KEYS.has(key)) {
      fail('TOOL_DEFINITION_INVALID', `capabilities 不支持字段：${key}`, {
        field: 'capabilities',
      });
    }
  }
  for (const key of CAPABILITY_KEYS) {
    if (!hasOwn(value, key)) {
      fail('TOOL_DEFINITION_INVALID', `capabilities 缺少 ${key}。`, {
        field: 'capabilities',
      });
    }
  }
  assertEnum(value.idempotency, 'capabilities.idempotency', IDEMPOTENCY);
  assertEnum(value.reconciliation, 'capabilities.reconciliation', RECONCILIATION);
  assertEnum(value.compensation, 'capabilities.compensation', COMPENSATION);
  if (typeof value.exactlyOnce !== 'boolean') {
    fail('TOOL_DEFINITION_INVALID', 'capabilities.exactlyOnce 必须是 boolean。', {
      field: 'capabilities',
    });
  }
  return {
    idempotency: value.idempotency,
    reconciliation: value.reconciliation,
    compensation: value.compensation,
    exactlyOnce: value.exactlyOnce,
  };
}

function assertSchema(schema, label) {
  try {
    validateSchema(schema, label);
  } catch (error) {
    fail('TOOL_DEFINITION_INVALID', `${label} 不合法：${error.message}`, {
      field: label,
      cause: error.code,
    });
  }
  if (schema.type !== 'object') {
    fail('TOOL_DEFINITION_INVALID', `${label} 顶层必须是 object。`, { field: label });
  }
  if (hasOwn(schema, 'additionalProperties') && schema.additionalProperties !== false) {
    fail('TOOL_DEFINITION_INVALID', `${label} 必须 additionalProperties=false。`, {
      field: label,
    });
  }
}

/**
 * Validate and normalize one trusted ToolDefinition. Unknown permissions or
 * credential-shaped fields are rejected rather than copied through.
 */
export function validateToolDefinition(definition) {
  if (!isPlainObject(definition)) {
    fail('TOOL_DEFINITION_INVALID', 'ToolDefinition 必须是对象。');
  }

  const allowedKeys = new Set([
    'name', 'version', 'title', 'description', 'inputSchema', 'outputSchema',
    'category', 'risk', 'sideEffect', 'reversibility', 'requiredCapabilities',
    'scopes', 'approval', 'capabilities', 'timeoutMs', 'maxConcurrent',
    'resultLimitBytes', 'redact', 'enabledByDefault', 'verification', 'proofKind',
    'audit',
  ]);
  for (const key of Object.keys(definition)) {
    if (!allowedKeys.has(key)) {
      fail('TOOL_DEFINITION_INVALID', `ToolDefinition 不支持字段：${key}`, { field: key });
    }
  }

  assertString(definition.name, 'name');
  if (!TOOL_NAME.test(definition.name)) {
    fail('TOOL_DEFINITION_INVALID', `工具名不合法：${definition.name}`, { field: 'name' });
  }
  parseVersion(definition.version);
  assertString(definition.title, 'title');
  assertString(definition.description, 'description');
  assertSchema(definition.inputSchema, 'inputSchema');
  assertSchema(definition.outputSchema, 'outputSchema');
  assertEnum(definition.category, 'category', TOOL_CATEGORIES);
  assertEnum(definition.risk, 'risk', TOOL_RISKS);
  assertEnum(definition.sideEffect, 'sideEffect', TOOL_SIDE_EFFECTS);
  assertEnum(definition.reversibility, 'reversibility', TOOL_REVERSIBILITY);
  const requiredCapabilities = assertStringArray(
    definition.requiredCapabilities,
    'requiredCapabilities',
    { pattern: CAPABILITY },
  );
  const scopes = assertStringArray(definition.scopes, 'scopes', { pattern: /^(project|collection|file|task)$/ });
  for (const scope of scopes) assertEnum(scope, 'scopes', TOOL_SCOPES);
  assertEnum(definition.approval, 'approval', TOOL_APPROVAL);
  const capabilities = assertCapabilities(definition.capabilities);
  const timeoutMs = assertPositiveInt(definition.timeoutMs, 'timeoutMs');
  const maxConcurrent = assertPositiveInt(definition.maxConcurrent, 'maxConcurrent', { maximum: 32 });
  const resultLimitBytes = assertPositiveInt(definition.resultLimitBytes, 'resultLimitBytes', {
    maximum: 64 * 1024 * 1024,
  });
  const redact = definition.redact === undefined
    ? []
    : assertStringArray(definition.redact, 'redact', { allowEmpty: true });
  const enabledByDefault = assertBoolean(definition.enabledByDefault, 'enabledByDefault', true);
  assertEnum(definition.verification, 'verification', TOOL_VERIFICATION);

  if (definition.proofKind !== undefined) {
    assertEnum(definition.proofKind, 'proofKind', TOOL_PROOF_KINDS);
  }

  if (definition.sideEffect === 'write' && definition.approval !== 'always') {
    fail('TOOL_DEFINITION_INVALID', 'write 工具必须 approval=always。', { field: 'approval' });
  }
  if (definition.sideEffect === 'exec'
    && !['always', 'user-confirmed'].includes(definition.approval)) {
    fail('TOOL_DEFINITION_INVALID', 'exec 工具必须由 Wait 审批或用户明确发起。', { field: 'approval' });
  }
  if (definition.approval === 'user-confirmed' && definition.sideEffect !== 'exec') {
    fail('TOOL_DEFINITION_INVALID', 'user-confirmed 只允许 exec 工具。', { field: 'approval' });
  }
  if (definition.sideEffect === 'write' || definition.sideEffect === 'exec') {
    if (definition.verification !== 'business-proof') {
      fail('TOOL_DEFINITION_INVALID', 'write/exec 工具必须 verification=business-proof。', {
        field: 'verification',
      });
    }
    if (!definition.proofKind) {
      fail('TOOL_DEFINITION_INVALID', 'write/exec 工具必须声明 proofKind。', {
        field: 'proofKind',
      });
    }
  }
  const audit = definition.audit === undefined ? 'runtime' : definition.audit;
  assertEnum(audit, 'audit', TOOL_AUDIT_OWNERS);
  if (audit === 'handler'
    && definition.sideEffect !== 'write'
    && definition.sideEffect !== 'exec') {
    fail('TOOL_DEFINITION_INVALID', 'audit=handler 只允许 write/exec 工具。', {
      field: 'audit',
    });
  }
  if (definition.verification === 'business-proof' && !definition.proofKind) {
    fail('TOOL_DEFINITION_INVALID', 'business-proof 工具必须声明 proofKind。', {
      field: 'proofKind',
    });
  }
  if (definition.verification === 'schema-only' && definition.proofKind !== undefined) {
    fail('TOOL_DEFINITION_INVALID', 'schema-only 工具不能声明 proofKind。', {
      field: 'proofKind',
    });
  }

  return {
    name: definition.name,
    version: definition.version,
    title: definition.title,
    description: definition.description,
    inputSchema: structuredClone(definition.inputSchema),
    outputSchema: structuredClone(definition.outputSchema),
    category: definition.category,
    risk: definition.risk,
    sideEffect: definition.sideEffect,
    reversibility: definition.reversibility,
    requiredCapabilities,
    scopes,
    approval: definition.approval,
    capabilities,
    timeoutMs,
    maxConcurrent,
    resultLimitBytes,
    redact,
    enabledByDefault,
    verification: definition.verification,
    audit,
    ...(definition.proofKind ? { proofKind: definition.proofKind } : {}),
  };
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function latestVersion(versions) {
  let latest = null;
  for (const version of versions.keys()) {
    if (latest === null || compareVersions(version, latest) > 0) latest = version;
  }
  return latest;
}

export class ToolRegistry {
  constructor() {
    this.tools = new Map();
  }

  register(definition, { handler = null, enabled = null } = {}) {
    const normalized = deepFreeze(validateToolDefinition(definition));
    const versions = this.tools.get(normalized.name) ?? new Map();
    if (versions.has(normalized.version)) {
      fail('TOOL_DUPLICATE', `工具已注册：${normalized.name}@${normalized.version}`, {
        name: normalized.name,
        version: normalized.version,
      });
    }
    if (handler !== null && typeof handler !== 'function') {
      fail('TOOL_HANDLER_INVALID', 'handler 必须是函数。', { name: normalized.name });
    }
    if (enabled !== null && typeof enabled !== 'boolean') {
      fail('TOOL_DEFINITION_INVALID', 'enabled 必须是 boolean。', { name: normalized.name });
    }
    const entry = {
      definition: normalized,
      handler,
      enabled: enabled === null ? normalized.enabledByDefault : enabled,
    };
    versions.set(normalized.version, entry);
    this.tools.set(normalized.name, versions);
    return normalized;
  }

  bindHandler(name, handler, { version = null } = {}) {
    if (typeof handler !== 'function') {
      fail('TOOL_HANDLER_INVALID', 'handler 必须是函数。', { name });
    }
    const entry = this._entry(name, version);
    entry.handler = handler;
    return entry.definition;
  }

  get(name, version = null) {
    return this._entry(name, version).definition;
  }

  has(name, version = null) {
    try {
      this._entry(name, version);
      return true;
    } catch (error) {
      if (error instanceof ToolRegistryError && error.code === 'TOOL_NOT_FOUND') return false;
      throw error;
    }
  }

  listVersions(name) {
    const versions = this.tools.get(name);
    if (!versions) {
      fail('TOOL_NOT_FOUND', `未知工具：${name}`, { name });
    }
    return [...versions.keys()].sort((left, right) => compareVersions(right, left));
  }

  list({ enabledOnly = false } = {}) {
    const result = [];
    for (const versions of this.tools.values()) {
      for (const entry of versions.values()) {
        if (!enabledOnly || entry.enabled) result.push(entry.definition);
      }
    }
    return result.sort((left, right) => {
      const byName = left.name.localeCompare(right.name);
      return byName || compareVersions(right.version, left.version);
    });
  }

  setEnabled(name, enabled, { version = null } = {}) {
    if (typeof enabled !== 'boolean') {
      fail('TOOL_DEFINITION_INVALID', 'enabled 必须是 boolean。', { name });
    }
    const entry = this._entry(name, version);
    entry.enabled = enabled;
    return entry.definition;
  }

  isEnabled(name, version = null) {
    return this._entry(name, version).enabled;
  }

  /**
   * Resolve a tool for a future Runtime call. This never executes the handler.
   * Disabled or handler-less tools are not executable.
   */
  resolveExecutable(name, { version = null } = {}) {
    const entry = this._entry(name, version);
    if (!entry.enabled) {
      fail('TOOL_DISABLED', `工具已禁用：${name}@${entry.definition.version}`, {
        name,
        version: entry.definition.version,
      });
    }
    if (typeof entry.handler !== 'function') {
      fail('TOOL_HANDLER_MISSING', `工具缺少 handler：${name}@${entry.definition.version}`, {
        name,
        version: entry.definition.version,
      });
    }
    return { definition: entry.definition, handler: entry.handler };
  }

  /**
   * Startup integrity check. No handler is invoked; only presence/type and
   * definition immutability are checked.
   */
  assertComplete({ requireHandlers = true } = {}) {
    for (const [name, versions] of this.tools) {
      for (const [version, entry] of versions) {
        if (!entry.definition || entry.definition.name !== name
          || entry.definition.version !== version) {
          fail('TOOL_INCOMPLETE', `注册表内部定义不一致：${name}@${version}`);
        }
        if (!Object.isFrozen(entry.definition)) {
          fail('TOOL_INCOMPLETE', `工具定义未冻结：${name}@${version}`);
        }
        if (!Array.isArray(entry.definition.requiredCapabilities)
          || entry.definition.requiredCapabilities.length === 0) {
          fail('TOOL_INCOMPLETE', `工具缺少 capability：${name}@${version}`);
        }
        if (requireHandlers && typeof entry.handler !== 'function') {
          fail('TOOL_HANDLER_MISSING', `工具缺少 handler：${name}@${version}`, {
            name,
            version,
          });
        }
      }
    }
    return true;
  }

  _entry(name, version) {
    const versions = this.tools.get(name);
    if (!versions) {
      fail('TOOL_NOT_FOUND', `未知工具：${name}`, { name });
    }
    const selected = version ?? latestVersion(versions);
    const entry = selected === null ? null : versions.get(selected);
    if (!entry) {
      fail('TOOL_NOT_FOUND', `未知工具版本：${name}@${version}`, { name, version });
    }
    return entry;
  }
}

export function createToolRegistry() {
  return new ToolRegistry();
}
