import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { reconcileAgentToolState } from '../src/core/agent-tool-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { MockToolProvider } from '../src/core/provider.js';
import { ProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { startServer } from '../src/server.js';

const roots = [];
let sequence = 0;

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-extra-'));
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

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('INT-F04-10：Agent Session 实际清理并保留 execution 结果', async () => {
  const root = setupRoot();
  let nextProvider = null;
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-session',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let db = null;
  try {
    nextProvider = provider([
      {
        toolCalls: [{
          callId: `call-open-${++sequence}`,
          name: 'document.open',
          arguments: { path: 'src/A.java' },
        }],
      },
      { text: 'opened' },
    ]);
    const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'open only',
      idempotencyKey: `open-run-${++sequence}`,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(created.status, 202);
    const done = await waitFor(async () => {
      const current = await jsonRequest(
        base,
        'GET',
        `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
      );
      return current.body.status === 'done' ? current.body : null;
    });
    assert.ok(done.agentRunId);
    db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const session = db.prepare(
      'SELECT id, closed_at FROM document_sessions WHERE run_id = ?',
    ).get(done.agentRunId);
    assert.ok(session);
    assert.ok(session.closed_at > 0);
    const task = db.prepare(
      'SELECT status FROM session_cleanup_tasks WHERE session_id = ?',
    ).get(session.id);
    assert.equal(task.status, 'closed');
    const toolRun = db.prepare(
      'SELECT result_json, cleanup_json FROM agent_tool_runs WHERE id = ?',
    ).get(created.body.runId);
    assert.ok(toolRun.result_json);
    assert.ok(toolRun.cleanup_json);
  } finally {
    if (db) db.close();
    await info.shutdown();
  }
});

test('INT-F04-17：HTTP 响应结束后后台 Run 继续推进，重连可查询', async () => {
  const root = setupRoot();
  const slowProvider = {
    name: 'slow-mock',
    toolProtocol: 'mock',
    async generateToolTurn() {
      await new Promise((resolve) => setTimeout(resolve, 250));
      return { text: 'slow done', toolCalls: [] };
    },
  };
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-disconnect',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => slowProvider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  try {
    const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
      root,
      question: 'client leaves',
      idempotencyKey: `disconnect-run-${++sequence}`,
      provider: 'mock',
      model: 'mock',
    });
    assert.equal(created.status, 202);
    const running = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
    );
    assert.equal(running.status, 200);
    assert.ok(['queued', 'running'].includes(running.body.status));
    const done = await waitFor(async () => {
      const current = await jsonRequest(
        base,
        'GET',
        `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
      );
      return current.body.status === 'done' ? current.body : null;
    });
    assert.equal(done.execution.status, 'done');
  } finally {
    await info.shutdown();
  }
});

test('INT-F04-26：伪造身份/跨项目 Wait/Run 访问被拒绝', () => {
  const rootA = setupRoot();
  const rootB = setupRoot();
  const projectA = openProject(rootA);
  const projectB = openProject(rootB);
  try {
    const registry = new ProjectExecutionServicesRegistry({
      processInstanceId: 'proc-int-f04-auth',
      identity: 'local-user',
      deviceId: 'dev-a',
    });
    const servicesA = registry.get(rootA, projectA);
    const servicesB = registry.get(rootB, projectB);
    const runId = `auth-run-${++sequence}`;
    projectA.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, verify_spec, budget, used,
         trace_id, created_at, process_instance_id)
      VALUES (?, ?, 'query', 'running', NULL, NULL, NULL, NULL, ?, 'proc-int-f04-auth')
    `).run(runId, projectA.projectId, Date.now());
    const wait = servicesA.waitService.createPending({
      runId,
      tool: 'document.apply_edit',
      toolVersion: '1.0.0',
      modelCallId: `auth-call-${++sequence}`,
      argsHash: 'auth-args',
      approval: { kind: 'apply', proposalId: 'auth-proposal' },
      conversation: { messages: [] },
      counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
      identity: 'local-user',
      deviceId: 'dev-a',
      processInstanceId: 'proc-int-f04-auth',
    });
    const toolRunId = `auth-tool-run-${++sequence}`;
    projectA.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, device_id, status,
         result_json, cleanup_json, error, created_at, updated_at)
      VALUES (?, ?, ?, 'local-user', 'dev-a', 'waiting_approval',
              NULL, NULL, NULL, ?, ?)
    `).run(toolRunId, projectA.projectId, runId, Date.now(), Date.now());

    assert.throws(
      () => servicesA.agentToolService.getRun({
        runId: toolRunId,
        identity: 'mallory',
        deviceId: 'dev-b',
      }),
      (error) => error.code === 'AGENT_TOOL_RUN_FORBIDDEN',
    );
    assert.throws(
      () => servicesA.agentToolService.getWait({
        waitId: wait.id,
        identity: 'mallory',
        deviceId: 'dev-b',
      }),
      (error) => error.code === 'AGENT_TOOL_WAIT_FORBIDDEN',
    );
    assert.throws(
      () => servicesB.agentToolService.getWait({
        waitId: wait.id,
        identity: 'local-user',
        deviceId: 'dev-a',
      }),
      (error) => error.code === 'WAIT_NOT_FOUND',
    );
  } finally {
    closeProject(projectA);
    closeProject(projectB);
  }
});

