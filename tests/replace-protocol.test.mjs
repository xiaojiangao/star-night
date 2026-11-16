import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

const roots = [];

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c313-replace-'));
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

function prepareVerified(fixture) {
  const opened = fixture.documents.open({ relPath: 'doc.txt', mode: 'edit' });
  const proposal = fixture.edits.createProposal({
    sessionId: opened.session.sessionId,
    rationale: 'C3.1.3 replace',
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
    idempotencyKey: 'replace-apply',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { proposal, transactionId: applied.transaction.transactionId, saveApproval };
}

function saveArgs(prepared, extra = {}) {
  return {
    approvalId: prepared.saveApproval.id,
    token: prepared.saveApproval.token,
    identity: 'alice',
    deviceId: 'device-a',
    ...extra,
  };
}

function displacedFiles(fixture) {
  const root = path.join(fixture.root, '.startnight', 'displaced');
  if (!existsSync(root)) return [];
  return readdirSync(root).map((dir) => path.join(root, dir, 'original.bin'));
}

test('C3.1.3-01：rename-away + link 放置，记录 displaced/result 与 Receipt', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const result = fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared));
    assert.equal(result.transaction.status, 'saved');
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    const row = fixture.project.db.prepare(
      'SELECT displaced_path, result_file_id, result_content_hash, backup_evidence FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    assert.ok(row.displaced_path);
    assert.equal(row.result_content_hash, sha256('ALPHA\nbeta\n'));
    assert.ok(row.result_file_id);
    assert.equal(row.backup_evidence, 'content-verified');
    const displaced = path.join(fixture.root, row.displaced_path);
    assert.equal(readFileSync(displaced, 'utf8'), 'alpha\nbeta\n');
    const receipt = fixture.project.db.prepare(
      'SELECT identity_support, backup_evidence, base_identity_hash, displaced_identity_hash, result_identity_hash FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId);
    assert.ok(receipt.base_identity_hash);
    assert.ok(receipt.displaced_identity_hash);
    assert.ok(receipt.result_identity_hash);
    assert.equal(receipt.backup_evidence, 'content-verified');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-02：rename 前外部替换 target，外部内容被恢复而不是删除', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const external = path.join(fixture.root, 'external-c.txt');
    writeFileSync(external, 'external C\n');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeRenameAway: ({ targetPath }) => renameSync(external, targetPath),
        },
      })),
      (error) => ['FILE_IDENTITY_CHANGED', 'EXTERNAL_CHANGE'].includes(error.code),
    );
    assert.equal(readFileSync(target, 'utf8'), 'external C\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'save_failed');
    assert.ok(fixture.approvals.get(prepared.saveApproval.id).usedAt);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-03：rename 后 link 前外部创建 target，两个对象都保留', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeLinkTarget: ({ targetPath }) => writeFileSync(targetPath, 'external D\n'),
        },
      })),
      (error) => error.code === 'REPLACE_CONFLICT',
    );
    assert.equal(readFileSync(target, 'utf8'), 'external D\n');
    const displaced = displacedFiles(fixture);
    assert.equal(displaced.length, 1);
    assert.equal(readFileSync(displaced[0], 'utf8'), 'alpha\nbeta\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-04：恢复外部对象时 target 再次被占用，C 与 D 都保留', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const external = path.join(fixture.root, 'external-c2.txt');
    writeFileSync(external, 'external C2\n');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeRenameAway: ({ targetPath }) => renameSync(external, targetPath),
          beforeRestore: ({ targetPath }) => writeFileSync(targetPath, 'external D2\n'),
        },
      })),
      (error) => error.code === 'REPLACE_CONFLICT',
    );
    assert.equal(readFileSync(target, 'utf8'), 'external D2\n');
    const displaced = displacedFiles(fixture);
    assert.equal(displaced.length, 1);
    assert.equal(readFileSync(displaced[0], 'utf8'), 'external C2\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-05：放置完成但 Receipt 前失败，不报成功，恢复不重复替换', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: { afterPlacement: () => { throw new Error('crash after placement'); } },
      })),
      /crash after placement/,
    );
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
    assert.equal(fixture.project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count, 0);
    const recovered = fixture.edits.recover(prepared.transactionId);
    assert.equal(recovered.action, 'recovery_required');
    assert.equal(readFileSync(path.join(fixture.root, 'doc.txt'), 'utf8'), 'ALPHA\nbeta\n');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-06：协议不按路径 unlink 用户文件', () => {
  const source = readFileSync(
    path.join(process.cwd(), 'src', 'core', 'document-service.js'),
    'utf8',
  );
  assert.ok(!/unlinkSync\((?:absolute|resolved\.absolute)\)/.test(source));
});


test('C3.1.3-07：同一文件对象内容被外部修改，identity 相同也必须拒绝', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeRenameAway: ({ targetPath }) => writeFileSync(targetPath, 'modified in place' + String.fromCharCode(10)),
        },
      })),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
    assert.equal(readFileSync(target, 'utf8'), 'modified in place' + String.fromCharCode(10));
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'save_failed');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.3-08：displaced 是目录时不做普通文件恢复，保留证据', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeRenameAway: ({ targetPath }) => {
            unlinkSync(targetPath);
            mkdirSync(targetPath);
          },
        },
      })),
      (error) => error.code === 'REPLACE_NON_REGULAR',
    );
    assert.equal(existsSync(target), false);
    const displaced = displacedFiles(fixture);
    assert.equal(displaced.length, 1);
    assert.equal(statSync(displaced[0]).isDirectory(), true);
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'recovery_required');
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.1.3-09：只读目标拒绝保存且不消费 Approval', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    chmodSync(target, 0o444);
    try {
      assert.throws(
        () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared)),
        (error) => error.code === 'FILE_READ_ONLY',
      );
      assert.equal(fixture.approvals.get(prepared.saveApproval.id).usedAt, null);
      assert.equal(readFileSync(target, 'utf8'), 'alpha' + String.fromCharCode(10) + 'beta' + String.fromCharCode(10));
      assert.equal(statSync(target).mode & 0o200, 0);
    } finally {
      chmodSync(target, 0o644);
    }
  } finally {
    closeProject(fixture.project);
  }
});
