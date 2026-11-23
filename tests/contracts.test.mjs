import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createAgentRuntime } from '../src/core/agent-runtime.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { createMessageBus } from '../src/core/message-bus.js';
import { createDefaultRouter } from '../src/core/model-router.js';
import { createRoleRegistry } from '../src/core/roles.js';
import { MockProvider } from '../src/core/provider.js';
import { ask, askStream } from '../src/core/runtime.js';
import { createSessionService } from '../src/core/session-service.js';
import {
  createRun, finishRun, getTrace,
} from '../src/core/trace.js';
import {
  ApprovalRequiredError,
  ToolDeniedError,
  createToolGateway,
} from '../src/core/tool-gateway.js';
import { createDefaultContextManager } from '../src/core/context-manager.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-contracts-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n',
  );
  writeFileSync(path.join(root, 'notes.txt'), '会议记录：下周一讨论索引性能。\n');
  return root;
}

async function withProject(fn) {
  const root = makeProject();
  const project = openProject(root);
  try {
    return await fn({ root, project });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
}

test('ToolGateway：工作区读取成功并留下审计，越界路径被拒绝', async () => {
  await withProject(async ({ root, project }) => {
    const outsideName = `startnight-outside-${process.pid}-${Date.now()}.txt`;
    const outsidePath = path.join(path.dirname(root), outsideName);
    writeFileSync(outsidePath, 'outside');
    try {
      const gateway = createToolGateway({
        db: project.db,
        projectId: project.projectId,
        root,
      });

      const document = await gateway.readFile('docs/auth.md', { runId: 'run-1' });
      assert.match(document.buffer.toString('utf8'), /HMAC-SHA256/);

      const success = gateway.listCalls().find((call) => call.tool === 'file.read');
      assert.equal(success.status, 'succeeded');
      assert.equal(success.decision, 'auto');
      assert.equal(success.policy, 'allow');

      const row = project.db.prepare(
        'SELECT taint, run_id FROM tool_calls WHERE tool = ? AND status = ?',
      ).get('file.read', 'succeeded');
      assert.equal(row.taint, 'untrusted-content');
      assert.equal(row.run_id, 'run-1');

      await assert.rejects(
        () => gateway.readFile(`../${outsideName}`),
        (err) => err instanceof ToolDeniedError && err.code === 'PATH_OUTSIDE_WORKSPACE',
      );
      await assert.rejects(
        () => gateway.readFile(path.join(root, 'notes.txt')),
        (err) => err instanceof ToolDeniedError && err.code === 'ABSOLUTE_PATH',
      );

      const denied = gateway.listCalls().filter((call) => call.status === 'denied');
      assert.equal(denied.length, 2);
      assert.ok(denied.every((call) => call.policy === 'deny' && call.decision === 'denied'));
    } finally {
      rmSync(outsidePath, { force: true });
    }
  });
});

test('ToolGateway：写入必须审批，审批令牌与参数都要匹配', async () => {
  await withProject(async ({ root, project }) => {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });

    const args = { path: 'out/new.txt', content: 'hello' };
    let approval;
    await assert.rejects(
      () => gateway.execute('file.write', args),
      (err) => {
        assert.ok(err instanceof ApprovalRequiredError);
        assert.equal(err.code, 'APPROVAL_REQUIRED');
        approval = err;
        return true;
      },
    );
    assert.ok(approval.approvalId);
    assert.ok(approval.token);

    assert.throws(
      () => gateway.approve(approval.approvalId, 'wrong-token'),
      (err) => err.code === 'APPROVAL_TOKEN',
    );
    gateway.approve(approval.approvalId, approval.token);

    await assert.rejects(
      () => gateway.execute('file.write', { ...args, content: 'tampered' }, {
        approvalId: approval.approvalId,
      }),
      (err) => err.code === 'APPROVAL_ARGS',
    );

    const outcome = await gateway.execute('file.write', args, { approvalId: approval.approvalId });
    assert.equal(outcome.status, 'succeeded');
    assert.equal(readFileSync(path.join(root, 'out', 'new.txt'), 'utf8'), 'hello');

    const approved = project.db.prepare(
      'SELECT status, decision FROM tool_calls WHERE id = ?',
    ).get(approval.approvalId);
    assert.equal(approved.decision, 'approved');
  });
});

