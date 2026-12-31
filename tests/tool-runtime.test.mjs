import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { AuditLog } from '../src/core/audit-log.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { READ_ONLY_TOOL_DEFINITIONS } from '../src/core/tool-catalog.js';
import { DOCUMENT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-document.js';
import {
  ToolRuntime,
  createReadOnlyToolRuntime,
} from '../src/core/tool-runtime.js';
import { createToolRegistry } from '../src/core/tool-registry.js';

let root = '';
let project = null;
let fileDiscovery = null;
let knowledge = null;
let runtime = null;
let registry = null;
let context = null;
let outside = '';

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cloneDefinition(name, overrides = {}) {
  return {
    ...structuredClone(READ_ONLY_TOOL_DEFINITIONS[name]),
    ...overrides,
  };
}

function customRuntime({
  definition,
  handler,
  maxConcurrent = 4,
  maxResultBytes = 4 * 1024 * 1024,
  allowWrite = false,
}) {
  const customRegistry = createToolRegistry();
  customRegistry.register(definition, { handler });
  customRegistry.assertComplete();
  return new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry: customRegistry,
    maxConcurrent,
    maxResultBytes,
    allowWrite,
    allowedTools: [definition.name],
  });
}

function ctx(overrides = {}) {
  return runtime.createContext({
    runId: 'run-runtime-test',
    traceId: 'trace-runtime-test',
    ...overrides,
  });
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-runtime-'));
  outside = path.join(path.dirname(root), `outside-${path.basename(root)}.txt`);
  writeFileSync(outside, 'outside secret\\n');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x(){ LegacyClient.call(); } }\\n');
  writeFileSync(path.join(root, 'src', 'B.ts'), 'export const legacyClient = LegacyClient;');
  writeFileSync(path.join(root, 'src', 'Forbidden.ts'), 'LegacyClient must not be exposed.\\n');
  mkdirSync(path.join(root, 'restricted-zone', 'nested'), { recursive: true });
  writeFileSync(path.join(root, 'restricted-zone', 'nested', 'secret.md'), 'RESTRICTED-SUBTREE-CONTENT\\n');
  writeFileSync(path.join(root, 'README.md'), '# Docs\\n\\nLegacyClient is used here.\\n');
  writeFileSync(path.join(root, 'secret.key'), 'SHOULD-NOT-BE-READ\\n');
  project = openProject(root);
  fileDiscovery = createFileDiscoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  knowledge = createKnowledgeService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  knowledge.index();
  const built = createReadOnlyToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    fileDiscovery,
    knowledge,
  });
  runtime = built.runtime;
  registry = built.registry;
  context = ctx();
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
  if (outside) rmSync(outside, { force: true });
});

test('M5-06：六个只读工具真实执行，输出保留 data 可信度元数据', async () => {
  const listed = await runtime.execute('workspace.list', { path: 'src' }, { context });
  assert.equal(listed.status, 'succeeded');
  assert.ok(listed.data.content.entries.some((entry) => entry.path === 'src/A.java'));
  assert.equal(listed.data.authority, 'data');
  assert.equal(listed.data.trustedForInstructions, false);
  assert.ok(listed.callId);

  const rootList = await runtime.execute('workspace.list', {}, { context });
  assert.equal(rootList.status, 'succeeded');
  assert.equal(
    rootList.data.content.entries.some((entry) => entry.path === 'secret.key'),
    false,
  );
  assert.equal(
    rootList.data.content.entries.some((entry) => entry.path.startsWith('.startnight')),
    false,
  );

  const stat = await runtime.execute('file.stat', { path: 'src/A.java' }, { context });
  assert.equal(stat.status, 'succeeded');
  assert.equal(stat.data.content.exists, true);
  assert.match(stat.data.content.contentHash, /^sha256:/);

  const read = await runtime.execute('file.read', { path: 'src/A.java' }, { context });
  assert.equal(read.status, 'succeeded');
  assert.match(read.data.content.text, /LegacyClient/);
  assert.equal(read.data.content.authority, 'data');
  assert.deepEqual(read.data.taint, ['untrusted-content']);

  const search = await runtime.execute('file.search', { query: 'LegacyClient' }, { context });
  assert.equal(search.status, 'succeeded');
  assert.ok(search.data.content.hits.some((hit) => hit.path === 'src/A.java'));
  assert.equal(search.data.authority, 'data');

  const knowledgeResult = await runtime.execute(
    'knowledge.search',
    { query: 'LegacyClient' },
    { context },
  );
  assert.equal(knowledgeResult.status, 'succeeded');
  assert.ok(knowledgeResult.data.content.evidence.length >= 1);
  assert.equal(knowledgeResult.data.content.evidence[0].authority, 'data');

  const status = await runtime.execute('project.status', {}, { context });
  assert.equal(status.status, 'succeeded');
  assert.equal(status.data.content.projectId, project.projectId);
  assert.ok(status.data.content.index.files >= 1);
});

