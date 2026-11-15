import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ToolRegistryError,
  createToolRegistry,
  validateToolDefinition,
} from '../src/core/tool-registry.js';

function readDefinition(overrides = {}) {
  return {
    name: 'workspace.list',
    version: '1.0.0',
    title: '列出工作区',
    description: '列出项目内的文件与目录，只读。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', maxLength: 512 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        entries: { type: 'array', items: { type: 'string' } },
      },
    },
    category: 'workspace',
    risk: 'low',
    sideEffect: 'read',
    reversibility: 'read-only',
    requiredCapabilities: ['workspace.read'],
    scopes: ['project'],
    approval: 'never',
    capabilities: {
      idempotency: 'read-only',
      reconciliation: 'none',
      compensation: 'none',
      exactlyOnce: false,
    },
    timeoutMs: 5000,
    maxConcurrent: 2,
    resultLimitBytes: 1024 * 1024,
    redact: [],
    enabledByDefault: true,
    verification: 'schema-only',
    ...overrides,
  };
}

function saveDefinition(overrides = {}) {
  return {
    name: 'document.save',
    version: '1.0.0',
    title: '保存文档',
    description: '独立审批后保存文档并生成版本。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['transactionId'],
      properties: { transactionId: { type: 'string' } },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { versionId: { type: 'string' } },
    },
    category: 'document',
    risk: 'high',
    sideEffect: 'write',
    reversibility: 'reversible',
    requiredCapabilities: ['document.save'],
    scopes: ['project', 'file'],
    approval: 'always',
    capabilities: {
      idempotency: 'call-id',
      reconciliation: 'content-hash',
      compensation: 'restore-snapshot',
      exactlyOnce: false,
    },
    timeoutMs: 30000,
    maxConcurrent: 1,
    resultLimitBytes: 1024 * 1024,
    redact: ['token'],
    enabledByDefault: true,
    verification: 'business-proof',
    proofKind: 'version-record',
    ...overrides,
  };
}

function assertCode(fn, code) {
  assert.throws(fn, (error) => error instanceof ToolRegistryError && error.code === code);
}

test('M5-01/02：合法工具注册、查询、枚举和版本管理', () => {
  const registry = createToolRegistry();
  const v1 = registry.register(readDefinition(), { handler: () => ({}) });
  registry.register(readDefinition({ version: '1.1.0' }), { handler: () => ({}) });
  registry.register(saveDefinition(), { handler: () => ({}) });

  assert.equal(v1.name, 'workspace.list');
  assert.equal(registry.get('workspace.list').version, '1.1.0');
  assert.equal(registry.get('workspace.list', '1.0.0').version, '1.0.0');
  assert.deepEqual(registry.listVersions('workspace.list'), ['1.1.0', '1.0.0']);
  assert.equal(registry.list().length, 3);
  assert.equal(registry.list({ enabledOnly: true }).length, 3);
  assert.equal(registry.has('document.save'), true);
  assert.equal(registry.has('missing.tool'), false);
  assert.equal(registry.assertComplete(), true);
});

test('M5-01：重复名称+版本、非法版本、缺 capability 被拒绝', () => {
  const registry = createToolRegistry();
  registry.register(readDefinition(), { handler: () => ({}) });
  assertCode(
    () => registry.register(readDefinition(), { handler: () => ({}) }),
    'TOOL_DUPLICATE',
  );
  assertCode(
    () => registry.register(readDefinition({ version: '1.1' }), { handler: () => ({}) }),
    'TOOL_VERSION_INVALID',
  );
  assertCode(
    () => registry.register(readDefinition({
      version: '1.0.1',
      category: 'other',
    }), { handler: () => ({}) }),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => registry.register(readDefinition({
      version: '1.0.2',
      requiredCapabilities: [],
    }), { handler: () => ({}) }),
    'TOOL_DEFINITION_INVALID',
  );
});

