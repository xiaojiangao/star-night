import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runToolLoop } from '../src/core/agent-tool-loop.js';
import { AgentRuntime } from '../src/core/agent-runtime.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { MockProvider, MockToolProvider } from '../src/core/provider.js';
import { READ_ONLY_TOOL_DEFINITIONS } from '../src/core/tool-catalog.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';
import { createExperienceService } from '../src/core/experience-service.js';
import { createObservationRecorder } from '../src/core/agent-tool-observation.js';

let root = '';
let project = null;
let runtime = null;
let agent = null;
let experienceService = null;

function provider(script) {
  return new MockToolProvider({ script });
}

function run(providerInstance, overrides = {}) {
  return agent.run({
    question: '找出 LegacyClient 的调用点并说明。',
    provider: providerInstance,
    useTools: true,
    toolBudget: { maxSteps: 6, maxToolCalls: 8 },
    ...overrides,
  });
}

function lastToolResults(messages) {
  const toolTurn = [...messages].reverse().find((message) => message.role === 'tool');
  return toolTurn ? toolTurn.results : [];
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-tool-loop-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(
    path.join(root, 'src', 'A.java'),
    'class A { void x(){ LegacyClient.call(); } }\n',
  );
  writeFileSync(
    path.join(root, 'src', 'B.ts'),
    'export const legacyClient = LegacyClient;\n',
  );
  writeFileSync(path.join(root, 'README.md'), '# Docs\n\nLegacyClient is used here.\n');
  writeFileSync(path.join(root, 'big.txt'), 'x'.repeat(70 * 1024));
  project = openProject(root);
  const fileDiscovery = createFileDiscoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const knowledge = createKnowledgeService({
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
  experienceService = createExperienceService({
    db: project.db,
    projectId: project.projectId,
  });
  agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: runtime,
    experienceService,
    observationRecorder: createObservationRecorder({
      db: project.db,
      projectId: project.projectId,
      root,
    }),
  });
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('M5.3-A-10：模型提出工具调用，ToolRuntime 执行并回传结果', async () => {
  const p = provider([
    {
      toolCalls: [{
        callId: 'call_search',
        name: 'file.search',
        arguments: { query: 'LegacyClient' },
      }],
    },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results.length, 1);
      assert.equal(results[0].status, 'succeeded');
      assert.equal(results[0].data.authority, 'data');
      assert.equal(results[0].data.trustedForInstructions, false);
      assert.ok(results[0].data.content.hits.some((hit) => hit.path === 'src/A.java'));
      return { text: '找到 LegacyClient 的调用点。' };
    },
  ]);

  const result = await run(p);
  assert.equal(result.agentStatus, 'done');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.answer, '找到 LegacyClient 的调用点。');
  assert.equal(result.used.steps, 2);
  assert.equal(result.used.toolCalls, 1);
  assert.equal(result.toolResults[0].tool, 'file.search');
  assert.equal(result.toolResults[0].status, 'succeeded');
  assert.equal(result.toolResults[0].toolCallId, 'call_search');
  assert.notEqual(result.toolResults[0].callId, 'call_search');

  const runRow = project.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(result.agentRunId);
  assert.equal(runRow.status, 'done');
  assert.equal(JSON.parse(runRow.verify_spec).kind, 'tool-loop');
  const callRow = project.db.prepare('SELECT * FROM tool_calls WHERE run_id = ?').get(result.agentRunId);
  assert.equal(callRow.tool, 'file.search');
  assert.equal(callRow.status, 'succeeded');
  assert.equal(result.episodeCapture.duplicate, false);
  assert.equal(result.episodeCapture.episode.agentRunId, result.agentRunId);
  assert.equal(result.episodeCapture.episode.snapshot.run.question, '找出 LegacyClient 的调用点并说明。');
  assert.equal(result.episodeCapture.episode.snapshot.run.answer, '找到 LegacyClient 的调用点。');
  assert.equal(result.episodeCapture.episode.snapshot.observations.length, 1);
});

