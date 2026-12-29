import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAgentRunApprovalService } from '../src/core/agent-run-approval-service.js';
import { createAgentRunResumeService } from '../src/core/agent-run-resume-service.js';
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
  const id = `run-resume-${runSeq}`;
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
      return `wait-resume-${waitSeq}`;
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

function approvalHost(waits, approvalIssuer, overrides = {}) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer,
    ...overrides,
  });
}

function resumeService(waits, approvals, overrides = {}) {
  return createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
    ...overrides,
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({
    runId: 'run-doc-resume',
    traceId: 'trace-doc-resume',
  });
  // This suite exercises approval/resume, not the document.open IPC contract.
  // Create the required edit-mode session directly to keep the fixture independent
  // from the read-only default of the document.open tool.
  const opened = built.documentService.open({
    relPath: 'src/A.java',
    mode: 'edit',
    runId: context.runId,
  });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.document.documentId,
    sessionId: opened.session.sessionId,
    baseVersionId: opened.version.id,
    rationale: 'Resume 测试',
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

function createApplyWait(waits, { runId, proposalId, acceptanceId, args = { proposalId } } = {}) {
  return waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'model-apply-resume',
    argsHash: toolArgsHash(args),
    approval: { kind: 'apply', proposalId, reviewAcceptanceId: acceptanceId },
    conversation: {
      messages: [{ role: 'user', content: 'apply' }],
      pendingCallIndex: 0,
      remainingCalls: [],
    },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function issueApply(host, wait, acceptance) {
  return host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
}

function resumeInput(wait, approval, overrides = {}) {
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
    ...overrides,
  };
}

function runRow(runId) {
  return project.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(runId);
}

function approvalRow(approvalId) {
  return project.db.prepare('SELECT * FROM execution_approvals WHERE id = ?').get(approvalId);
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-agent-resume-'));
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

test('B2.2.3-01：正常 Resume 恢复原始调用票据，不执行 Handler、不消费 Approval', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const resume = resumeService(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);

  const ticket = resume.resumeApproved(resumeInput(issued.wait, issued.approval));
  assert.equal(ticket.resumed, true);
  assert.equal(ticket.decision, 'approved');
  assert.equal(ticket.runId, runId);
  assert.equal(ticket.waitId, wait.id);
  assert.equal(ticket.approvalId, issued.approval.id);
  assert.equal(ticket.originalCall.modelCallId, wait.modelCallId);
  assert.equal(ticket.originalCall.tool, wait.tool);
  assert.equal(ticket.originalCall.argsHash, wait.argsHash);
  assert.deepEqual(ticket.checkpoint, wait.conversation);
  assert.deepEqual(ticket.counters, wait.counters);
  assert.equal('token' in ticket, false);
  assert.equal('token' in ticket.grant, false);
  assert.equal(JSON.stringify(ticket).includes(issued.approval.token), false);

  assert.equal(waits.get(wait.id).status, 'approved');
  assert.equal(runRow(runId).status, 'running');
  const row = approvalRow(issued.approval.id);
  assert.equal(row.used_at, null);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
  assert.equal(
    project.db.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE tool = 'document.apply_edit'")
      .get().n,
    0,
  );
});

test('B2.2.3-02：重复 Resume 只有一次有效，后续请求拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const resume = resumeService(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);
  resume.resumeApproved(resumeInput(issued.wait, issued.approval));
  assert.throws(
    () => resume.resumeApproved(resumeInput(issued.wait, issued.approval)),
    (error) => error.code === 'RESUME_ALREADY_RESOLVED',
  );
  assert.equal(waits.get(wait.id).status, 'approved');
  assert.equal(runRow(runId).status, 'running');
  assert.equal(approvalRow(issued.approval.id).used_at, null);
});

test('B2.2.3-03：错误 Wait/Run/进程/身份/设备均拒绝恢复', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const resume = resumeService(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);
  const base = resumeInput(issued.wait, issued.approval);

  const cases = [
    ['RESUME_WAIT_NOT_FOUND', { waitId: 'missing-wait' }],
    ['RESUME_RUN_MISMATCH', { runId: 'other-run' }],
    ['RESUME_PROCESS_MISMATCH', { processInstanceId: 'proc-2' }],
    ['RESUME_IDENTITY', { identity: 'other-user' }],
    ['RESUME_DEVICE', { deviceId: 'dev-2' }],
  ];
  for (const [code, overrides] of cases) {
    assert.throws(
      () => resume.resumeApproved({ ...base, ...overrides }),
      (error) => error.code === code,
      code,
    );
  }
  assert.equal(waits.get(wait.id).status, 'pending');
  assert.equal(runRow(runId).status, 'waiting_approval');
});