test('M5-01/03：不合法 schema、未知权限字段、写工具缺少 proof 被拒绝', () => {
  assertCode(
    () => registryDefinitionWithInput({
      type: 'object',
      additionalProperties: true,
      properties: {},
    }),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => validateToolDefinition(readDefinition({
      permissions: ['*'],
    })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => validateToolDefinition(saveDefinition({ verification: 'schema-only' })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => validateToolDefinition(saveDefinition({ proofKind: undefined })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => validateToolDefinition(saveDefinition({ approval: 'never' })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => validateToolDefinition(readDefinition({ name: 'Bad Tool' })),
    'TOOL_DEFINITION_INVALID',
  );
});

function registryDefinitionWithInput(inputSchema) {
  return validateToolDefinition(readDefinition({ inputSchema }));
}

test('M5-02：未知工具不能查询为可执行工具', () => {
  const registry = createToolRegistry();
  registry.register(readDefinition(), { handler: () => ({}) });
  assertCode(() => registry.get('missing.tool'), 'TOOL_NOT_FOUND');
  assertCode(() => registry.resolveExecutable('missing.tool'), 'TOOL_NOT_FOUND');
  assertCode(
    () => registry.resolveExecutable('workspace.list', { version: '9.9.9' }),
    'TOOL_NOT_FOUND',
  );
  assert.equal(registry.has('missing.tool'), false);
});

test('M5-01/02：缺失 handler、非法 handler、禁用工具不能执行', () => {
  const registry = createToolRegistry();
  registry.register(readDefinition());
  assert.equal(registry.assertComplete({ requireHandlers: false }), true);
  assertCode(() => registry.assertComplete(), 'TOOL_HANDLER_MISSING');
  assertCode(() => registry.resolveExecutable('workspace.list'), 'TOOL_HANDLER_MISSING');
  assertCode(
    () => registry.bindHandler('workspace.list', 'not-a-function'),
    'TOOL_HANDLER_INVALID',
  );
  registry.bindHandler('workspace.list', () => ({}));
  assert.equal(registry.assertComplete(), true);
  registry.setEnabled('workspace.list', false);
  assertCode(() => registry.resolveExecutable('workspace.list'), 'TOOL_DISABLED');
  assert.equal(registry.list({ enabledOnly: true }).length, 0);
  assert.equal(registry.get('workspace.list').name, 'workspace.list');
});

test('M5-04：模型输入不能修改已注册定义或权限，注册后源对象也不能回写', () => {
  const registry = createToolRegistry();
  const source = readDefinition();
  registry.register(source, { handler: () => ({}) });
  source.requiredCapabilities.push('workspace.write');
  source.scopes.push('file');
  source.approval = 'never';

  const definition = registry.get('workspace.list');
  assert.deepEqual(definition.requiredCapabilities, ['workspace.read']);
  assert.deepEqual(definition.scopes, ['project']);
  assert.equal(definition.approval, 'never');
  assert.equal(Object.isFrozen(definition), true);
  assert.equal(Object.isFrozen(definition.inputSchema), true);
  assert.equal(Object.isFrozen(definition.requiredCapabilities), true);
  assert.throws(() => {
    definition.approval = 'always';
  }, TypeError);
  assert.throws(() => {
    definition.inputSchema.type = 'array';
  }, TypeError);
});

test('M5-01/02：注册、查询、完整性检查不调用 handler', () => {
  const registry = createToolRegistry();
  let calls = 0;
  const handler = () => {
    calls += 1;
    throw new Error('Registry 不应调用 handler');
  };
  registry.register(readDefinition(), { handler });
  const definition = registry.get('workspace.list');
  assert.equal('handler' in definition, false);
  registry.list().forEach((item) => assert.equal('handler' in item, false));
  registry.listVersions('workspace.list');
  registry.assertComplete();
  const resolved = registry.resolveExecutable('workspace.list');
  assert.equal(typeof resolved.handler, 'function');
  assert.equal(calls, 0);
});

test('M5-04：注册和检查只读、明确拒绝未知定义字段', () => {
  const registry = createToolRegistry();
  registry.register(readDefinition(), { handler: () => ({}) });
  assertCode(
    () => registry.register(readDefinition({
      version: '1.0.3',
      handler: () => ({}),
    })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => registry.register(readDefinition({
      version: '1.0.4',
      timeoutMs: 0,
    })),
    'TOOL_DEFINITION_INVALID',
  );
  assertCode(
    () => registry.register(readDefinition({
      version: '1.0.5',
      maxConcurrent: 99,
    })),
    'TOOL_DEFINITION_INVALID',
  );
});
