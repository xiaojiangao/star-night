import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import {
  captureFileIdentity,
  compareFileIdentity,
  identityFromStat,
  identityHash,
} from '../src/core/file-identity.js';

const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c31-identity-'));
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

function createProposal(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C3.1 identity',
    operations: [{ op: 'replace_text', start: 0, end: 5, before: 'alpha', after: 'ALPHA' }],
  });
  fixture.edits.review(proposal.proposalId, {
    reviewer: 'alice',
    decisions: [{ operationId: proposal.operations[0].id, decision: 'accept' }],
  });
  return { opened, proposal };
}

test('C3.1-01：捕获文件对象身份，路径/身份/内容/版本分离', () => {
  const fixture = setup();
  try {
    const identity = captureFileIdentity(path.join(fixture.root, 'doc.txt'));
    assert.ok(['posix-dev-ino', 'win-volume-fileindex', 'hash-only'].includes(identity.scheme));
    if (identity.scheme !== 'hash-only') {
      assert.ok(identity.volumeId);
      assert.ok(identity.fileId);
    }
    assert.equal(identity.contentHash.length, 64);
    assert.equal(identityHash(identity), identityHash({ ...identity }));

    const same = compareFileIdentity(identity, { ...identity });
    assert.equal(same.match, true);
    const changed = compareFileIdentity(identity, { ...identity, contentHash: 'x'.repeat(64) });
    assert.equal(changed.match, false);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1-02：hash-only 只比较内容，不声称同一文件对象', () => {
  const a = identityFromStat({ dev: 0n, ino: 0n, size: 1n }, { contentHash: 'a'.repeat(64) });
  const b = identityFromStat({ dev: 0n, ino: 0n, size: 1n }, { contentHash: 'a'.repeat(64) });
  assert.equal(a.scheme, 'hash-only');
  const compared = compareFileIdentity(a, b);
  assert.equal(compared.match, true);
  assert.equal(compared.strong, false);
});

test('C3.1-03：提案保存 baseIdentity，事务与 Approval 继承', () => {
  const fixture = setup();
  try {
    const { opened, proposal } = createProposal(fixture);
    const stored = fixture.project.db.prepare(
      'SELECT base_identity_scheme, base_file_id, base_identity_hash, identity_support FROM edit_proposals WHERE id = ?',
    ).get(proposal.proposalId);
    assert.equal(stored.base_identity_hash, proposal.baseIdentity.identityHash);
    assert.equal(stored.base_identity_scheme, proposal.baseIdentity.scheme);

    const acceptance = fixture.reviews.capture({
      proposalId: proposal.proposalId,
      reviewerIdentity: 'alice',
      deviceId: 'device-a',
    });
    assert.equal(acceptance.baseIdentityHash, proposal.baseIdentity.identityHash);

    const approval = fixture.approvals.issueApply({
      proposalId: proposal.proposalId,
      acceptanceId: acceptance.id,
      identity: 'alice',
      deviceId: 'device-a',
    });
    assert.equal(approval.targetIdentityHash, proposal.baseIdentity.identityHash);
    const applied = fixture.edits.applyWithApproval(proposal.proposalId, {
      approvalId: approval.id,
      token: approval.token,
      identity: 'alice',
      deviceId: 'device-a',
      idempotencyKey: 'identity-apply',
    });
    assert.equal(applied.transaction.baseIdentity.identityHash, proposal.baseIdentity.identityHash);
    assert.equal(applied.transaction.baseIdentity.scheme, proposal.baseIdentity.scheme);
    assert.equal(opened.session.sessionId, proposal.sessionId);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1-04：路径相同、内容相同、文件对象不同 → FILE_IDENTITY_CHANGED', () => {
  const fixture = setup();
  try {
    const { proposal } = createProposal(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const replacement = path.join(fixture.root, 'doc.replacement');
    // Same bytes, different file object.
    copyFileSync(target, replacement);
    renameSync(replacement, target);
    assert.throws(
      () => fixture.edits.applyUnapproved(proposal.proposalId),
      (error) => error.code === 'FILE_IDENTITY_CHANGED',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1-05：内容变化但仍同一对象 → EXTERNAL_CHANGE', () => {
  const fixture = setup();
  try {
    const { proposal } = createProposal(fixture);
    writeFileSync(path.join(fixture.root, 'doc.txt'), 'alpha changed\n');
    assert.throws(
      () => fixture.edits.applyUnapproved(proposal.proposalId),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1-06：迁移 37 幂等，身份字段存在', () => {
  const fixture = setup();
  try {
    const again = openProject(fixture.root);
    try {
      for (const [table, column] of [
        ['edit_proposals', 'base_identity_hash'],
        ['edit_transactions', 'base_identity_hash'],
        ['execution_approvals', 'target_identity_hash'],
        ['document_save_receipts', 'identity_support'],
      ]) {
        const columns = again.db.prepare(`PRAGMA table_info(${table})`).all()
          .map((row) => row.name);
        assert.ok(columns.includes(column), `${table} 缺少 ${column}`);
      }
      assert.ok(again.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'file_save_backups'",
      ).get());
    } finally {
      closeProject(again);
    }
  } finally {
    closeProject(fixture.project);
  }
});
