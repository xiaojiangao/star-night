import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createHash } from 'node:crypto';

import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createExecutionApprovalService } from '../src/core/execution-approval-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { exportProject } from '../src/core/transfer-service.js';
import { exportProjectSync } from '../src/core/sync-service.js';

const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c312-backup-'));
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
    rationale: 'C3.1.2 backup',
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
    idempotencyKey: 'backup-apply',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { proposal, transactionId: applied.transaction.transactionId, saveApproval };
}

test('C3.1.2-01：从已验证句柄生成 content-verified 备份', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const backup = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.equal(backup.status, 'ready');
    assert.equal(backup.evidence, 'content-verified');
    assert.equal(backup.contentHash, backup.baseContentHash);
    assert.equal(backup.backupHash, backup.contentHash);
    assert.equal(backup.bytes, Buffer.byteLength('alpha\nbeta\n'));
    assert.ok(backup.baseIdentityHash);
    const absolute = path.join(fixture.root, backup.backupPath);
    assert.equal(readFileSync(absolute, 'utf8'), 'alpha\nbeta\n');
    const transaction = fixture.project.db.prepare(
      'SELECT backup_evidence FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    assert.equal(transaction.backup_evidence, 'content-verified');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-02：同内容、不同文件对象不生成备份', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const replacement = path.join(fixture.root, 'doc.replacement');
    copyFileSync(target, replacement);
    renameSync(replacement, target);
    assert.throws(
      () => fixture.edits.backupService.prepare({ transactionId: prepared.transactionId }),
      (error) => error.code === 'FILE_IDENTITY_CHANGED',
    );
    const failed = fixture.project.db.prepare(`
      SELECT status, failure_reason FROM file_save_backups
      WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(prepared.transactionId);
    assert.equal(failed.status, 'failed');
    assert.match(failed.failure_reason, /文件对象/);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-03：内容变化不生成备份', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    writeFileSync(path.join(fixture.root, 'doc.txt'), 'changed\n');
    assert.throws(
      () => fixture.edits.backupService.prepare({ transactionId: prepared.transactionId }),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
    assert.equal(fixture.project.db.prepare(`
      SELECT COUNT(*) AS count FROM file_save_backups
      WHERE transaction_id = ? AND status = 'ready'
    `).get(prepared.transactionId).count, 0);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-04：读取期间文件变化，前后 fstat 不一致则中止', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(
      () => fixture.edits.backupService.prepare({
        transactionId: prepared.transactionId,
        hooks: {
          afterRead: () => writeFileSync(path.join(fixture.root, 'doc.txt'), 'mid-read change\n'),
        },
      }),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-05：备份写入后回读校验失败，不标记 ready', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    assert.throws(
      () => fixture.edits.backupService.prepare({
        transactionId: prepared.transactionId,
        hooks: {
          afterBackupWrite: ({ finalPath }) => writeFileSync(finalPath, 'corrupted'),
        },
      }),
      (error) => error.code === 'SAVE_BACKUP_CORRUPT',
    );
    assert.equal(fixture.project.db.prepare(`
      SELECT COUNT(*) AS count FROM file_save_backups
      WHERE transaction_id = ? AND status = 'ready'
    `).get(prepared.transactionId).count, 0);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-06：重复准备复用同一个 ready 备份', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const first = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    const second = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.equal(second.id, first.id);
    assert.equal(fixture.project.db.prepare(`
      SELECT COUNT(*) AS count FROM file_save_backups
      WHERE transaction_id = ? AND status = 'ready'
    `).get(prepared.transactionId).count, 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-07：备份失败发生在消费 Approval 之前', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const replacement = path.join(fixture.root, 'doc.replacement');
    copyFileSync(target, replacement);
    renameSync(replacement, target);
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, {
        approvalId: prepared.saveApproval.id,
        token: prepared.saveApproval.token,
        identity: 'alice',
        deviceId: 'device-a',
      }),
      (error) => error.code === 'FILE_IDENTITY_CHANGED',
    );
    assert.equal(fixture.approvals.get(prepared.saveApproval.id).usedAt, null);
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId).status, 'verified');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-08：迁移 38 字段存在且 ready 备份唯一', () => {
  const fixture = setup();
  try {
    const columns = fixture.project.db.prepare('PRAGMA table_info(file_save_backups)').all()
      .map((row) => row.name);
    for (const column of ['status', 'failure_reason', 'base_identity_hash', 'base_content_hash', 'backup_hash', 'updated_at']) {
      assert.ok(columns.includes(column), `file_save_backups 缺少 ${column}`);
    }
    const indexes = fixture.project.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_file_save_backups_ready'",
    ).get();
    assert.ok(indexes);
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.1.2-09：记录目录 fsync 能力，不假装成功', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const backup = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.ok(['ok', 'unsupported'].includes(backup.dirFsync));
    if (backup.dirFsync === 'unsupported') assert.ok(backup.dirFsyncError);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-10：崩溃后遗留的最终备份按 Hash/长度恢复登记', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const row = fixture.project.db.prepare(
      'SELECT base_content_hash, base_size FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    const dir = path.join(fixture.root, '.startnight', 'save-backups', prepared.transactionId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${row.base_content_hash}.bin`), 'alpha\nbeta\n');
    // Simulate crash before the DB ready row: only the file exists.
    const backup = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.equal(backup.status, 'ready');
    assert.equal(backup.recovered, true);
    assert.equal(backup.bytes, row.base_size);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-11：不匹配的孤立备份被隔离，不登记 ready', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const row = fixture.project.db.prepare(
      'SELECT base_content_hash FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    const dir = path.join(fixture.root, '.startnight', 'save-backups', prepared.transactionId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${row.base_content_hash}.bin`), 'not the bound content');
    const backup = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.equal(backup.status, 'ready');
    assert.equal(backup.recovered, false);
    const failed = fixture.project.db.prepare(`
      SELECT failure_reason FROM file_save_backups
      WHERE transaction_id = ? AND status = 'failed'
      ORDER BY created_at DESC LIMIT 1
    `).get(prepared.transactionId);
    assert.match(failed.failure_reason, /orphan backup/);
    const quarantined = readdirSync(dir).filter((name) => name.startsWith('quarantine-'));
    assert.ok(quarantined.length >= 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-12：复用校验失败时不无条件复用旧 ready 备份', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const first = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    writeFileSync(path.join(fixture.root, first.backupPath), 'tampered');
    const second = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.notEqual(second.id, first.id);
    assert.equal(second.status, 'ready');
    assert.equal(fixture.project.db.prepare(
      'SELECT status FROM file_save_backups WHERE id = ?',
    ).get(first.id).status, 'superseded');
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-13：ready 备份可独立复核，损坏后拒绝', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const backup = fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    assert.equal(fixture.edits.backupService.verify(backup.id).id, backup.id);
    writeFileSync(path.join(fixture.root, backup.backupPath), 'corrupted');
    assert.throws(
      () => fixture.edits.backupService.verify(backup.id),
      (error) => error.code === 'BACKUP_CORRUPT',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-14：读取长度与审批绑定的 base_size 不一致时中止', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    fixture.project.db.prepare(
      'UPDATE edit_transactions SET base_size = 999 WHERE id = ?',
    ).run(prepared.transactionId);
    assert.throws(
      () => fixture.edits.backupService.prepare({ transactionId: prepared.transactionId }),
      (error) => error.code === 'EXTERNAL_CHANGE',
    );
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.2-15：迁移 39 字段存在', () => {
  const fixture = setup();
  try {
    for (const [table, column] of [
      ['edit_proposals', 'base_size'],
      ['edit_transactions', 'base_size'],
      ['file_save_backups', 'dir_fsync'],
      ['file_save_backups', 'recovered'],
    ]) {
      const columns = fixture.project.db.prepare(`PRAGMA table_info(${table})`).all()
        .map((row) => row.name);
      assert.ok(columns.includes(column), `${table} 缺少 ${column}`);
    }
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.1.2-16：项目导出/同步默认不包含备份副本', () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    fixture.edits.backupService.prepare({ transactionId: prepared.transactionId });
    const exported = exportProject({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
      includeRuns: false,
    });
    assert.ok(!JSON.stringify(exported).includes('save-backups'));
    const syncPackage = exportProjectSync({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      root: fixture.root,
    });
    assert.ok(!JSON.stringify(syncPackage).includes('save-backups'));
  } finally {
    closeProject(fixture.project);
  }
});