test('pending approval read redacts legacy stored arguments recursively', () => {
  const rawArgs = JSON.stringify({
    path: 'docs/report.md',
    metadata: {
      apiKey: 'legacy-pending-api-secret-123',
      note: 'ordinary approval metadata',
    },
  });
  project.db.prepare(`
    INSERT INTO tool_calls
      (id, project_id, tool, args_hash, args_redacted, status, policy, created_at, expires_at)
    VALUES ('legacy-pending-approval-redaction', ?, 'file.write', 'args-hash',
            ?, 'awaiting_approval', 'ask', ?, ?)
  `).run(project.projectId, rawArgs, Date.now(), Date.now() + 60_000);

  const pending = runtime.gateway.pendingApprovals()
    .find((row) => row.id === 'legacy-pending-approval-redaction');
  assert.ok(pending);
  assert.doesNotMatch(pending.args_redacted, /legacy-pending-api-secret-123/);
  const safeArgs = JSON.parse(pending.args_redacted);
  assert.equal(safeArgs.metadata.apiKey, '[REDACTED]');
  assert.equal(safeArgs.metadata.note, 'ordinary approval metadata');
});

test('task access deny policy blocks direct reads and filters search/list before content is exposed', async () => {
  const restricted = ctx({ deniedPaths: ['src/forbidden.ts'] });
  const direct = await runtime.execute('file.read', { path: 'SRC\\\\FORBIDDEN.TS' }, { context: restricted });
  assert.equal(direct.status, 'denied');
  assert.equal(direct.error.code, 'TOOL_TASK_ACCESS_DENIED');

  const search = await runtime.execute('file.search', { query: 'LegacyClient' }, { context: restricted });
  assert.equal(search.status, 'succeeded');
  assert.equal(search.data.content.hits.some((hit) => hit.path.toLowerCase() === 'src/forbidden.ts'), false);

  const symbolSearch = await runtime.execute('file.search', { query: 'legacyClient', kind: 'symbol' }, { context });
  assert.equal(symbolSearch.status, 'succeeded');
  assert.deepEqual(symbolSearch.data.content.hits.map((hit) => hit.path), ['src/B.ts']);
  const deniedSymbolSearch = await runtime.execute(
    'file.search',
    { query: 'legacyClient', kind: 'symbol' },
    { context: ctx({ deniedPaths: ['src/B.ts'] }) },
  );
  assert.equal(deniedSymbolSearch.status, 'succeeded');
  assert.equal(deniedSymbolSearch.data.content.total, 0);

  const listing = await runtime.execute('workspace.list', { path: 'src' }, { context: restricted });
  assert.equal(listing.status, 'succeeded');
  assert.equal(listing.data.content.entries.some((entry) => entry.path.toLowerCase() === 'src/forbidden.ts'), false);

  const restrictedSubtree = await runtime.execute('workspace.list', {}, {
    context: ctx({ deniedPaths: ['restricted-zone'] }),
  });
  assert.equal(restrictedSubtree.status, 'succeeded');
  assert.equal(
    restrictedSubtree.data.content.entries.some((entry) => entry.path.startsWith('restricted-zone')),
    false,
  );

  const documentRuntime = customRuntime({
    definition: structuredClone(DOCUMENT_TOOL_DEFINITIONS['document.open']),
    allowWrite: true,
    handler: async () => { throw new Error('denied document.open handler must not execute'); },
  });
  const opened = await documentRuntime.execute('document.open', { path: 'src/Forbidden.ts' }, {
    context: documentRuntime.createContext({
      capabilities: ['document.read'],
      deniedPaths: ['src/forbidden.ts'],
    }),
  });
  assert.equal(opened.status, 'denied');
  assert.equal(opened.error.code, 'TOOL_TASK_ACCESS_DENIED');

  const knowledgeSearch = await runtime.execute('knowledge.search', { query: 'LegacyClient' }, { context: restricted });
  assert.equal(knowledgeSearch.status, 'succeeded');
  assert.equal(knowledgeSearch.data.content.evidence.some((item) => item.path?.toLowerCase() === 'src/forbidden.ts'), false);

  const child = await runtime.execute('file.read', { path: 'src/forbidden.ts/child.md' }, { context: restricted });
  assert.equal(child.status, 'denied');
  const malformed = await runtime.execute('file.read', { path: 'src/Forbidden.ts' }, {
    context: ctx({ deniedPaths: ['../src/Forbidden.ts'] }),
  });
  assert.equal(malformed.status, 'denied');
  assert.equal(malformed.error.code, 'TOOL_CONTEXT_INVALID');
});

