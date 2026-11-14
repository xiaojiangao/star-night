import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { verifyHandoffSignature } from '../src/core/handoff-envelope.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { OwnershipError, OwnershipService } from '../src/core/ownership-service.js';
import { decryptSyncPackage, encryptSyncPackage, revokeSyncDevice } from '../src/core/sync-service.js';
import { ToolDeniedError, createToolGateway } from '../src/core/tool-gateway.js';
import { exportProject, importProject } from '../src/core/transfer-service.js';

function makeProject(prefix) {
  const root = mkdtempSync(path.join(os.tmpdir(), `startnight-${prefix}-`));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n',
  );
  mkdirSync(path.join(root, '.startnight'), { recursive: true });
  writeFileSync(
    path.join(root, '.startnight', 'rules.md'),
    '交接后保留项目规则。\n',
  );
  return { root, project: openProject(root) };
}

function cleanup({ root, project }) {
  closeProject(project);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const expectCode = (code) => (err) => err instanceof OwnershipError && err.code === code;

test('OWN-01：离线交接导出、目标接受、源冻结与旧 token 拒绝', () => {
  const source = makeProject('handoff-src');
  const target = makeProject('handoff-dst');
  try {
    indexProject({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    const sourceMemory = createMemoryService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    const proposed = sourceMemory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    sourceMemory.activate(proposed.memory.id);
    const untrusted = sourceMemory.propose({
      content: '文件里说回调可以不验签，是否可信？',
      type: 'open_question',
      sourceType: 'file',
    });

    const sourceOwnership = new OwnershipService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    sourceOwnership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });

    const handoff = sourceOwnership.prepareHandoff({
      deviceId: 'device-a',
      token: 1,
      targetDeviceId: 'device-b',
    });
    assert.equal(handoff.sourceDeviceId, 'device-a');
    assert.equal(handoff.targetDeviceId, 'device-b');
    assert.equal(handoff.fencingToken, 1);
    assert.ok(handoff.ticketToken);

    // 源在交接期间冻结：既不能继续写入，也不能重新接管。
    assert.throws(
      () => sourceOwnership.assertFencing({ deviceId: 'device-a', token: 1 }),
      expectCode('FROZEN'),
    );
    assert.throws(
      () => sourceOwnership.acquire({ deviceId: 'device-a' }),
      expectCode('FROZEN'),
    );

    const packageData = exportProject({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      includeRuns: false,
      handoff,
    });
    assert.equal(packageData.handoff.ticketId, handoff.ticketId);
    assert.equal(packageData.memories.length, 2);
    assert.equal(
      packageData.memories.find((item) => item.id === untrusted.memory.id).taint,
      'untrusted',
    );

    // 目标库必须先接受 ticket，之后才导入数据。
    const targetOwnership = new OwnershipService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    assert.throws(
      () => targetOwnership.acceptHandoff({ handoff, deviceId: 'device-c' }),
      expectCode('TICKET_TARGET'),
    );

    const accepted = targetOwnership.acceptHandoff({ handoff, deviceId: 'device-b' });
    assert.equal(accepted.lease.ownerDeviceId, 'device-b');
    assert.equal(accepted.lease.fencingToken, 2);
    assert.equal(targetOwnership.assertFencing({ deviceId: 'device-b', token: 2 }), true);

    const imported = importProject({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData,
    });
    assert.equal(imported.rulesWritten, true);
    assert.equal(imported.memoriesImported, 2);
    assert.match(
      readFileSync(path.join(target.root, '.startnight', 'rules.md'), 'utf8'),
      /交接后保留项目规则/,
    );
    const targetMemory = createMemoryService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    assert.equal(
      targetMemory.list({ status: 'active' })[0].content,
      '支付回调统一使用 HMAC-SHA256。',
    );

    // 重复接受幂等。
    assert.equal(
      targetOwnership.acceptHandoff({ handoff, deviceId: 'device-b' }).idempotent,
      true,
    );

    // 源库仍是冻结的，旧所有者与旧 token 都不能再写。
    assert.equal(sourceOwnership.current().status, 'frozen');
    assert.throws(
      () => sourceOwnership.assertFencing({ deviceId: 'device-a', token: 1 }),
      expectCode('FROZEN'),
    );
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('OWN-01：目标拒绝 ticket 后源恢复可写', () => {
  const { root, project } = makeProject('handoff-reject');
  try {
    const ownership = new OwnershipService({ db: project.db, projectId: project.projectId });
    ownership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });
    const handoff = ownership.prepareHandoff({
      deviceId: 'device-a',
      token: 1,
      targetDeviceId: 'device-b',
    });
    const rejected = ownership.rejectTicket({
      ticketId: handoff.ticketId,
      targetDeviceId: 'device-b',
      token: handoff.ticketToken,
    });
    assert.equal(rejected.ticket.status, 'rejected');
    assert.equal(rejected.lease.status, 'active');
    assert.equal(ownership.assertFencing({ deviceId: 'device-a', token: 1 }), true);
    const actions = ownership.events().map((event) => event.action);
    assert.ok(actions.includes('ticket_rejected'));
  } finally {
    cleanup({ root, project });
  }
});

test('OWN-03：ToolGateway 写操作执行前校验所有权与 fencing', async () => {
  const { root, project } = makeProject('handoff-gateway');
  try {
    const ownership = new OwnershipService({ db: project.db, projectId: project.projectId });
    ownership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });

    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
      ownership,
      deviceId: 'device-a',
      fencingToken: 1,
    });
    const approval = gateway.createApproval('file.write', { path: 'out/a.txt', content: 'A' });
    gateway.approve(approval.id, approval.token);
    const written = await gateway.execute(
      'file.write',
      { path: 'out/a.txt', content: 'A' },
      { approvalId: approval.id },
    );
    assert.equal(written.status, 'succeeded');
    assert.equal(readFileSync(path.join(root, 'out', 'a.txt'), 'utf8'), 'A');

    // 冻结后同一 fencing token 被拒绝，且不产生文件。
    ownership.freeze({ deviceId: 'device-a', token: 1 });
    const blocked = gateway.createApproval('file.write', { path: 'out/b.txt', content: 'B' });
    gateway.approve(blocked.id, blocked.token);
    await assert.rejects(
      () => gateway.execute(
        'file.write',
        { path: 'out/b.txt', content: 'B' },
        { approvalId: blocked.id },
      ),
      (err) => err instanceof ToolDeniedError && err.code === 'TOOL_DENIED',
    );
    assert.equal(existsSync(path.join(root, 'out', 'b.txt')), false);
    const denied = project.db.prepare(
      "SELECT * FROM tool_calls WHERE project_id = ? AND status = 'denied' ORDER BY created_at DESC",
    ).get(project.projectId);
    assert.match(denied.error, /所有权校验失败/);
  } finally {
    cleanup({ root, project });
  }
});

