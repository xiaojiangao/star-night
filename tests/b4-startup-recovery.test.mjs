import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentService } from '../src/core/document-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createExecutionControlService } from '../src/core/execution-control-service.js';
import { createSessionLifecycleService } from '../src/core/session-lifecycle-service.js';
import {
  recoverProjectStartup,
  withStartupRecoveryLock,
} from '../src/core/startup-recovery-service.js';
import { startServer } from '../src/server.js';

const roots = [];
let sequence = 0;

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b4-startup-'));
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

function newRun(project, {
  processInstanceId = 'proc-old',
  status = 'running',
} = {}) {
  const id = `run-b44-${++sequence}`;
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, used, trace_id,
       created_at, process_instance_id)
    VALUES (?, ?, 'query', ?, NULL, NULL, NULL, NULL, ?, ?)
  `).run(id, project.projectId, status, Date.now(), processInstanceId);
  return id;
}

function createWait(project, runId, processInstanceId = 'proc-old') {
  const waits = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
  return waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: `call-b44-${++sequence}`,
    argsHash: `hash-b44-${sequence}`,
    approval: { kind: 'apply', proposalId: `proposal-b44-${sequence}` },
    conversation: { messages: [] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId,
  });
}

function insertPreparingTransaction(project, sessionId) {
  const session = project.db.prepare(
    'SELECT * FROM document_sessions WHERE id = ?',
  ).get(sessionId);
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'base-hash', '[]', 'working-hash', ?, 'preparing', ?)
  `).run(
    `tx-b44-${++sequence}`,
    `proposal-b44-${sequence}`,
    session.document_id,
    sessionId,
    session.base_version_id,
    'working.bin',
    Date.now(),
  );
}

function controlFor(project, sessionLifecycle = null) {
  const approvals = createExecutionApprovalService({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: {},
  });
  return createExecutionControlService({
    db: project.db,
    projectId: project.projectId,
    approvalService: approvals,
    sessionLifecycle,
  });
}

