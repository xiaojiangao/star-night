import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { ToolRuntime, toolArgsHash } from '../src/core/tool-runtime.js';
import { DOCUMENT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-document.js';

let root = '';
let project = null;

function objectSchema(properties, required = []) {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
  };
}

function writeDefinition(overrides = {}) {
  return {
    name: 'test.write',
    version: '1.0.0',
    title: '测试写工具',
    description: 'B1.2 Runtime 写模式测试工具。',
    category: 'workspace',
    risk: 'medium',
    sideEffect: 'write',
    reversibility: 'reversible',
    requiredCapabilities: ['workspace.write'],
    scopes: ['project'],
    approval: 'always',
    capabilities: {
      idempotency: 'call-id',
      reconciliation: 'state-query',
      compensation: 'manual',
      exactlyOnce: false,
    },
    timeoutMs: 1000,
    maxConcurrent: 1,
    resultLimitBytes: 1024,
    redact: [],
    enabledByDefault: true,
    verification: 'business-proof',
    proofKind: 'working-hash',
    audit: 'handler',
    inputSchema: objectSchema({ path: { type: 'string' } }, ['path']),
    outputSchema: objectSchema({ ok: { type: 'boolean' } }, ['ok']),
    ...overrides,
  };
}

function readDefinition(overrides = {}) {
  return {
    ...writeDefinition(),
    name: 'test.read',
    title: '测试读工具',
    sideEffect: 'read',
    reversibility: 'read-only',
    approval: 'never',
    capabilities: {
      idempotency: 'read-only',
      reconciliation: 'none',
      compensation: 'none',
      exactlyOnce: false,
    },
    verification: 'schema-only',
    audit: 'runtime',
    proofKind: undefined,
    ...overrides,
  };
}

function runtimeFor(definition, {
  handler = null,
  allowWrite = true,
  approvalGate = null,
} = {}) {
  const registry = createToolRegistry();
  registry.register(definition, {
    handler: handler ?? (async () => ({ content: { ok: true }, auditCallId: 'audit-call-1' })),
  });
  return new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry,
    allowedTools: [definition.name],
    allowWrite,
    approvalGate,
  });
}

function contextFor(runtime, overrides = {}) {
  return runtime.createContext({
    runId: 'run-b1-2',
    traceId: 'trace-b1-2',
    capabilities: [
      'workspace.write',
      'document.read',
      'document.propose',
      'document.apply',
      'document.verify',
      'document.save',
    ],
    scopes: [{ type: 'project', id: project.projectId }],
    identity: 'local-user',
    deviceId: 'dev-1',
    waitId: 'wait-1',
    ...overrides,
  });
}

function grantFor({
  tool = 'test.write',
  args = { path: 'a.txt' },
  callId = 'model-call-1',
  kind = 'apply',
  identity = 'local-user',
  deviceId = 'dev-1',
  waitId = 'wait-1',
} = {}) {
  return {
    waitId,
    modelCallId: callId,
    tool,
    argsHash: toolArgsHash(args),
    approvalId: 'approval-1',
    approvalKind: kind,
    identity,
    deviceId,
  };
}

function applyGate(overrides = {}) {
  return async () => ({ kind: 'apply', proposalId: 'prop-1', ...overrides });
}

function countCalls() {
  return project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-runtime-write-'));
  project = openProject(root);
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B1.2-01：默认只读 Runtime 仍拒绝写工具，Handler 不执行', async () => {
  let called = 0;
  const runtime = runtimeFor(writeDefinition(), {
    handler: async () => { called += 1; return { content: { ok: true } }; },
    allowWrite: false,
  });
  const result = await runtime.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtime),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'denied');
  assert.equal(called, 0);
});

test('B1.2-02：审批工具无 Grant 时返回 awaiting_approval，不调用 Handler', async () => {
  let called = 0;
  const runtime = runtimeFor(writeDefinition(), {
    handler: async () => { called += 1; return { content: { ok: true } }; },
    approvalGate: applyGate(),
  });
  const before = countCalls();
  const result = await runtime.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtime),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.approval.kind, 'apply');
  assert.equal(result.approval.proposalId, 'prop-1');
  assert.equal(result.callId, 'model-call-1');
  assert.equal(called, 0);
  assert.equal(countCalls(), before);
});

