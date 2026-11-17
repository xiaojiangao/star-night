import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
import { executeResumedToolCall } from '../src/core/resumed-tool-executor.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';

let root = '';
let project = null;
let built = null;
let waits = null;
let issuer = null;
let approvals = null;
let resume = null;
let execution = null;
let fileSeq = 0;

function context(deviceId = null) {
  return built.runtime.createContext({
    runId: 'run-b3-save',
    traceId: 'trace-b3-save',
    identity: 'local-user',
    deviceId,
  });
}

async function proposalWithAcceptance() {
  const ctx = context();
  fileSeq += 1;
  const relPath = `src/A-${fileSeq}.java`;
  writeFileSync(path.join(root, relPath), 'class A { void x() {} }' + String.fromCharCode(10));
  const opened = await built.runtime.execute('document.open', { path: relPath, mode: 'edit' }, { context: ctx });
  assert.equal(opened.status, 'succeeded', JSON.stringify(opened.error));
  const proposed = await built.runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'B3 Save',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context: ctx });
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
  return { proposalId, proposalHash: proposed.data.content.proposalHash, operationId, acceptance, relPath };
}

async function pauseApplyOnly(proposal) {
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: built.runtime,
    waitService: waits,
    processInstanceId: 'proc-b3-save',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: `apply-only-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
  return agent.run({
    question: 'B3 Save apply pause',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
}

async function applyAndVerify({ verify = true } = {}) {
  const proposal = await proposalWithAcceptance();
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: built.runtime,
    waitService: waits,
    processInstanceId: 'proc-b3-save',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: `apply-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
  const paused = await agent.run({
    question: 'B3 Save',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(paused.agentStatus, 'waiting_approval', JSON.stringify(paused.error ?? paused));
  const wait = waits.get(paused.waitId);
  const deviceId = wait.deviceId ?? null;
  const issued = approvals.issueApply({
    waitId: wait.id,
    acceptanceId: proposal.acceptance.id,
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3-save',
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
    deviceId,
    processInstanceId: 'proc-b3-save',
  });
  const resumed = resumeAgentToolLoop({
    ticket,
    executionService: execution,
    processInstanceId: 'proc-b3-save',
  });
  const applied = await executeResumedToolCall({
    resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(deviceId),
    approvalToken: issued.approval.token,
  });
  assert.equal(applied.status, 'succeeded', JSON.stringify(applied.error ?? applied));
  const transactionId = applied.result.data.content.transactionId;
  if (verify) {
    const verified = await built.runtime.execute('document.verify_edit', {
      transactionId,
    }, { context: context(deviceId), callId: `verify-${Date.now()}` });
    assert.equal(verified.data.content.status, 'verified', JSON.stringify(verified.data.content));
  }
  const row = project.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
  return { proposal, transactionId, row, deviceId, relPath: proposal.relPath };
}

async function pauseSave(prepared) {
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: built.runtime,
    waitService: waits,
    processInstanceId: 'proc-b3-save',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: `save-${Date.now()}-${Math.random().toString(16).slice(2)}`,
          name: 'document.save',
          arguments: {
            transactionId: prepared.transactionId,
            expectedVersionId: prepared.row.base_version_id,
            contentHash: prepared.row.working_content_hash,
          },
        }],
      },
      { text: '不应到达。' },
    ],
  });
  const paused = await agent.run({
    question: 'B3 Save execute',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  assert.equal(paused.agentStatus, 'waiting_approval', JSON.stringify(paused.error ?? paused));
  return paused;
}

function issueAndResumeSave(prepared, paused) {
  const wait = waits.get(paused.waitId);
  const deviceId = wait.deviceId ?? prepared.deviceId ?? null;
  const issued = approvals.issueSave({
    waitId: wait.id,
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3-save',
  });
  const ticket = resume.resumeApproved({
    waitId: wait.id,
    runId: wait.runId,
    approvalId: issued.approval.id,
    token: issued.approval.token,
    modelCallId: wait.modelCallId,
    tool: wait.tool,
    argsHash: wait.argsHash,
    kind: 'save',
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3-save',
  });
  const resumed = resumeAgentToolLoop({
    ticket,
    executionService: execution,
    processInstanceId: 'proc-b3-save',
  });
  return { wait, issued, resumed, deviceId };
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b3-save-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    enableWriteTools: true,
  });
  waits = createAgentRunWaitService({ db: project.db, projectId: project.projectId });
  issuer = createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: built.reviewAcceptanceService,
  });
  approvals = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: issuer,
  });
  resume = createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });
  execution = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: issuer.service,
  });
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

test('B3-S01：正常 Save 写入 target，Version/Receipt 证据通过', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const saved = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(saved.status, 'succeeded', JSON.stringify(saved.result?.error));
  assert.equal(saved.result.verification.business, 'verified');
  assert.equal(readFileSync(path.join(root, prepared.relPath), 'utf8'), 'class A { void y() {} }\n');
  const receipt = project.db.prepare(
    "SELECT * FROM document_save_receipts WHERE transaction_id = ? AND status = 'saved'",
  ).get(prepared.transactionId);
  assert.ok(receipt);
  assert.equal(project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
    .get(prepared.transactionId).status, 'saved');
});