test('M5-02：未知工具、未知版本、禁用工具均拒绝并审计', async () => {
  const unknown = await runtime.execute('missing.tool', {}, { context });
  assert.equal(unknown.status, 'denied');
  assert.equal(unknown.error.code, 'TOOL_NOT_FOUND');
  assert.ok(unknown.callId);

  const badVersion = await runtime.execute('file.read', { path: 'src/A.java' }, {
    context,
    version: '9.9.9',
  });
  assert.equal(badVersion.status, 'denied');
  assert.equal(badVersion.error.code, 'TOOL_NOT_FOUND');

  registry.setEnabled('file.read', false);
  const disabled = await runtime.execute('file.read', { path: 'src/A.java' }, { context });
  registry.setEnabled('file.read', true);
  assert.equal(disabled.status, 'denied');
  assert.equal(disabled.error.code, 'TOOL_DISABLED');

  const missingHandlerRegistry = createToolRegistry();
  missingHandlerRegistry.register(cloneDefinition('file.read'));
  const missingHandler = new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry: missingHandlerRegistry,
    allowedTools: ['file.read'],
  });
  const noHandler = await missingHandler.execute('file.read', { path: 'src/A.java' }, {
    context: missingHandler.createContext(),
  });
  assert.equal(noHandler.status, 'denied');
  assert.equal(noHandler.error.code, 'TOOL_HANDLER_MISSING');
});

test('M5-03：非法参数、额外字段、参数伪造上下文被拒绝', async () => {
  const missing = await runtime.execute('file.read', {}, { context });
  assert.equal(missing.status, 'denied');
  assert.equal(missing.error.code, 'TOOL_ARGS_INVALID');

  const extra = await runtime.execute('file.read', {
    path: 'src/A.java',
    projectId: 'other-project',
  }, { context });
  assert.equal(extra.status, 'denied');
  assert.equal(extra.error.code, 'TOOL_ARGS_INVALID');

  const invalidContext = await runtime.execute('file.read', { path: 'src/A.java' }, {
    context: ctx({ projectId: 'other-project' }),
  });
  assert.equal(invalidContext.status, 'denied');
  assert.equal(invalidContext.error.code, 'TOOL_CONTEXT_INVALID');
});