function row(project, table, id) {
  return project.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

async function jsonRequest(base, method, pathname, body = null) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function prepareBootFailureRoot() {
  const root = setupRoot();
  const project = openProject(root);
  const docs = createDocumentService({ db: project.db, projectId: project.projectId, root });
  const lifecycle = createSessionLifecycleService({
    db: project.db,
    projectId: project.projectId,
    documentService: docs,
  });
  const opened = docs.open({ relPath: 'src/A.java', mode: 'edit', runId: 'run-boot-fail' });
  lifecycle.registerForRun('run-boot-fail', { reason: 'run_completed' });
  project.db.exec(`
    CREATE TRIGGER fail_session_close
    BEFORE UPDATE OF closed_at ON document_sessions
    BEGIN
      SELECT RAISE(ABORT, 'injected session close failure');
    END;
  `);
  closeProject(project);
  return root;
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('B4.4-01：所有权检查早于数据库打开与迁移', () => {
  const root = setupRoot();
  assert.equal(existsSync(path.join(root, '.startnight')), false);
  assert.throws(
    () => openProject(root, { processInstanceId: 'proc-owner', singleInstanceOwned: false }),
    (error) => error.code === 'SINGLE_INSTANCE_REQUIRED',
  );
  assert.equal(existsSync(path.join(root, '.startnight')), false);
});

test('B4.4-02：Kill in progress 重启后撤销、取消 Wait/Run、完成 Kill', () => {
  const root = setupRoot();
  let project = openProject(root);
  try {
    const runId = newRun(project, { processInstanceId: 'proc-old' });
    const wait = createWait(project, runId, 'proc-old');
    const control = controlFor(project);
    control.block({ updatedBy: 'alice', reason: 'crash before complete' });
    closeProject(project);
    project = null;

    project = openProject(root, {
      processInstanceId: 'proc-new',
      singleInstanceOwned: true,
    });
    assert.equal(project.startup.status, 'ok');
    assert.equal(row(project, 'agent_run_waits', wait.id).status, 'canceled');
    assert.equal(row(project, 'agent_runs', runId).status, 'canceled');
    const state = controlFor(project).get();
    assert.equal(state.blocked, true);
    assert.ok(state.killCompletedAt > 0);
    assert.equal(controlFor(project).getBootState().status, 'ok');
  } finally {
    if (project) closeProject(project);
  }
});

test('B4.4-03：Kill 已完成跨重启保持 blocked，重复启动幂等', () => {
  const root = setupRoot();
  let project = openProject(root);
  try {
    const control = controlFor(project);
    control.block({ updatedBy: 'alice', reason: 'complete before crash' });
    control.completeKill({ updatedBy: 'alice' });
    closeProject(project);
    project = null;

    for (const processId of ['proc-new-1', 'proc-new-2']) {
      project = openProject(root, {
        processInstanceId: processId,
        singleInstanceOwned: true,
      });
      assert.equal(project.startup.status, 'ok');
      const state = controlFor(project).get();
      assert.equal(state.blocked, true);
      assert.ok(state.killCompletedAt > 0);
      closeProject(project);
      project = null;
    }
  } finally {
    if (project) closeProject(project);
  }
});

test('B4.4-20：approved Wait 在 Kill 恢复中与 Run 一起 canceled', () => {
  const root = setupRoot();
  let project = openProject(root);
  try {
    const runId = newRun(project, { processInstanceId: 'proc-old' });
    const wait = createWait(project, runId, 'proc-old');
    project.db.prepare(
      "UPDATE agent_run_waits SET status = 'approved' WHERE id = ?",
    ).run(wait.id);
    project.db.prepare(
      "UPDATE agent_runs SET status = 'running' WHERE id = ?",
    ).run(runId);
    controlFor(project).block({ updatedBy: 'alice', reason: 'approved wait kill' });
    closeProject(project);
    project = null;

    project = openProject(root, {
      processInstanceId: 'proc-new',
      singleInstanceOwned: true,
    });
    assert.equal(row(project, 'agent_run_waits', wait.id).status, 'canceled');
    assert.equal(row(project, 'agent_runs', runId).status, 'canceled');
    assert.equal(project.startup.status, 'ok');
  } finally {
    if (project) closeProject(project);
  }
});

test('B4.4-05：非 Kill 进程退出恢复为 expired', () => {
  const root = setupRoot();
  let project = openProject(root);
  try {
    const runId = newRun(project, { processInstanceId: 'proc-old' });
    const wait = createWait(project, runId, 'proc-old');
    closeProject(project);
    project = null;

    project = openProject(root, {
      processInstanceId: 'proc-new',
      singleInstanceOwned: true,
    });
    assert.equal(project.startup.status, 'ok');
    assert.equal(row(project, 'agent_run_waits', wait.id).status, 'expired');
    assert.equal(row(project, 'agent_runs', runId).status, 'expired');
  } finally {
    if (project) closeProject(project);
  }
});

test('B4.4-07/09/17：Boot 失败门禁、受限诊断与显式重试', () => {
  const root = setupRoot();
  const project = openProject(root);
  try {
    const docs = createDocumentService({ db: project.db, projectId: project.projectId, root });
    const lifecycle = createSessionLifecycleService({
      db: project.db,
      projectId: project.projectId,
      documentService: docs,
    });
    docs.open({ relPath: 'src/A.java', mode: 'edit', runId: 'run-boot-fail' });
    lifecycle.registerForRun('run-boot-fail', { reason: 'run_completed' });
    project.db.exec(`
      CREATE TRIGGER fail_session_close
      BEFORE UPDATE OF closed_at ON document_sessions
      BEGIN
        SELECT RAISE(ABORT, 'injected session close failure');
      END;
    `);
  } finally {
    closeProject(project);
  }

  let reopened = openProject(root, {
    processInstanceId: 'proc-boot-fail',
    singleInstanceOwned: true,
  });
  try {
    assert.equal(reopened.startup.status, 'failed');
    const control = controlFor(reopened);
    assert.equal(control.getBootState().status, 'failed');
    assert.throws(
      () => control.assertExecutionAllowed(),
      (error) => error.code === 'PROJECT_BOOT_RECOVERY_FAILED',
    );
    assert.throws(
      () => control.unblock({ updatedBy: 'alice' }),
      (error) => error.code === 'PROJECT_BOOT_RECOVERY_FAILED'
        || error.code === 'PROJECT_NOT_BLOCKED',
    );

    reopened.db.exec('DROP TRIGGER fail_session_close');
    const retry = recoverProjectStartup({
      db: reopened.db,
      projectId: reopened.projectId,
      processInstanceId: 'proc-boot-retry',
      root,
    });
    assert.equal(retry.status, 'ok');
    assert.equal(controlFor(reopened).assertExecutionAllowed().blocked, false);
  } finally {
    closeProject(reopened);
    reopened = null;
  }
});

test('B4.4-08：deferred Session 不阻断启动恢复', () => {
  const root = setupRoot();
  let project = openProject(root);
  let sessionId = null;
  try {
    const docs = createDocumentService({ db: project.db, projectId: project.projectId, root });
    const lifecycle = createSessionLifecycleService({
      db: project.db,
      projectId: project.projectId,
      documentService: docs,
    });
    const opened = docs.open({ relPath: 'src/A.java', mode: 'edit', runId: 'run-deferred' });
    sessionId = opened.session.sessionId;
    insertPreparingTransaction(project, sessionId);
    lifecycle.registerForRun('run-deferred', { reason: 'run_completed' });
    closeProject(project);
    project = null;

    project = openProject(root, {
      processInstanceId: 'proc-deferred',
      singleInstanceOwned: true,
    });
    assert.equal(project.startup.status, 'ok');
    const task = project.db.prepare(
      'SELECT status, detail FROM session_cleanup_tasks WHERE session_id = ?',
    ).get(sessionId);
    assert.equal(task.status, 'deferred');
    assert.equal(task.detail, 'EDIT_TRANSACTION_PREPARING');
    assert.equal(
      project.db.prepare('SELECT closed_at FROM document_sessions WHERE id = ?')
        .get(sessionId).closed_at,
      null,
    );
  } finally {
    if (project) closeProject(project);
  }
});

test('B4.4-10：宿主项目级 Kill/Unblock 路由与状态查询', async () => {
  const root = setupRoot();
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-http',
    singleInstanceOwned: true,
  });
  const base = `http://127.0.0.1:${info.port}`;
  try {
    const initial = await jsonRequest(base, 'GET', '/api/execution-control');
    assert.equal(initial.status, 200);
    assert.equal(initial.body.control.blocked, false);
    assert.equal(initial.body.boot.status, 'ok');

    const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
      root,
      file: 'src/A.java',
      mode: 'edit',
    });
    assert.equal(opened.status, 200);
    const original = readFileSync(path.join(root, 'src', 'A.java'), 'utf8');

    const killed = await jsonRequest(base, 'POST', '/api/execution-control/kill', {
      root,
      reason: 'route test',
      actor: 'tester',
    });
    assert.equal(killed.status, 200);
    assert.equal(killed.body.blocked, true);
    assert.equal(killed.body.completion.completed, true);
    assert.equal(killed.body.control.blocked, true);

    const manualSave = await jsonRequest(base, 'POST', '/api/documents/save', {
      root,
      sessionId: opened.body.session.sessionId,
      content: 'class Blocked {}\n',
      expectedVersionId: opened.body.session.baseVersionId,
    });
    assert.equal(manualSave.status, 409);
    assert.equal(manualSave.body.code, 'PROJECT_EXECUTION_BLOCKED');
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), original);

    const unblocked = await jsonRequest(base, 'POST', '/api/execution-control/unblock', {
      root,
      reason: 'route test done',
      actor: 'tester',
    });
    assert.equal(unblocked.status, 200);
    assert.equal(unblocked.body.blocked, false);
    assert.equal(unblocked.body.control.blocked, false);

    const legacy = await jsonRequest(base, 'POST', '/api/kill');
    assert.equal(legacy.status, 200);
    const afterLegacy = await jsonRequest(base, 'GET', '/api/execution-control');
    assert.equal(afterLegacy.body.control.blocked, false);
    assert.equal(afterLegacy.body.control.generation, unblocked.body.control.generation);
  } finally {
    await info.shutdown();
  }
});

