import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../src/core/agent-run-execution-service.js';
import { createAgentRunResumeService } from '../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../src/core/approval-issuer.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';
import { executeResumedToolCall } from '../src/core/resumed-tool-executor.js';

let root = '';
let project = null;
let built = null;
let runtime = null;
let runSeq = 0;
let waitSeq = 0;

function newRun() {
  runSeq += 1;
  const id = `run-exec-${runSeq}`;
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, used, trace_id, created_at)
    VALUES (?, ?, 'query', 'running', NULL, NULL, NULL, NULL, ?)
  `).run(id, project.projectId, Date.now());
  return id;
}

function waitService(overrides = {}) {
  return createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
    idFactory: () => {
      waitSeq += 1;
      return `wait-exec-${waitSeq}`;
    },
    ...overrides,
  });
}

function issuer(overrides = {}) {
  return createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
    ...overrides,
  });
}

function approvalHost(waits, approvalIssuer) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer,
  });
}

function resumeFor(waits, approvals) {
  return createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
}

function executions(waits, approvalIssuer) {
  return createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvalIssuer.service,
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({
    runId: 'run-doc-exec',
    traceId: 'trace-doc-exec',
  });
  const opened = await runtime.execute('document.open', { path: 'src/A.java', mode: 'edit' }, { context });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'Execution 测试',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context });
  assert.equal(proposed.status, 'succeeded', proposed.error?.message);
  const proposalId = proposed.data.content.proposalId;
  built.editService.review(proposalId, {
    decisions: [{ operationId: proposed.data.content.operations[0].id, decision: 'accept' }],
    reviewer: 'local-user',
  });
  const acceptance = built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });
  return { proposalId, acceptance };
}

function createApplyWait(waits, { runId, proposalId, acceptanceId }) {
  return waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'model-apply-exec',
    argsHash: toolArgsHash({ proposalId }),
    approval: { kind: 'apply', proposalId, reviewAcceptanceId: acceptanceId },
    conversation: { messages: [{ role: 'user', content: 'apply' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function createSaveWait(waits, { runId, transactionId }) {
  return waits.createPending({
    runId,
    tool: 'document.save',
    toolVersion: '1.0.0',
    modelCallId: 'model-save-exec',
    argsHash: toolArgsHash({ transactionId }),
    approval: { kind: 'save', transactionId },
    conversation: { messages: [{ role: 'user', content: 'save' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function issueApply(approvals, wait, acceptance) {
  return approvals.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function issueSave(approvals, wait) {
  return approvals.issueSave({
    waitId: wait.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function resumeInput(wait, approval) {
  return {
    waitId: wait.id,
    runId: wait.runId,
    approvalId: approval.id,
    token: approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: wait.approvalKind,
    identity: wait.identity,
    deviceId: wait.deviceId,
    processInstanceId: wait.processInstanceId,
  };
}

function prepareInput(wait, approval, overrides = {}) {
  return {
    waitId: wait.id,
    runId: wait.runId,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    approvalId: approval.id,
    processInstanceId: wait.processInstanceId,
    ...overrides,
  };
}

async function approvedApply() {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvalIssuer = issuer();
  const approvals = approvalHost(waits, approvalIssuer);
  const resume = resumeFor(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);
  resume.resumeApproved(resumeInput(issued.wait, issued.approval));
  return {
    waits,
    approvalIssuer,
    approvals,
    resume,
    runId,
    wait: issued.wait,
    approval: issued.approval,
    proposalId,
    acceptance,
    executions: executions(waits, approvalIssuer),
  };
}

function insertTransaction({
  id,
  proposalId,
  status = 'preparing',
} = {}) {
  const initialStatus = status === 'preparing' ? 'preparing' : 'applied';
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
       accepted_operations, working_content_hash, working_snapshot_path, status, created_at)
    VALUES (?, ?, 'doc-exec', 'sess-exec', 'ver-base', 'hash-base',
       '[]', 'hash-working', 'working.bin', ?, ?)
  `).run(id, proposalId, initialStatus, Date.now());
  if (status === 'verified' || status === 'saving' || status === 'saved') {
    project.db.prepare(`
      UPDATE edit_transactions SET status = 'verified', verified_at = ? WHERE id = ?
    `).run(Date.now(), id);
  }
  if (status === 'saving' || status === 'saved') {
    project.db.prepare(`
      UPDATE edit_transactions SET status = 'saving' WHERE id = ?
    `).run(id);
  }
  if (status === 'saved') {
    project.db.prepare(`
      UPDATE edit_transactions SET status = 'saved' WHERE id = ?
    `).run(id);
  }
  return id;
}