test('ToolGateway：白名单、网络默认关闭与大文件上限', async () => {
  await withProject(async ({ root, project }) => {
    const readOnly = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowedTools: ['file.read'],
      allowWrite: true,
    });
    assert.ok(readOnly.listTools().every((tool) => (tool.name === 'file.read') === tool.enabled));

    await assert.rejects(
      () => readOnly.execute('file.write', { path: 'x.txt', content: 'x' }),
      (err) => err.code === 'TOOL_DENIED',
    );
    await assert.rejects(
      () => readOnly.execute('net.fetch', { url: 'https://example.com' }),
      (err) => err.code === 'TOOL_DENIED',
    );

    const tiny = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      maxReadBytes: 4,
    });
    await assert.rejects(
      () => tiny.readFile('docs/auth.md'),
      (err) => err.code === 'FILE_TOO_LARGE',
    );
  });
});

test('ContextManager：预算裁剪证据、规则与历史', () => {
  const manager = createDefaultContextManager({
    maxTotalChars: 600,
    maxCharsPerEvidence: 200,
    maxRulesChars: 30,
    maxHistoryChars: 80,
  });
  const evidence = Array.from({ length: 4 }, (_, index) => ({
    evidenceId: `E${index + 1}`,
    file: `docs/${index}.md`,
    startLine: 1,
    endLine: 10,
    content: '甲'.repeat(300),
    quote: '甲',
  }));

  const bundle = manager.assemble({
    question: '测试问题',
    evidence,
    rules: '规则'.repeat(100),
    history: [
      { role: 'user', content: '历史'.repeat(100) },
      { role: 'assistant', content: '回答'.repeat(100) },
    ],
    scope: '项目 demo',
  });

  assert.ok(bundle.evidence.length >= 1);
  assert.ok(bundle.evidence.length < evidence.length);
  assert.deepEqual(
    bundle.evidenceIds,
    bundle.evidence.map((item) => item.evidenceId),
  );
  assert.equal(
    bundle.evidenceIds.length + bundle.droppedEvidenceIds.length,
    evidence.length,
  );
  assert.match(bundle.user, /检索范围：项目 demo/);
  assert.match(bundle.system, /项目规则/);
  assert.ok(bundle.system.length < 400);
  assert.ok(bundle.chars < 1200);
  assert.equal(bundle.messages[0].role, 'system');
});

test('ModelRouter：本地路由、Mock 与云端拒绝', () => {
  const router = createDefaultRouter({ defaultModel: 'qwen3:30b-a3b' });

  const local = router.route({ provider: 'ollama' });
  assert.equal(local.provider, 'ollama');
  assert.equal(local.model, 'qwen3:30b-a3b');
  assert.equal(local.locality, 'local');

  const mock = router.route({ provider: 'mock' });
  assert.equal(mock.model, 'mock');

  assert.throws(
    () => router.route({ provider: 'openai' }),
    (err) => err.code === 'CLOUD_NOT_CONFIGURED',
  );
  assert.throws(
    () => router.route({ provider: 'unknown' }),
    (err) => err.code === 'UNKNOWN_PROVIDER',
  );
  assert.throws(
    () => router.route({ provider: 'ollama', task: 'train' }),
    (err) => err.code === 'UNKNOWN_TASK',
  );

  const created = router.create(local);
  assert.ok(created.client instanceof Object);
  assert.equal(created.client.name, 'ollama');
});

test('KnowledgeService：索引、检索、文档列表与受控原文读取', async () => {
  await withProject(async ({ root, project }) => {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });

    const stats = await knowledge.index();
    assert.equal(stats.files, 2);
    assert.ok(stats.chunks >= 2);

    const summary = knowledge.stats();
    assert.equal(summary.files, 2);
    assert.ok(summary.chunks >= 2);
    assert.equal(summary.collection.kind, 'project');

    const hits = knowledge.search({ query: '支付回调验签' });
    assert.ok(hits.some((hit) => hit.file === 'docs/auth.md'));
    assert.ok(hits.every((hit) => hit.collectionId === project.projectId));

    const documents = knowledge.documents();
    assert.ok(documents.some((document) => document.path === 'docs/auth.md'));

    const document = await knowledge.readDocument('docs/auth.md');
    assert.match(document.buffer.toString('utf8'), /HMAC-SHA256/);

    const bare = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    await assert.rejects(
      () => bare.readDocument('docs/auth.md'),
      (err) => err.code === 'NO_GATEWAY',
    );
  });
});