test('M5.3-B-INT-01：生产 Review 终态触发 Session 清理', async () => {
  const root = setupRoot();
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-prod-review',
    singleInstanceOwned: true,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let raw = null;
  try {
    const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
      root,
      file: 'src/A.java',
      mode: 'edit',
    });
    assert.equal(opened.status, 200);
    const proposal = await jsonRequest(base, 'POST', '/api/documents/proposals', {
      root,
      sessionId: opened.body.session.sessionId,
      rationale: 'integration reject',
      operations: [{
        op: 'replace_text',
        start: 0,
        end: 7,
        before: 'class A',
        after: 'class B',
      }],
    });
    assert.equal(proposal.status, 200);
    const reviewed = await jsonRequest(base, 'POST', '/api/documents/proposals/review', {
      root,
      proposalId: proposal.body.proposal.proposalId,
      decisions: [{
        operationId: proposal.body.proposal.operations[0].id,
        decision: 'reject',
      }],
    });
    assert.equal(reviewed.status, 200);
    assert.equal(reviewed.body.proposal.status, 'rejected');

    raw = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const session = raw.prepare(
      'SELECT closed_at FROM document_sessions WHERE id = ?',
    ).get(opened.body.session.sessionId);
    assert.ok(session.closed_at > 0);
    const task = raw.prepare(
      'SELECT status FROM session_cleanup_tasks WHERE session_id = ?',
    ).get(opened.body.session.sessionId);
    assert.equal(task.status, 'closed');
  } finally {
    if (raw) raw.close();
    await info.shutdown();
  }
});