test('B3-S02：Apply Approval 不能当作 Save Approval', async () => {
  const prepared = await applyAndVerify();
  const applyProposal = await proposalWithAcceptance();
  const applyPaused = await pauseApplyOnly(applyProposal);
  const applyWait = waits.get(applyPaused.waitId);
  const applyApproval = approvals.issueApply({
    waitId: applyWait.id,
    acceptanceId: applyProposal.acceptance.id,
    identity: 'local-user',
    deviceId: applyWait.deviceId ?? null,
    processInstanceId: 'proc-b3-save',
  });
  const args = {
    transactionId: prepared.transactionId,
    expectedVersionId: prepared.row.base_version_id,
    contentHash: prepared.row.working_content_hash,
  };
  const callId = 'call-save-apply-token';
  const ctx = built.runtime.createContext({
    runId: 'run-b3-save',
    traceId: 'trace-b3-save',
    identity: 'local-user',
    deviceId: prepared.deviceId,
    waitId: 'wait-fake',
    approvalGrant: {
      waitId: 'wait-fake',
      modelCallId: callId,
      tool: 'document.save',
      argsHash: toolArgsHash(args),
      approvalId: applyApproval.approval.id,
      approvalKind: 'save',
      identity: 'local-user',
      deviceId: prepared.deviceId,
    },
    approvalToken: applyApproval.approval.token,
  });
  const result = await built.runtime.execute('document.save', args, {
    context: ctx,
    callId,
  });
  assert.equal(result.status, 'failed');
  assert.equal(readFileSync(path.join(root, prepared.relPath), 'utf8'), 'class A { void x() {} }\n');
});

test('B3-S03：缺少 Save token 不执行 Handler', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const result = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: '',
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'APPROVAL_TOKEN_REQUIRED');
  assert.equal(readFileSync(path.join(root, prepared.relPath), 'utf8'), 'class A { void x() {} }\n');
});

test('B3-S04：Verify 失败后不能签发 Save Approval', async () => {
  const prepared = await applyAndVerify({ verify: false });
  const paused = await pauseSave(prepared);
  const row = project.db.prepare('SELECT working_snapshot_path FROM edit_transactions WHERE id = ?')
    .get(prepared.transactionId);
  writeFileSync(path.join(root, '.startnight', row.working_snapshot_path), 'tampered\n');
  await built.runtime.execute('document.verify_edit', {
    transactionId: prepared.transactionId,
  }, { context: context(prepared.deviceId), callId: `verify-bad-${Date.now()}` });
  assert.throws(
    () => approvals.issueSave({
      waitId: paused.waitId,
      identity: 'local-user',
      deviceId: prepared.deviceId,
      processInstanceId: 'proc-b3-save',
    }),
    (error) => error.code === 'TRANSACTION_NOT_VERIFIED',
  );
});

test('B3-S05：审批后 target 被外部修改，Save 拒绝覆盖', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  writeFileSync(path.join(root, prepared.relPath), 'external edit' + String.fromCharCode(10));
  const result = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(result.status, 'failed');
  assert.equal(readFileSync(path.join(root, prepared.relPath), 'utf8'), 'external edit' + String.fromCharCode(10));
});

test('B3-S06：工作副本被篡改，Save 拒绝', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const row = project.db.prepare('SELECT working_snapshot_path FROM edit_transactions WHERE id = ?')
    .get(prepared.transactionId);
  writeFileSync(path.join(root, '.startnight', row.working_snapshot_path), 'tampered\n');
  const result = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(result.status, 'failed');
});

test('B3-S07：重复 Save 幂等，不产生第二份 Version/Receipt', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const first = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(first.status, 'succeeded', JSON.stringify(first.result?.error));
  const versions = project.db.prepare('SELECT COUNT(*) AS n FROM document_versions').get().n;
  const receipts = project.db.prepare(
    'SELECT COUNT(*) AS n FROM document_save_receipts WHERE transaction_id = ?',
  ).get(prepared.transactionId).n;
  const repeat = built.editService.saveWithApproval(prepared.transactionId, {
    approvalId: approved.issued.approval.id,
    token: approved.issued.approval.token,
    identity: 'local-user',
    deviceId: approved.deviceId,
  });
  assert.equal(repeat.idempotent, true);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM document_versions').get().n, versions);
  assert.equal(project.db.prepare(
    'SELECT COUNT(*) AS n FROM document_save_receipts WHERE transaction_id = ?',
  ).get(prepared.transactionId).n, receipts);
});

test('B3-S08：Receipt 缺失时 ResultVerifier 返回 verification_incomplete', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const saved = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(saved.status, 'succeeded');
  project.db.prepare('DELETE FROM document_save_receipts WHERE transaction_id = ?')
    .run(prepared.transactionId);
  const verification = built.resultVerifier.verify({
    tool: 'document.save',
    args: { transactionId: prepared.transactionId },
  });
  assert.equal(verification.status, 'verification_incomplete');
});

test('B3-S09：Receipt Hash 与文件不一致时 ResultVerifier 失败', async () => {
  const prepared = await applyAndVerify();
  const paused = await pauseSave(prepared);
  const approved = issueAndResumeSave(prepared, paused);
  const saved = await executeResumedToolCall({
    resumed: approved.resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: context(approved.deviceId),
    approvalToken: approved.issued.approval.token,
  });
  assert.equal(saved.status, 'succeeded');
  project.db.prepare('UPDATE document_save_receipts SET content_hash = ? WHERE transaction_id = ?')
    .run('bad-hash', prepared.transactionId);
  const verification = built.resultVerifier.verify({
    tool: 'document.save',
    args: { transactionId: prepared.transactionId },
  });
  assert.equal(verification.status, 'verification_failed');
});