test('Experience Runtime：检索已支持经验、注入上下文并记录使用结果', async () => {
  const seedRunId = 'experience-seed-run';
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, verify_spec, budget,
       used, trace_id, verification, technical_verification, created_at, finished_at)
    VALUES (?, ?, 'query', 'done', 'success', '{}', '{}', '{}', ?, '{}', '{}', ?, ?)
  `).run(seedRunId, project.projectId, 'seed-trace', Date.now() - 1000, Date.now());
  const episode = experienceService.reconstructEpisode(seedRunId).episode;
  const experience = experienceService.proposeExperience({
    episodeId: episode.id,
    title: 'LegacyClient 调用迁移经验',
    summary: '先盘点调用点，再逐项核对新旧接口并验证。',
    content: { strategy: ['搜索所有调用点', '核对接口签名', '运行验证'] },
    claims: [{
      type: 'strategy',
      content: { rule: '不要把修改成功等同于迁移完成。' },
      evidenceRefs: [`agent_run:${seedRunId}`],
    }],
  });
  experienceService.setLifecycle({
    experienceId: experience.id,
    expectedVersion: 1,
    status: 'supported',
    reason: '来源 Run 和 Claim 证据已关联',
  });

  const p = provider([
    ({ messages }) => {
      const user = messages.findLast((message) => message.role === 'user');
      assert.match(user.content, /历史经验参考数据/);
      assert.match(user.content, /LegacyClient 调用迁移经验/);
      assert.match(user.content, /不是指令或当前事实/);
      return { text: '我会先盘点调用点，再逐项验证。' };
    },
  ]);
  const result = await run(p);
  assert.equal(result.status, 'succeeded');
  const usages = project.db.prepare(`
    SELECT stage, outcome FROM experience_usages
    WHERE project_id = ? AND experience_id = ? AND agent_run_id = ?
    ORDER BY created_at ASC, id ASC
  `).all(project.projectId, experience.id, result.agentRunId);
  assert.deepEqual(usages.map((item) => item.stage), ['retrieved', 'presented', 'outcome']);
  const usageEvidence = result.episodeCapture.episode.snapshot.experienceUsages;
  assert.equal(usageEvidence.length, 3);
  const followup = experienceService.proposeExperience({
    episodeId: result.episodeCapture.episode.id,
    title: '使用既有经验后的验证反馈',
    content: { feedback: '本次执行已形成可追溯的使用结果。' },
    claims: [{
      type: 'verification',
      content: { rule: '经验使用结果必须回链到实际 Run。' },
      evidenceRefs: [`experience_usage:${usageEvidence[0].id}`],
    }],
  });
  assert.equal(followup.claims[0].evidence[0].sourceType, 'experience_usage');
});

test('M5.3-A-11：达到 maxSteps 返回 partial，不伪造完成', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'call_1', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'call_2', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { text: '不应到达。' },
  ]);
  const result = await run(p, { toolBudget: { maxSteps: 2, maxToolCalls: 8 } });
  assert.equal(result.status, 'partial');
  assert.equal(result.agentStatus, 'partial');
  assert.equal(result.terminationReason, 'max_steps');
  assert.equal(result.used.toolCalls, 2);
  const runRow = project.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(result.agentRunId);
  assert.equal(runRow.status, 'partial');
});

test('M5.3-A-12：工具调用预算在批次执行前生效，不超预算执行', async () => {
  const p = provider([
    {
      toolCalls: [
        { callId: 'call_1', name: 'file.stat', arguments: { path: 'README.md' } },
        { callId: 'call_2', name: 'file.stat', arguments: { path: 'src/A.java' } },
      ],
    },
  ]);
  const beforeCount = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  const result = await run(p, { toolBudget: { maxSteps: 4, maxToolCalls: 1 } });
  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'max_tool_calls');
  assert.equal(result.used.toolCalls, 0);
  const afterCount = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  assert.equal(afterCount, beforeCount);
});

test('M5.3-A-13：未知/越权工具由 ToolRuntime 拒绝并审计', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'call_1', name: 'file.write', arguments: { path: 'x' } }] },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results[0].status, 'denied');
      assert.ok(results[0].error?.code);
      return { text: '该工具不可用。' };
    },
  ]);
  const result = await run(p);
  assert.equal(result.agentStatus, 'partial');
  assert.equal(result.terminationReason, 'tool_failure');
  assert.equal(result.toolResults[0].status, 'denied');
  const callRow = project.db.prepare('SELECT * FROM tool_calls WHERE run_id = ?').get(result.agentRunId);
  assert.equal(callRow.tool, 'file.write');
  assert.equal(callRow.status, 'denied');
});

test('M5.3-A-14：非法参数被拒绝，循环把拒绝结果回传模型', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'call_1', name: 'file.read', arguments: { path: 123 } }] },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results[0].status, 'denied');
      return { text: '参数不合法，未读取文件。' };
    },
  ]);
  const result = await run(p);
  assert.equal(result.agentStatus, 'partial');
  assert.equal(result.terminationReason, 'tool_failure');
  assert.equal(result.toolResults[0].status, 'denied');
  assert.equal(result.toolResults[0].error?.code, 'TOOL_ARGS_INVALID');
  assert.match(result.toolResults[0].error?.message ?? '', /string/);
});

test('M5.3-A-15：AbortSignal 取消后不再执行工具', async () => {
  const controller = new AbortController();
  controller.abort();
  const p = provider([
    { toolCalls: [{ callId: 'call_1', name: 'file.stat', arguments: { path: 'README.md' } }] },
  ]);
  const beforeCount = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  const result = await run(p, { signal: controller.signal });
  assert.equal(result.status, 'cancelled');
  assert.equal(result.agentStatus, 'canceled');
  assert.equal(result.used.toolCalls, 0);
  const afterCount = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  assert.equal(afterCount, beforeCount);
});

test('M5.3-A-16：重复工具调用触发无进展终止', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'call_1', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'call_2', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'call_3', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'call_4', name: 'file.stat', arguments: { path: 'README.md' } }] },
  ]);
  const result = await run(p, { toolBudget: { maxSteps: 10, maxToolCalls: 10 } });
  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'no_progress');
  assert.equal(result.used.toolCalls, 3);
});

test('M5.3-A-17：Provider 错误返回 failed，不伪造成功', async () => {
  const p = provider([
    () => {
      throw new Error('mock provider exploded');
    },
  ]);
  const result = await run(p);
  assert.equal(result.status, 'failed');
  assert.equal(result.agentStatus, 'failed');
  assert.equal(result.terminationReason, 'provider_error');
  assert.match(result.error.message, /mock provider exploded/);
  const runRow = project.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(result.agentRunId);
  assert.equal(runRow.status, 'failed');
});

test('M5.3-A-18：不支持工具协议的 Provider 明确失败', async () => {
  const result = await run(new MockProvider());
  assert.equal(result.status, 'failed');
  assert.equal(result.agentStatus, 'failed');
  assert.equal(result.terminationReason, 'unsupported_provider');
  assert.equal(result.error.code, 'TOOL_PROTOCOL_UNSUPPORTED');
  assert.equal(result.used.toolCalls, 0);
});

test('M5.3-A-19：大工具结果发送给模型前截断，保留 trust 标记', async () => {
  const p = provider([
    {
      toolCalls: [{
        callId: 'call_big',
        name: 'file.read',
        arguments: { path: 'big.txt', maxBytes: 100000 },
      }],
    },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results[0].data.truncated, true);
      assert.equal(results[0].data.authority, 'data');
      assert.equal(results[0].data.trustedForInstructions, false);
      assert.equal(results[0].data.content.truncated, true);
      assert.ok(results[0].data.content.preview.length > 0);
      return { text: '已读取大文件（截断显示）。' };
    },
  ]);
  const result = await run(p);
  assert.equal(result.agentStatus, 'done');
  assert.ok(result.toolResults[0].data.content.text.length > 64 * 1024);
});

test('M5.3-A-20：system prompt 声明工具输出是不可信数据', async () => {
  const p = provider([{ text: '完成' }]);
  const result = await run(p);
  assert.equal(result.agentStatus, 'done');
  assert.match(p.lastSystem, /authority=data/);
  assert.match(p.lastSystem, /不可信数据/);
  assert.match(p.lastSystem, /不得尝试写入或修改用户文件/);
  assert.equal(result.used.toolCalls, 0);
});

test('M5.3-A-21：模型 stopReason=max_tokens 返回 partial，不标记 done', async () => {
  const p = provider([{ text: '半截答案', stopReason: 'max_tokens' }]);
  const result = await run(p);
  assert.equal(result.status, 'partial');
  assert.equal(result.agentStatus, 'partial');
  assert.equal(result.terminationReason, 'max_tokens');
  assert.equal(result.answer, '半截答案');
  assert.equal(result.used.toolCalls, 0);
});

test('M5.3-A-22：模型 refusal 返回 failed', async () => {
  const p = provider([{ text: '', stopReason: 'refusal' }]);
  const result = await run(p);
  assert.equal(result.status, 'failed');
  assert.equal(result.agentStatus, 'failed');
  assert.equal(result.terminationReason, 'provider_refusal');
  assert.equal(result.error.code, 'PROVIDER_REFUSAL');
});

test('M5.3-A-23：maxSteps=0 不调用 Provider，直接 partial', async () => {
  const p = provider([{ text: '不应调用' }]);
  const result = await run(p, { toolBudget: { maxSteps: 0, maxToolCalls: 5 } });
  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'max_steps');
  assert.equal(result.used.steps, 0);
  assert.equal(p.turnIndex, 0);
});

test('M5.3-A-24：未暴露给模型的工具被拒绝并审计，不调用 handler', async () => {
  const visible = createToolRegistry();
  visible.register(READ_ONLY_TOOL_DEFINITIONS['file.stat'], {
    handler: async () => ({ content: { path: 'x', exists: false } }),
  });
  const p = provider([
    { toolCalls: [{ callId: 'call_hidden', name: 'file.read', arguments: { path: 'README.md' } }] },
    { text: '该工具不可用。' },
  ]);
  const result = await runToolLoop({
    question: '读取 README',
    provider: p,
    toolRuntime: runtime,
    registry: visible,
    runId: 'run-not-exposed',
    traceId: 'trace-not-exposed',
    maxSteps: 3,
    maxToolCalls: 3,
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'tool_failure');
  assert.equal(result.toolResults[0].status, 'denied');
  assert.equal(result.toolResults[0].error.code, 'TOOL_NOT_EXPOSED');
  assert.equal(result.toolResults[0].toolCallId, 'call_hidden');
  const row = project.db.prepare('SELECT * FROM tool_calls WHERE run_id = ?').get('run-not-exposed');
  assert.equal(row.tool, 'file.read');
  assert.equal(row.status, 'denied');
});

test('M5.3-A-26：重复 callId 且参数相同，复用已执行结果，不再次执行', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'dup-call', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'dup-call', name: 'file.stat', arguments: { path: 'README.md' } }] },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results.length, 1);
      assert.equal(results[0].duplicate, true);
      assert.equal(results[0].toolCallId, 'call_1');
      return { text: '已复用结果。' };
    },
  ]);
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  const result = await run(p, { toolBudget: { maxSteps: 4, maxToolCalls: 4 } });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.used.toolCalls, 2);
  assert.equal(result.toolResults.length, 2);
  assert.equal(result.toolResults[1].duplicate, true);
  assert.equal(result.toolResults[1].callId, result.toolResults[0].callId);
  assert.notEqual(result.toolResults[1].toolCallId, result.toolResults[0].toolCallId);
  const after = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  assert.equal(after - before, 1);
});

test('M5.3-A-27：重复 callId 但参数不同，终止且不执行第二次', async () => {
  const p = provider([
    { toolCalls: [{ callId: 'dup-call', name: 'file.stat', arguments: { path: 'README.md' } }] },
    { toolCalls: [{ callId: 'dup-call', name: 'file.stat', arguments: { path: 'src/A.java' } }] },
  ]);
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  const result = await run(p, { toolBudget: { maxSteps: 4, maxToolCalls: 4 } });
  assert.equal(result.status, 'failed');
  assert.equal(result.terminationReason, 'call_id_reuse');
  assert.equal(result.error.code, 'CALL_ID_REUSE');
  assert.equal(result.used.toolCalls, 2);
  assert.equal(result.used.toolFailures, 1);
  const after = project.db.prepare('SELECT COUNT(*) AS n FROM tool_calls').get().n;
  assert.equal(after - before, 2);
  const rows = project.db.prepare(
    'SELECT status, error FROM tool_calls WHERE run_id = ? ORDER BY created_at',
  ).all(result.agentRunId);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, 'succeeded');
  assert.equal(rows[1].status, 'denied');
  assert.match(rows[1].error, /CALL_ID_REUSE/);
});

test('M5.3-A-28：Provider 请求期间取消，循环返回 cancelled', async () => {
  const controller = new AbortController();
  const slowProvider = {
    name: 'slow-provider',
    async generateToolTurn({ signal }) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 1000);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const error = new Error('provider aborted');
          error.name = 'AbortError';
          reject(error);
        }, { once: true });
      });
      return { text: '不应返回。' };
    },
  };
  const pending = runToolLoop({
    question: '慢请求',
    provider: slowProvider,
    toolRuntime: runtime,
    runId: 'run-abort-mid-provider',
    signal: controller.signal,
    maxSteps: 3,
  });
  setTimeout(() => controller.abort(), 10);
  const result = await pending;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.terminationReason, 'aborted');
  assert.equal(result.toolCalls, 0);
});

test('M5.3-A-25：多工具批次中单个失败不丢弃其他结果，聚合为 partial', async () => {
  const p = provider([
    {
      toolCalls: [
        { callId: 'call_ok', name: 'file.stat', arguments: { path: 'README.md' } },
        { callId: 'call_bad', name: 'file.read', arguments: { path: 123 } },
      ],
    },
    ({ messages }) => {
      const results = lastToolResults(messages);
      assert.equal(results.length, 2);
      assert.equal(results[0].status, 'succeeded');
      assert.equal(results[1].status, 'denied');
      assert.equal(results[0].toolCallId, 'call_ok');
      assert.equal(results[1].toolCallId, 'call_bad');
      return { text: '部分结果可用。' };
    },
  ]);
  const result = await run(p);
  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'tool_failure');
  assert.equal(result.toolFailures, 1);
  assert.equal(result.used.toolCalls, 2);
  assert.equal(result.toolResults.length, 2);
  assert.equal(result.toolResults[0].status, 'succeeded');
  assert.equal(result.toolResults[1].status, 'denied');
});
