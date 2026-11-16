import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c23-save-'));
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

function prepareVerified(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C2.3 Save Intent',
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
  const applyApproval = fixture.approvals.issueApply({
    proposalId: proposal.proposalId,
    acceptanceId: acceptance.id,
    identity: 'alice',
    deviceId: 'device-a',
  });
  const applied = fixture.edits.applyWithApproval(proposal.proposalId, {
    approvalId: applyApproval.id,
    token: applyApproval.token,
    identity: 'alice',
    deviceId: 'device-a',
    idempotencyKey: 'apply-key-c23',
  });
  fixture.edits.verify(applied.transaction.transactionId, { verifiedBy: 'verifier' });
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { opened, proposal, acceptance, applyApproval, transactionId: applied.transaction.transactionId, saveApproval };
}

function saveArgs(prepared, overrides = {}) {
  return {
    approvalId: prepared.saveApproval.id,
    token: prepared.saveApproval.token,
    identity: 'alice',
    deviceId: 'device-a',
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

test('C2.3-01：正常 Save 写入 Version 与 transaction_id 绑定的 Receipt', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const result = fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared));
    assert.equal(result.transaction.status, 'saved');
    assert.ok(result.transaction.savedVersionId);
    assert.equal(result.transaction.saveApprovalId, prepared.saveApproval.id);
    assert.ok(result.transaction.saveToolCallId);
    assert.equal(result.transaction.targetPath, 'doc.txt');
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    const receipts = fixture.project.db.prepare(
      'SELECT * FROM document_save_receipts WHERE transaction_id = ?',
    ).all(prepared.transactionId);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].status, 'saved');
    assert.equal(receipts[0].content_hash, result.transaction.workingContentHash);
    assert.equal(receipts[0].version_id, result.transaction.savedVersionId);
    const call = fixture.project.db.prepare(
      'SELECT status, tool FROM tool_calls WHERE id = ?',
    ).get(result.transaction.saveToolCallId);
    assert.equal(call.status, 'succeeded');
    assert.equal(call.tool, 'document.save');
    assert.ok(fixture.approvals.get(prepared.saveApproval.id).usedAt);
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-02：消费 Approval 后失败，Approval/ToolCall/Intent 一起回滚', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const workingPath = path.join(
      fixture.root, '.startnight',
      fixture.project.db.prepare('SELECT working_snapshot_path FROM edit_transactions WHERE id = ?')
        .get(prepared.transactionId).working_snapshot_path,
    );
    rmSync(workingPath, { force: true });
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared)),
      (error) => error.code === 'WORKING_MISSING',
    );
    assert.equal(fixture.approvals.get(prepared.saveApproval.id).usedAt, null);
    const row = fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId);
    assert.equal(row.status, 'verified');
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM tool_calls WHERE tool = 'document.save'",
    ).get().count, 0);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-03：Intent COMMIT 后崩溃保留 saving，恢复需重新验证且重试要新 Approval', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
      onIntentCommitted: () => { throw new Error('crash after intent'); },
    })), /crash after intent/);
    const row = fixture.project.db.prepare('SELECT * FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId);
    assert.equal(row.status, 'saving');
    assert.equal(row.save_approval_id, prepared.saveApproval.id);
    assert.ok(row.save_tool_call_id);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
    assert.ok(fixture.approvals.get(prepared.saveApproval.id).usedAt);
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM tool_calls WHERE id = ?',
    ).get(row.save_tool_call_id).status, 'executing');

    const recovered = fixture.edits.recover(prepared.transactionId);
    assert.equal(recovered.action, 'resume_pre_placement');
    assert.equal(recovered.transaction.status, 'verified');

    assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared)), (error) => {
      assert.equal(error.code, 'APPROVAL_USED');
      return true;
    });
    const retryApproval = fixture.approvals.issueSave({
      transactionId: prepared.transactionId,
      identity: 'alice',
      deviceId: 'device-a',
    });
    const retried = fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: retryApproval.id,
      token: retryApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
    });
    assert.equal(retried.transaction.status, 'saved');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-06：审批等待期间文件被外部修改，阻止覆盖且不消费 Approval', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    writeFileSync(path.join(fixture.root, 'doc.txt'), 'manual edit by user\n');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared)),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
    assert.equal(fixture.approvals.get(prepared.saveApproval.id).usedAt, null);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'manual edit by user\n');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-07/08：重复 Save 幂等，不产生第二个 Version 或成功 Receipt', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const first = fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared));
    const versionsBefore = fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions WHERE document_id = (SELECT document_id FROM edit_transactions WHERE id = ?)',
    ).get(prepared.transactionId).count;
    const second = fixture.edits.saveWithApproval(prepared.transactionId, {
      approvalId: 'ignored-after-saved',
      token: 'ignored',
      identity: 'alice',
      deviceId: 'device-a',
    });
    assert.equal(second.idempotent, true);
    assert.equal(second.transaction.transactionId, first.transaction.transactionId);
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions WHERE document_id = (SELECT document_id FROM edit_transactions WHERE id = ?)',
    ).get(prepared.transactionId).count, versionsBefore);
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ? AND status = 'saved'",
    ).get(prepared.transactionId).count, 1);
  } finally {
    closeProject(fixture.project);
  }
});