test('M5-04：缺少 capability / 越界 scope 拒绝且不调用 Handler', async () => {
  const noCapability = await runtime.execute('file.read', { path: 'src/A.java' }, {
    context: ctx({ capabilities: ['workspace.search'] }),
  });
  assert.equal(noCapability.status, 'denied');
  assert.equal(noCapability.error.code, 'TOOL_CAPABILITY_DENIED');

  const wrongScope = await runtime.execute('workspace.list', { path: 'src' }, {
    context: ctx({ scopes: [{ type: 'file', id: 'src/A.java' }] }),
  });
  assert.equal(wrongScope.status, 'denied');
  assert.equal(wrongScope.error.code, 'TOOL_SCOPE_DENIED');

  let calls = 0;
  const spy = customRuntime({
    definition: cloneDefinition('file.read'),
    handler: async () => {
      calls += 1;
      return { content: { path: 'src/A.java', text: '', encoding: 'utf8', lineCount: 0, truncated: false } };
    },
  });
  const denied = await spy.execute('file.read', { path: 'src/A.java' }, {
    context: spy.createContext({ capabilities: [] }),
  });
  assert.equal(denied.status, 'denied');
  assert.equal(denied.error.code, 'TOOL_CAPABILITY_DENIED');
  assert.equal(calls, 0);
});

test('M5-05：ToolContext 由 Runtime 注入，model args 不能覆盖', async () => {
  const result = await runtime.execute('workspace.list', {
    path: 'src',
    capabilities: ['workspace.read', 'document.save'],
    identity: 'attacker',
  }, { context });
  assert.equal(result.status, 'denied');
  assert.equal(result.error.code, 'TOOL_ARGS_INVALID');
});

test('M5-12：Handler 超时返回 timeout，且不会伪装成功', async () => {
  const definition = cloneDefinition('workspace.list', { timeoutMs: 30 });
  const timed = customRuntime({
    definition,
    handler: async () => {
      await delay(200);
      return { content: { entries: [], truncated: false } };
    },
  });
  const result = await timed.execute('workspace.list', {}, { context: timed.createContext() });
  assert.equal(result.status, 'timeout');
  assert.equal(result.error.code, 'TOOL_TIMEOUT');
  assert.equal(result.execution.state, 'confirmed_failed');
  await delay(250);
});

test('M5-12：调用方 AbortSignal 取消 Handler，返回 cancelled', async () => {
  const controller = new AbortController();
  const definition = cloneDefinition('workspace.list', { timeoutMs: 1000 });
  const cancellable = customRuntime({
    definition,
    handler: async (args, handlerContext) => new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => resolve({ content: { entries: [], truncated: false } }),
        500,
      );
      handlerContext.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(handlerContext.signal.reason);
      }, { once: true });
    }),
  });
  const pending = cancellable.execute('workspace.list', {}, {
    context: cancellable.createContext({ signal: controller.signal }),
  });
  setTimeout(() => controller.abort(), 20);
  const result = await pending;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.error.code, 'TOOL_CANCELLED');
});

test('M5-12：并发上限生效，不同调用不互相绕过', async () => {
  const definition = cloneDefinition('workspace.list', { timeoutMs: 1000 });
  let active = 0;
  let maxActive = 0;
  const concurrent = customRuntime({
    definition,
    maxConcurrent: 2,
    handler: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(40);
      active -= 1;
      return { content: { entries: [], truncated: false } };
    },
  });
  const results = await Promise.all(Array.from({ length: 4 }, () => (
    concurrent.execute('workspace.list', {}, { context: concurrent.createContext() })
  )));
  assert.equal(results.every((result) => result.status === 'succeeded'), true);
  assert.ok(maxActive <= 2, `maxActive=${maxActive}`);
});

test('M5-22：输出 Schema 不合法或结果超限时返回失败，不返回 succeeded', async () => {
  const badOutput = customRuntime({
    definition: cloneDefinition('file.read'),
    handler: async () => ({ content: { bad: true } }),
  });
  const invalid = await badOutput.execute('file.read', { path: 'src/A.java' }, {
    context: badOutput.createContext(),
  });
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.error.code, 'TOOL_RESULT_SCHEMA');

  const largeOutput = customRuntime({
    definition: cloneDefinition('file.read'),
    maxResultBytes: 32,
    handler: async () => ({
      content: {
        path: 'src/A.java',
        text: 'x'.repeat(100),
        encoding: 'utf8',
        lineCount: 1,
        truncated: false,
      },
    }),
  });
  const tooLarge = await largeOutput.execute('file.read', { path: 'src/A.java' }, {
    context: largeOutput.createContext(),
  });
  assert.equal(tooLarge.status, 'failed');
  assert.equal(tooLarge.error.code, 'TOOL_RESULT_TOO_LARGE');
});

