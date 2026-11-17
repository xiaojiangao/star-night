import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentService } from '../src/core/document-service.js';
import { createEditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createExecutionControlService } from '../src/core/execution-control-service.js';
import { createSessionLifecycleService } from '../src/core/session-lifecycle-service.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { MockToolProvider } from '../src/core/provider.js';

const roots = [];
let sequence = 0;

async function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b4-session-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  const project = openProject(root);
  const docs = createDocumentService({ db: project.db, projectId: project.projectId, root });
  const lifecycle = createSessionLifecycleService({
    db: project.db,
    projectId: project.projectId,
    documentService: docs,
  });
  const edits = createEditService({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService: docs,
    sessionLifecycle: lifecycle,
  });
  const waits = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    sessionLifecycle: lifecycle,
  });
  return { root, project, docs, edits, lifecycle, waits };
}

function cleanup(env) {
  try { closeProject(env.project); } catch { /* already closed */ }
  try {
    rmSync(env.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch { /* best effort */ }
}

function writeDocument(env, name = 'A.java', content = 'class A { void x() {} }\n') {
  writeFileSync(path.join(env.root, 'src', name), content);
  return `src/${name}`;
}

function openSession(env, { runId = null, relPath = null, mode = 'edit' } = {}) {
  const file = relPath ?? writeDocument(env, `A-${++sequence}.java`);
  return env.docs.open({ relPath: file, mode, runId });
}

function createProposal(env, sessionId, runId = null) {
  const read = env.docs.read(sessionId);
  return env.edits.createProposal({
    sessionId,
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 'class A'.length,
      before: 'class A',
      after: 'class B',
    }],
    rationale: 'B4.3 session lifecycle',
    createdBy: 'agent',
    runId,
    baseVersionId: read.baseVersion.id,
  });
}

function newRun(env, status = 'running') {
  const id = `run-b4-session-${++sequence}`;
  env.project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, used, trace_id, created_at)
    VALUES (?, ?, 'query', ?, NULL, NULL, NULL, NULL, ?)
  `).run(id, env.project.projectId, status, Date.now());
  return id;
}

function createWait(env, sessionId) {
  const runId = newRun(env);
  const proposal = createProposal(env, sessionId, runId);
  const wait = env.waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: `call-${++sequence}`,
    argsHash: `hash-${sequence}`,
    approval: { kind: 'apply', proposalId: proposal.proposalId },
    conversation: { messages: [] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-b4-session',
  });
  return { runId, proposal, wait };
}

function insertTransaction(env, sessionId, status = 'preparing') {
  const session = env.project.db.prepare(
    'SELECT * FROM document_sessions WHERE id = ?',
  ).get(sessionId);
  const id = `tx-${++sequence}`;
  env.project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)
  `).run(
    id,
    `proposal-tx-${sequence}`,
    session.document_id,
    sessionId,
    session.base_version_id,
    'base-hash',
    'working-hash',
    `.startnight/work/${id}`,
    status,
    Date.now(),
  );
  return id;
}

function sessionRow(env, sessionId) {
  return env.project.db.prepare(
    'SELECT * FROM document_sessions WHERE id = ?',
  ).get(sessionId);
}

function auditCount(env, action) {
  return env.project.db.prepare(
    'SELECT COUNT(*) AS count FROM audit_log WHERE project_id = ? AND action = ?',
  ).get(env.project.projectId, action).count;
}

function controlFor(env) {
  const approvals = createExecutionApprovalService({
    db: env.project.db,
    projectId: env.project.projectId,
    reviewAcceptanceService: {},
  });
  return createExecutionControlService({
    db: env.project.db,
    projectId: env.project.projectId,
    approvalService: approvals,
    sessionLifecycle: env.lifecycle,
  });
}

test.after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // best effort
    }
  }
});

test('B4.3-01：Run 完成关闭无待审提案的 Session', async () => {
  const env = await setup();
  try {
    const opened = openSession(env, { runId: 'run-complete-1' });
    const result = env.lifecycle.closeForRun('run-complete-1', { reason: 'run_completed' });
    assert.equal(result.closed, 1);
    assert.deepEqual(result.closedSessions, [opened.session.sessionId]);
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'closed');
  } finally {
    cleanup(env);
  }
});

