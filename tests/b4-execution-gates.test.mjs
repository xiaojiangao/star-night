import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { resumeAgentToolLoop } from '../src/core/agent-tool-loop.js';
import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../src/core/agent-run-execution-service.js';
import { createAgentRunResumeService } from '../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createExecutionControlService } from '../src/core/execution-control-service.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';

const roots = [];
let runSeq = 0;

function newRun(env) {
  runSeq += 1;
  const id = `run-b4-gate-${runSeq}`;
  env.project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, used, trace_id, created_at)
    VALUES (?, ?, 'query', 'running', NULL, NULL, NULL, NULL, ?)
  `).run(id, env.project.projectId, Date.now());
  return id;
}

async function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b4-gates-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  const project = openProject(root);
  const built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    enableWriteTools: true,
  });
  const control = createExecutionControlService({
    db: project.db,
    projectId: project.projectId,
    approvalService: built.approvalService,
  });
  built.approvalService.bindExecutionControl(control);
  const waits = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    executionControl: control,
  });
  const approvalHost = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: built.approvalIssuer,
  });
  const resume = createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvalHost,
    executionControl: control,
  });
  const execution = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: built.approvalService,
    executionControl: control,
  });
  return { root, project, built, control, waits, approvalHost, resume, execution };
}

function cleanup(env) {
  try {
    closeProject(env.project);
  } catch {
    // already closed
  }
  try {
    rmSync(env.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

async function proposalWithAcceptance(env) {
  const context = env.built.runtime.createContext({
    runId: 'run-doc-b4-gates',
    traceId: 'trace-doc-b4-gates',
    identity: 'local-user',
    deviceId: 'dev-1',
  });
  const opened = await env.built.runtime.execute(
    'document.open',
    { path: 'src/A.java' },
    { context },
  );
  const proposed = await env.built.runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'B4.2 gates',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context });
  assert.equal(proposed.status, 'succeeded', proposed.error?.message);
  const proposalId = proposed.data.content.proposalId;
  const operationId = proposed.data.content.operations[0].id;
  env.built.editService.review(proposalId, {
    decisions: [{ operationId, decision: 'accept' }],
    reviewer: 'local-user',
  });
  const acceptance = env.built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });
  return {
    proposalId,
    proposalHash: proposed.data.content.proposalHash,
    operationId,
    acceptanceId: acceptance.id,
    acceptedOperationIds: acceptance.acceptedOperationIds,
  };
}

function createApplyWait(env, proposal, {
  controlGeneration = null,
  modelCallId = `model-apply-${++runSeq}`,
} = {}) {
  const runId = newRun(env);
  const pendingArguments = {
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    acceptedOperationIds: proposal.acceptedOperationIds,
  };
  const wait = env.waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId,
    argsHash: toolArgsHash(pendingArguments),
    approval: {
      kind: 'apply',
      proposalId: proposal.proposalId,
      reviewAcceptanceId: proposal.acceptanceId,
    },
    conversation: {
      messages: [{ role: 'user', content: 'apply' }],
      pendingCall: {
        callId: modelCallId,
        name: 'document.apply_edit',
        arguments: pendingArguments,
      },
    },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-b4-gates',
    ...(controlGeneration == null ? {} : { controlGeneration }),
  });
  return { runId, wait, pendingArguments };
}

function issueApply(env, wait, proposal) {
  return env.approvalHost.issueApply({
    waitId: wait.id,
    acceptanceId: proposal.acceptanceId,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-b4-gates',
  });
}

function resumeApproved(env, wait, issued) {
  return env.resume.resumeApproved({
    waitId: wait.id,
    runId: wait.runId,
    approvalId: issued.approval.id,
    token: issued.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-b4-gates',
  });
}

function finishKill(env) {
  const result = env.control.block({ updatedBy: 'alice', reason: 'B4.2 test' });
  assert.equal(result.blocked, true);
  return result;
}

function assertCode(fn, code) {
  assert.throws(fn, (error) => error?.code === code);
}

function executionCount(env) {
  return env.project.db.prepare(
    'SELECT COUNT(*) AS count FROM agent_run_executions WHERE project_id = ?',
  ).get(env.project.projectId).count;
}

test('B4.2-01：Kill 后创建 Wait 被拒绝，且不改变 Run', async () => {
  const env = await setup();
  try {
    finishKill(env);
    const runId = newRun(env);
    assertCode(() => env.waits.createPending({
      runId,
      tool: 'document.apply_edit',
      toolVersion: '1.0.0',
      modelCallId: 'model-blocked-wait',
      argsHash: 'hash',
      approval: { kind: 'apply', proposalId: 'proposal-1' },
      conversation: { messages: [] },
      counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
      identity: 'local-user',
      processInstanceId: 'proc-b4-gates',
    }), 'PROJECT_EXECUTION_BLOCKED');
    const run = env.project.db.prepare(
      'SELECT status FROM agent_runs WHERE id = ?',
    ).get(runId);
    assert.equal(run.status, 'running');
    assert.equal(env.waits.getPendingForRun(runId), null);
  } finally {
    cleanup(env);
  }
});

test('B4.2-02：Wait 绑定当前 generation；解除后旧 generation 创建被拒绝', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    finishKill(env);
    env.control.completeKill({ updatedBy: 'alice' });
    env.control.unblock({ updatedBy: 'alice', reason: 'resume' });

    const fresh = createApplyWait(env, proposal);
    assert.equal(fresh.wait.controlGeneration, 2);

    assertCode(() => createApplyWait(env, proposal, { controlGeneration: 0 }),
      'STALE_EXECUTION_GENERATION');
  } finally {
    cleanup(env);
  }
});

test('B4.2-03：Kill 后签发 Approval 被拒绝；解除后旧 Wait generation 不可签发', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    finishKill(env);

    assertCode(() => issueApply(env, wait, proposal), 'PROJECT_EXECUTION_BLOCKED');
    assert.equal(env.waits.get(wait.id).approvalId, null);

    env.control.completeKill({ updatedBy: 'alice' });
    env.control.unblock({ updatedBy: 'alice', reason: 'resume' });
    assertCode(() => issueApply(env, wait, proposal), 'STALE_EXECUTION_GENERATION');
    assert.equal(env.waits.get(wait.id).approvalId, null);
  } finally {
    cleanup(env);
  }
});

test('B4.2-04：Kill 后 Resume 被拒绝；解除后旧 Wait 仍不可恢复', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    finishKill(env);

    assertCode(() => resumeApproved(env, wait, issued), 'PROJECT_EXECUTION_BLOCKED');
    assert.equal(env.waits.get(wait.id).status, 'pending');

    env.control.completeKill({ updatedBy: 'alice' });
    env.control.unblock({ updatedBy: 'alice', reason: 'resume' });
    assertCode(() => resumeApproved(env, wait, issued), 'STALE_EXECUTION_GENERATION');
  } finally {
    cleanup(env);
  }
});

test('B4.2-05：Resume 成功后 Kill 先于 Claim 提交，Claim 被拒绝且不建立执行记录', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    const ticket = resumeApproved(env, wait, issued);
    finishKill(env);

    const resumed = resumeAgentToolLoop({
      ticket,
      executionService: env.execution,
      processInstanceId: 'proc-b4-gates',
    });
    assert.equal(resumed.status, 'failed');
    assert.equal(resumed.error.code, 'PROJECT_EXECUTION_BLOCKED');
    assert.equal(executionCount(env), 0);
  } finally {
    cleanup(env);
  }
});

test('B4.2-06：Claim 先提交后 Kill 不删除 claim；再次 Claim 被阻断', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    const ticket = resumeApproved(env, wait, issued);
    const resumed = resumeAgentToolLoop({
      ticket,
      executionService: env.execution,
      processInstanceId: 'proc-b4-gates',
    });
    assert.equal(resumed.status, 'ready_to_execute');
    const executionId = resumed.execution.id;
    assert.equal(resumed.execution.status, 'claimed');

    finishKill(env);
    const stored = env.project.db.prepare(
      'SELECT status FROM agent_run_executions WHERE id = ?',
    ).get(executionId);
    assert.equal(stored.status, 'claimed');
    assert.equal(env.waits.get(wait.id).status, 'approved');

    assertCode(() => env.execution.prepareExecution({
      waitId: wait.id,
      runId: wait.runId,
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      argsHash: wait.argsHash,
      approvalId: issued.approval.id,
      processInstanceId: 'proc-b4-gates',
    }), 'PROJECT_EXECUTION_BLOCKED');
  } finally {
    cleanup(env);
  }
});

test('B4.2-07：旧 generation 的 Claim 被拒绝', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    const ticket = resumeApproved(env, wait, issued);
    assert.equal(ticket.decision, 'approved');

    finishKill(env);
    env.control.completeKill({ updatedBy: 'alice' });
    env.control.unblock({ updatedBy: 'alice', reason: 'resume' });

    assertCode(() => env.execution.prepareExecution({
      waitId: wait.id,
      runId: wait.runId,
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      argsHash: wait.argsHash,
      approvalId: issued.approval.id,
      processInstanceId: 'proc-b4-gates',
    }), 'STALE_EXECUTION_GENERATION');
    assert.equal(executionCount(env), 0);
  } finally {
    cleanup(env);
  }
});

test('B4.2-07b：Kill 事务提交前独立连接不能 Claim；提交后 Claim 被阻断', async () => {
  const env = await setup();
  let second = null;
  try {
    const proposal = await proposalWithAcceptance(env);
    const { wait } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    resumeApproved(env, wait, issued);

    second = new DatabaseSync(path.join(env.root, '.startnight', 'startnight.db'));
    second.exec('PRAGMA busy_timeout = 10;');
    const waits2 = createAgentRunWaitService({
      db: second,
      projectId: env.project.projectId,
    });
    const approvals2 = createExecutionApprovalService({
      db: second,
      projectId: env.project.projectId,
      reviewAcceptanceService: {},
    });
    const execution2 = createAgentRunExecutionService({
      db: second,
      projectId: env.project.projectId,
      waitService: waits2,
      approvalService: approvals2,
      executionControl: env.control,
    });
    const claim = () => execution2.prepareExecution({
      waitId: wait.id,
      runId: wait.runId,
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      argsHash: wait.argsHash,
      approvalId: issued.approval.id,
      processInstanceId: 'proc-b4-gates',
    });

    env.project.db.exec('BEGIN IMMEDIATE');
    try {
      env.control.block({ updatedBy: 'alice', reason: 'claim race' });
      assert.throws(
        claim,
        (error) => /busy|locked/i.test(String(error.message)),
      );
      env.project.db.exec('COMMIT');
    } catch (error) {
      try { env.project.db.exec('ROLLBACK'); } catch { /* committed */ }
      throw error;
    }
    assertCode(claim, 'PROJECT_EXECUTION_BLOCKED');
    assert.equal(executionCount(env), 0);
  } finally {
    if (second) {
      try { second.close(); } catch { /* already closed */ }
    }
    cleanup(env);
  }
});

test('B4.2-08：Kill 后直接调用 Handler 不能绕过执行控制', async () => {
  const env = await setup();
  try {
    const proposal = await proposalWithAcceptance(env);
    const { runId, wait, pendingArguments } = createApplyWait(env, proposal);
    const issued = issueApply(env, wait, proposal);
    const ticket = resumeApproved(env, wait, issued);
    finishKill(env);

    const context = env.built.runtime.createContext({
      runId,
      traceId: runId,
      identity: 'local-user',
      deviceId: 'dev-1',
    });
    const result = await env.built.runtime.execute(
      'document.apply_edit',
      pendingArguments,
      {
      context: {
        ...context,
        waitId: wait.id,
        approvalGrant: ticket.grant,
        approvalToken: issued.approval.token,
      },
      callId: wait.modelCallId,
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'TOOL_HANDLER_ERROR');
    assert.match(result.error.message, /撤销/);
    const transactions = env.project.db.prepare(
      'SELECT COUNT(*) AS count FROM edit_transactions WHERE proposal_id = ?',
    ).get(proposal.proposalId).count;
    assert.equal(transactions, 0);
  } finally {
    cleanup(env);
  }
});