test('M5-14：敏感参数脱敏写入 tool_calls，不记录原始 token', async () => {
  const definition = cloneDefinition('workspace.list', {
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { token: { type: 'string' } },
    },
  });
  const redacted = customRuntime({
    definition,
    handler: async () => ({ content: { entries: [], truncated: false } }),
  });
  const result = await redacted.execute('workspace.list', { token: 'sk-very-secret' }, {
    context: redacted.createContext(),
  });
  assert.equal(result.status, 'succeeded');
  const row = project.db.prepare(
    'SELECT args_redacted FROM tool_calls WHERE id = ?',
  ).get(result.callId);
  assert.equal(row.args_redacted.includes('sk-very-secret'), false);
  assert.match(row.args_redacted, /\*\*\*/);
});

test('M5-14：嵌套工具参数在 tool_calls 与 audit_log 中递归脱敏', async () => {
  const definition = cloneDefinition('workspace.list', {
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        token: { type: 'string' },
        metadata: {
          type: 'object',
          additionalProperties: false,
          properties: {
            authorization: { type: 'string' },
            config: {
              type: 'object',
              additionalProperties: false,
              properties: {
                api_key: { type: 'string' },
                note: { type: 'string' },
              },
            },
          },
        },
      },
    },
  });
  const redacted = customRuntime({
    definition,
    handler: async () => ({ content: { entries: [], truncated: false } }),
  });
  const result = await redacted.execute('workspace.list', {
    token: 'sk-top-level-secret-123',
    metadata: {
      authorization: 'Bearer nested-auth-secret-456',
      config: {
        api_key: 'nested-api-secret-789',
        note: 'ordinary metadata',
      },
    },
  }, { context: redacted.createContext() });
  assert.equal(result.status, 'succeeded');

  const toolCall = project.db.prepare(
    'SELECT args_redacted FROM tool_calls WHERE id = ?',
  ).get(result.callId);
  const audit = project.db.prepare(
    "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'tool.call' ORDER BY seq DESC LIMIT 1",
  ).get(project.projectId);
  const persisted = JSON.stringify({
    args: JSON.parse(toolCall.args_redacted),
    audit: JSON.parse(audit.payload),
  });
  for (const secret of [
    'sk-top-level-secret-123',
    'nested-auth-secret-456',
    'nested-api-secret-789',
  ]) {
    assert.equal(persisted.includes(secret), false, `persisted audit leaked ${secret}`);
  }
  assert.equal(JSON.parse(toolCall.args_redacted).metadata.authorization, '[REDACTED]');
  assert.equal(JSON.parse(toolCall.args_redacted).metadata.config.api_key, '[REDACTED]');
  assert.equal(JSON.parse(audit.payload).payload.args.metadata.authorization, '[REDACTED]');
  assert.equal(JSON.parse(audit.payload).payload.args.metadata.config.api_key, '[REDACTED]');
});

test('AuditLog：递归脱敏审计载荷，并在读取旧记录时提供安全视图', () => {
  const audit = new AuditLog({ db: project.db, projectId: project.projectId });
  audit.append('security.redaction.test', {
    metadata: {
      authorization: 'Bearer audit-auth-secret-123',
      nested: { api_key: 'audit-api-secret-456' },
    },
    note: 'credential=audit-inline-secret-789',
  });

  const row = project.db.prepare(
    "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'security.redaction.test' ORDER BY seq DESC LIMIT 1",
  ).get(project.projectId);
  for (const secret of [
    'audit-auth-secret-123',
    'audit-api-secret-456',
    'audit-inline-secret-789',
  ]) {
    assert.equal(row.payload.includes(secret), false);
  }
  const entries = audit.entries({ limit: 10000 });
  const entry = entries.find((item) => item.action === 'security.redaction.test');
  assert.equal(entry.payload.payload.metadata.authorization, '[REDACTED]');
  assert.equal(entry.payload.payload.metadata.nested.api_key, '[REDACTED]');
  assert.match(entry.payload.payload.note, /REDACTED/);
  assert.equal(audit.verify().valid, true);
});

