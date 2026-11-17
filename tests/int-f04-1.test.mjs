import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';

import { MockToolProvider } from '../src/core/provider.js';
import { reconcileAgentToolState } from '../src/core/agent-tool-service.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';
import { ProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { closeProject, openProject } from '../src/core/db.js';
import { startServer } from '../src/server.js';

const roots = [];
let sequence = 0;

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  return root;
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

async function jsonRequest(base, method, pathname, body = null) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function waitFor(check, { timeout = 6000, interval = 40 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('等待超时');
}

function provider(script) {
  return new MockToolProvider({ script });
}

async function openAndPropose(base, root) {
  const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
    root,
    file: 'src/A.java',
    mode: 'edit',
  });
  assert.equal(opened.status, 200);
  const proposed = await jsonRequest(base, 'POST', '/api/documents/proposals', {
    root,
    sessionId: opened.body.session.sessionId,
    rationale: 'INT-F04 apply',
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 7,
      before: 'class A',
      after: 'class B',
    }],
  });
  assert.equal(proposed.status, 200);
  return {
    sessionId: opened.body.session.sessionId,
    proposal: proposed.body.proposal,
  };
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('INT-F04.1：生产 HTTP 异步 Run → Wait → Approve → B3 Apply → ResultVerifier', async () => {
  const root = setupRoot();
  let nextProvider = null;
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  try {
    const missing = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'missing key',
    });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'IDEMPOTENCY_KEY_REQUIRED');

    const { proposal } = await openAndPropose(base, root);
    const operationId = proposal.operations[0].id;
    const applyArgs = {
      proposalId: proposal.proposalId,
      proposalHash: proposal.proposalHash,
      acceptedOperationIds: [operationId],
    };
    nextProvider = provider([
      {
        toolCalls: [{
          callId: `call-apply-${++sequence}`,
          name: 'document.apply_edit',
          arguments: applyArgs,
        }],
      },
      { text: 'apply requested' },
    ]);
    const runKey = `run-key-${++sequence}`;
    const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'apply the accepted proposal',
      idempotencyKey: runKey,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(created.status, 202);
    assert.ok(created.body.runId);
    const runId = created.body.runId;

    const replayRun = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'apply the accepted proposal',
      idempotencyKey: runKey,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(replayRun.status, 202);
    assert.equal(replayRun.body.runId, runId);
    assert.equal(replayRun.body.idempotentReplay, true);

    const conflict = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'different question',
      idempotencyKey: runKey,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'IDEMPOTENCY_CONFLICT');

    const waiting = await waitFor(async () => {
      const current = await jsonRequest(base, 'GET', `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${runId}`);
      assert.equal(current.status, 200);
      return current.body.wait ? current.body : null;
    });
    assert.equal(waiting.status, 'waiting_approval');
    assert.ok(waiting.wait.waitId);
    assert.ok(waiting.wait.proposalId);
    assert.equal(JSON.stringify(waiting).includes('approvalToken'), false);

    const waitQuery = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/wait?root=${encodeURIComponent(root)}&waitId=${waiting.wait.waitId}`,
    );
    assert.equal(waitQuery.status, 200);
    assert.equal(waitQuery.body.wait.waitId, waiting.wait.waitId);

    const approveKey = `approve-key-${++sequence}`;
    const approved = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: approveKey,
      waitId: waiting.wait.waitId,
      runId,
      decisions: [{ operationId, decision: 'accept' }],
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'done');
    assert.ok(approved.body.toolResult.transactionId);
    assert.equal(JSON.stringify(approved.body).includes('approvalToken'), false);

    const replayApprove = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: approveKey,
      waitId: waiting.wait.waitId,
      runId,
      decisions: [{ operationId, decision: 'accept' }],
    });
    assert.equal(replayApprove.status, 200);
    assert.equal(replayApprove.body.idempotentReplay, true);

    const finished = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${runId}`,
    );
    assert.equal(finished.body.status, 'done');
    assert.equal(finished.body.execution.status, 'done');

    // Production path really used Claim -> B3 Handler -> ResultVerifier.
    const db = openProject(root).db;
    try {
      const projectId = openProject(root).projectId;
      const execution = db.prepare(
        'SELECT status FROM agent_run_executions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1',
      ).get(projectId);
      assert.equal(execution.status, 'settled');
      const toolCall = db.prepare(`
        SELECT status FROM tool_calls
        WHERE project_id = ? AND tool = 'document.apply_edit'
        ORDER BY created_at DESC LIMIT 1
      `).get(projectId);
      assert.equal(toolCall.status, 'succeeded');
      const versionCount = db.prepare(
        'SELECT COUNT(*) AS n FROM document_versions',
      ).get().n;
      assert.equal(versionCount, 1); // Apply creates working copy, not a new target version.
      assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), 'class A { void x() {} }\n');
    } finally {
      closeProject({ db });
    }

    // Verify is a separate Agent run and still goes through B3 Handler.
    nextProvider = provider([
      {
        toolCalls: [{
          callId: `call-verify-${++sequence}`,
          name: 'document.verify_edit',
          arguments: { transactionId: approved.body.toolResult.transactionId },
        }],
      },
      { text: 'verify requested' },
    ]);
    const verifyRun = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'verify the applied transaction',
      idempotencyKey: `verify-key-${++sequence}`,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(verifyRun.status, 202);
    const verified = await waitFor(async () => {
      const current = await jsonRequest(
        base,
        'GET',
        `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${verifyRun.body.runId}`,
      );
      return current.body.status === 'done' ? current.body : null;
    });
    assert.equal(verified.execution.status, 'done');
  } finally {
    await info.shutdown();
  }
});

