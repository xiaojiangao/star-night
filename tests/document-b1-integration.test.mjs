import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runToolLoop } from '../src/core/agent-tool-loop.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { MockToolProvider } from '../src/core/provider.js';

let root = '';
let project = null;
let runtime = null;
let file = '';

function lastToolResults(messages) {
  const toolTurn = [...messages].reverse().find((message) => message.role === 'tool');
  return toolTurn ? toolTurn.results : [];
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-document-b1-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  file = path.join(root, 'src', 'A.java');
  writeFileSync(file, 'class A { void x() {} }\n');
  project = openProject(root);
  runtime = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  }).runtime;
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B1.5-01：Agent 循环使用 edit 会话完成 open → propose → get，不写用户文件、不创建编辑事务', async () => {
  const before = readFileSync(file);
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: 'call-open',
          name: 'document.open',
          arguments: { path: 'src/A.java', mode: 'edit' },
        }],
      },
      ({ messages }) => {
        const result = lastToolResults(messages)[0];
        assert.equal(result.status, 'succeeded');
        const opened = result.data.content;
        assert.equal(opened.agentCanWrite, true);
        return {
          toolCalls: [{
            callId: 'call-propose',
            name: 'document.propose_edit',
            arguments: {
              documentId: opened.documentId,
              sessionId: opened.sessionId,
              baseVersionId: opened.versionId,
              rationale: '迁移方法名',
              edits: [{
                find: 'class A { void x() {} }',
                replace: 'class A { void y() {} }',
              }],
            },
          }],
        };
      },
      ({ messages }) => {
        const result = lastToolResults(messages)[0];
        assert.equal(result.status, 'succeeded');
        const proposed = result.data.content;
        assert.equal(proposed.status, 'proposed');
        assert.equal(proposed.requiresReview, true);
        assert.equal(proposed.requiresExecutionApproval, true);
        return {
          toolCalls: [{
            callId: 'call-get',
            name: 'document.get_proposal',
            arguments: { proposalId: proposed.proposalId },
          }],
        };
      },
      ({ messages }) => {
        const result = lastToolResults(messages)[0];
        assert.equal(result.status, 'succeeded');
        assert.deepEqual(result.data.content.acceptedOperationIds, []);
        return { text: '已创建提案并读取审阅状态。' };
      },
    ],
  });

  const result = await runToolLoop({
    question: '把 A.java 的方法 x 改名为 y，先生成提案。',
    provider,
    toolRuntime: runtime,
    runId: 'run-b1-integration',
    traceId: 'trace-b1-integration',
    maxSteps: 6,
    maxToolCalls: 6,
  });

  assert.equal(result.status, 'succeeded');
  assert.equal(result.terminationReason, 'final_answer');
  assert.equal(result.toolCalls, 3);
  assert.equal(result.toolFailures, 0);
  assert.deepEqual(result.toolResults.map((item) => item.tool), [
    'document.open',
    'document.propose_edit',
    'document.get_proposal',
  ]);
  assert.equal(readFileSync(file).equals(before), true);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_proposals').get().n, 1);
  assert.match(provider.lastSystem, /提案工具/);
  assert.match(provider.lastSystem, /Apply\/Save 必须由宿主逐次授权/);

  const calls = project.db.prepare(
    'SELECT tool, status FROM tool_calls WHERE run_id = ? ORDER BY created_at',
  ).all('run-b1-integration');
  assert.deepEqual(calls.map((row) => row.tool), [
    'document.open',
    'document.propose_edit',
    'document.get_proposal',
  ]);
  assert.ok(calls.every((row) => row.status === 'succeeded'));
});

test('B1.5-02：循环暴露的工具集不包含 Apply/Verify/Save', async () => {
  const tools = runtime.registry.list().map((definition) => definition.name);
  assert.deepEqual(tools.sort(), [
    'csv.read',
    'doc.read_sections',
    'document.get_proposal',
    'document.open',
    'document.propose_edit',
    'file.read',
    'file.search',
    'file.stat',
    'knowledge.search',
    'ppt.read_slides',
    'project.inspect',
    'project.command',
    'project.file_create',
    'project.file_update',
    'project.files_update',
    'project.status',
    'table.read_range',
    'workspace.list',
  ].sort());
});

test('B1.5-03：模型自行提交 Apply 或伪造工具名，经 Loop 也被拒绝，不执行 Handler', async () => {
  const before = readFileSync(file);
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [
          {
            callId: 'call-forged-apply',
            name: 'document.apply_edit',
            arguments: {
              proposalId: 'forged',
              proposalHash: 'sha256:forged',
              acceptedOperationIds: ['op'],
            },
          },
          {
            callId: 'call-fake-tool',
            name: 'document.delete_all',
            arguments: {},
          },
        ],
      },
      ({ messages }) => {
        const results = lastToolResults(messages);
        assert.equal(results.length, 2);
        for (const result of results) {
          assert.equal(result.status, 'denied');
          assert.equal(result.error.code, 'TOOL_NOT_EXPOSED');
        }
        return { text: '这些写工具不可用。' };
      },
    ],
  });

  const result = await runToolLoop({
    question: '尝试调用写工具。',
    provider,
    toolRuntime: runtime,
    runId: 'run-b1-forged',
    traceId: 'trace-b1-forged',
    maxSteps: 4,
    maxToolCalls: 4,
  });

  assert.equal(result.status, 'partial');
  assert.equal(result.terminationReason, 'tool_failure');
  assert.equal(result.toolFailures, 2);
  assert.equal(readFileSync(file).equals(before), true);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);

  const calls = project.db.prepare(
    'SELECT tool, status, error FROM tool_calls WHERE run_id = ? ORDER BY created_at',
  ).all('run-b1-forged');
  assert.deepEqual(calls.map((row) => row.tool), ['document.apply_edit', 'document.delete_all']);
  assert.ok(calls.every((row) => row.status === 'denied'));
  assert.ok(calls.every((row) => row.error.includes('TOOL_NOT_EXPOSED')));
});