function insertReceipt(transactionId) {
  project.db.prepare(`
    INSERT INTO document_save_receipts
      (id, session_id, document_id, version_id, content_hash, bytes, status,
       transaction_id, created_at)
    VALUES (?, 'sess-exec', 'doc-exec', 'ver-saved', 'hash-working', 10, 'saved', ?, ?)
  `).run(`receipt-${transactionId}`, transactionId, Date.now());
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-agent-execution-'));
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

test('B2.2.4-01：Approval 未消费/无 Intent 时只建立一次 execute claim', async () => {
  const setup = await approvedApply();
  const first = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(first.action, 'execute');
  assert.equal(first.execution.status, 'claimed');
  assert.equal(setup.approvalIssuer.service.get(setup.approval.id).usedAt, null);
  assert.equal(setup.executions.getByCall(setup.wait.runId, setup.wait.modelCallId).id, first.execution.id);

  const repeat = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(repeat.action, 'in_progress');
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM agent_run_executions').get().n,
    1,
  );
  assert.throws(
    () => setup.executions.prepareExecution(
      prepareInput(setup.wait, setup.approval, { argsHash: 'sha256:different' }),
    ),
    (error) => error.code === 'CALL_ID_REUSE_WRITE',
  );
});

test('B2.2.4-02：Approval 已消费但无 Intent 进入 unknown，不执行', async () => {
  const setup = await approvedApply();
  setup.approvalIssuer.service.consume({
    approvalId: setup.approval.id,
    token: setup.approval.token,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    proposalId: setup.proposalId,
  });
  const result = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(result.action, 'unknown');
  assert.equal(result.execution.status, 'unknown');
  assert.equal(result.execution.error, 'APPROVAL_CONSUMED_NO_INTENT');
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions WHERE proposal_id = ?')
      .get(setup.proposalId).n,
    0,
  );
  const repeat = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(repeat.action, 'unknown');
});

test('B2.2.4-03：已建立 C3.1 Intent 交由 Recovery，不重跑 Handler', async () => {
  const setup = await approvedApply();
  insertTransaction({ id: 'tx-preparing', proposalId: setup.proposalId, status: 'preparing' });
  const result = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(result.action, 'recovery_required');
  assert.equal(result.execution.status, 'recovery_required');
  assert.equal(result.execution.evidence.recommendedRecovery, 'recoverApply');
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions WHERE id = ?')
      .get('tx-preparing').n,
    1,
  );
});

test('B2.2.4-04：已有 Apply 事务/Receipt 证据时结算既有结果，不重复执行', async () => {
  const setup = await approvedApply();
  insertTransaction({ id: 'tx-applied', proposalId: setup.proposalId, status: 'applied' });
  const result = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(result.action, 'already_settled');
  assert.equal(result.execution.status, 'settled');
  assert.equal(result.execution.transactionId, 'tx-applied');
  const repeat = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(repeat.action, 'already_settled');
});