test('M5-14：runId/traceId/toolVersion 可关联到审计，Handler 异常不会崩溃 Runtime', async () => {
  const result = await runtime.execute('file.read', { path: 'src/A.java' }, { context });
  const row = project.db.prepare(
    'SELECT run_id, trace_id, tool, status FROM tool_calls WHERE id = ?',
  ).get(result.callId);
  assert.equal(row.run_id, 'run-runtime-test');
  assert.equal(row.trace_id, 'trace-runtime-test');
  assert.equal(row.tool, 'file.read');
  assert.equal(row.status, 'succeeded');
  const audit = project.db.prepare(
    "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'tool.call' ORDER BY seq DESC LIMIT 1",
  ).get(project.projectId);
  assert.equal(JSON.parse(audit.payload).payload.toolVersion, '1.0.0');

  const broken = customRuntime({
    definition: cloneDefinition('file.read'),
    handler: async () => { throw new Error('handler exploded token=handler-secret-123'); },
  });
  const failed = await broken.execute('file.read', { path: 'src/A.java' }, {
    context: broken.createContext(),
  });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'TOOL_HANDLER_ERROR');
  const failedCall = project.db.prepare('SELECT error FROM tool_calls WHERE id = ?').get(failed.callId);
  assert.equal(failedCall.error.includes('handler-secret-123'), false);
  assert.match(failedCall.error, /REDACTED/);
  project.db.prepare('UPDATE tool_calls SET error = ? WHERE id = ?')
    .run('legacy token=legacy-call-error-secret-456', failed.callId);
  const publicCall = broken.gateway.listCalls(20).find((call) => call.id === failed.callId);
  assert.equal(publicCall.error.includes('legacy-call-error-secret-456'), false);
  assert.match(publicCall.error, /REDACTED/);
  assert.notEqual(failed.status, 'succeeded');
  const recovered = await runtime.execute('project.status', {}, { context });
  assert.equal(recovered.status, 'succeeded');
});

test('M5-16：越界路径、敏感文件与 symlink 逃逸被拒绝', async (t) => {
  const escaped = await runtime.execute('file.read', { path: '../outside.txt' }, { context });
  assert.equal(escaped.status, 'denied');
  assert.equal(escaped.error.code, 'TOOL_SCOPE_DENIED');

  const sensitive = await runtime.execute('file.read', { path: 'secret.key' }, { context });
  assert.equal(sensitive.status, 'failed');
  assert.equal(sensitive.error.code, 'TOOL_SCOPE_DENIED');

  try {
    symlinkSync(outside, path.join(root, 'link.txt'), 'file');
  } catch {
    t.skip('当前环境不能创建 symlink');
    return;
  }
  const linked = await runtime.execute('file.read', { path: 'link.txt' }, { context });
  assert.equal(linked.status, 'denied');
  assert.equal(linked.error.code, 'TOOL_SCOPE_DENIED');
  rmSync(path.join(root, 'link.txt'), { force: true });
});

test('M5-11：重复请求各自产生调用记录，不绕过执行限制', async () => {
  const first = await runtime.execute('file.read', { path: 'src/A.java' }, { context });
  const second = await runtime.execute('file.read', { path: 'src/A.java' }, { context });
  assert.equal(first.status, 'succeeded');
  assert.equal(second.status, 'succeeded');
  assert.notEqual(first.callId, second.callId);
  const count = project.db.prepare(
    "SELECT COUNT(*) AS count FROM tool_calls WHERE project_id = ? AND tool = 'file.read'",
  ).get(project.projectId).count;
  assert.ok(Number(count) >= 2);
});


test('file.search refreshes the cached filesystem inventory before searching', async () => {
  const marker = 'STARNIGHT-FRESH-INVENTORY-SEARCH';
  writeFileSync(path.join(root, 'fresh-after-snapshot.md'), marker);

  const result = await runtime.execute('file.search', { query: marker }, { context });
  assert.equal(result.status, 'succeeded');
  assert.ok(
    result.data.content.hits.some((hit) => hit.path === 'fresh-after-snapshot.md'),
    'search must discover files created after an earlier FileDiscovery snapshot',
  );
});