test('B4.3-02：Run 结束但仍有待审提案时，Session 不视为“不再需要”', async () => {
  const env = await setup();
  try {
    const opened = openSession(env, { runId: 'run-pending-proposal' });
    const proposal = createProposal(env, opened.session.sessionId, 'run-pending-proposal');
    assert.equal(proposal.status, 'proposed');
    const result = env.lifecycle.closeForRun('run-pending-proposal', { reason: 'run_completed' });
    assert.equal(result.closed, 0);
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);

    env.project.db.prepare(
      "UPDATE edit_proposals SET status = 'rejected' WHERE id = ?",
    ).run(proposal.proposalId);
    const retry = env.lifecycle.closeForRun('run-pending-proposal', { reason: 'run_completed' });
    assert.equal(retry.closed, 1);
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
  } finally {
    cleanup(env);
  }
});

test('B4.3-03：Wait canceled/expired 登记清理，事务外处理后才关闭', async () => {
  const env = await setup();
  try {
    for (const resolution of ['canceled', 'expired']) {
      const opened = openSession(env);
      const { wait } = createWait(env, opened.session.sessionId);
      env.waits.resolve({
        waitId: wait.id,
        resolution,
        resolvedBy: 'host',
      });
      const task = env.lifecycle.getTask(opened.session.sessionId);
      assert.equal(task.status, 'pending');
      assert.equal(task.reason, `wait_${resolution}`);
      assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);

      const processed = env.lifecycle.processPending();
      assert.equal(processed.closed, 1);
      assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
      assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'closed');
    }
  } finally {
    cleanup(env);
  }
});

test('B4.3-04：Kill 立即清理安全 Session，并返回 closedSessions', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const control = controlFor(env);
    const result = control.block({ updatedBy: 'alice', reason: 'session kill' });
    assert.equal(result.blocked, true);
    assert.deepEqual(result.closedSessions, [opened.session.sessionId]);
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
    assert.equal(result.deferredSessions.length, 0);
    assert.equal(result.failures.length, 0);
  } finally {
    cleanup(env);
  }
});

test('B4.3-05：preparing 与 applied 事务关联 Session 持续 deferred', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const transactionId = insertTransaction(env, opened.session.sessionId, 'preparing');
    const control = controlFor(env);
    const result = control.block({ updatedBy: 'alice', reason: 'session defer' });
    assert.equal(result.closedSessions.length, 0);
    assert.equal(result.deferredSessions.length, 1);
    assert.equal(result.deferredSessions[0].sessionId, opened.session.sessionId);
    assert.equal(result.deferredSessions[0].reason, 'EDIT_TRANSACTION_PREPARING');
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);
    assert.equal(
      env.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
        .get(transactionId).status,
      'preparing',
    );

    env.project.db.prepare(
      "UPDATE edit_transactions SET status = 'applied' WHERE id = ?",
    ).run(transactionId);
    const retry = env.lifecycle.processPending();
    assert.equal(retry.closed, 0);
    assert.equal(retry.deferredSessions[0].reason, 'EDIT_TRANSACTION_APPLIED');
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'deferred');
  } finally {
    cleanup(env);
  }
});

test('B4.3-06：关闭失败保留失败原因与审计，重试不重复副作用', async () => {
  const env = await setup();
  try {
    const opened = openSession(env, { runId: 'run-close-failure' });
    const originalClose = env.docs.close.bind(env.docs);
    let failOnce = true;
    env.docs.close = (sessionId) => {
      if (failOnce) {
        failOnce = false;
        const error = new Error('injected close failure');
        error.code = 'INJECTED_CLOSE';
        throw error;
      }
      return originalClose(sessionId);
    };

    const first = env.lifecycle.closeForRun('run-close-failure', { reason: 'run_completed' });
    assert.equal(first.failures.length, 1);
    assert.equal(first.failures[0].code, 'INJECTED_CLOSE');
    const failedTask = env.lifecycle.getTask(opened.session.sessionId);
    assert.equal(failedTask.status, 'failed');
    assert.match(failedTask.detail, /injected close failure/);
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);
    assert.equal(auditCount(env, 'session.cleanup.failed'), 1);

    const retry = env.lifecycle.processPending();
    assert.equal(retry.closed, 1);
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
    const closedTask = env.lifecycle.getTask(opened.session.sessionId);
    assert.equal(closedTask.status, 'closed');
    assert.equal(closedTask.attempts, 2);
  } finally {
    cleanup(env);
  }
});