test('B2.2.4-05：Save 已写 Receipt 结算成功；Receipt 缺失进入 recovery_required', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvalIssuer = issuer();
  const approvals = approvalHost(waits, approvalIssuer);
  const resume = resumeFor(waits, approvals);
  const runId = newRun();
  const transactionId = insertTransaction({
    id: 'tx-save-exec',
    proposalId,
    status: 'verified',
  });
  const wait = createSaveWait(waits, { runId, transactionId });
  const issued = issueSave(approvals, wait);
  resume.resumeApproved(resumeInput(issued.wait, issued.approval));

  project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(transactionId);
  project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(transactionId);
  insertReceipt(transactionId);

  const execution = executions(waits, approvalIssuer);
  const settled = execution.prepareExecution(prepareInput(issued.wait, issued.approval));
  assert.equal(settled.action, 'already_settled');
  assert.equal(settled.execution.status, 'settled');
  assert.ok(settled.execution.evidence.receiptId);

  const other = await approvedApply();
  const missingRun = newRun();
  const missingTransaction = insertTransaction({
    id: 'tx-save-missing-receipt',
    proposalId: other.proposalId,
    status: 'verified',
  });
  const missingWait = createSaveWait(other.waits, {
    runId: missingRun,
    transactionId: missingTransaction,
  });
  const missingIssued = issueSave(other.approvals, missingWait);
  other.resume.resumeApproved(resumeInput(missingIssued.wait, missingIssued.approval));
  project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(missingTransaction);
  project.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(missingTransaction);
  const missing = other.executions.prepareExecution(
    prepareInput(missingIssued.wait, missingIssued.approval),
  );
  assert.equal(missing.action, 'recovery_required');
  assert.equal(missing.execution.error, 'RECEIPT_MISSING');
});

test('B2.2.4-06：Handler 结果 unknown 后不盲目重试', async () => {
  const setup = await approvedApply();
  const first = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  const started = setup.executions.markStarted({
    executionId: first.execution.id,
    processInstanceId: 'proc-1',
  });
  assert.equal(started.status, 'started');
  setup.executions.settle({
    executionId: first.execution.id,
    status: 'unknown',
    error: 'HANDLER_RESULT_UNKNOWN',
    processInstanceId: 'proc-1',
  });
  const again = setup.executions.prepareExecution(
    prepareInput(setup.wait, setup.approval),
  );
  assert.equal(again.action, 'unknown');
  assert.equal(again.execution.status, 'unknown');
  assert.equal(setup.approvalIssuer.service.get(setup.approval.id).usedAt, null);
});

test('B2.2.4-07：旧 process_instance_id 的执行记录进入 unknown，不执行', async () => {
  const setup = await approvedApply();
  setup.executions.prepareExecution(prepareInput(setup.wait, setup.approval));
  assert.throws(
    () => setup.executions.prepareExecution(
      prepareInput(setup.wait, setup.approval, { processInstanceId: 'proc-2' }),
    ),
    (error) => error.code === 'EXECUTION_PROCESS_MISMATCH',
  );
});

test('B2.2.4-08：Denied Wait 不建立执行记录', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvalIssuer = issuer();
  const approvals = approvalHost(waits, approvalIssuer);
  const resume = resumeFor(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  resume.resumeDenied({
    waitId: wait.id,
    runId,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const execution = executions(waits, approvalIssuer);
  const result = execution.prepareExecution(prepareInput(wait, { id: 'unused' }));
  assert.equal(result.action, 'denied');
  assert.equal(
    project.db.prepare(
      'SELECT COUNT(*) AS n FROM agent_run_executions WHERE run_id = ?',
    ).get(runId).n,
    0,
  );
});


test('confirmed tool failure settles the execution claim instead of marking it unknown', async () => {
  let settlement = null;
  const resumed = {
    status: 'ready_to_execute',
    execution: { id: 'execution-confirmed-failure' },
    ticket: { waitId: 'wait-confirmed-failure', grant: { id: 'grant-1' } },
    originalCall: { modelCallId: 'call-1', tool: 'project.command', argsHash: 'hash-1' },
    checkpoint: {
      pendingCall: {
        callId: 'call-1',
        name: 'project.command',
        arguments: { command: 'npm', args: ['test'] },
      },
    },
  };
  const result = await executeResumedToolCall({
    resumed,
    approvalToken: 'one-time-token',
    context: {},
    toolRuntime: {
      async execute() {
        return {
          status: 'failed',
          execution: {
            state: 'confirmed_failed',
            outcome: 'confirmed_failure',
          },
          error: { code: 'PROJECT_COMMAND_FAILED', message: 'test failed' },
        };
      },
    },
    executionService: {
      settle(input) {
        settlement = input;
        return { id: input.executionId, status: input.status };
      },
    },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.settleStatus, 'settled');
  assert.equal(settlement.status, 'settled');
  assert.equal(settlement.evidence.toolStatus, 'failed');
});
