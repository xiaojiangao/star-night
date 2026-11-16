import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { resumeAgentToolLoop } from '../src/core/agent-tool-loop.js';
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

let root = '';
let project = null;
let built = null;
let runtime = null;
let waitSeq = 0;
let callSeq = 0;

function waitService() {
  return createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    idFactory: () => {
      waitSeq += 1;
      return `wait-b2-acc-${waitSeq}`;
    },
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

function executionService(waits, issuer) {
  return createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
}

function applyRuntime(handler) {
  const registry = createToolRegistry();
  registry.register(DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'], { handler });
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
  const context = runtime.createContext({
    runId: 'run-doc-b2-acc',
    traceId: 'trace-doc-b2-acc',
  });
  const opened = await runtime.execute('document.open', { path: 'src/A.java' }, { context });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'B2 验收',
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

async function pauseApply(proposal, handlerCalls = { value: 0 }) {
  const waits = waitService();
  callSeq += 1;
  const callId = `call-b2-acc-${callSeq}`;
  const toolRuntime = applyRuntime(async () => {
    handlerCalls.value += 1;
    return { content: {} };
  });
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime,
    waitService: waits,
    processInstanceId: 'proc-acc',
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
    question: 'B2 验收 Apply',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(result.agentStatus, 'waiting_approval', result.error?.message);
  return { waits, agent, result, toolRuntime, callId };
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
    processInstanceId: 'proc-acc',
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
    processInstanceId: 'proc-acc',
  });
  return { issuer, approvals, resume, wait, issued, ticket };
}

function insertTransaction({ id, proposalId, status = 'preparing' }) {
  const initial = status === 'preparing' ? 'preparing' : 'applied';
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
       accepted_operations, working_content_hash, working_snapshot_path, status, created_at)
    VALUES (?, ?, 'doc-b2', 'sess-b2', 'ver-base', 'hash-base',
       '[]', 'hash-working', 'working.bin', ?, ?)
  `).run(id, proposalId, initial, Date.now());
  if (status === 'verified') {
    project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(id);
  }
  if (status === 'saving' || status === 'saved') {
    project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(id);
    project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(id);
  }
  if (status === 'saved') {
    project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(id);
  }
  return id;
}

function insertReceipt(transactionId) {
  project.db.prepare(`
    INSERT INTO document_save_receipts
      (id, session_id, document_id, version_id, content_hash, bytes, status,
       transaction_id, created_at)
    VALUES (?, 'sess-b2', 'doc-b2', 'ver-saved', 'hash-working', 10, 'saved', ?, ?)
  `).run(`receipt-${transactionId}`, transactionId, Date.now());
}

function runChild(env) {
  const childPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'helpers',
    'b2-state-child.mjs',
  );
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
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

function childEnv(paused, mode, issued = null) {
  const wait = paused.waits.get(paused.result.waitId);
  return {
    ...process.env,
    B2_ROOT: root,
    B2_MODE: mode,
    B2_WAIT_ID: wait.id,
    B2_RUN_ID: wait.runId,
    B2_APPROVAL_ID: issued?.approval?.id ?? wait.approvalId ?? '',
    B2_MODEL_CALL_ID: wait.modelCallId,
    B2_TOOL: wait.tool,
    B2_ARGS_HASH: wait.argsHash,
    B2_PROCESS_INSTANCE_ID: wait.processInstanceId,
  };
}

async function runChildJson(env) {
  const result = await runChild(env);
  assert.equal(result.code, 0, result.err);
  const lines = result.out.trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b2-acceptance-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  runtime = built.runtime;
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B2-E01：Apply 正常审批链到执行资格，不调用 Handler', async () => {
  const file = path.join(root, 'src', 'A.java');
  const before = readFileSync(file);
  const proposal = await proposalWithAcceptance();
  const calls = { value: 0 };
  const paused = await pauseApply(proposal, calls);
  const approved = issueAndResume(paused, proposal.acceptance);
  const execution = executionService(paused.waits, approved.issuer);
  const integrated = resumeAgentToolLoop({
    ticket: approved.ticket,
    executionService: execution,
    processInstanceId: 'proc-acc',
  });
  assert.equal(integrated.status, 'ready_to_execute');
  assert.equal(integrated.execution.status, 'claimed');
  assert.equal(calls.value, 0);
  assert.equal(readFileSync(file).equals(before), true);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
  assert.equal(
    approved.issuer.service.get(approved.issued.approval.id).usedAt,
    null,
  );
});

test('B2-E13：Approval Token 不进入 Wait/Checkpoint/Ticket/ToolResult/DB/日志', async () => {
  const logs = [];
  let token = null;
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  try {
    const proposal = await proposalWithAcceptance();
    const calls = { value: 0 };
    const paused = await pauseApply(proposal, calls);
    const approved = issueAndResume(paused, proposal.acceptance);
    token = approved.issued.approval.token;
    const execution = executionService(paused.waits, approved.issuer);
    const integrated = resumeAgentToolLoop({
      ticket: approved.ticket,
      executionService: execution,
      processInstanceId: 'proc-acc',
    });

    assert.equal(JSON.stringify(integrated.ticket).includes(token), false);
    assert.equal(JSON.stringify(integrated.checkpoint).includes(token), false);
    assert.equal(JSON.stringify(integrated.execution).includes(token), false);

    for (const table of [
      'agent_run_waits',
      'agent_runs',
      'agent_run_executions',
      'execution_approvals',
      'audit_log',
      'tool_calls',
    ]) {
      const rows = project.db.prepare(`SELECT * FROM ${table}`).all();
      assert.equal(JSON.stringify(rows).includes(token), false, table);
    }

    const errorSetup = await pauseApply(proposal);
    const errorIssuer = approvalIssuer();
    const errorApprovals = approvalHost(errorSetup.waits, errorIssuer);
    const errorWait = errorSetup.waits.get(errorSetup.result.waitId);
    const errorIssued = errorApprovals.issueApply({
      waitId: errorWait.id,
      acceptanceId: proposal.acceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-acc',
    });
    const errorResume = resumeService(errorSetup.waits, errorApprovals);
    let error = null;
    try {
      errorResume.resumeApproved({
        waitId: errorWait.id,
        runId: errorWait.runId,
        approvalId: errorIssued.approval.id,
        token: 'wrong-token',
        modelCallId: errorWait.modelCallId,
        tool: errorWait.tool,
        argsHash: errorWait.argsHash,
        kind: 'apply',
        identity: 'local-user',
        deviceId: 'dev-1',
        processInstanceId: 'proc-acc',
      });
    } catch (caught) {
      error = caught;
    }
    assert.equal(error?.code, 'APPROVAL_TOKEN');
    assert.equal(JSON.stringify(error).includes(token), false);
    assert.equal(String(error.stack ?? '').includes(token), false);
  } finally {
    console.log = original.log;
    console.error = original.error;
    console.warn = original.warn;
  }
  assert.equal(logs.join('\n').includes(token), false);
});

test('B2-E15：Wait 创建后、Approval 签发后由新进程读取状态', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const afterWait = await runChildJson(childEnv(paused, 'state'));
  assert.equal(afterWait.waitStatus, 'pending');
  assert.equal(afterWait.runStatus, 'waiting_approval');
  assert.equal(afterWait.approvalUsedAt, null);
  assert.equal(afterWait.executions.length, 0);

  // A fresh pause gives an approval-only checkpoint without resume.
  const second = await pauseApply(proposal);
  const issuer = approvalIssuer();
  const approvals = approvalHost(second.waits, issuer);
  const wait2 = second.waits.get(second.result.waitId);
  const issued2 = approvals.issueApply({
    waitId: wait2.id,
    acceptanceId: proposal.acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-acc',
  });
  const afterApproval = await runChildJson(childEnv(second, 'state', issued2));
  assert.equal(afterApproval.waitStatus, 'pending');
  assert.equal(afterApproval.approvalId, issued2.approval.id);
  assert.equal(afterApproval.approvalUsedAt, null);
  assert.equal(afterApproval.runStatus, 'waiting_approval');
});

test('B2-E15：Resume 后新进程建立执行 Claim；重复 Claim 不重复执行', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  const first = await runChildJson(childEnv(paused, 'prepare', approved.issued));
  assert.equal(first.ok, true);
  assert.equal(first.action, 'execute');
  assert.equal(first.status, 'claimed');

  const again = await runChildJson(childEnv(paused, 'prepare', approved.issued));
  assert.equal(again.ok, true);
  assert.equal(again.action, 'in_progress');
  assert.equal(
    project.db.prepare(
      'SELECT COUNT(*) AS n FROM agent_run_executions WHERE run_id = ?',
    ).get(approved.wait.runId).n,
    1,
  );
});

test('B2-E15：Approval 已消费、无 Intent 后新进程返回 unknown', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  approved.issuer.service.consume({
    approvalId: approved.issued.approval.id,
    token: approved.issued.approval.token,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    proposalId: proposal.proposalId,
  });
  const restarted = await runChildJson(childEnv(paused, 'prepare', approved.issued));
  assert.equal(restarted.ok, true);
  assert.equal(restarted.action, 'unknown');
  assert.equal(restarted.error, 'APPROVAL_CONSUMED_NO_INTENT');
});

test('B2-E15：Intent / 完成事务证据在新进程中分流为 recovery_required / already_settled', async () => {
  const proposal = await proposalWithAcceptance();
  const paused = await pauseApply(proposal);
  const approved = issueAndResume(paused, proposal.acceptance);
  insertTransaction({ id: 'tx-b2-intent', proposalId: proposal.proposalId, status: 'preparing' });
  const intent = await runChildJson(childEnv(paused, 'prepare', approved.issued));
  assert.equal(intent.ok, true);
  assert.equal(intent.action, 'recovery_required');

  const proposal2 = await proposalWithAcceptance();
  const paused2 = await pauseApply(proposal2);
  const approved2 = issueAndResume(paused2, proposal2.acceptance);
  insertTransaction({ id: 'tx-b2-saved', proposalId: proposal2.proposalId, status: 'saved' });
  insertReceipt('tx-b2-saved');
  const receipt = await runChildJson(childEnv(paused2, 'prepare', approved2.issued));
  assert.equal(receipt.ok, true);
  assert.equal(receipt.action, 'already_settled');
});