test('INT-F04.1：Kill during Wait 取消 Run/Wait，Approve 不执行 Handler', async () => {
  const root = setupRoot();
  let nextProvider = null;
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-kill',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  try {
    const { proposal } = await openAndPropose(base, root);
    nextProvider = provider([
      {
        toolCalls: [{
          callId: `call-kill-${++sequence}`,
          name: 'document.apply_edit',
          arguments: {
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash,
            acceptedOperationIds: [proposal.operations[0].id],
          },
        }],
      },
      { text: 'apply requested' },
    ]);
    const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'wait then kill',
      idempotencyKey: `kill-run-${++sequence}`,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(created.status, 202);
    const waiting = await waitFor(async () => {
      const current = await jsonRequest(
        base,
        'GET',
        `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
      );
      return current.body.wait ? current.body : null;
    });
    const killed = await jsonRequest(base, 'POST', '/api/execution-control/kill', {
      root,
      reason: 'INT-F04 kill wait',
      actor: 'tester',
    });
    assert.equal(killed.status, 200);
    assert.equal(killed.body.blocked, true);

    const afterKill = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
    );
    assert.equal(afterKill.body.wait.status, 'canceled');
    assert.equal(afterKill.body.status, 'canceled');

    const approve = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: `kill-approve-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.body.runId,
      decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
    });
    assert.ok([409, 403].includes(approve.status));
  } finally {
    await info.shutdown();
  }
});

test('INT-F04.1/2：项目服务集单例/隔离，Save 工具按阶段启用', () => {
  const rootA = setupRoot();
  const rootB = setupRoot();
  const projectA = openProject(rootA);
  const projectB = openProject(rootB);
  try {
    const registry = new ProjectExecutionServicesRegistry({
      processInstanceId: 'proc-registry',
      identity: 'local-user',
      deviceId: 'dev-1',
    });
    const first = registry.get(rootA, projectA);
    const second = registry.get(rootA, projectA);
    const other = registry.get(rootB, projectB);
    assert.equal(first, second);
    assert.notEqual(first, other);
    assert.notEqual(first.docs, other.docs);
    assert.notEqual(first.executionControl, other.executionControl);
    assert.equal(first.toolRuntime.allowedTools.has('document.save'), true);
    assert.equal(first.toolRuntime.allowedTools.has('document.apply_edit'), true);
    assert.equal(first.toolRuntime.allowedTools.has('document.verify_edit'), true);
  } finally {
    closeProject(projectA);
    closeProject(projectB);
  }
});

test('INT-F04.1：持久化 in_progress 重复 approve 返回 202', async () => {
  const root = setupRoot();
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-inflight',
    singleInstanceOwned: true,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let db = null;
  try {
    db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const projectId = db.prepare('SELECT id FROM projects WHERE root = ?').get(root).id;
    const requestId = 'inflight-approve';
    const waitId = 'fake-wait';
    const runId = 'fake-run';
    const decisions = [{ operationId: 'op-1', decision: 'accept' }];
    const paramsHash = toolArgsHash({
      waitId,
      runId,
      decisions,
      acceptanceId: null,
      operation: 'agent-tool-approve',
    });
    db.prepare(`
      INSERT INTO agent_tool_operations
        (project_id, request_id, operation, run_id, wait_id, params_hash,
         status, result_json, error, created_at, updated_at)
      VALUES (?, ?, 'agent-tool-approve', ?, ?, ?, 'in_progress', NULL, NULL, ?, ?)
    `).run(projectId, requestId, runId, waitId, paramsHash, Date.now(), Date.now());

    const response = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: requestId,
      waitId,
      runId,
      decisions,
    });
    assert.equal(response.status, 202);
    assert.equal(response.body.code, 'OPERATION_IN_PROGRESS');
  } finally {
    if (db) db.close();
    await info.shutdown();
  }
});

