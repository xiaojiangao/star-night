import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../src/core/approval-issuer.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';

let root = '';
let project = null;
let built = null;
let runtime = null;
let runSeq = 0;
let waitSeq = 0;

function newRun(status = 'running') {
  runSeq += 1;
  const id = `run-approval-${runSeq}`;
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
    idFactory: () => {
      waitSeq += 1;
      return `wait-${waitSeq}`;
    },
    ...overrides,
  });
}

function approvalIssuer() {
  return createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
}

function hostService(waits, issuer = approvalIssuer(), overrides = {}) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
    ...overrides,
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({
    runId: 'run-doc-approval',
    traceId: 'trace-doc-approval',
  });
  const opened = await runtime.execute('document.open', {
    path: 'src/A.java',
    mode: 'edit',
  }, { context });
  assert.equal(opened.status, 'succeeded');
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: '审批签发测试',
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
  return { proposalId, acceptance };
}

function createApplyWait(waits, {
  runId,
  proposalId,
  acceptanceId,
  identity = 'local-user',
  deviceId = 'dev-1',
  processInstanceId = 'proc-1',
  ttlMs = 60_000,
  reviewAcceptanceId = acceptanceId,
} = {}) {
  return waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'model-call-1',
    argsHash: 'sha256:apply-args',
    approval: { kind: 'apply', proposalId, reviewAcceptanceId },
    conversation: { messages: [{ role: 'user', content: 'apply' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity,
    deviceId,
    processInstanceId,
    ttlMs,
  });
}

function createSaveWait(waits, {
  runId,
  transactionId = 'tx-save',
  identity = 'local-user',
  deviceId = 'dev-1',
  processInstanceId = 'proc-1',
  ttlMs = 60_000,
} = {}) {
  return waits.createPending({
    runId,
    tool: 'document.save',
    toolVersion: '1.0.0',
    modelCallId: 'model-call-save',
    argsHash: 'sha256:save-args',
    approval: { kind: 'save', transactionId },
    conversation: { messages: [{ role: 'user', content: 'save' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity,
    deviceId,
    processInstanceId,
    ttlMs,
  });
}

function insertVerifiedTransaction(id = 'tx-save') {
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
       accepted_operations, working_content_hash, working_snapshot_path, status, created_at)
    VALUES (?, 'prop-save', 'doc-save', 'sess-save', 'ver-base', 'hash-base',
       '[]', 'hash-working', 'working.bin', 'applied', ?)
  `).run(id, Date.now());
  project.db.prepare(`
    UPDATE edit_transactions SET status = 'verified', verified_at = ? WHERE id = ?
  `).run(Date.now(), id);
  return id;
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-agent-approval-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    enableWriteTools: true,
  });
  runtime = built.runtime;
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B2.2.1-01：宿主为 Apply Wait 签发 Approval 并绑定 Wait；token 不落库', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const runId = newRun();
  const waits = waitService();
  const wait = createApplyWait(waits, {
    runId,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const host = hostService(waits);
  const result = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.equal(result.approval.kind, 'apply');
  assert.equal(result.approval.proposalId, proposalId);
  assert.ok(result.approval.token);
  assert.equal(result.wait.status, 'pending');
  assert.equal(result.wait.approvalId, result.approval.id);
  assert.equal(result.wait.reviewAcceptanceId, acceptance.id);

  const row = project.db.prepare(
    'SELECT * FROM agent_run_waits WHERE id = ?',
  ).get(wait.id);
  assert.equal(row.approval_id, result.approval.id);
  assert.equal(JSON.stringify(result.wait).includes(result.approval.token), false);
  assert.equal(row.conversation_json.includes(result.approval.token), false);
  const tokenColumns = Object.keys(row).filter((name) => /token/i.test(name));
  assert.deepEqual(tokenColumns, []);
  const approvalRow = project.db.prepare(
    'SELECT * FROM execution_approvals WHERE id = ?',
  ).get(result.approval.id);
  assert.equal(approvalRow.used_at, null);
  assert.notEqual(approvalRow.token_hash, result.approval.token);
});

test('B2.2.1-02：宿主为 Save Wait 签发独立 Save Approval', () => {
  const transactionId = insertVerifiedTransaction('tx-save-2');
  const runId = newRun();
  const waits = waitService();
  const wait = createSaveWait(waits, { runId, transactionId });
  const host = hostService(waits);
  const result = host.issueSave({
    waitId: wait.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.equal(result.approval.kind, 'save');
  assert.equal(result.approval.transactionId, transactionId);
  assert.equal(result.wait.approvalId, result.approval.id);
  const approvalRow = project.db.prepare(
    'SELECT kind, transaction_id FROM execution_approvals WHERE id = ?',
  ).get(result.approval.id);
  assert.equal(approvalRow.kind, 'save');
  assert.equal(approvalRow.transaction_id, transactionId);
});

test('B2.2.1-03：进程/身份/设备/类型/过期/已绑定任一不符均拒绝签发', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const runId = newRun();
  const waits = waitService();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const host = hostService(waits);

  const cases = [
    ['APPROVAL_PROCESS_MISMATCH', { processInstanceId: 'proc-2' }],
    ['APPROVAL_IDENTITY', { identity: 'other-user' }],
    ['APPROVAL_DEVICE', { deviceId: 'dev-2' }],
  ];
  for (const [code, overrides] of cases) {
    assert.throws(
      () => host.issueApply({
        waitId: wait.id,
        acceptanceId: acceptance.id,
        identity: 'local-user',
        deviceId: 'dev-1',
        processInstanceId: 'proc-1',
        ...overrides,
      }),
      (error) => error.code === code,
      code,
    );
  }
  assert.throws(
    () => host.issueSave({
      waitId: wait.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'APPROVAL_WAIT_KIND',
  );

  host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.throws(
    () => host.issueApply({
      waitId: wait.id,
      acceptanceId: acceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'APPROVAL_ALREADY_BOUND',
  );

  const expiredRun = newRun();
  let now = 1000;
  const expiredWaits = waitService({ now: () => now });
  const expiredHost = hostService(expiredWaits, approvalIssuer(), { now: () => now });
  const expiredWait = createApplyWait(expiredWaits, {
    runId: expiredRun,
    proposalId,
    acceptanceId: acceptance.id,
    ttlMs: 10,
  });
  now = 2000;
  assert.throws(
    () => expiredHost.issueApply({
      waitId: expiredWait.id,
      acceptanceId: acceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'APPROVAL_WAIT_EXPIRED',
  );

  const stateRun = newRun();
  const stateWaits = waitService();
  const stateWait = createApplyWait(stateWaits, {
    runId: stateRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  stateWaits.resolve({
    waitId: stateWait.id,
    resolution: 'canceled',
    resolvedBy: 'host',
  });
  assert.throws(
    () => hostService(stateWaits).issueApply({
      waitId: stateWait.id,
      acceptanceId: acceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'APPROVAL_WAIT_STATE',
  );
});

test('B2.2.1-04：Acceptance 与 Wait 绑定不一致时拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const secondAcceptance = built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });
  const runId = newRun();
  const waits = waitService();
  const wait = createApplyWait(waits, {
    runId,
    proposalId,
    acceptanceId: acceptance.id,
    reviewAcceptanceId: acceptance.id,
  });
  assert.throws(
    () => hostService(waits).issueApply({
      waitId: wait.id,
      acceptanceId: secondAcceptance.id,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'APPROVAL_ACCEPTANCE_MISMATCH',
  );
  assert.equal(waits.get(wait.id).approvalId, null);
});

test('B2.2.1-05：签发与绑定在同一事务；绑定失败回滚 Approval', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const runId = newRun();
  const waits = waitService();
  const wait = createApplyWait(waits, {
    runId,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM execution_approvals').get().n;
  const failingWaitService = {
    get: (id) => waits.get(id),
    bindApproval: () => {
      throw new Error('bind failed');
    },
  };
  const host = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: failingWaitService,
    approvalIssuer: approvalIssuer(),
  });
  assert.throws(() => host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  }), /bind failed/);
  assert.equal(
    project.db.prepare('SELECT COUNT(*) AS n FROM execution_approvals').get().n,
    before,
  );
  assert.equal(waits.get(wait.id).approvalId, null);
});


test('B2.2.1-EXEC：项目命令 Wait 经宿主审批、Grant 校验和一次性消费后执行', async () => {
  const runId = newRun();
  const waits = waitService();
  const args = {
    command: process.execPath,
    args: ['-e', 'process.stdout.write("approved-command")'],
  };
  const commandHash = toolArgsHash(args);
  const wait = waits.createPending({
    runId,
    tool: 'project.command',
    toolVersion: '1.0.0',
    modelCallId: 'model-command-1',
    argsHash: commandHash,
    approval: {
      kind: 'exec',
      commandHash,
      commandSummary: 'node · 2 args · cwd=.',
    },
    conversation: { messages: [{ role: 'user', content: '运行构建测试' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const host = hostService(waits);
  const issued = host.issueCommand({
    waitId: wait.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const validated = host.validateGrant({
    waitId: wait.id,
    approvalId: issued.approval.id,
    token: issued.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: 'exec',
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
    runId,
    contentHash: commandHash,
  });
  const context = runtime.createContext({
    runId,
    waitId: wait.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    approvalGrant: validated.grant,
    approvalToken: issued.approval.token,
  });
  const result = await runtime.execute('project.command', args, {
    context,
    callId: wait.modelCallId,
  });
  assert.equal(result.status, 'succeeded', result.error?.message);
  assert.equal(result.data.content.stdout, 'approved-command');
  assert.equal(result.verification.business, 'verified');
  assert.throws(() => host.approvalService.assertUsable({
    approvalId: issued.approval.id,
    token: issued.approval.token,
    kind: 'exec',
    identity: 'local-user',
    deviceId: 'dev-1',
  }), (error) => error.code === 'APPROVAL_USED');
});