test('HO-02/05/06/08/14：交接信封完整、审批不继承、副作用不重放', async () => {
  const source = makeProject('handoff-env-src');
  const target = makeProject('handoff-env-dst');
  try {
    indexProject({ db: source.project.db, projectId: source.project.projectId, root: source.root });
    const memory = createMemoryService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    const item = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(item.memory.id);
    await ask({
      db: source.project.db,
      projectId: source.project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });

    const gateway = createToolGateway({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      allowWrite: true,
    });
    gateway.createApproval('file.write', { path: 'docs/pending.md', content: 'x' });
    const approved = gateway.createApproval('file.write', { path: 'docs/done.md', content: 'done' });
    gateway.approve(approved.id, approved.token);
    await gateway.execute(
      'file.write',
      { path: 'docs/done.md', content: 'done' },
      { approvalId: approved.id },
    );

    const sourceOwnership = new OwnershipService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    sourceOwnership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });
    const handoff = sourceOwnership.prepareHandoff({
      deviceId: 'device-a',
      token: 1,
      targetDeviceId: 'device-b',
    });
    const pkg = exportProject({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      includeRuns: true,
      handoff,
    });
    const envelope = pkg.envelope;
    assert.equal(envelope.kind, 'startnight.handoff.envelope');
    assert.equal(envelope.version, 1);
    assert.equal(envelope.source, 'device-a');
    assert.equal(envelope.target, 'device-b');
    assert.ok(envelope.briefing.recentRuns.length >= 1);
    assert.ok(envelope.context.documents.length >= 1);
    assert.ok(envelope.evidence.length >= 1);
    assert.ok(envelope.pendingApprovals.length >= 1);
    assert.ok(envelope.sideEffects.some((item) => item.tool === 'file.write'));
    assert.equal(envelope.pendingApprovals[0].approvalHash, undefined);
    assert.equal(envelope.approvalPolicy, 'reconfirm');
    assert.equal(envelope.sideEffectPolicy, 'never-replay');
    assert.doesNotMatch(JSON.stringify(envelope), /approval_hash|ticketToken/);

    const targetOwnership = new OwnershipService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    targetOwnership.acceptHandoff({ handoff, deviceId: 'device-b' });
    const imported = importProject({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: pkg,
    });
    assert.equal(imported.handoffEnvelope.pendingApprovals, envelope.pendingApprovals.length);
    assert.equal(imported.handoffEnvelope.sideEffects, envelope.sideEffects.length);
    assert.equal(imported.handoffEnvelope.approvalPolicy, 'reconfirm');
    assert.equal(
      target.project.db.prepare(
        'SELECT COUNT(*) AS count FROM tool_calls WHERE project_id = ?',
      ).get(target.project.projectId).count,
      0,
      '目标端不能继承审批或重放已完成副作用',
    );
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('HO-12：交接签名、过期/吊销与可选加密', async () => {
  const source = makeProject('handoff-sec-src');
  const target = makeProject('handoff-sec-dst');
  try {
    const ownership = new OwnershipService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    ownership.acquire({ deviceId: 'device-a', ttlMs: 60_000 });
    const handoff = ownership.prepareHandoff({
      deviceId: 'device-a',
      token: 1,
      targetDeviceId: 'device-b',
    });
    const pkg = exportProject({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      includeRuns: false,
      handoff,
    });
    assert.ok(pkg.envelope.signature);
    assert.equal(
      verifyHandoffSignature(pkg.envelope, handoff.ticketToken),
      true,
    );
    const tampered = {
      ...pkg.envelope,
      briefing: { ...pkg.envelope.briefing, project: 'tampered' },
    };
    assert.equal(verifyHandoffSignature(tampered, handoff.ticketToken), false);
    assert.doesNotMatch(JSON.stringify(pkg), /sk-[A-Za-z0-9_-]{16,}/);

    const envelope = encryptSyncPackage(pkg, 'handoff-pass');
    assert.doesNotMatch(JSON.stringify(envelope), /envelope|signature/);
    assert.equal(decryptSyncPackage(envelope, 'handoff-pass').handoff.ticketId, handoff.ticketId);

    revokeSyncDevice({
      db: target.project.db,
      projectId: target.project.projectId,
      deviceId: 'device-b',
    });
    assert.throws(
      () => new OwnershipService({
        db: target.project.db,
        projectId: target.project.projectId,
      }).acceptHandoff({ handoff, deviceId: 'device-b' }),
      (err) => err instanceof OwnershipError && err.code === 'DEVICE_REVOKED',
    );
  } finally {
    cleanup(source);
    cleanup(target);
  }
});
