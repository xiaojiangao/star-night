import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c2-apply-'));
  roots.push(root);
  writeFileSync(path.join(root, 'doc.txt'), 'alpha\nbeta\n');
  const project = openProject(root);
  const documents = new DocumentService({ db: project.db, projectId: project.projectId, root });
  const edits = new EditService({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService: documents,
  });
  const reviews = createReviewAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    editService: edits,
  });
  const approvals = createExecutionApprovalService({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: reviews,
  });
  const gateway = createToolGateway({
    db: project.db,
    projectId: project.projectId,
    root,
    allowedTools: [],
  });
  edits.approvalService = approvals;
  edits.toolGateway = gateway;
  return { root, project, documents, edits, reviews, approvals, gateway };
}

function prepare(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C2.2 Apply Intent',
    operations: [{ op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' }],
  });
  fixture.edits.review(proposal.proposalId, {
    reviewer: 'alice',
    decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
  });
  const acceptance = fixture.reviews.capture({
    proposalId: proposal.proposalId,
    reviewerIdentity: 'alice',
    deviceId: 'device-a',
  });
  const approval = fixture.approvals.issueApply({
    proposalId: proposal.proposalId,
    acceptanceId: acceptance.id,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { opened, proposal, acceptance, approval };
}

function applyArgs(proposal, approval, overrides = {}) {
  return {
    approvalId: approval.id,
    token: approval.token,
    identity: 'alice',
    deviceId: 'device-a',
    idempotencyKey: 'apply-key-1',
    runId: 'run-c2',
    traceId: 'trace-c2',
    ...overrides,
  };
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('C2.2-01：Approval 消费、ToolCall 与 preparing Intent 同事务，文件写入后 applied', () => {
  const fixture = setup();
  try {
    const { proposal, approval } = prepare(fixture);
    const result = fixture.edits.applyWithApproval(proposal.proposalId, applyArgs(proposal, approval));
    assert.equal(result.transaction.status, 'applied');
    assert.equal(result.transaction.applyApprovalId, approval.id);
    assert.ok(result.transaction.applyToolCallId);
    assert.equal(result.transaction.targetPath, 'doc.txt');
    assert.equal(result.transaction.acceptedOperations.length, 1);
    const working = fixture.project.db.prepare(
      'SELECT apply_approval_id, apply_tool_call_id, target_path, status FROM edit_transactions WHERE id = ?',
    ).get(result.transaction.transactionId);
    assert.equal(working.apply_approval_id, approval.id);
    assert.equal(working.apply_tool_call_id, result.transaction.applyToolCallId);
    assert.equal(working.target_path, 'doc.txt');
    assert.equal(working.status, 'applied');
    assert.equal(existsSync(path.join(fixture.root, '.startnight', result.transaction.workingSnapshotPath)), true);
    const call = fixture.project.db.prepare(
      'SELECT status, run_id, trace_id, tool FROM tool_calls WHERE id = ?',
    ).get(result.transaction.applyToolCallId);
    assert.equal(call.status, 'succeeded');
    assert.equal(call.run_id, 'run-c2');
    assert.equal(call.trace_id, 'trace-c2');
    assert.equal(call.tool, 'document.apply_edit');
    const used = fixture.approvals.get(approval.id);
    assert.ok(used.usedAt);
    assert.equal(used.usedCallId, result.transaction.applyToolCallId);
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.2-02：Approval 消费后规划失败，Approval/ToolCall/Transaction 一起回滚', () => {
  const fixture = setup();
  try {
    const { proposal, approval } = prepare(fixture);
    writeFileSync(path.join(fixture.root, 'doc.txt'), 'external change\n');
    assert.throws(() => fixture.edits.applyWithApproval(
      proposal.proposalId,
      applyArgs(proposal, approval),
    ), (error) => error.code === 'EXTERNAL_CHANGE');
    assert.equal(fixture.approvals.get(approval.id).usedAt, null);
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM tool_calls WHERE tool = 'document.apply_edit'",
    ).get().count, 0);
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM edit_transactions WHERE proposal_id = ?',
    ).get(proposal.proposalId).count, 0);
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.2-03：相同 idempotencyKey 不重复创建/消费，跨 Proposal 冲突', () => {
  const fixture = setup();
  try {
    const first = prepare(fixture);
    const args = applyArgs(first.proposal, first.approval);
    const applied = fixture.edits.applyWithApproval(first.proposal.proposalId, args);
    const again = fixture.edits.applyWithApproval(first.proposal.proposalId, args);
    assert.equal(again.idempotent, true);
    assert.equal(again.transaction.transactionId, applied.transaction.transactionId);
    assert.equal(fixture.approvals.get(first.approval.id).usedAt != null, true);
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM tool_calls WHERE tool = 'document.apply_edit'",
    ).get().count, 1);

    const secondOpened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const secondProposal = fixture.edits.createProposal({
      sessionId: secondOpened.session.sessionId,
      rationale: 'second proposal',
      operations: [{ op: 'replace_text', start: 6, end: 10, before: 'beta', after: 'BETA' }],
    });
    fixture.edits.review(secondProposal.proposalId, {
      reviewer: 'alice',
      decisions: [{ operationId: secondProposal.operations[0].id, decision: 'accept' }],
    });
    const secondAcceptance = fixture.reviews.capture({
      proposalId: secondProposal.proposalId,
      reviewerIdentity: 'alice',
    });
    const secondApproval = fixture.approvals.issueApply({
      proposalId: secondProposal.proposalId,
      acceptanceId: secondAcceptance.id,
      identity: 'alice',
    });
    assert.throws(() => fixture.edits.applyWithApproval(
      secondProposal.proposalId,
      applyArgs(secondProposal, secondApproval),
    ), (error) => error.code === 'IDEMPOTENCY_CONFLICT');
    assert.equal(fixture.approvals.get(secondApproval.id).usedAt, null);
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.2-04：preparing 工作副本缺失/Hash 不一致进入失败或 recovery_required', () => {
  const fixture = setup();
  try {
    const { proposal, approval } = prepare(fixture);
    assert.throws(() => fixture.edits.applyWithApproval(proposal.proposalId, applyArgs(
      proposal,
      approval,
      { onIntentCommitted: () => { throw new Error('stop after intent'); } },
    )), /stop after intent/);
    const row = fixture.project.db.prepare(
      'SELECT * FROM edit_transactions WHERE proposal_id = ?',
    ).get(proposal.proposalId);
    assert.equal(row.status, 'preparing');
    const missing = fixture.edits.recoverApply(row.id);
    assert.equal(missing.action, 'failed');
    assert.equal(missing.transaction.status, 'failed');

    const second = prepare(fixture);
    assert.throws(() => fixture.edits.applyWithApproval(second.proposal.proposalId, applyArgs(
      second.proposal,
      second.approval,
      { idempotencyKey: 'apply-key-2', onIntentCommitted: () => { throw new Error('stop again'); } },
    )), /stop again/);
    const row2 = fixture.project.db.prepare(
      'SELECT * FROM edit_transactions WHERE proposal_id = ?',
    ).get(second.proposal.proposalId);
    const workingPath = path.join(fixture.root, '.startnight', row2.working_snapshot_path);
    mkdirSync(path.dirname(workingPath), { recursive: true });
    writeFileSync(workingPath, 'wrong working content\n');
    const mismatch = fixture.edits.recoverApply(row2.id);
    assert.equal(mismatch.action, 'recovery_required');
    assert.equal(mismatch.transaction.status, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.2-05：真实子进程在 Intent COMMIT 后、working.bin 写入前被强杀', () => {
  const fixture = setup();
  try {
    const { proposal, approval } = prepare(fixture);
    const child = spawnSync(process.execPath, [
      '--no-warnings',
      path.join(here, 'helpers', 'apply-crash-child.mjs'),
    ], {
      cwd: path.resolve(here, '..'),
      env: {
        ...process.env,
        STARTNIGHT_C2_ROOT: fixture.root,
        STARTNIGHT_C2_PROPOSAL: proposal.proposalId,
        STARTNIGHT_C2_APPROVAL: approval.id,
        STARTNIGHT_C2_TOKEN: approval.token,
        STARTNIGHT_C2_IDENTITY: 'alice',
        STARTNIGHT_C2_DEVICE: 'device-a',
      },
      timeout: 30000,
      encoding: 'utf8',
    });
    assert.ok(
      child.signal === 'SIGKILL' || child.status !== 0,
      `child did not terminate as expected: ${child.status} ${child.signal} ${child.stderr}`,
    );
    const row = fixture.project.db.prepare(
      'SELECT * FROM edit_transactions WHERE proposal_id = ?',
    ).get(proposal.proposalId);
    assert.equal(row.status, 'preparing');
    assert.equal(row.apply_approval_id, approval.id);
    assert.ok(row.apply_tool_call_id);
    assert.equal(existsSync(path.join(fixture.root, '.startnight', row.working_snapshot_path)), false);
    assert.equal(fixture.approvals.get(approval.id).usedAt != null, true);
    const call = fixture.project.db.prepare(
      'SELECT status FROM tool_calls WHERE id = ?',
    ).get(row.apply_tool_call_id);
    assert.equal(call.status, 'executing');
    const recovered = fixture.edits.recoverApply(row.id);
    assert.equal(recovered.action, 'failed');
    assert.equal(recovered.transaction.status, 'failed');
  } finally {
    closeProject(fixture.project);
  }
});
