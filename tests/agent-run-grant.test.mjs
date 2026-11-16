import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  const id = `run-grant-${runSeq}`;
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
      return `wait-grant-${waitSeq}`;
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

function hostService(waits, approvalIssuer, overrides = {}) {
  return createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer,
    ...overrides,
  });
}

async function proposalWithAcceptance() {
  const context = runtime.createContext({
    runId: 'run-doc-grant',
    traceId: 'trace-doc-grant',
  });
  const opened = await runtime.execute('document.open', {
    path: 'src/A.java',
  }, { context });
  const proposed = await runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'Grant 校验测试',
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

function createApplyWait(waits, {
  runId,
  proposalId,
  acceptanceId,
  args = { proposalId, proposalHash: 'ignored' },
  identity = 'local-user',
  deviceId = 'dev-1',
  processInstanceId = 'proc-1',
  ttlMs = 60_000,
} = {}) {
  return waits.createPending({
    runId,
    tool: 'document.apply_edit',
    toolVersion: '1.0.0',
    modelCallId: 'model-apply-1',
    argsHash: toolArgsHash(args),
    approval: { kind: 'apply', proposalId, reviewAcceptanceId: acceptanceId },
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
  transactionId = 'tx-grant-save',
  identity = 'local-user',
  deviceId = 'dev-1',
  processInstanceId = 'proc-1',
  ttlMs = 60_000,
} = {}) {
  return waits.createPending({
    runId,
    tool: 'document.save',
    toolVersion: '1.0.0',
    modelCallId: 'model-save-1',
    argsHash: toolArgsHash({ transactionId }),
    approval: { kind: 'save', transactionId },
    conversation: { messages: [{ role: 'user', content: 'save' }] },
    counters: { steps: 1, toolCalls: 1, toolFailures: 0 },
    identity,
    deviceId,
    processInstanceId,
    ttlMs,
  });
}

function insertVerifiedTransaction(id = 'tx-grant-save') {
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

function grantInput(wait, approval, overrides = {}) {
  return {
    waitId: wait.id,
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

function approvalUsedAt(id) {
  return project.db.prepare(
    'SELECT used_at, revoked_at FROM execution_approvals WHERE id = ?',
  ).get(id);
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-agent-grant-'));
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

test('B2.2.2-01：正确 Grant 构造成功，且非消费校验不改变 Approval', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvalIssuer = issuer();
  const host = hostService(waits, approvalIssuer);
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });

  const result = host.validateGrant(grantInput(issued.wait, issued.approval));
  assert.equal(result.grant.waitId, wait.id);
  assert.equal(result.grant.approvalId, issued.approval.id);
  assert.equal(result.grant.modelCallId, 'model-apply-1');
  assert.equal(result.grant.tool, 'document.apply_edit');
  assert.equal(result.grant.approvalKind, 'apply');
  assert.equal(result.grant.identity, 'local-user');
  assert.equal(result.grant.deviceId, 'dev-1');
  assert.equal(result.grant.argsHash, wait.argsHash);
  assert.equal('token' in result.grant, false);

  const state = approvalUsedAt(issued.approval.id);
  assert.equal(state.used_at, null);
  assert.equal(state.revoked_at, null);
});

test('B2.2.2-02：七元组逐项错配全部拒绝，且不消费 Approval', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const base = grantInput(issued.wait, issued.approval);

  const cases = [
    ['modelCallId', { modelCallId: 'other-call' }],
    ['tool', { tool: 'document.save' }],
    ['argsHash', { argsHash: 'sha256:other' }],
    ['kind', { kind: 'save' }],
    ['identity', { identity: 'other-user' }],
    ['deviceId', { deviceId: 'dev-2' }],
  ];
  for (const [field, overrides] of cases) {
    assert.throws(
      () => host.validateGrant({ ...base, ...overrides }),
      (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === field,
      field,
    );
  }
  assert.throws(
    () => host.validateGrant({ ...base, waitId: 'missing-wait' }),
    (error) => error.code === 'WAIT_NOT_FOUND',
  );
  const state = approvalUsedAt(issued.approval.id);
  assert.equal(state.used_at, null);
});

test('B2.2.2-03：Grant/Token 缺失或不匹配全部拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const base = grantInput(issued.wait, issued.approval);

  assert.throws(
    () => host.validateGrant({ ...base, token: undefined }),
    (error) => error.code === 'APPROVAL_ARGUMENT_INVALID',
  );
  assert.throws(
    () => host.validateGrant({ ...base, approvalId: undefined }),
    (error) => error.code === 'APPROVAL_ARGUMENT_INVALID',
  );
  assert.throws(
    () => host.validateGrant({ ...base, token: 'wrong-token' }),
    (error) => error.code === 'APPROVAL_TOKEN',
  );
  assert.throws(
    () => host.validateGrant({ ...base, approvalId: 'other-approval' }),
    (error) => error.code === 'GRANT_APPROVAL_MISMATCH',
  );
});

test('B2.2.2-04：Apply/Save Grant 不能互相借用；Save Grant 可校验', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const applyRun = newRun();
  const applyWait = createApplyWait(waits, {
    runId: applyRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const applyIssued = host.issueApply({
    waitId: applyWait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.throws(
    () => host.validateGrant(grantInput(applyIssued.wait, applyIssued.approval, { kind: 'save' })),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'kind',
  );

  const transactionId = insertVerifiedTransaction('tx-grant-save-2');
  const saveRun = newRun();
  const saveWait = createSaveWait(waits, { runId: saveRun, transactionId });
  const saveIssued = host.issueSave({
    waitId: saveWait.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const validated = host.validateGrant(grantInput(saveIssued.wait, saveIssued.approval));
  assert.equal(validated.grant.approvalKind, 'save');
  assert.equal(validated.grant.tool, 'document.save');
  assert.equal(approvalUsedAt(saveIssued.approval.id).used_at, null);
});

test('B2.2.2-05：Grant 不能跨 Wait / Approval 借用', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const run1 = newRun();
  const wait1 = createApplyWait(waits, { runId: run1, proposalId, acceptanceId: acceptance.id });
  const issued1 = host.issueApply({
    waitId: wait1.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const run2 = newRun();
  const wait2 = createApplyWait(waits, {
    runId: run2,
    proposalId,
    acceptanceId: acceptance.id,
    args: { proposalId, proposalHash: 'other' },
  });
  const issued2 = host.issueApply({
    waitId: wait2.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  assert.throws(
    () => host.validateGrant({
      ...grantInput(issued1.wait, issued1.approval),
      approvalId: issued2.approval.id,
      token: issued2.approval.token,
    }),
    (error) => error.code === 'GRANT_APPROVAL_MISMATCH',
  );
  assert.throws(
    () => host.validateGrant({
      ...grantInput(issued2.wait, issued2.approval),
      runId: run1,
    }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'runId',
  );
});

test('B2.2.2-06：argsHash 变化与业务绑定变化均拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const base = grantInput(issued.wait, issued.approval);

  assert.throws(
    () => host.validateGrant({
      ...base,
      argsHash: toolArgsHash({ proposalId, proposalHash: 'changed' }),
    }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'argsHash',
  );
  assert.throws(
    () => host.validateGrant({ ...base, proposalHash: 'sha256:wrong' }),
    (error) => error.code === 'APPROVAL_STALE',
  );
  assert.throws(
    () => host.validateGrant({ ...base, expectedVersionId: 'other-version' }),
    (error) => error.code === 'APPROVAL_STALE',
  );
  assert.throws(
    () => host.validateGrant({ ...base, acceptedOperationsHash: 'other-ops' }),
    (error) => error.code === 'APPROVAL_STALE',
  );
});

test('B2.2.2-07：撤销/已用/过期 Approval 由 assertUsable 拒绝，仍不消费', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const approvalIssuer = issuer();
  const host = hostService(waits, approvalIssuer);

  const revokedRun = newRun();
  const revokedWait = createApplyWait(waits, {
    runId: revokedRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const revoked = host.issueApply({
    waitId: revokedWait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  approvalIssuer.service.revoke({
    approvalId: revoked.approval.id,
    identity: 'local-user',
    deviceId: 'dev-1',
  });
  assert.throws(
    () => host.validateGrant(grantInput(revoked.wait, revoked.approval)),
    (error) => error.code === 'APPROVAL_REVOKED',
  );

  const usedRun = newRun();
  const usedWait = createApplyWait(waits, {
    runId: usedRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const used = host.issueApply({
    waitId: usedWait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  approvalIssuer.service.consume({
    approvalId: used.approval.id,
    token: used.approval.token,
    kind: 'apply',
    identity: 'local-user',
    deviceId: 'dev-1',
    proposalId,
  });
  assert.throws(
    () => host.validateGrant(grantInput(used.wait, used.approval)),
    (error) => error.code === 'APPROVAL_USED',
  );

  let now = 1000;
  const expiringIssuer = issuer({ now: () => now });
  const expiringWaits = waitService({ now: () => now });
  const expiringHost = hostService(expiringWaits, expiringIssuer, { now: () => now });
  const expiredRun = newRun();
  const expiredWait = createApplyWait(expiringWaits, {
    runId: expiredRun,
    proposalId,
    acceptanceId: acceptance.id,
  });
  const expired = expiringHost.issueApply({
    waitId: expiredWait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
    ttlMs: 10,
  });
  now = 2000;
  assert.throws(
    () => expiringHost.validateGrant(grantInput(expired.wait, expired.approval)),
    (error) => error.code === 'APPROVAL_EXPIRED',
  );
});

test('B2.2.2-08：process_instance_id / Run 不匹配拒绝', async () => {
  const { proposalId, acceptance } = await proposalWithAcceptance();
  const waits = waitService();
  const host = hostService(waits, issuer());
  const runId = newRun();
  const wait = createApplyWait(waits, { runId, proposalId, acceptanceId: acceptance.id });
  const issued = host.issueApply({
    waitId: wait.id,
    acceptanceId: acceptance.id,
    identity: 'local-user',
    deviceId: 'dev-1',
    processInstanceId: 'proc-1',
  });
  const base = grantInput(issued.wait, issued.approval);
  assert.throws(
    () => host.validateGrant({ ...base, processInstanceId: 'proc-2' }),
    (error) => error.code === 'GRANT_PROCESS_MISMATCH',
  );
  assert.throws(
    () => host.validateGrant({ ...base, runId: 'other-run' }),
    (error) => error.code === 'GRANT_BINDING_MISMATCH' && error.field === 'runId',
  );
});
