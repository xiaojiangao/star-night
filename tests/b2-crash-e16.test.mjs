import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../src/core/agent-run-execution-service.js';
import { createAgentRunResumeService } from '../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../src/core/approval-issuer.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { MockToolProvider } from '../src/core/provider.js';
import { DOCUMENT_TOOL_DEFINITIONS } from '../src/core/tool-catalog-document.js';
import { createToolRegistry } from '../src/core/tool-registry.js';
import { ToolRuntime } from '../src/core/tool-runtime.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let root = '';
let project = null;
let built = null;
let runtime = null;
let restartSeq = 0;

function reopen() {
  if (project) closeProject(project);
  restartSeq += 1;
  project = openProject(root, {
    processInstanceId: `proc-e16-restart-${restartSeq}`,
    singleInstanceOwned: true,
  });
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  runtime = built.runtime;
}

function waitService() {
  return createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
}

function approvalIssuer() {
  return createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
}

function approvalHost(waits, issuer) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
  });
}

function resumeService(waits, approvals) {
  return createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
}

function applyRuntime(handlerCalls) {
  const registry = createToolRegistry();
  registry.register(DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'], {
    handler: async () => {
      handlerCalls.value += 1;
      return { content: {} };
    },
  });
  registry.assertComplete();
  return new ToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    registry,
    allowedTools: ['document.apply_edit'],
    allowWrite: true,
    approvalGate: async ({ args }) => ({ kind: 'apply', proposalId: args.proposalId }),
    identity: 'local-user',
    deviceId: 'dev-1',
    contextDefaults: {
      capabilities: ['document.apply'],
      scopes: [{ type: 'project', id: project.projectId }],
    },
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({ runId: 'run-e16', traceId: 'trace-e16' });
  const opened = await runtime.execute('document.open', { path: 'src/A.java' }, { context });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'E16',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context });
  assert.equal(proposed.status, 'succeeded', proposed.error?.message);
  const proposalId = proposed.data.content.proposalId;
  const operationId = proposed.data.content.operations[0].id;
  built.editService.review(proposalId, {
    decisions: [{ operationId, decision: 'accept' }],
    reviewer: 'local-user',
  });
  const acceptance = built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });
  return {
    proposalId,
    proposalHash: proposed.data.content.proposalHash,
    operationId,
    acceptance,
  };
}

async function pauseApply(proposal, calls = { value: 0 }) {
  const waits = waitService();
  const callId = `call-e16-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const toolRuntime = applyRuntime(calls);
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime,
    waitService: waits,
    processInstanceId: 'proc-e16-parent',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId,
          name: 'document.apply_edit',
          arguments: {
            proposalId: proposal.proposalId,
            proposalHash: proposal.proposalHash,
            acceptedOperationIds: [proposal.operationId],
          },
        }],
      },
      { text: '不应到达。' },
    ],
  });
  const result = await agent.run({
    question: 'E16 fixture',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(result.agentStatus, 'waiting_approval', result.error?.message);
  return { waits, result, callId };
}

function issueAndResume(paused, acceptance) {
  const issuer = approvalIssuer();
  const approvals = approvalHost(paused.waits, issuer);
  const resume = resumeService(paused.waits, approvals);
  const wait = paused.waits.get(paused.result.waitId);
  const issued = approvals.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: wait.processInstanceId,
  });
  const ticket = resume.resumeApproved({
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
    processInstanceId: wait.processInstanceId,
  });
  return { issuer, approvals, resume, wait, issued, ticket };
}

function prepareClaim(approved) {
  const waits = waitService();
  const issuer = approvalIssuer();
  const executions = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
  const prepared = executions.prepareExecution({
    waitId: approved.wait.id,
    runId: approved.wait.runId,
    modelCallId: approved.wait.modelCallId,
    tool: approved.wait.tool,
    argsHash: approved.wait.argsHash,
    approvalId: approved.issued.approval.id,
    processInstanceId: approved.wait.processInstanceId,
  });
  assert.equal(prepared.action, 'execute');
  return prepared.execution;
}

function executionStatus(executionId) {
  return project.db.prepare(
    'SELECT status, error FROM agent_run_executions WHERE id = ?',
  ).get(executionId);
}

function insertTransaction({ id, proposalId, status }) {
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
       accepted_operations, working_content_hash, working_snapshot_path, status, created_at)
    VALUES (?, ?, 'doc-e16', 'sess-e16', 'ver-base', 'hash-base',
       '[]', 'hash-working', 'working.bin', 'preparing', ?)
  `).run(id, proposalId, Date.now());
  if (status === 'verified' || status === 'saving' || status === 'saved') {
    project.db.prepare("UPDATE edit_transactions SET status = 'applied' WHERE id = ?").run(id);
    project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(id);
  }
  if (status === 'saving' || status === 'saved') {
    project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(id);
  }
  if (status === 'saved') {
    project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(id);
  }
}

