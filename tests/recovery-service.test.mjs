import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { RecoveryError, createRecoveryService } from '../src/core/recovery-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c24-recovery-'));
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
  const recovery = createRecoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
    editService: edits,
    toolGateway: gateway,
  });
  return { root, project, documents, edits, reviews, approvals, gateway, recovery };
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

function prepareApply(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C2.4 recovery',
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

function applyWithCrash(fixture, prepared) {
  assert.throws(() => fixture.edits.applyWithApproval(prepared.proposal.proposalId, {
    approvalId: prepared.approval.id,
    token: prepared.approval.token,
    identity: 'alice',
    deviceId: 'device-a',
    idempotencyKey: 'recovery-apply',
    onIntentCommitted: () => { throw new Error('crash after apply intent'); },
  }), /crash after apply intent/);
}

function prepareVerified(fixture) {
  const prepared = prepareApply(fixture);
  const applied = fixture.edits.applyWithApproval(prepared.proposal.proposalId, {
    approvalId: prepared.approval.id,
    token: prepared.approval.token,
    identity: 'alice',
    deviceId: 'device-a',
    idempotencyKey: 'recovery-apply',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { ...prepared, applied, saveApproval, transactionId: applied.transaction.transactionId };
}

test('C2.4-01：preparing 崩溃恢复不重复执行，并收敛 ToolCall', () => {
  const fixture = setup();
  try {
    const prepared = prepareApply(fixture);
    applyWithCrash(fixture, prepared);
    const row = fixture.project.db.prepare(
      'SELECT * FROM edit_transactions WHERE proposal_id = ?',
    ).get(prepared.proposal.proposalId);
    assert.equal(row.status, 'preparing');

    const first = fixture.recovery.recover();
    assert.equal(first.scanned, 1);
    assert.equal(first.actions[0].action, 'failed');
    const after = fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(row.id);
    assert.equal(after.status, 'failed');
    const call = fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(row.apply_tool_call_id);
    assert.equal(call.status, 'failed');

    const second = fixture.recovery.recover();
    assert.equal(second.scanned, 0);
    assert.equal(second.toolCalls.length, 0);
    const audits = fixture.project.db.prepare(
      "SELECT action FROM audit_log WHERE action LIKE 'recovery.%'",
    ).all();
    assert.ok(audits.some((entry) => entry.action === 'recovery.run'));
    assert.ok(audits.some((entry) => entry.action === 'recovery.transaction'));
    assert.ok(audits.some((entry) => entry.action === 'recovery.toolcall'));
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.4-02：saving 崩溃恢复回到 verified，旧 Save ToolCall 不再停留在 executing', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: prepared.saveApproval.id,
      token: prepared.saveApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
      onIntentCommitted: () => { throw new Error('crash after save intent'); },
    }), /crash after save intent/);

    const result = fixture.recovery.recover();
    assert.equal(result.scanned, 1);
    assert.equal(result.actions[0].action, 'resume_pre_placement');
    const row = fixture.project.db.prepare('SELECT * FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId);
    assert.equal(row.status, 'verified');
    const call = fixture.project.db.prepare('SELECT status, error FROM tool_calls WHERE id = ?')
      .get(row.save_tool_call_id);
    assert.equal(call.status, 'failed');
    assert.match(call.error, /新的 Save Approval/);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.4-03：放置完成但 Receipt 缺失，恢复补齐证据且不重复替换', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: prepared.saveApproval.id,
      token: prepared.saveApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
      hooks: { afterPlacement: () => { throw new Error('crash after placement'); } },
    }), /crash after placement/);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count, 0);

    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'complete_saved');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'saved');
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?",
    ).get(prepared.transactionId).count, 1);
    const versions = fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions',
    ).get().count;
    const again = fixture.recovery.recover();
    assert.equal(again.scanned, 0);
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions',
    ).get().count, versions);
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.4-04：已完成事务的孤儿 executing ToolCall 被对账为 succeeded，且幂等', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const saved = fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: prepared.saveApproval.id,
      token: prepared.saveApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
    });
    const callId = saved.transaction.saveToolCallId;
    // Simulate a crash after the DB transaction was marked saved but before
    // ToolGateway.finishCall ran.
    fixture.project.db.prepare(
      "UPDATE tool_calls SET status = 'executing', finished_at = NULL WHERE id = ?",
    ).run(callId);

    const first = fixture.recovery.recover();
    assert.equal(first.scanned, 0);
    assert.ok(first.toolCalls.some((entry) => entry.callId === callId && entry.action === 'succeeded'));
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(callId).status, 'succeeded');

    const second = fixture.recovery.recover();
    assert.equal(second.toolCalls.length, 0);
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.0-SRC-19：项目租约失效后不能继续认领事务', () => {
  const fixture = setup();
  try {
    const lease = fixture.recovery.claimProject(1000);
    fixture.project.db.prepare(
      'UPDATE recovery_leases SET expires_at = 0 WHERE project_id = ?',
    ).run(fixture.project.projectId);
    assert.throws(
      () => fixture.recovery.claimTransaction('any-transaction', 1000, lease),
      (error) => error instanceof RecoveryError && error.code === 'RECOVERY_LEASE_LOST',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-SRC-33：没有事务证据的孤儿 ToolCall 保持 unknown', () => {
  const fixture = setup();
  try {
    const callId = fixture.gateway.beginCall({
      tool: 'document.save',
      args: {},
      risk: 'high',
      reversibility: 'irreversible',
      policy: 'allow',
      decision: 'auto',
    });
    const first = fixture.recovery.recover();
    assert.ok(first.toolCalls.some(
      (item) => item.callId === callId && item.action === 'deferred' && item.reason === 'no-transaction',
    ));
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(callId).status, 'unknown');

    const second = fixture.recovery.recover();
    assert.ok(second.toolCalls.some(
      (item) => item.callId === callId && item.action === 'deferred' && item.reason === 'insufficient-evidence',
    ));
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(callId).status, 'unknown');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-SRC-34：verified 事务的 Apply ToolCall 对账为 succeeded，而不是 failed', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const row = fixture.project.db.prepare(
      'SELECT apply_tool_call_id FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    fixture.project.db.prepare(
      "UPDATE tool_calls SET status = 'unknown', finished_at = NULL WHERE id = ?",
    ).run(row.apply_tool_call_id);
    const result = fixture.recovery.recover();
    assert.ok(result.toolCalls.some(
      (item) => item.callId === row.apply_tool_call_id && item.action === 'succeeded',
    ));
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(row.apply_tool_call_id).status, 'succeeded');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-SRC-40：审计写入失败时显式 auditDegraded，不谎报完整成功', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: prepared.saveApproval.id,
      token: prepared.saveApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
      onIntentCommitted: () => { throw new Error('crash after save intent'); },
    }), /crash after save intent/);
    fixture.project.db.exec('DROP TABLE audit_log;');
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'resume_pre_placement');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.equal(result.auditDegraded, true);
    assert.ok(result.auditErrors.length > 0);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-SRC-46：迁移 36 可重复打开且恢复表存在', () => {
  const fixture = setup();
  try {
    const again = openProject(fixture.root);
    try {
      for (const table of ['recovery_leases', 'recovery_claims']) {
        assert.ok(again.db.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        ).get(table), `缺少表 ${table}`);
      }
    } finally {
      closeProject(again);
    }
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.0-SRC-34b：saved 事务缺少 Receipt 时不把 ToolCall 判成功', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const saved = fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: prepared.saveApproval.id,
      token: prepared.saveApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
    });
    const callId = saved.transaction.saveToolCallId;
    fixture.project.db.prepare(
      'DELETE FROM document_save_receipts WHERE transaction_id = ?',
    ).run(prepared.transactionId);
    fixture.project.db.prepare(
      "UPDATE tool_calls SET status = 'unknown', finished_at = NULL WHERE id = ?",
    ).run(callId);
    const result = fixture.recovery.recover();
    assert.ok(result.toolCalls.some(
      (item) => item.callId === callId && item.action === 'deferred' && item.reason === 'missing-receipt',
    ));
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(callId).status, 'unknown');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-SRC-45：不同项目的恢复租约互不影响', () => {
  const first = setup();
  const second = setup();
  try {
    const leaseA = first.recovery.claimProject(1000);
    const leaseB = second.recovery.claimProject(1000);
    assert.equal(leaseA.ownerId, first.recovery.ownerId);
    assert.equal(leaseB.ownerId, second.recovery.ownerId);
    assert.equal(leaseB.fencingToken, 1);
  } finally {
    closeProject(first.project);
    closeProject(second.project);
  }
});