function runSaveCrash(fixture, prepared, mode) {
  return spawnSync(process.execPath, [
    '--no-warnings',
    path.join(here, 'helpers', 'save-crash-child.mjs'),
  ], {
    cwd: path.resolve(here, '..'),
    env: {
      ...process.env,
      STARTNIGHT_C23_ROOT: fixture.root,
      STARTNIGHT_C23_TRANSACTION: prepared.transactionId,
      STARTNIGHT_C23_APPROVAL: prepared.saveApproval.id,
      STARTNIGHT_C23_TOKEN: prepared.saveApproval.token,
      STARTNIGHT_C23_IDENTITY: 'alice',
      STARTNIGHT_C23_DEVICE: 'device-a',
      STARTNIGHT_C23_MODE: mode,
    },
    timeout: 30000,
    encoding: 'utf8',
  });
}

function assertKilled(child) {
  assert.ok(
    child.signal === 'SIGKILL' || child.status !== 0,
    `child did not terminate as expected: ${child.status} ${child.signal} ${child.stderr}`,
  );
}

test('C2.3-03R：真实子进程在 Save Intent COMMIT 后、写文件前被强杀', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-intent'));
    const row = fixture.project.db.prepare('SELECT * FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId);
    assert.equal(row.status, 'saving');
    assert.equal(row.save_approval_id, prepared.saveApproval.id);
    assert.ok(row.save_tool_call_id);
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
    assert.ok(fixture.approvals.get(prepared.saveApproval.id).usedAt);
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(row.save_tool_call_id).status, 'executing');
    const recovered = fixture.edits.recover(prepared.transactionId);
    assert.equal(recovered.action, 'resume_pre_placement');
    assert.equal(recovered.transaction.status, 'verified');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-04：真实子进程在 link 放置前被强杀，base 对象保留在 displaced', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'before-link'));
    assert.equal(existsSync(path.join(fixture.root, 'doc.txt')), false);
    const displacedRoot = path.join(fixture.root, '.startnight', 'displaced');
    const dirs = readdirSync(displacedRoot);
    assert.ok(dirs.length >= 1);
    assert.equal(
      readFileSync(path.join(displacedRoot, dirs[0], 'original.bin'), 'utf8'),
      'alpha\nbeta\n',
    );
    const row = fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId);
    assert.equal(row.status, 'saving');
    assert.equal(fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?",
    ).get(prepared.transactionId).count, 0);
    const recovered = fixture.edits.recover(prepared.transactionId);
    assert.equal(recovered.action, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-05：真实子进程在文件替换后、Receipt 前被强杀，恢复不制造成功证据', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-placement'));
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count, 0);
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions WHERE content_hash = (SELECT working_content_hash FROM edit_transactions WHERE id = ?)',
    ).get(prepared.transactionId).count, 0);
    const recovered = fixture.edits.recover(prepared.transactionId);
    assert.equal(recovered.action, 'recovery_required');
    assert.equal(recovered.transaction.status, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});

test('C2.3-09：Save Approval 与 transactionId 绑定，跨事务使用被拒绝', () => {
  const fixture = setup();
  try {
    const first = prepareVerified(fixture);
    // The target file is still at the base version, so a second proposal can
    // also reach `verified` without touching doc.txt.
    const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
    const proposal = fixture.edits.createProposal({
      sessionId: opened.session.sessionId,
      rationale: 'second save',
      operations: [{ op: 'replace_text', start: 6, end: 10, before: 'beta', after: 'BETA' }],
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
    const applyApproval = fixture.approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      deviceId: 'device-a',
    });
    const applied = fixture.edits.applyWithApproval(proposal.proposalId, {
      approvalId: applyApproval.id,
      token: applyApproval.token,
      identity: 'alice',
      deviceId: 'device-a',
      idempotencyKey: 'apply-key-c23-second',
    });
    fixture.edits.verify(applied.transaction.transactionId);
    const secondSave = fixture.approvals.issueSave({
      transactionId: applied.transaction.transactionId,
      identity: 'alice',
      deviceId: 'device-a',
    });

    assert.throws(
      () => fixture.edits.saveWithApproval(first.transactionId, {
        approvalId: secondSave.id,
        token: secondSave.token,
        identity: 'alice',
        deviceId: 'device-a',
      }),
      (error) => error.code === 'APPROVAL_BINDING',
    );
    assert.equal(fixture.approvals.get(secondSave.id).usedAt, null);
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(first.transactionId).status, 'verified');
  } finally {
    closeProject(fixture.project);
  }
});