function insertReceipt(transactionId) {
  project.db.prepare(`
    INSERT INTO document_save_receipts
      (id, session_id, document_id, version_id, content_hash, bytes, status,
       transaction_id, created_at)
    VALUES (?, 'sess-e16', 'doc-e16', 'ver-saved', 'hash-working', 10, 'saved', ?, ?)
  `).run(`receipt-${transactionId}`, transactionId, Date.now());
}

function runChild(helper, env) {
  const childPath = path.join(here, 'helpers', helper);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', childPath], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, out, err }));
  });
}

function parseLast(result) {
  const lines = result.out.trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

async function stage(mode, proposal, acceptance) {
  const result = await runChild('b2-crash-child.mjs', {
    ...process.env,
    B2_ROOT: root,
    B2_MODE: mode,
    B2_PROPOSAL_ID: proposal.proposalId,
    B2_PROPOSAL_HASH: proposal.proposalHash,
    B2_OPERATION_ID: proposal.operationId,
    B2_ACCEPTANCE_ID: acceptance.id,
    B2_CALL_ID: `call-${mode}`,
    B2_PROCESS_INSTANCE_ID: 'proc-e16-child',
  });
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0, result.err);
  const json = parseLast(result);
  assert.equal(json.ok, true, JSON.stringify(json));
  assert.equal(json.handlerCalls, 0);
  return json;
}

async function killAfterFixture() {
  const result = await runChild('b2-crash-child.mjs', {
    ...process.env,
    B2_ROOT: root,
    B2_MODE: 'kill',
  });
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0, result.err);
}

async function stateChild(env) {
  const result = await runChild('b2-state-child.mjs', {
    ...process.env,
    B2_ROOT: root,
    ...env,
  });
  assert.equal(result.code, 0, result.err);
  return parseLast(result);
}

function prepareEnv(stageResult, approvalId, processInstanceId = stageResult.processInstanceId) {
  return {
    B2_MODE: 'prepare',
    B2_WAIT_ID: stageResult.waitId,
    B2_RUN_ID: stageResult.runId,
    B2_APPROVAL_ID: approvalId,
    B2_MODEL_CALL_ID: stageResult.modelCallId,
    B2_TOOL: stageResult.tool,
    B2_ARGS_HASH: stageResult.argsHash,
    B2_PROCESS_INSTANCE_ID: processInstanceId,
  };
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-e16-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({ db: project.db, projectId: project.projectId, root });
  runtime = built.runtime;
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('E16-01：Wait 提交后进程被强制终止，重启不误恢复旧任务', async () => {
  const proposal = await proposalWithAcceptance();
  const staged = await stage('stage-wait', proposal, proposal.acceptance);
  reopen();
  const state = await stateChild({
    B2_MODE: 'state',
    B2_WAIT_ID: staged.waitId,
    B2_RUN_ID: staged.runId,
  });
  assert.equal(state.waitStatus, 'expired');
  assert.equal(state.runStatus, 'expired');
  assert.equal(state.executions.length, 0);
});

test('E16-02：Approval 绑定后崩溃，重启不能自行执行', async () => {
  const proposal = await proposalWithAcceptance();
  const staged = await stage('stage-approval', proposal, proposal.acceptance);
  reopen();
  const state = await stateChild({
    B2_MODE: 'state',
    B2_WAIT_ID: staged.waitId,
    B2_RUN_ID: staged.runId,
  });
  assert.equal(state.waitStatus, 'expired');
  assert.equal(state.runStatus, 'expired');
  assert.equal(state.approvalId, staged.approvalId);
  assert.equal(state.approvalUsedAt, null);
  const prepared = await stateChild(prepareEnv(staged, staged.approvalId));
  assert.equal(prepared.ok, true);
  assert.equal(prepared.action, 'not_resumed');
});

test('E16-03：Resume 完成后崩溃，重启不能再次恢复同一 Wait', async () => {
  const proposal = await proposalWithAcceptance();
  const staged = await stage('stage-resume', proposal, proposal.acceptance);
  reopen();
  const waits = waitService();
  const issuer = approvalIssuer();
  const approvals = approvalHost(waits, issuer);
  const resume = resumeService(waits, approvals);
  assert.throws(
    () => resume.resumeApproved({
      waitId: staged.waitId,
      runId: staged.runId,
      approvalId: staged.approvalId,
      token: staged.token,
      modelCallId: staged.modelCallId,
      tool: staged.tool,
      argsHash: staged.argsHash,
      kind: 'apply',
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: staged.processInstanceId,
    }),
    (error) => error.code === 'RESUME_ALREADY_RESOLVED',
  );
  const state = await stateChild({
    B2_MODE: 'state',
    B2_WAIT_ID: staged.waitId,
    B2_RUN_ID: staged.runId,
  });
  assert.equal(state.waitStatus, 'expired');
  assert.equal(state.runStatus, 'failed');
  assert.equal(state.executions.length, 0);
});

test('E16-04：执行 Claim 后崩溃，重启不重复 Claim/执行', async () => {
  const proposal = await proposalWithAcceptance();
  const staged = await stage('stage-claim', proposal, proposal.acceptance);
  reopen();
  assert.ok(staged.executionId);
  const recovered = executionStatus(staged.executionId);
  assert.equal(recovered.status, 'unknown');
  assert.equal(recovered.error, 'PROCESS_EXITED_BEFORE_START');
  const count = project.db.prepare(
    'SELECT COUNT(*) AS n FROM agent_run_executions WHERE run_id = ?',
  ).get(staged.runId).n;
  assert.equal(count, 1);
});

test('E16-05：Approval 已消费、无 Intent，重启进入 unknown', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  const execution = prepareClaim(approved);
  project.db.prepare('UPDATE execution_approvals SET used_at = ? WHERE id = ?')
    .run(Date.now(), approved.issued.approval.id);
  await killAfterFixture();
  reopen();
  const recovered = executionStatus(execution.id);
  assert.equal(recovered.status, 'unknown');
  assert.match(recovered.error, /APPROVAL_CONSUMED_NO_INTENT|PROCESS_EXITED/);
});