test('B2.2.3-04：Grant/Token 错配拒绝恢复', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const resume = resumeService(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);
  const base = resumeInput(issued.wait, issued.approval);

  assert.throws(
    () => resume.resumeApproved({ ...base, modelCallId: 'other-call' }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'modelCallId',
  );
  assert.throws(
    () => resume.resumeApproved({ ...base, tool: 'document.save' }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'tool',
  );
  assert.throws(
    () => resume.resumeApproved({ ...base, argsHash: 'sha256:other' }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'argsHash',
  );
  assert.throws(
    () => resume.resumeApproved({ ...base, kind: 'save' }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'kind',
  );
  assert.throws(
    () => resume.resumeApproved({ ...base, token: 'wrong-token' }),
    (error) => error.code === 'APPROVAL_TOKEN',
  );
  assert.throws(
    () => resume.resumeApproved({ ...base, token: undefined }),
    (error) => error.code === 'RESUME_ARGUMENT_INVALID',
  );
  assert.equal(waits.get(wait.id).status, 'pending');
});

test('B2.2.3-05：Denied 不执行原写调用，重复 Denied 拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const resume = resumeService(waits, approvals);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });

  const ticket = resume.resumeDenied({
    waitId: wait.id,
    runId,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.equal(ticket.decision, 'denied');
  assert.equal(ticket.deniedResult.code, 'APPROVAL_DENIED');
  assert.equal('approvalId' in ticket, true);
  assert.equal(ticket.approvalId, null);
  assert.equal(waits.get(wait.id).status, 'denied');
  assert.equal(runRow(runId).status, 'running');
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
  assert.equal(
    project.db.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE tool = 'document.apply_edit'")
      .get().n,
    0,
  );
  assert.throws(
    () => resume.resumeDenied({
      waitId: wait.id,
      runId,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'RESUME_ALREADY_RESOLVED',
  );
});

test('B2.2.3-06：Canceled / Expired Wait 不允许恢复', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const cancelWaits = waitService();
  const cancelApprovals = approvalHost(cancelWaits, issuer());
  const cancelResume = resumeService(cancelWaits, cancelApprovals);
  const canceledRun = newRun();
  const canceledWait = createApplyWait(cancelWaits, {
    runId: canceledRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  cancelWaits.resolve({
    waitId: canceledWait.id,
    resolution: 'canceled',
    resolvedBy: 'host',
  });
  assert.throws(
    () => cancelResume.resumeDenied({
      waitId: canceledWait.id,
      runId: canceledRun,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'RESUME_ALREADY_RESOLVED',
  );

  let now = 1000;
  const expiredWaits = waitService({ now: () => now });
  const expiredApprovals = approvalHost(expiredWaits, issuer({ now: () => now }), { now: () => now });
  const expiredResume = resumeService(expiredWaits, expiredApprovals, { now: () => now });
  const expiredRun = newRun();
  const expiredWait = expiredWaits.createPending({
    runId: expiredRun,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'model-apply-resume',
    argsHash: toolHashFor(proposalId),
    approval: { kind: 'apply', proposalId, reviewAcceptanceId: acceptance.id },
    conversation: { messages: [] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
    ttlMs: 10,
  });
  now = 2000;
  assert.throws(
    () => expiredResume.resumeDenied({
      waitId: expiredWait.id,
      runId: expiredRun,
      identity: 'local-user',
      deviceId: 'dev-1',
      processInstanceId: 'proc-1',
    }),
    (error) => error.code === 'RESUME_WAIT_EXPIRED',
  );
});

function toolHashFor(proposalId) {
  return toolArgsHash({ proposalId });
}

function runResumeChild(env) {
  const childPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    'helpers',
    'resume-child.mjs',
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

test('B2.2.3-07：两个进程并发 Resume，最多一个获得有效恢复权', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvals = approvalHost(waits, issuer());
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = issueApply(approvals, wait, acceptance);

  const env = {
    ...process.env,
    RESUME_ROOT: root,
    RESUME_WAIT_ID: wait.id,
    RESUME_RUN_ID: runId,
    RESUME_APPROVAL_ID: issued.approval.id,
    RESUME_TOKEN: issued.approval.token,
    RESUME_MODEL_CALL_ID: wait.modelCallId,
    RESUME_TOOL: wait.tool,
    RESUME_ARGS_HASH: wait.argsHash,
    RESUME_KIND: wait.approvalKind,
    RESUME_IDENTITY: wait.identity,
    RESUME_DEVICE_ID: wait.deviceId ?? '',
    RESUME_PROCESS_INSTANCE_ID: wait.processInstanceId,
    RESUME_START_AT: String(Date.now() + 500),
  };
  const [first, second] = await Promise.all([
    runResumeChild(env),
    runResumeChild(env),
  ]);
  for (const result of [first, second]) {
    assert.equal(result.code, 0, result.err);
  }
  const results = [first, second].map((result) => {
    const lines = result.out.trim().split('\n').filter(Boolean);
    return JSON.parse(lines[lines.length - 1]);
  });
  assert.equal(results.filter((item) => item.ok).length, 1);
  assert.equal(
    results.filter((item) => !item.ok && item.code === 'RESUME_ALREADY_RESOLVED').length,
    1,
  );
  assert.equal(waits.get(wait.id).status, 'approved');
  assert.equal(runRow(runId).status, 'running');
  assert.equal(approvalRow(issued.approval.id).used_at, null);
});
