import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { assertTransition } from '../src/core/state-machine.js';

let root = '';
let project = null;
let runSeq = 0;

function newRun(status = 'running') {
  runSeq += 1;
  const id = `run-b2-${runSeq}`;
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, used, trace_id, created_at)
    VALUES (?, ?, 'query', ?, NULL, NULL, NULL, NULL, ?)
  `).run(id, project.projectId, status, Date.now());
  return id;
}

function waitService(overrides = {}) {
  return createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    ...overrides,
  });
}

function checkpoint(overrides = {}) {
  return {
    messages: [{ role: 'user', content: '修改文件' }],
    pendingCallIndex: 0,
    remainingCalls: [],
    deniedCalls: [],
    ...overrides,
  };
}

function counters() {
  return { steps: 1, toolCalls: 1, toolFailures: 0, usage: null };
}

function approval(kind = 'apply') {
  if (kind === 'apply') return { kind: 'apply', proposalId: 'prop-1' };
  if (kind === 'exec') return { kind: 'exec', commandHash: 'sha256:command', commandSummary: 'npm · 2 args · cwd=.' };
  return { kind: 'save', transactionId: 'tx-1' };
}

function createPending(service, runId, overrides = {}) {
  return service.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'call-1',
    argsHash: 'sha256:args',
    approval: approval(),
    conversation: checkpoint(),
    counters: counters(),
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
    ...overrides,
  });
}

function runRow(runId) {
  return project.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(runId);
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-agent-wait-'));
  project = openProject(root);
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B2.1-EXEC：命令 Wait 保存参数 Hash 和安全摘要', () => {
  const service = waitService();
  const runId = newRun();
  const wait = createPending(service, runId, {
    tool: 'project.command',
    approval: approval('exec'),
  });
  assert.equal(wait.approvalKind, 'exec');
  assert.equal(wait.commandHash, 'sha256:command');
  assert.equal(wait.commandSummary, 'npm · 2 args · cwd=.');
  assert.equal(wait.status, 'pending');
});

test('B2.1-01：Wait 与 Run waiting_approval 原子创建，Checkpoint 可读', () => {
  const runId = newRun();
  const service = waitService({ idFactory: () => 'wait-1' });
  const wait = createPending(service, runId);

  assert.equal(wait.id, 'wait-1');
  assert.equal(wait.status, 'pending');
  assert.equal(wait.runId, runId);
  assert.equal(wait.approvalKind, 'apply');
  assert.equal(wait.proposalId, 'prop-1');
  assert.equal(wait.identity, 'local-user');
  assert.equal(wait.deviceId, 'dev-1');
  assert.equal(wait.processInstanceId, 'proc-1');
  assert.deepEqual(wait.conversation, checkpoint());
  assert.deepEqual(wait.counters, counters());
  assert.equal(wait.controlGeneration, 0);
  assert.equal(wait.expiresAt > wait.createdAt, true);

  const run = runRow(runId);
  assert.equal(run.status, 'waiting_approval');
  assert.equal(run.process_instance_id, 'proc-1');
  assert.deepEqual(JSON.parse(run.used), counters());
});

test('B2.1-02：Run 非 running 时拒绝创建，且不留下 Wait', () => {
  const runId = newRun('done');
  const service = waitService({ idFactory: () => 'wait-done' });
  assert.throws(
    () => createPending(service, runId),
    (error) => error.code === 'WAIT_RUN_STATE',
  );
  assert.equal(runRow(runId).status, 'done');
  assert.equal(service.getPendingForRun(runId), null);
});

test('B2.1-03：Wait 插入失败回滚 Run 状态，保持原子性', () => {
  const firstRun = newRun();
  const service = waitService({ idFactory: () => 'dup-wait' });
  createPending(service, firstRun);
  const secondRun = newRun();
  assert.throws(
    () => createPending(service, secondRun),
    () => true,
  );
  assert.equal(runRow(secondRun).status, 'running');
  assert.equal(service.getPendingForRun(secondRun), null);
});

test('B2.1-04：Checkpoint 超限拒绝进入等待，Run 保持 running', () => {
  const runId = newRun();
  const service = waitService({ idFactory: () => 'wait-big', maxCheckpointBytes: 32 });
  assert.throws(
    () => createPending(service, runId),
    (error) => error.code === 'WAIT_CHECKPOINT_TOO_LARGE',
  );
  assert.equal(runRow(runId).status, 'running');
  assert.equal(service.getPendingForRun(runId), null);
});

test('B2.1-05：Checkpoint 中的 Approval token 被拒绝，不写库', () => {
  const runId = newRun();
  const service = waitService({ idFactory: () => 'wait-token' });
  assert.throws(
    () => createPending(service, runId, {
      conversation: checkpoint({ approvalToken: 'secret' }),
    }),
    (error) => error.code === 'WAIT_TOKEN_PERSISTED',
  );
  assert.equal(runRow(runId).status, 'running');
  assert.equal(service.getPendingForRun(runId), null);
});

test('B2.1-06：同一 Run 只允许一个 pending Wait', () => {
  const runId = newRun();
  const service = waitService({ idFactory: () => `wait-${Math.random()}` });
  createPending(service, runId);
  assert.throws(
    () => createPending(service, runId),
    (error) => error.code === 'WAIT_ALREADY_PENDING',
  );
});

test('B2.1-07：approved/denied 结算回 running，再次结算被拒绝', () => {
  for (const resolution of ['approved', 'denied']) {
    const runId = newRun();
    const service = waitService({ idFactory: () => `wait-${resolution}` });
    createPending(service, runId);
    const wait = service.resolve({
      waitId: `wait-${resolution}`,
      resolution,
      approvalId: resolution === 'approved' ? 'approval-1' : null,
      resolvedBy: 'host',
    });
    assert.equal(wait.status, resolution);
    assert.equal(wait.approvalId, resolution === 'approved' ? 'approval-1' : null);
    assert.equal(runRow(runId).status, 'running');
    assert.equal(runRow(runId).finished_at, null);
    assert.throws(
      () => service.resolve({ waitId: `wait-${resolution}`, resolution: 'canceled' }),
      (error) => error.code === 'WAIT_NOT_PENDING',
    );
  }
});

test('B2.1-08：canceled/expired 结算进入终态并写 finished_at', () => {
  for (const resolution of ['canceled', 'expired']) {
    const runId = newRun();
    const service = waitService({ idFactory: () => `wait-${resolution}` });
    createPending(service, runId);
    const wait = service.resolve({
      waitId: `wait-${resolution}`,
      resolution,
      resolvedBy: 'host',
      error: `TEST_${resolution.toUpperCase()}`,
    });
    assert.equal(wait.status, resolution);
    const run = runRow(runId);
    assert.equal(run.status, resolution === 'canceled' ? 'canceled' : 'expired');
    assert.ok(run.finished_at);
  }
});

test('B2.1-09：expireDue 只结算到期的 pending Wait', () => {
  let now = 1000;
  const service = waitService({ now: () => now, idFactory: () => 'wait-expire' });
  const runId = newRun();
  createPending(service, runId, { ttlMs: 100 });
  now = 1101;
  const result = service.expireDue();
  assert.equal(result.expired, 1);
  assert.equal(result.errors.length, 0);
  assert.equal(service.get('wait-expire').status, 'expired');
  assert.equal(runRow(runId).status, 'expired');
});

test('B2.1-10：列表查询只返回本项目的 Wait', () => {
  const runId = newRun();
  const service = waitService({ idFactory: () => 'wait-list' });
  createPending(service, runId);
  assert.equal(service.listPending().some((item) => item.id === 'wait-list'), true);
  assert.equal(service.getPendingForRun(runId).id, 'wait-list');
  assert.equal(service.listForRun(runId).length, 1);
});

test('B2.1-11：agent_run 状态机允许 waiting_approval 往返与终态', () => {
  assert.equal(assertTransition('agent_run', 'running', 'waiting_approval'), true);
  assert.equal(assertTransition('agent_run', 'waiting_approval', 'running'), true);
  assert.equal(assertTransition('agent_run', 'waiting_approval', 'canceled'), true);
  assert.equal(assertTransition('agent_run', 'waiting_approval', 'expired'), true);
  assert.throws(
    () => assertTransition('agent_run', 'waiting_approval', 'done'),
    (error) => error.code === 'INVALID_TRANSITION',
  );
});

test('B2.1-12：迁移 42 创建 wait/control 表与 process_instance_id', () => {
  const tables = project.db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_run_waits', 'project_execution_controls')",
  ).all().map((row) => row.name).sort();
  assert.deepEqual(tables, ['agent_run_waits', 'project_execution_controls']);
  const columns = project.db.prepare('PRAGMA table_info(agent_runs)').all().map((row) => row.name);
  assert.ok(columns.includes('process_instance_id'));
  const waitColumns = project.db.prepare('PRAGMA table_info(agent_run_waits)').all().map((row) => row.name);
  for (const name of [
    'id', 'run_id', 'status', 'model_call_id', 'args_hash', 'approval_kind',
    'conversation_json', 'counters_json', 'control_generation',
    'expires_at', 'process_instance_id',
  ]) {
    assert.ok(waitColumns.includes(name), name);
  }
  assert.equal(waitColumns.some((name) => /token/i.test(name)), false);
});