test('AgentRuntime + MessageBus：检索事件顺序，未找到时列出检索范围与关键词', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const bus = createMessageBus();
    const events = [];
    bus.subscribe((event) => events.push(event));

    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });

    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      messageBus: bus,
      scopeLabel: '项目 demo',
    });

    assert.equal(result.verification.status, 'verified');
    assert.equal(events[0].type, 'run.started');
    assert.equal(events[events.length - 1].type, 'run.finished');
    assert.deepEqual(
      events.filter((event) => event.type === 'step.completed').map((event) => event.kind),
      ['retrieve', 'prompt', 'generate', 'verify'],
    );

    const miss = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '火星上的量子引力测量结果？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      messageBus: bus,
      scopeLabel: '项目 demo',
    });
    assert.equal(miss.verification.status, 'not_found');
    assert.match(miss.answer, /未找到：在「项目 demo」中/);
    assert.match(miss.answer, /检索词：/);
    assert.ok(miss.searched.keywords.length > 0);
  });
});

test('MemoryService：显式写入、去重、冲突、检索、敏感拒绝与归档', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const memory = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });

    const first = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    assert.equal(first.memory.status, 'proposed');
    assert.equal(first.duplicate, false);

    const duplicate = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      memKey: '支付回调验签',
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.memory.id, first.memory.id);

    const conflict = memory.propose({
      content: '支付回调改用 RSA 验签。',
      memKey: '支付回调验签',
    });
    assert.equal(conflict.conflict, true);
    assert.equal(conflict.conflictsWith, first.memory.id);

    const active = memory.activate(first.memory.id);
    assert.equal(active.status, 'active');

    const retrieved = memory.retrieve('支付回调');
    assert.ok(retrieved.some((item) => item.id === first.memory.id));

    assert.throws(
      () => memory.propose({ content: 'api_key = sk-secret-1234567890abcdef' }),
      (err) => err.code === 'SENSITIVE_REJECTED',
    );

    const jsonl = memory.exportJsonl();
    assert.match(jsonl, /"schema_version":1/);
    assert.match(jsonl, /支付回调统一使用 HMAC-SHA256/);

    memory.forget(first.memory.id);
    assert.equal(memory.get(first.memory.id).status, 'archived');
    assert.equal(memory.retrieve('支付回调').length, 0);
  });
});

test('AgentRuntime：记录 agent_runs、注入记忆并遵守预算', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const memoryService = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    memoryService.activate(memoryService.propose({
      content: '项目约定：支付回调验签使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    }).memory.id);

    class CapturingProvider extends MockProvider {
      async generate(options) {
        this.captured = options.prompt;
        return super.generate(options);
      }
    }
    const provider = new CapturingProvider();
    const agent = createAgentRuntime({
      db: project.db,
      projectId: project.projectId,
      knowledge,
      memoryService,
    });

    const result = await agent.run({
      question: '支付回调怎么验签？',
      provider,
      model: 'mock',
    });

    assert.ok(result.agentRunId);
    assert.equal(result.agentStatus, 'done');
    assert.ok(result.used.steps >= 4);
    assert.equal(result.used.memories, 1);
    assert.match(provider.captured.user, /记忆/);
    assert.match(provider.captured.user, /HMAC-SHA256/);

    const runs = agent.listRuns();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'done');
    assert.equal(runs[0].runId, result.runId);
    assert.equal(runs[0].used.memories, 1);
  });
});

test('流式回答：token 增量、最终验证与 Trace 一致', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const tokens = [];
    const result = await askStream({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      onToken: (delta) => tokens.push(delta),
    });

    assert.ok(tokens.length > 1, '应产生多个 token 增量');
    assert.match(tokens.join(''), /支付回调/);
    assert.equal(result.verification.status, 'verified');
    assert.equal(result.stepCount, 4);
    assert.match(result.answer, /\[docs\/auth\.md:\d+-\d+\]/);

    const trace = getTrace(project.db, result.runId);
    assert.deepEqual(
      trace.steps.map((step) => step.kind),
      ['retrieve', 'prompt', 'generate', 'verify'],
    );
    assert.equal(trace.steps[2].input.stream, true);
  });
});