test('INT-F04.1：正常关闭投影不覆盖 Claim 证据', () => {
  const root = setupRoot();
  const project = openProject(root);
  try {
    const at = Date.now();
    const insertRun = project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, verify_spec, budget, used,
         trace_id, created_at, process_instance_id)
      VALUES (?, ?, 'query', ?, NULL, NULL, NULL, NULL, ?, 'proc-int-f04-map')
    `);
    const insertToolRun = project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, device_id, status,
         result_json, cleanup_json, error, created_at, updated_at)
      VALUES (?, ?, ?, 'local-user', NULL, 'running', NULL, NULL, NULL, ?, ?)
    `);
    for (const [suffix, agentStatus, claimStatus] of [
      ['cancel', 'canceled', null],
      ['claimed', 'canceled', 'claimed'],
      ['recovery', 'failed', 'recovery_required'],
    ]) {
      const runId = `map-${suffix}`;
      insertRun.run(runId, project.projectId, agentStatus, at);
      insertToolRun.run(`tool-${suffix}`, project.projectId, runId, at, at);
      if (claimStatus) {
        const waitId = `wait-${suffix}`;
        project.db.prepare(`
          INSERT INTO agent_run_waits
            (id, project_id, run_id, status, tool, tool_version, model_call_id,
             args_hash, approval_kind, proposal_id, transaction_id,
             review_acceptance_id, approval_id, identity, device_id,
             conversation_json, counters_json, control_generation,
             created_at, expires_at, resolved_at, resolution, resolved_by, error,
             process_instance_id)
          VALUES (?, ?, ?, 'pending', 'document.apply_edit', '1.0.0', 'call-map',
                  'args-map', 'apply', 'proposal-map', NULL,
                  NULL, NULL, 'local-user', NULL,
                  '{}', '{}', 0, ?, ?, NULL, NULL, NULL, NULL, 'proc-map')
        `).run(waitId, project.projectId, runId, at, at + 600000);
        project.db.prepare(`
          INSERT INTO agent_run_executions
            (id, project_id, run_id, wait_id, model_call_id, tool, args_hash,
             approval_id, status, transaction_id, evidence_json,
             process_instance_id, created_at, updated_at, error)
          VALUES (?, ?, ?, ?, 'call-map', 'document.apply_edit',
                  'args-map', NULL, ?, NULL, NULL, 'proc-map', ?, ?, NULL)
        `).run(`exec-${suffix}`, project.projectId, runId, waitId, claimStatus, at, at);
      }
    }
    reconcileAgentToolState({
      db: project.db,
      projectId: project.projectId,
      blocked: false,
    });
    assert.equal(project.db.prepare(
      'SELECT status FROM agent_tool_runs WHERE id = ?',
    ).get('tool-cancel').status, 'canceled');
    assert.equal(project.db.prepare(
      'SELECT status FROM agent_tool_runs WHERE id = ?',
    ).get('tool-claimed').status, 'unknown');
    assert.equal(project.db.prepare(
      'SELECT status FROM agent_tool_runs WHERE id = ?',
    ).get('tool-recovery').status, 'recovery_required');
  } finally {
    closeProject(project);
  }
});