test('B4.3-07：Session 被外部关闭后清理任务幂等完成', async () => {
  const env = await setup();
  try {
    const opened = openSession(env, { runId: 'run-external-close' });
    env.lifecycle.registerForRun('run-external-close', { reason: 'run_completed' });
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'pending');
    env.docs.close(opened.session.sessionId);

    const processed = env.lifecycle.processPending();
    assert.equal(processed.closed, 1);
    assert.equal(processed.alreadyClosed, 1);
    const task = env.lifecycle.getTask(opened.session.sessionId);
    assert.equal(task.status, 'closed');
    assert.equal(task.detail, 'externally_closed');
  } finally {
    cleanup(env);
  }
});

test('B4.3-08：Session 关闭失败时 Kill 不标记完成，completeKill 拒绝成功', async () => {
  const env = await setup();
  try {
    openSession(env);
    env.docs.close = () => {
      const error = new Error('close unavailable');
      error.code = 'CLOSE_UNAVAILABLE';
      throw error;
    };
    const control = controlFor(env);
    const result = control.block({ updatedBy: 'alice', reason: 'failure kill' });
    assert.equal(result.failures.length, 1);
    assert.equal(result.failures[0].code, 'CLOSE_UNAVAILABLE');
    const completed = control.completeKill({
      updatedBy: 'alice',
      failures: result.failures,
    });
    assert.equal(completed.completed, false);
    assert.equal(control.get().killCompletedAt, null);
  } finally {
    cleanup(env);
  }
});

test('B4.3-11：applied 事务关联 Session 遇 Kill 保留人工处置上下文', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    insertTransaction(env, opened.session.sessionId, 'applied');
    const control = controlFor(env);
    const result = control.block({ updatedBy: 'alice', reason: 'applied defer' });
    assert.equal(result.closedSessions.length, 0);
    assert.equal(result.deferredSessions[0].reason, 'EDIT_TRANSACTION_APPLIED');
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);

    const read = env.docs.read(opened.session.sessionId);
    assert.ok(read.document.documentId);
    assert.throws(
      () => control.assertExecutionAllowed(),
      (error) => error.code === 'PROJECT_EXECUTION_BLOCKED',
    );
  } finally {
    cleanup(env);
  }
});

test('B4.3-12：verified 事务关联 Session 不因验证通过而提前关闭', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const transactionId = insertTransaction(env, opened.session.sessionId, 'preparing');
    env.project.db.prepare(
      "UPDATE edit_transactions SET status = 'applied' WHERE id = ?",
    ).run(transactionId);
    env.project.db.prepare(
      "UPDATE edit_transactions SET status = 'verified' WHERE id = ?",
    ).run(transactionId);
    const control = controlFor(env);
    const result = control.block({ updatedBy: 'alice', reason: 'verified defer' });
    assert.equal(result.closedSessions.length, 0);
    assert.equal(result.deferredSessions[0].reason, 'EDIT_TRANSACTION_VERIFIED');
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'deferred');
  } finally {
    cleanup(env);
  }
});

test('B4.3-13：Proposal 进入终态后触发清理检查', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const proposal = createProposal(env, opened.session.sessionId);
    const rejected = env.edits.review(proposal.proposalId, {
      decisions: [{ operationId: proposal.operations[0].id, decision: 'reject' }],
      reviewer: 'alice',
    });
    assert.equal(rejected.status, 'rejected');
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'closed');
  } finally {
    cleanup(env);
  }
});

test('B4.3-14：同一 Run 仍有其他未决 Proposal 时不关闭 Session', async () => {
  const env = await setup();
  try {
    const runId = 'run-multi-proposal';
    const first = openSession(env, { runId });
    const second = openSession(env, { runId });
    const proposalA = createProposal(env, first.session.sessionId, runId);
    const proposalB = createProposal(env, second.session.sessionId, runId);

    env.edits.review(proposalA.proposalId, {
      decisions: [{ operationId: proposalA.operations[0].id, decision: 'reject' }],
      reviewer: 'alice',
    });
    assert.equal(sessionRow(env, first.session.sessionId).closed_at, null);
    assert.equal(sessionRow(env, second.session.sessionId).closed_at, null);

    env.edits.review(proposalB.proposalId, {
      decisions: [{ operationId: proposalB.operations[0].id, decision: 'reject' }],
      reviewer: 'alice',
    });
    assert.ok(sessionRow(env, first.session.sessionId).closed_at > 0);
    assert.ok(sessionRow(env, second.session.sessionId).closed_at > 0);
  } finally {
    cleanup(env);
  }
});

