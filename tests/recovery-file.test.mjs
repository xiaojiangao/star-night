import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createRecoveryService } from '../src/core/recovery-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c314-file-'));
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

function prepareVerified(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C3.1.4 recovery',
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
    idempotencyKey: 'recovery-file-apply',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { transactionId: applied.transaction.transactionId, saveApproval };
}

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

test('C3.1.4-01：rename 后崩溃，恢复 base 到 target，不重复替换', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-rename'));
    assert.equal(existsSync(path.join(fixture.root, 'doc.txt')), false);
    const intent = fixture.project.db.prepare(
      'SELECT displaced_path, displaced_identity_scheme, temp_path FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    assert.ok(intent.displaced_path);
    assert.equal(intent.displaced_identity_scheme, null);
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'restore_base');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count, 0);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.4-02：temp 已写入但未 link，恢复 base 且保留 temp 证据', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-temp'));
    const row = fixture.project.db.prepare(
      'SELECT temp_path FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    const tempPath = path.join(fixture.root, row.temp_path);
    assert.equal(existsSync(tempPath), true);
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'restore_base');
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'alpha\nbeta\n');
    assert.equal(existsSync(tempPath), true);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.4-03：link 后崩溃，依据 temp 身份补齐 Receipt，不重复替换', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-link'));
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'complete_saved');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'saved');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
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

test('C3.1.4-04：内容 Hash 相同但不是本事务对象时，不误判成功', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-rename'));
    // A different file object with the same working content appears at target.
    writeFileSync(path.join(fixture.root, 'doc.txt'), 'ALPHA\nbeta\n');
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'recovery_required');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'recovery_required');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count, 0);
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.1.4-06：Version 已存在但 Receipt 缺失，恢复复用 Version 补齐 Receipt', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-placement'));
    const transaction = fixture.project.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    const document = fixture.project.db.prepare(
      'SELECT * FROM documents WHERE id = ?',
    ).get(transaction.document_id);
    const buffer = readFileSync(path.join(fixture.root, 'doc.txt'));
    const inserted = fixture.documents._insertVersion(
      document, buffer, 'save', Date.now(), prepared.transactionId,
    ).version;
    const versionsBefore = fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions',
    ).get().count;
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'complete_saved');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions',
    ).get().count, versionsBefore);
    const receipt = fixture.project.db.prepare(
      'SELECT version_id FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId);
    assert.equal(receipt.version_id, inserted.id);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.4-07：Approval 已消费、rename 未发生，恢复只回到可重试状态', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assertKilled(runSaveCrash(fixture, prepared, 'after-intent'));
    const result = fixture.recovery.recover();
    assert.equal(result.actions[0].action, 'resume_pre_placement');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.ok(fixture.approvals.get(prepared.saveApproval.id).usedAt);
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, {
        approvalId: prepared.saveApproval.id,
        token: prepared.saveApproval.token,
        identity: 'alice',
        deviceId: 'device-a',
      }),
      (error) => error.code === 'APPROVAL_USED',
    );
    const next = fixture.approvals.issueSave({
      transactionId: prepared.transactionId,
      identity: 'alice',
      deviceId: 'device-a',
    });
    assert.ok(next.id);
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
  } finally {
    closeProject(fixture.project);
  }
});