test('B1.2-03：匹配的 Grant/token 才把 token 交给 Handler；audit=runtime 写 tool_call', async () => {
  let seenToken = null;
  let seenGrant = null;
  const runtime = runtimeFor(writeDefinition({ audit: 'runtime' }), {
    handler: async (_args, context) => {
      seenToken = context.approvalToken;
      seenGrant = context.approvalGrant;
      return { content: { ok: true } };
    },
    approvalGate: applyGate(),
  });
  const args = { path: 'a.txt' };
  const ctx = contextFor(runtime, {
    approvalGrant: grantFor({ args }),
    approvalToken: 'secret-token',
  });
  const result = await runtime.execute('test.write', args, {
    context: ctx,
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(seenToken, 'secret-token');
  assert.equal(seenGrant.approvalId, 'approval-1');
  assert.ok(result.callId);
  const row = project.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(result.callId);
  assert.equal(row.status, 'succeeded');
});

test('B1.2-04：Grant 任一绑定不匹配都拒绝，Handler 不执行', async () => {
  const cases = [
    { name: 'callId', grant: grantFor({ callId: 'other-call' }) },
    { name: 'tool', grant: grantFor({ tool: 'test.other' }) },
    { name: 'argsHash', grant: grantFor({ args: { path: 'other.txt' } }) },
    { name: 'kind', grant: grantFor({ kind: 'save' }) },
    { name: 'identity', grant: grantFor({ identity: 'other-user' }) },
    { name: 'deviceId', grant: grantFor({ deviceId: 'dev-2' }) },
    { name: 'waitId', grant: grantFor({ waitId: 'wait-2' }) },
  ];
  for (const { name, grant } of cases) {
    let called = 0;
    const runtime = runtimeFor(writeDefinition(), {
      handler: async () => { called += 1; return { content: { ok: true } }; },
      approvalGate: applyGate(),
    });
    const result = await runtime.execute('test.write', { path: 'a.txt' }, {
      context: contextFor(runtime, { approvalGrant: grant, approvalToken: 'token' }),
      callId: 'model-call-1',
    });
    assert.equal(result.status, 'denied', name);
    assert.equal(result.error.code, 'APPROVAL_GRANT_MISMATCH', name);
    assert.equal(called, 0, name);
  }
});

test('B1.2-05：Grant 缺 token、token 缺 Grant 都拒绝', async () => {
  for (const contextOverrides of [
    { approvalGrant: grantFor() },
    { approvalToken: 'token' },
  ]) {
    let called = 0;
    const runtime = runtimeFor(writeDefinition(), {
      handler: async () => { called += 1; return { content: { ok: true } }; },
      approvalGate: applyGate(),
    });
    const result = await runtime.execute('test.write', { path: 'a.txt' }, {
      context: contextFor(runtime, contextOverrides),
      callId: 'model-call-1',
    });
    assert.equal(result.status, 'denied');
    assert.equal(result.error.code, 'APPROVAL_GRANT_MISMATCH');
    assert.equal(called, 0);
  }
});

test('B1.2-06：ApprovalGate 错误或缺失时不得执行 Handler', async () => {
  let called = 0;
  const errorGate = async () => ({ error: { code: 'TRANSACTION_NOT_VERIFIED', message: '未验证。' } });
  const runtimeError = runtimeFor(writeDefinition(), {
    handler: async () => { called += 1; return { content: { ok: true } }; },
    approvalGate: errorGate,
  });
  const denied = await runtimeError.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtimeError),
    callId: 'model-call-1',
  });
  assert.equal(denied.status, 'denied');
  assert.equal(denied.error.code, 'TRANSACTION_NOT_VERIFIED');

  const runtimeMissing = runtimeFor(writeDefinition(), {
    handler: async () => { called += 1; return { content: { ok: true } }; },
  });
  const missing = await runtimeMissing.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtimeMissing),
    callId: 'model-call-1',
  });
  assert.equal(missing.status, 'denied');
  assert.equal(missing.error.code, 'APPROVAL_GATE_REQUIRED');
  assert.equal(called, 0);
});