test('E16-06：Intent 已存在，重启进入 recovery_required', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  const execution = prepareClaim(approved);
  project.db.prepare('UPDATE execution_approvals SET used_at = ? WHERE id = ?')
    .run(Date.now(), approved.issued.approval.id);
  insertTransaction({ id: `tx-e16-${Date.now()}`, proposalId: proposal.proposalId, status: 'preparing' });
  await killAfterFixture();
  reopen();
  const recovered = executionStatus(execution.id);
  assert.equal(recovered.status, 'recovery_required');
  assert.equal(recovered.error, 'INTENT_PREPARING');
});

test('E16-07：完成证据已持久化，重启进入 already_settled', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  const execution = prepareClaim(approved);
  project.db.prepare('UPDATE execution_approvals SET used_at = ? WHERE id = ?')
    .run(Date.now(), approved.issued.approval.id);
  const transactionId = `tx-e16-saved-${Date.now()}`;
  insertTransaction({ id: transactionId, proposalId: proposal.proposalId, status: 'saved' });
  insertReceipt(transactionId);
  await killAfterFixture();
  reopen();
  const recovered = executionStatus(execution.id);
  assert.equal(recovered.status, 'settled');
  assert.equal(recovered.error, null);
});


test('E16-08：Wait/Run 进程身份不一致时跳过，不自动清理', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const originalWait = paused.waits.get(paused.result.waitId);
  project.db.prepare('UPDATE agent_run_waits SET process_instance_id = ? WHERE id = ?')
    .run('mismatch-wait-process', paused.result.waitId);
  closeProject(project);
  project = openProject(root, {
    processInstanceId: 'proc-e16-mismatch-restart',
    singleInstanceOwned: true,
  });
  built = createDocumentToolRuntime({ db: project.db, projectId: project.projectId, root });
  runtime = built.runtime;
  const state = await stateChild({
    B2_MODE: 'state',
    B2_WAIT_ID: paused.result.waitId,
    B2_RUN_ID: originalWait.runId,
  });
  assert.equal(state.waitStatus, 'pending');
  assert.equal(state.runStatus, 'waiting_approval');
  const skipped = project.db.prepare(
    "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'agent.run.stale-skip'",
  ).get().n;
  assert.ok(skipped >= 1);
});

test('E16-09：单实例门禁与清理失败时启动失败关闭', () => {
  const failRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-e16-fail-'));
  try {
    const opened = openProject(failRoot);
    assert.throws(
      () => {
        closeProject(opened);
        openProject(failRoot, { processInstanceId: 'p', singleInstanceOwned: false });
      },
      (error) => error.code === 'SINGLE_INSTANCE_REQUIRED',
    );
    const again = openProject(failRoot);
    again.db.exec('DROP TABLE agent_run_waits');
    closeProject(again);
    assert.throws(
      () => openProject(failRoot, { processInstanceId: 'p', singleInstanceOwned: true }),
      (error) => error.code === 'PROCESS_CLEANUP_FAILED',
    );
  } finally {
    rmSync(failRoot, { recursive: true, force: true });
  }
});
