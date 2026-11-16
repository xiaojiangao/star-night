import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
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
import { captureFileIdentity, compareFileIdentity } from '../src/core/file-identity.js';

const winOnly = process.platform !== 'win32';
const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-win-'));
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
    rationale: 'Windows platform',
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
    idempotencyKey: 'win-apply',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSave({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { transactionId: applied.transaction.transactionId, saveApproval };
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

async function waitFor(fn, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  return false;
}

test('C3.1.5-01：Windows 文件身份 scheme 与同一对象比较', { skip: winOnly }, () => {
  const fixture = setup();
  try {
    const identity = captureFileIdentity(path.join(fixture.root, 'doc.txt'));
    assert.ok(['win-volume-fileindex', 'hash-only'].includes(identity.scheme));
    if (identity.scheme === 'win-volume-fileindex') {
      assert.ok(identity.volumeId);
      assert.ok(identity.fileId);
    }
    const again = captureFileIdentity(path.join(fixture.root, 'doc.txt'));
    assert.equal(compareFileIdentity(identity, again).match, true);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.5-02：NTFS 硬链接共享同一文件对象', { skip: winOnly }, (t) => {
  const fixture = setup();
  try {
    const target = path.join(fixture.root, 'doc.txt');
    const alias = path.join(fixture.root, 'doc.alias');
    try {
      linkSync(target, alias);
    } catch (error) {
      t.skip(`当前文件系统不支持硬链接：${error.code}`);
      return;
    }
    const a = captureFileIdentity(target);
    const b = captureFileIdentity(alias);
    assert.equal(compareFileIdentity(a, b).match, true);
    unlinkSync(alias);
    assert.equal(existsSync(target), true);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.5-03：记录 Windows 目录 fsync 能力，不伪造成功', { skip: winOnly }, () => {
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

test('C3.1.5-04：junction/reparse 被识别为非普通文件并保留', { skip: winOnly }, (t) => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const junctionTarget = path.join(fixture.root, 'junction-target');
    mkdirSync(junctionTarget, { recursive: true });
    const probe = path.join(fixture.root, 'junction-probe');
    try {
      symlinkSync(junctionTarget, probe, 'junction');
      unlinkSync(probe);
    } catch (error) {
      t.skip(`当前环境无法创建 junction：${error.code}`);
      return;
    }
    let created = false;
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared, {
        hooks: {
          beforeRenameAway: ({ targetPath }) => {
            unlinkSync(targetPath);
            symlinkSync(junctionTarget, targetPath, 'junction');
            created = true;
          },
        },
      })),
      (error) => error.code === 'REPLACE_NON_REGULAR',
    );
    if (!created) {
      t.skip('当前环境无法创建 junction');
      return;
    }
    const displacedRoot = path.join(fixture.root, '.startnight', 'displaced');
    const dirs = readdirSync(displacedRoot);
    assert.ok(dirs.length >= 1);
    assert.equal(lstatSync(path.join(displacedRoot, dirs[0], 'original.bin')).isSymbolicLink(), true);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.1.5-05：文件被外部程序占用时明确失败，原文件不变', { skip: winOnly }, async (t) => {
  const fixture = setup();
  let child = null;
  try {
    const prepared = prepareVerified(fixture);
    const target = path.join(fixture.root, 'doc.txt');
    const marker = path.join(fixture.root, 'lock.marker');
    const escapedTarget = target.replace(/'/g, "''");
    const escapedMarker = marker.replace(/'/g, "''");
    const script = [
      `$f=[System.IO.File]::Open('${escapedTarget}','Open','Read','Read')`,
      `[System.IO.File]::WriteAllText('${escapedMarker}','locked')`,
      'Start-Sleep -Milliseconds 3000',
      '$f.Close()',
    ].join('; ');
    child = spawn('powershell.exe', ['-NoProfile', '-Command', script], {
      stdio: 'ignore',
    });
    const locked = await waitFor(() => existsSync(marker));
    if (!locked) {
      t.skip('无法在测试环境创建 Windows 文件锁');
      return;
    }
    assert.throws(
      () => fixture.edits.saveWithApproval(prepared.transactionId, saveArgs(prepared)),
      (error) => ['EBUSY', 'EPERM', 'EACCES'].includes(error.code),
    );
    assert.equal(readFileSync(target, 'utf8'), 'alpha\nbeta\n');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'save_failed');
    assert.equal(statSync(target).isFile(), true);
  } finally {
    if (child) {
      child.kill();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    closeProject(fixture.project);
  }
});