test('流式回答可停止：AbortError 将 Run 标记为 cancelled', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const controller = new AbortController();
    let chunks = 0;

    await assert.rejects(
      () => askStream({
        db: project.db,
        projectId: project.projectId,
        question: '支付回调怎么验签？',
        provider: new MockProvider(),
        model: 'mock',
        signal: controller.signal,
        onToken: () => {
          chunks += 1;
          if (chunks === 1) controller.abort();
        },
      }),
      (err) => err.name === 'AbortError' || /停止/.test(err.message),
    );

    assert.equal(chunks, 1);
    const run = project.db.prepare(
      'SELECT status, answer FROM runs ORDER BY started_at DESC LIMIT 1',
    ).get();
    assert.equal(run.status, 'cancelled');
    assert.equal(run.answer, null);
  });
});

test('ARCH-04：角色配置驱动单 Agent，不改编排器代码', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
      gateway,
    });
    const roles = createRoleRegistry({
      fast: {
        name: 'fast',
        label: 'Fast Agent',
        maxSteps: 2,
        maxMemories: 1,
        systemRules: '这是 fast 角色规则。',
      },
    });

    class CapturingProvider extends MockProvider {
      async generate(options) {
        this.captured = options.prompt;
        return super.generate(options);
      }
    }
    const provider = new CapturingProvider();
    const agent = createAgentRuntime({
      db: project.db,
      projectId: project.projectId,
      knowledge,
      roles,
      defaultRole: 'fast',
    });

    const result = await agent.run({
      question: '支付回调怎么验签？',
      provider,
      model: 'mock',
    });
    assert.equal(result.role, 'fast');
    assert.equal(result.agentStatus, 'partial', '4 步超过角色的 2 步预算');
    assert.equal(result.budget.maxSteps, 2);
    assert.match(provider.captured.system, /fast 角色规则/);

    const runs = agent.listRuns();
    assert.equal(runs[0].rootAgent, 'fast');

    await assert.rejects(
      () => agent.run({
        question: '支付回调怎么验签？',
        provider: new MockProvider(),
        model: 'mock',
        role: 'missing',
      }),
      /未知角色/,
    );
  });
});

test('ARCH-03：消息总线校验、持久化与重启后回放', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const bus = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      messageBus: bus,
    });

    assert.throws(
      () => bus.publish('Bad Type', {}),
      /消息类型不合法/,
    );
    assert.throws(
      () => bus.publish('run.test', 'not-an-object'),
      /payload 必须是对象/,
    );
    assert.throws(
      () => bus.publish('run.test', { taint: 'evil' }),
      /未知 taint/,
    );

    const events = bus.replay({ runId: result.runId });
    assert.ok(events.length >= 6);
    assert.equal(events[0].type, 'run.started');
    assert.equal(events[events.length - 1].type, 'run.finished');
    assert.ok(events.every((event) => event.runId === result.runId));
    assert.ok(events.some((event) => event.taint === 'mixed'));

    // A fresh bus simulates a process restart: replay still works from SQLite.
    const restarted = createMessageBus({
      db: project.db,
      projectId: project.projectId,
    });
    const replayed = restarted.replay({ runId: result.runId });
    assert.deepEqual(
      replayed.map((event) => event.type),
      events.map((event) => event.type),
    );
  });
});

test('ARCH-08 / STATE-01：Run 带 verify_spec，未验证不得 completed，状态不可重复转换', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: '测试 verify_spec',
      model: 'mock',
      verifySpec: { kind: 'citation-support', requireSupported: true },
    });

    assert.throws(
      () => finishRun(project.db, {
        runId,
        status: 'completed',
        verification: { status: 'failed', reasons: ['unsupported'] },
      }),
      /不能标记为 completed/,
    );

    finishRun(project.db, {
      runId,
      status: 'completed',
      verification: { status: 'verified', reasons: [] },
    });
    assert.throws(
      () => finishRun(project.db, { runId, status: 'error' }),
      /不能从 completed/,
    );

    const trace = getTrace(project.db, runId);
    assert.equal(trace.run.status, 'completed');
    assert.equal(trace.run.verifySpec.kind, 'citation-support');

    const asked = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    const askedTrace = getTrace(project.db, asked.runId);
    assert.equal(askedTrace.run.verifySpec.requireQuoteInSource, true);
  });
});

test('SessionService：按 since 恢复最近 Run，会话可回放', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });

    const session = createSessionService({
      db: project.db,
      projectId: project.projectId,
    });
    const runs = session.recent({ since: 0 });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, result.runId);
    assert.match(runs[0].answer, /支付回调/);
    assert.equal(runs[0].verification.status, 'verified');
    assert.equal(session.count(), 1);

    const future = session.recent({ since: Date.now() + 60_000 });
    assert.equal(future.length, 0);
  });
});