test('B4.4-11/12：健康检查不打开项目库，所有者启动完成默认项目恢复', async () => {
  const healthRoot = setupRoot();
  const health = await startServer({ port: 0, root: healthRoot, watch: false });
  await health.shutdown();
  assert.equal(existsSync(path.join(healthRoot, '.startnight')), false);

  const ownerRoot = setupRoot();
  const owner = await startServer({
    port: 0,
    root: ownerRoot,
    watch: false,
    processInstanceId: 'proc-warm',
    singleInstanceOwned: true,
  });
  try {
    assert.equal(existsSync(path.join(ownerRoot, '.startnight', 'startnight.db')), true);
  } finally {
    await owner.shutdown();
  }
});

test('B4.4-18：同一项目启动恢复锁单飞，第二个调用冲突', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withStartupRecoveryLock('project-lock', async () => {
    await gate;
    return 'first';
  });
  let secondError = null;
  try {
    await withStartupRecoveryLock('project-lock', async () => 'second');
  } catch (error) {
    secondError = error;
  }
  assert.equal(secondError.code, 'PROJECT_BOOT_RECOVERY_CONFLICT');
  release();
  assert.equal(await first, 'first');
  assert.equal(
    await withStartupRecoveryLock('project-lock', async () => 'after'),
    'after',
  );
});

test('B4.4-17/18：Boot 失败时业务 API 拒绝；并发 retry-boot 单飞', async () => {
  const root = await prepareBootFailureRoot();
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-restricted',
    singleInstanceOwned: true,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let raw = null;
  try {
    const health = await jsonRequest(base, 'GET', '/api/health');
    assert.equal(health.status, 200);

    const status = await jsonRequest(base, 'GET', '/api/execution-control');
    assert.equal(status.status, 200);
    assert.equal(status.body.boot.status, 'failed');

    const jobs = await jsonRequest(base, 'GET', '/api/jobs');
    assert.equal(jobs.status, 503);
    assert.equal(jobs.body.code, 'PROJECT_BOOT_RECOVERY_FAILED');

    const unblock = await jsonRequest(base, 'POST', '/api/execution-control/unblock', {
      root,
      actor: 'tester',
    });
    assert.equal(unblock.status, 503);
    assert.equal(unblock.body.code, 'PROJECT_BOOT_RECOVERY_FAILED');

    raw = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    raw.exec('DROP TRIGGER fail_session_close');

    const [first, second] = await Promise.all([
      jsonRequest(base, 'POST', '/api/execution-control/retry-boot', { root }),
      jsonRequest(base, 'POST', '/api/execution-control/retry-boot', { root }),
    ]);
    for (const result of [first, second]) {
      assert.ok([200, 409].includes(result.status), JSON.stringify(result));
      if (result.status === 409) {
        assert.equal(result.body.code, 'PROJECT_BOOT_RECOVERY_CONFLICT');
      }
    }
    assert.ok([first.status, second.status].includes(200));

    const jobsAfter = await jsonRequest(base, 'GET', '/api/jobs');
    assert.equal(jobsAfter.status, 200);
  } finally {
    if (raw) raw.close();
    await info.shutdown();
  }
});
