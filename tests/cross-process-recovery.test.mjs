import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

import { AuditLog } from '../src/core/audit-log.js';
import { closeProject, openProject } from '../src/core/db.js';
import { DocumentService } from '../src/core/document-service.js';
import { EditService } from '../src/core/edit-service.js';
import { createApprovalIssuer } from '../src/core/approval-issuer.js';
import { createRecoveryService, RecoveryError } from '../src/core/recovery-service.js';
import { createReviewAcceptanceService } from '../src/core/review-acceptance-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [];

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-c30-recovery-'));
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
  const approvals = createApprovalIssuer({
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
  edits.approvalService = approvals.service;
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
    rationale: 'C3.0 recovery',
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
  const applyApproval = fixture.approvals.issueApplyApproval({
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
    idempotencyKey: 'apply-c30',
  });
  fixture.edits.verify(applied.transaction.transactionId);
  const saveApproval = fixture.approvals.issueSaveApproval({
    transactionId: applied.transaction.transactionId,
    identity: 'alice',
    deviceId: 'device-a',
  });
  return { transactionId: applied.transaction.transactionId, saveApproval };
}

function crashAfterSaveIntent(fixture, prepared) {
  assert.throws(() => fixture.edits.saveWithApproval(prepared.transactionId, {
    approvalId: prepared.saveApproval.id,
    token: prepared.saveApproval.token,
    identity: 'alice',
    deviceId: 'device-a',
    onIntentCommitted: () => { throw new Error('crash after save intent'); },
  }), /crash after save intent/);
}

function spawnRecovery(env) {
  const child = spawn(process.execPath, [
    '--no-warnings',
    path.join(here, 'helpers', 'recovery-child.mjs'),
  ], {
    cwd: path.resolve(here, '..'),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve) => {
    child.on('close', (code, signal) => {
      const line = stdout.trim().split('\n').filter(Boolean).pop() || '';
      let json = null;
      try { json = JSON.parse(line); } catch { /* ignore */ }
      resolve({ code, signal, stdout, stderr, json });
    });
  });
  return { child, done };
}

async function waitForFile(file, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (!existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`等待文件超时：${file}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function auditCount(fixture, action) {
  return fixture.project.db.prepare(
    'SELECT COUNT(*) AS count FROM audit_log WHERE project_id = ? AND action = ?',
  ).get(fixture.project.projectId, action).count;
}

test('C3.0-01：两进程同时恢复，只有一个取得有效恢复权', async () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    crashAfterSaveIntent(fixture, prepared);
    const marker = path.join(fixture.root, 'lease-held.marker');
    const first = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-a',
      STARTNIGHT_C30_MODE: 'hold',
      STARTNIGHT_C30_TTL_MS: '5000',
      STARTNIGHT_C30_HOLD_MS: '800',
      STARTNIGHT_C30_CLAIM_MARKER: marker,
    });
    await waitForFile(marker);
    const second = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-b',
      STARTNIGHT_C30_MODE: 'run',
      STARTNIGHT_C30_TTL_MS: '5000',
    });
    const [a, b] = await Promise.all([first.done, second.done]);
    assert.equal(a.json?.ok, true, a.stderr);
    assert.equal(a.json?.skipped, undefined);
    assert.equal(b.json?.skipped, true);
    assert.equal(b.json?.reason, 'lease-held');
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.equal(auditCount(fixture, 'recovery.run'), 1);
    assert.equal(auditCount(fixture, 'recovery.transaction'), 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-02：持锁进程被强杀后，另一进程在租约过期后安全接管', async () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    crashAfterSaveIntent(fixture, prepared);
    const marker = path.join(fixture.root, 'lease-held-2.marker');
    const first = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-crashed',
      STARTNIGHT_C30_MODE: 'hold',
      STARTNIGHT_C30_TTL_MS: '300',
      STARTNIGHT_C30_HOLD_MS: '5000',
      STARTNIGHT_C30_CLAIM_MARKER: marker,
    });
    await waitForFile(marker);
    first.child.kill('SIGKILL');
    await first.done;
    await new Promise((resolve) => setTimeout(resolve, 450));
    const second = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-takeover',
      STARTNIGHT_C30_MODE: 'run',
      STARTNIGHT_C30_TTL_MS: '1000',
    });
    const b = await second.done;
    assert.equal(b.json?.ok, true, b.stderr);
    assert.equal(b.json?.skipped, undefined);
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.equal(auditCount(fixture, 'recovery.transaction'), 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-03：旧进程在接管后恢复运行，不能提交过期结果', async () => {
  const fixture = setup();
  try {
    const prepared = prepareVerified(fixture);
    crashAfterSaveIntent(fixture, prepared);
    const marker = path.join(fixture.root, 'lease-held-3.marker');
    const oldOwner = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-stale',
      STARTNIGHT_C30_MODE: 'hold',
      STARTNIGHT_C30_TTL_MS: '300',
      STARTNIGHT_C30_HOLD_MS: '1400',
      STARTNIGHT_C30_CLAIM_MARKER: marker,
    });
    await waitForFile(marker);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const newOwner = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-new',
      STARTNIGHT_C30_MODE: 'run',
      STARTNIGHT_C30_TTL_MS: '1000',
    });
    const b = await newOwner.done;
    assert.equal(b.json?.ok, true, b.stderr);
    const a = await oldOwner.done;
    if (a.json?.ok) {
      assert.equal(a.json?.leaseLost, true);
    } else {
      assert.match(String(a.json?.error?.code), /RECOVERY_LEASE_LOST|RECOVERY_CLAIM_LOST/);
    }
    assert.equal(fixture.project.db.prepare('SELECT status FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).status, 'verified');
    assert.equal(auditCount(fixture, 'recovery.transaction'), 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-04：两进程处理同一孤儿 ToolCall，不重复收敛', async () => {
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
      "UPDATE tool_calls SET status = 'executing', finished_at = NULL WHERE id = ?",
    ).run(callId);

    const marker = path.join(fixture.root, 'lease-held-4.marker');
    const first = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-orphan-a',
      STARTNIGHT_C30_MODE: 'hold',
      STARTNIGHT_C30_TTL_MS: '5000',
      STARTNIGHT_C30_HOLD_MS: '800',
      STARTNIGHT_C30_CLAIM_MARKER: marker,
    });
    await waitForFile(marker);
    const second = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_OWNER: 'owner-orphan-b',
      STARTNIGHT_C30_MODE: 'run',
      STARTNIGHT_C30_TTL_MS: '5000',
    });
    const [a, b] = await Promise.all([first.done, second.done]);
    assert.equal(a.json?.ok, true, a.stderr);
    assert.equal(a.json?.toolCalls?.length, 1);
    assert.equal(b.json?.skipped, true);
    assert.equal(fixture.project.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
      .get(callId).status, 'succeeded');
    assert.equal(auditCount(fixture, 'recovery.toolcall'), 1);
  } finally {
    closeProject(fixture.project);
  }
});

test('C3.0-05：SQLite 写锁竞争有明确的 RECOVERY_BUSY 语义', async () => {
  const fixture = setup();
  try {
    const marker = path.join(fixture.root, 'db-lock.marker');
    const locker = spawnRecovery({
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_MODE: 'hold-db-lock',
      STARTNIGHT_C30_HOLD_MS: '1200',
      STARTNIGHT_C30_CLAIM_MARKER: marker,
    });
    await waitForFile(marker);
    fixture.project.db.exec('PRAGMA busy_timeout = 200;');
    assert.throws(
      () => fixture.recovery.recover(),
      (error) => error instanceof RecoveryError && error.code === 'RECOVERY_BUSY',
    );
    const done = await locker.done;
    assert.equal(done.json?.ok, true, done.stderr);
  } finally {
    closeProject(fixture.project);
  }
});


test('C3.0-SRC-39：两进程并发写审计后 hash chain 完整', async () => {
  const fixture = setup();
  try {
    const start = path.join(fixture.root, 'audit-start.marker');
    const common = {
      STARTNIGHT_C30_ROOT: fixture.root,
      STARTNIGHT_C30_MODE: 'audit',
      STARTNIGHT_C30_START_FILE: start,
      STARTNIGHT_C30_AUDIT_COUNT: '40',
    };
    const first = spawnRecovery({ ...common, STARTNIGHT_C30_OWNER: 'audit-a' });
    const second = spawnRecovery({ ...common, STARTNIGHT_C30_OWNER: 'audit-b' });
    writeFileSync(start, 'go');
    const [a, b] = await Promise.all([first.done, second.done]);
    assert.equal(a.json?.ok, true, a.stderr);
    assert.equal(b.json?.ok, true, b.stderr);
    const audit = new AuditLog({ db: fixture.project.db, projectId: fixture.project.projectId });
    const verified = audit.verify();
    assert.equal(verified.valid, true, JSON.stringify(verified));
    const count = fixture.project.db.prepare(
      "SELECT COUNT(*) AS count FROM audit_log WHERE action = 'audit.stress'",
    ).get().count;
    assert.equal(count, 80);
  } finally {
    closeProject(fixture.project);
  }
});
