import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

let root = '';
let project = null;
let built = null;
let waits = null;
let issuer = null;
let approvals = null;
let resume = null;
let execution = null;

function context() {
  return built.runtime.createContext({
    runId: 'run-b3-verify',
    traceId: 'trace-b3-verify',
    identity: 'local-user',
  });
}

async function proposalWithAcceptance() {
  const ctx = context();
  const opened = await built.runtime.execute('document.open', { path: 'src/A.java' }, { context: ctx });
  const proposed = await built.runtime.execute('document.propose_edit', {
    documentId: opened.data.content.documentId,
    sessionId: opened.data.content.sessionId,
    baseVersionId: opened.data.content.versionId,
    rationale: 'B3 Verify',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
  }, { context: ctx });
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

async function applyTransaction() {
  const proposal = await proposalWithAcceptance();
  const agent = new AgentRuntime({
    db: project.db,
    projectId: project.projectId,
    toolRuntime: built.runtime,
    waitService: waits,
    processInstanceId: 'proc-b3-verify',
  });
  const provider = new MockToolProvider({
    script: [
      {
        toolCalls: [{
          callId: `call-${Date.now()}-${Math.random().toString(16).slice(2)}`,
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
    question: 'B3 Verify',
    provider,
    useTools: true,
    toolBudget: { maxSteps: 2, maxToolCalls: 2 },
  });
  const wait = waits.get(paused.waitId);
  const deviceId = wait.deviceId ?? null;
  const issued = approvals.issueApply({
    waitId: wait.id,
    acceptanceId: proposal.acceptance.id,
    identity: 'local-user',
    deviceId,
    processInstanceId: 'proc-b3-verify',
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
    processInstanceId: 'proc-b3-verify',
  });
  const resumed = resumeAgentToolLoop({
    ticket,
    executionService: execution,
    processInstanceId: 'proc-b3-verify',
  });
  const executed = await executeResumedToolCall({
    resumed,
    toolRuntime: built.runtime,
    executionService: execution,
    context: built.runtime.createContext({
      runId: 'run-b3-verify',
      traceId: 'trace-b3-verify',
      identity: 'local-user',
      deviceId,
    }),
    approvalToken: issued.approval.token,
  });
  assert.equal(executed.status, 'succeeded');
  return {
    proposal,
    transactionId: executed.result.data.content.transactionId,
  };
}

async function verify(transactionId, extra = {}) {
  const result = await built.runtime.execute('document.verify_edit', {
    transactionId,
    ...extra,
  }, { context: context(), callId: `verify-${Date.now()}` });
  return result;
}

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b3-verify-'));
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

test('B3-V01：正常 Apply 后 Verify 通过，target 不变', async () => {
  const file = path.join(root, 'src', 'A.java');
  const before = readFileSync(file);
  const { transactionId } = await applyTransaction();
  const result = await verify(transactionId);
  assert.equal(result.status, 'succeeded', result.error?.message);
  assert.equal(result.data.content.status, 'verified');
  assert.equal(result.data.content.ok, true);
  assert.ok(result.data.content.verificationRecordId);
  assert.ok(result.data.content.evidence.basis.workingContentHash);
  assert.equal(result.data.content.evidence.backup.status, 'not_applicable_until_save');
  assert.equal(readFileSync(file).equals(before), true);
});

test('B3-V02：工作副本 Hash 不一致 → verification_failed', async () => {
  const { transactionId } = await applyTransaction();
  const row = project.db.prepare('SELECT working_snapshot_path FROM edit_transactions WHERE id = ?')
    .get(transactionId);
  writeFileSync(path.join(root, '.startnight', row.working_snapshot_path), 'tampered\n');
  const result = await verify(transactionId);
  assert.equal(result.data.content.status, 'verification_failed');
  assert.equal(result.data.content.ok, false);
});

test('B3-V03：FileIdentity 不一致 → verification_failed', async () => {
  const { transactionId } = await applyTransaction();
  const target = path.join(root, 'src', 'A.java');
  const replacement = path.join(root, 'src', 'A.replacement');
  copyFileSync(target, replacement);
  renameSync(replacement, target);
  const result = await verify(transactionId);
  assert.equal(result.data.content.status, 'verification_failed');
});

test('B3-V04：缺少 Apply 执行回执 → verification_incomplete', async () => {
  const { transactionId } = await applyTransaction();
  project.db.prepare('UPDATE edit_transactions SET apply_tool_call_id = NULL WHERE id = ?')
    .run(transactionId);
  const result = await verify(transactionId);
  assert.equal(result.data.content.status, 'verification_incomplete');
});

test('B3-V05：Version 关联错误 → verification_failed', async () => {
  const { transactionId } = await applyTransaction();
  project.db.prepare("UPDATE edit_transactions SET base_version_id = 'bogus-version' WHERE id = ?")
    .run(transactionId);
  const result = await verify(transactionId);
  assert.equal(result.data.content.status, 'verification_failed');
});

test('B3-V07：伪造 transactionId 被拒绝', async () => {
  const result = await verify('forged-transaction');
  assert.equal(result.status, 'failed');
  assert.match(result.error?.message ?? '', /不存在/);
});

test('B3-V08：重复 Verify 不重复产生验证记录', async () => {
  const { transactionId } = await applyTransaction();
  const first = await verify(transactionId);
  assert.equal(first.data.content.status, 'verified');
  const count = project.db.prepare(
    'SELECT COUNT(*) AS n FROM edit_verifications WHERE transaction_id = ?',
  ).get(transactionId).n;
  const second = await verify(transactionId);
  assert.equal(second.data.content.status, 'verified');
  assert.equal(project.db.prepare(
    'SELECT COUNT(*) AS n FROM edit_verifications WHERE transaction_id = ?',
  ).get(transactionId).n, count);
});

test('B3-V10：Verify 失败后 Save 被前置门禁拒绝', async () => {
  const { transactionId } = await applyTransaction();
  const row = project.db.prepare('SELECT working_snapshot_path FROM edit_transactions WHERE id = ?')
    .get(transactionId);
  writeFileSync(path.join(root, '.startnight', row.working_snapshot_path), 'tampered\n');
  const result = await verify(transactionId);
  assert.equal(result.data.content.status, 'verification_failed');
  assert.throws(
    () => built.editService.saveWithApproval(transactionId, {
      approvalId: 'not-used',
      token: 'not-used',
      identity: 'local-user',
    }),
    (error) => error.code === 'TRANSACTION_NOT_VERIFIED',
  );
});


test('B3-AUTH-01：edit Session 不自动获得写权限', async () => {
  const opened = await built.runtime.execute('document.open', {
    path: 'src/A.java',
    mode: 'edit',
  }, { context: context(), callId: 'open-edit-auth' });
  assert.equal(opened.status, 'succeeded');
  const proposal = await proposalWithAcceptance();
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n;
  const result = await built.runtime.execute('document.apply_edit', {
    proposalId: proposal.proposalId,
    proposalHash: proposal.proposalHash,
    acceptedOperationIds: [proposal.operationId],
  }, { context: context(), callId: 'apply-no-grant' });
  assert.equal(result.status, 'awaiting_approval');
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, before);
});

test('B3-09：保存中断且已有 Intent，ResultVerifier 返回 recovery_required', async () => {
  const { transactionId } = await applyTransaction();
  const versions = project.db.prepare('SELECT COUNT(*) AS n FROM document_versions').get().n;
  project.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?")
    .run(transactionId);
  project.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?")
    .run(transactionId);
  const verification = built.resultVerifier.verify({
    tool: 'document.save',
    args: { transactionId },
  });
  assert.equal(verification.status, 'recovery_required');
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM document_versions').get().n, versions);
});