test('B1.2-07：审批工具缺少模型 callId 时拒绝', async () => {
  const runtime = runtimeFor(writeDefinition(), { approvalGate: applyGate() });
  const result = await runtime.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtime),
  });
  assert.equal(result.status, 'denied');
  assert.equal(result.error.code, 'APPROVAL_CALL_ID_REQUIRED');
});

test('B1.2-08：audit=handler 成功不重复写 tool_call，使用 Handler 提供的审计 ID', async () => {
  const runtime = runtimeFor(writeDefinition({ audit: 'handler' }), {
    handler: async () => ({ content: { ok: true }, auditCallId: 'handler-audit-1' }),
    approvalGate: applyGate(),
  });
  const args = { path: 'a.txt' };
  const before = countCalls();
  const result = await runtime.execute('test.write', args, {
    context: contextFor(runtime, {
      approvalGrant: grantFor({ args }),
      approvalToken: 'token',
    }),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.callId, 'handler-audit-1');
  assert.equal(countCalls(), before);
});

test('B1.2-09：audit=handler 的前置拒绝仍写审计，Handler 不执行', async () => {
  let called = 0;
  const runtime = runtimeFor(writeDefinition({ audit: 'handler' }), {
    handler: async () => { called += 1; return { content: { ok: true } }; },
    approvalGate: applyGate(),
  });
  const before = countCalls();
  const result = await runtime.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtime, { approvalToken: 'token' }),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'denied');
  assert.equal(result.error.code, 'APPROVAL_GRANT_MISMATCH');
  assert.equal(called, 0);
  assert.equal(countCalls(), before + 1);
});

test('B1.2-10：非审批工具拿不到 Grant/token', async () => {
  let seen = null;
  const runtime = runtimeFor(readDefinition(), {
    handler: async (_args, context) => {
      seen = context;
      return { content: { ok: true } };
    },
  });
  const result = await runtime.execute('test.read', { path: 'a.txt' }, {
    context: contextFor(runtime, {
      approvalGrant: grantFor({ tool: 'test.read' }),
      approvalToken: 'secret',
    }),
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(seen.approvalGrant, null);
  assert.equal(seen.approvalToken, null);
  assert.equal(seen.waitId, null);
});

test('B1.2-11：ApprovalGate 可用 { describe } 对象注入', async () => {
  const runtime = runtimeFor(writeDefinition(), {
    approvalGate: {
      async describe() {
        return { kind: 'apply', proposalId: 'prop-object' };
      },
    },
  });
  const result = await runtime.execute('test.write', { path: 'a.txt' }, {
    context: contextFor(runtime),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.approval.proposalId, 'prop-object');
});

test('B1.2-12：写模式仍拒绝 exec/external，不开放通用执行', async () => {
  const execDef = writeDefinition({
    name: 'test.exec',
    sideEffect: 'exec',
    category: 'project',
    proofKind: 'process-exit',
  });
  const runtime = runtimeFor(execDef, { approvalGate: applyGate() });
  const result = await runtime.execute('test.exec', { path: 'a.txt' }, {
    context: contextFor(runtime, { capabilities: ['workspace.write'] }),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'denied');
  assert.equal(result.error.code, 'TOOL_NOT_ALLOWED');
});

test('B1.2-13：B1.1 的 Document 定义仍只作为元数据，不因 Runtime 写模式自动可执行', async () => {
  const definition = DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'];
  const runtime = runtimeFor(definition, {
    handler: async () => ({
      content: {
        transactionId: 'tx',
        status: 'applied',
        workingHash: 'sha256:x',
        documentId: 'doc',
        reviewAcceptanceId: 'acc',
        approvalId: 'appr',
      },
    }),
    approvalGate: applyGate(),
  });
  const result = await runtime.execute('document.apply_edit', {
    proposalId: 'prop',
    proposalHash: 'sha256:x',
    acceptedOperationIds: ['op'],
  }, {
    context: contextFor(runtime),
    callId: 'model-call-1',
  });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(result.approval.kind, 'apply');
});