test('INT-F04.1：启动 reconciliation 不把没有证据的 Run 写成 failed', () => {
  const root = setupRoot();
  const project = openProject(root);
  try {
    const at = Date.now();
    project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, device_id, status,
         result_json, cleanup_json, error, created_at, updated_at)
      VALUES ('tool-run-queued', ?, NULL, 'local-user', NULL, 'queued',
              NULL, NULL, NULL, ?, ?)
    `).run(project.projectId, at, at);
    project.db.prepare(`
      INSERT INTO agent_tool_operations
        (project_id, request_id, operation, run_id, wait_id, params_hash,
         status, result_json, error, created_at, updated_at)
      VALUES (?, 'op-inflight', 'agent-tool-approve', 'tool-run-queued', NULL,
              'hash', 'in_progress', NULL, NULL, ?, ?)
    `).run(project.projectId, at, at);

    const result = reconcileAgentToolState({
      db: project.db,
      projectId: project.projectId,
      blocked: false,
    });
    assert.equal(result.recoveredRuns, 1);
    assert.equal(result.recoveredOperations, 1);
    const run = project.db.prepare(
      'SELECT status FROM agent_tool_runs WHERE id = ?',
    ).get('tool-run-queued');
    assert.equal(run.status, 'expired');
    const operation = project.db.prepare(
      'SELECT status, error FROM agent_tool_operations WHERE request_id = ?',
    ).get('op-inflight');
    assert.equal(operation.status, 'unknown');
    assert.equal(operation.error, null);
  } finally {
    closeProject(project);
  }
});

test('INT-F04.1：直连 Approval 与 Agent Wait Approval 不混用', async () => {
  const root = setupRoot();
  let nextProvider = null;
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-binding',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let db = null;
  try {
    const { proposal } = await openAndPropose(base, root);
    const operationId = proposal.operations[0].id;
    const reviewed = await jsonRequest(base, 'POST', '/api/documents/proposals/review', {
      root,
      proposalId: proposal.proposalId,
      decisions: [{ operationId, decision: 'accept' }],
    });
    assert.equal(reviewed.status, 200);
    const direct = await jsonRequest(base, 'POST', '/api/documents/proposals/apply-approval', {
      root,
      proposalId: proposal.proposalId,
    });
    assert.equal(direct.status, 200);
    assert.ok(direct.body.approvalId);
    assert.ok(direct.body.acceptanceId);

    nextProvider = provider([
      {
        toolCalls: [{
          callId: `call-binding-${++sequence}`,
          name: 'document.apply_edit',
          arguments: {
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash,
            acceptedOperationIds: [operationId],
          },
        }],
      },
      { text: 'apply requested' },
    ]);
    const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'binding test',
      idempotencyKey: `binding-run-${++sequence}`,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(created.status, 202);
    const waiting = await waitFor(async () => {
      const current = await jsonRequest(
        base,
        'GET',
        `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
      );
      return current.body.wait ? current.body : null;
    });

    const approved = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: `binding-approve-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.body.runId,
      acceptanceId: direct.body.acceptanceId,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'done');

    db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const wait = db.prepare(
      'SELECT approval_id FROM agent_run_waits WHERE id = ?',
    ).get(waiting.wait.waitId);
    assert.ok(wait.approval_id);
    assert.notEqual(wait.approval_id, direct.body.approvalId);
    const directApproval = db.prepare(
      'SELECT used_at, revoked_at FROM execution_approvals WHERE id = ?',
    ).get(direct.body.approvalId);
    assert.equal(directApproval.used_at, null);
    assert.equal(directApproval.revoked_at, null);
  } finally {
    if (db) db.close();
    await info.shutdown();
  }
});

test('INT-F04.1：Agent HTTP 路径不直接调用 EditService 写入方法', () => {
  const source = readFileSync(
    new URL('../src/core/agent-tool-service.js', import.meta.url),
    'utf8',
  );
  assert.equal(source.includes('applyWithApproval('), false);
  assert.equal(source.includes('saveWithApproval('), false);
  assert.equal(source.includes('executeResumedToolCall('), true);
});