test('B4.3-15：deferred 事务终态变化后宿主 processPending 即可重试', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const transactionId = insertTransaction(env, opened.session.sessionId, 'preparing');
    const control = controlFor(env);
    control.block({ updatedBy: 'alice', reason: 'retry without restart' });
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'deferred');

    for (const status of ['applied', 'verified', 'saving']) {
      env.project.db.prepare(
        'UPDATE edit_transactions SET status = ? WHERE id = ?',
      ).run(status, transactionId);
      const retry = env.lifecycle.processPending();
      assert.equal(retry.closed, 0);
      assert.equal(retry.deferredSessions[0].reason, `EDIT_TRANSACTION_${status.toUpperCase()}`);
      assert.equal(sessionRow(env, opened.session.sessionId).closed_at, null);
    }

    env.project.db.prepare(
      "UPDATE edit_transactions SET status = 'saved' WHERE id = ?",
    ).run(transactionId);
    const closed = env.lifecycle.processPending();
    assert.equal(closed.closed, 1);
    assert.ok(sessionRow(env, opened.session.sessionId).closed_at > 0);
    assert.equal(env.lifecycle.getTask(opened.session.sessionId).status, 'closed');
  } finally {
    cleanup(env);
  }
});

test('B4.3-16：重复触发清理幂等，不重复关闭', async () => {
  const env = await setup();
  try {
    const opened = openSession(env);
    const proposal = createProposal(env, opened.session.sessionId);
    env.edits.review(proposal.proposalId, {
      decisions: [{ operationId: proposal.operations[0].id, decision: 'reject' }],
      reviewer: 'alice',
    });
    const closedAt = sessionRow(env, opened.session.sessionId).closed_at;
    assert.ok(closedAt > 0);

    const again = env.lifecycle.requestForProposal({ proposalId: proposal.proposalId });
    assert.equal(again.closed, 0);
    assert.deepEqual(again.registered, []);
    assert.equal(sessionRow(env, opened.session.sessionId).closed_at, closedAt);
    assert.equal(auditCount(env, 'session.cleanup.closed'), 1);
  } finally {
    cleanup(env);
  }
});

test('B4.3-09：AgentRuntime 终态调用 Run Session 清理', async () => {
  const env = await setup();
  try {
    const built = createDocumentToolRuntime({
      db: env.project.db,
      projectId: env.project.projectId,
      root: env.root,
      enableWriteTools: false,
    });
    const calls = [];
    const sessionLifecycle = {
      closeForRun(runId, options) {
        calls.push({ runId, options });
        return {
          attempted: 0,
          closed: 0,
          closedSessions: [],
          deferredSessions: [],
          failures: [],
        };
      },
    };
    const agent = new AgentRuntime({
      db: env.project.db,
      projectId: env.project.projectId,
      toolRuntime: built.runtime,
      sessionLifecycle,
    });
    const provider = new MockToolProvider({
      script: [{ text: '完成。' }],
    });
    const result = await agent.run({
      question: 'B4.3 run cleanup',
      provider,
      useTools: true,
      toolBudget: { maxSteps: 1, maxToolCalls: 1 },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].runId, result.agentRunId);
    assert.equal(calls[0].options.reason, 'run_completed');
    assert.equal(result.sessionCleanup.closed, 0);
  } finally {
    cleanup(env);
  }
});

test('B4.3-10：document.open 持久化 runId，供 Run 完成清理定位 Session', async () => {
  const env = await setup();
  try {
    const runtime = createDocumentToolRuntime({
      db: env.project.db,
      projectId: env.project.projectId,
      root: env.root,
      enableWriteTools: false,
    });
    const context = runtime.runtime.createContext({
      runId: 'run-open-session',
      traceId: 'trace-open-session',
      identity: 'local-user',
    });
    const file = writeDocument(env, 'open-run.java');
    const result = await runtime.runtime.execute(
      'document.open',
      { path: file },
      { context },
    );
    assert.equal(result.status, 'succeeded');
    const session = env.project.db.prepare(
      'SELECT run_id FROM document_sessions WHERE id = ?',
    ).get(result.data.content.sessionId);
    assert.equal(session.run_id, 'run-open-session');
  } finally {
    cleanup(env);
  }
});
