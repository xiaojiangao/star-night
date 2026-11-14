import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { createMemoryService } from '../src/core/memory-service.js';
import { MessageBus } from '../src/core/message-bus.js';
import { enqueueOutboxEvent } from '../src/core/outbox.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import {
  decryptSyncPackage,
  encryptSyncPackage,
  exportProjectSync,
  importProjectSync,
  markSyncTombstone,
  revokeSyncDevice,
} from '../src/core/sync-service.js';
import {
  completeSyncTransfer,
  putSyncChunk,
  resumeSyncTransfer,
  startSyncTransfer,
} from '../src/core/sync-transfer.js';

function makeProject(prefix) {
  const root = mkdtempSync(path.join(os.tmpdir(), `startnight-${prefix}-`));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n',
  );
  return { root, project: openProject(root) };
}

function cleanup({ root, project }) {
  closeProject(project);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

test('SYNC-06：同步包不含数据库 / chunk / 向量，新机重建后引用可解析', async () => {
  const source = makeProject('sync06-src');
  const target = makeProject('sync06-dst');
  try {
    indexProject({ db: source.project.db, projectId: source.project.projectId, root: source.root });
    const memory = createMemoryService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    const proposed = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(proposed.memory.id);
    const result = await ask({
      db: source.project.db,
      projectId: source.project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    const pkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    const serialized = JSON.stringify(pkg);
    assert.doesNotMatch(serialized, /"chunks"|"chunk_vectors"|"embeddings"|\.db"|startnight\.db/i);
    assert.doesNotMatch(serialized, /chunk_vectors|content_hash/);
    assert.ok(pkg.files.every((file) => file.path && file.hash));
    assert.doesNotMatch(serialized, new RegExp(source.root.replace(/\\/g, '\\\\')));

    // 目标机只有源文件；导入后重建索引，原引用仍能定位到文件和 quote。
    writeFileSync(
      path.join(target.root, 'docs', 'auth.md'),
      readFileSync(path.join(source.root, 'docs', 'auth.md')),
    );
    importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: pkg,
    });
    indexProject({ db: target.project.db, projectId: target.project.projectId, root: target.root });
    const citation = result.citations.find((item) => item.file === 'docs/auth.md');
    assert.ok(citation);
    const rebuilt = target.project.db.prepare(`
      SELECT c.content, c.start_line, c.end_line, f.rel_path
      FROM chunks c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND f.rel_path = ?
    `).all(target.project.projectId, citation.file);
    assert.ok(rebuilt.length >= 1);
    assert.ok(rebuilt.some((row) => row.content.includes('HMAC-SHA256')));
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('SYNC-09：断网期间的写入在重连后幂等续传，不重复应用', () => {
  const source = makeProject('sync09');
  try {
    const bus = new MessageBus({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    const received = [];
    bus.subscribe((event) => {
      if (event.type === 'offline.write') received.push(event);
    });
    enqueueOutboxEvent(source.project.db, {
      projectId: source.project.projectId,
      topic: 'offline.write',
      payload: { runId: 'offline', opId: 'op-1' },
    });
    enqueueOutboxEvent(source.project.db, {
      projectId: source.project.projectId,
      topic: 'offline.write',
      payload: { runId: 'offline', opId: 'op-2' },
    });
    assert.equal(
      source.project.db.prepare(
        "SELECT COUNT(*) AS count FROM outbox_events WHERE status = 'pending'",
      ).get().count,
      2,
      '断网期间事件留在 outbox',
    );

    assert.equal(bus.relayPending(), 2);
    assert.equal(received.length, 2);
    assert.equal(bus.relayPending(), 0);
    assert.equal(received.length, 2);

    // 模拟错误重置 pending：event_key 去重后不会再次通知。
    source.project.db.prepare(
      "UPDATE outbox_events SET status = 'pending', published_at = NULL WHERE topic = 'offline.write'",
    ).run();
    assert.equal(bus.relayPending(), 0);
    assert.equal(received.length, 2);
    assert.equal(
      source.project.db.prepare(
        "SELECT COUNT(*) AS count FROM bus_events WHERE type = 'offline.write'",
      ).get().count,
      2,
    );
  } finally {
    cleanup(source);
  }
});

test('SYNC-04/05：最近 7 天与单实体同步，只带依赖闭包并显示清单', async () => {
  const source = makeProject('sync04');
  try {
    const memory = createMemoryService({
      db: source.project.db,
      projectId: source.project.projectId,
    });
    const old = memory.propose({ content: '旧记忆：很早以前。', type: 'fact', memKey: 'old' });
    memory.activate(old.memory.id);
    const recent = memory.propose({ content: '新记忆：最近结论。', type: 'fact', memKey: 'new' });
    memory.activate(recent.memory.id);
    const oldTime = Date.now() - 30 * 24 * 60 * 60 * 1000;
    source.project.db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?')
      .run(oldTime, old.memory.id);

    indexProject({ db: source.project.db, projectId: source.project.projectId, root: source.root });
    const run = await ask({
      db: source.project.db,
      projectId: source.project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    const recentPkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      recentDays: 7,
    });
    assert.equal(recentPkg.selection.mode, 'recent');
    assert.equal(recentPkg.memories.length, 1);
    assert.equal(recentPkg.memories[0].id, recent.memory.id);
    assert.ok(recentPkg.selection.counts.memories >= 1);

    const single = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      entity: { type: 'run', id: run.runId },
    });
    assert.equal(single.selection.mode, 'entity');
    assert.equal(single.runs.length, 1);
    assert.equal(single.runs[0].run.id, run.runId);
    assert.equal(single.memories.length, 0);
    assert.ok(single.files.length >= 1, '单条会话应带引用依赖文件');

    const missing = () => exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      entity: { type: 'run', id: 'missing-run' },
    });
    assert.throws(missing, /找不到要同步的实体/);
  } finally {
    cleanup(source);
  }
});

test('SYNC-07：冲突进入 sync_conflicts，不静默覆盖；remote-wins 才覆盖', () => {
  const source = makeProject('sync07-src');
  const target = makeProject('sync07-dst');
  try {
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
    const first = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: first,
    });

    source.project.db.prepare('UPDATE memories SET content = ?, updated_at = ? WHERE id = ?')
      .run('支付回调改用 RSA 验签。', Date.now() + 1000, item.memory.id);
    const second = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    const conflicted = importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: second,
    });
    assert.equal(conflicted.conflicts, 1);
    const targetMemory = createMemoryService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    assert.equal(targetMemory.get(item.memory.id).content, '支付回调统一使用 HMAC-SHA256。');
    const conflicts = target.project.db.prepare(
      'SELECT * FROM sync_conflicts WHERE project_id = ?',
    ).all(target.project.projectId);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].entity_type, 'memory');

    const forced = importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: second,
      policy: 'remote-wins',
    });
    assert.equal(forced.conflicts, 0);
    assert.equal(targetMemory.get(item.memory.id).content, '支付回调改用 RSA 验签。');
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('SYNC-08/11/12：删除不复活、同步包加密、吊销设备拒绝导入', async () => {
  const source = makeProject('sync08-src');
  const target = makeProject('sync08-dst');
  try {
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
    const pkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      deviceId: 'device-a',
    });
    markSyncTombstone({
      db: source.project.db,
      projectId: source.project.projectId,
      entityType: 'memory',
      entityId: item.memory.id,
      deviceId: 'device-a',
    });
    const deletedPkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    assert.equal(deletedPkg.tombstones.length, 1);
    const skipped = importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: deletedPkg,
    });
    assert.equal(skipped.tombstoneSkipped, 1);
    assert.equal(
      createMemoryService({ db: target.project.db, projectId: target.project.projectId })
        .get(item.memory.id),
      null,
    );
    const resurrected = importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: deletedPkg,
      resurrect: true,
    });
    assert.equal(resurrected.tombstoneSkipped, 0);
    assert.ok(createMemoryService({
      db: target.project.db,
      projectId: target.project.projectId,
    }).get(item.memory.id));

    const envelope = encryptSyncPackage(pkg, 'correct horse');
    assert.equal(envelope.kind, 'startnight.sync.encrypted');
    assert.doesNotMatch(JSON.stringify(envelope), /HMAC-SHA256/);
    assert.equal(decryptSyncPackage(envelope, 'correct horse').digest, pkg.digest);
    assert.throws(
      () => decryptSyncPackage(envelope, 'wrong pass'),
      /解密失败/,
    );

    revokeSyncDevice({
      db: target.project.db,
      projectId: target.project.projectId,
      deviceId: 'device-b',
    });
    assert.throws(
      () => importProjectSync({
        db: target.project.db,
        projectId: target.project.projectId,
        root: target.root,
        packageData: pkg,
        deviceId: 'device-b',
      }),
      /吊销/,
    );
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('SYNC-13：分块传输可断点续传，整包 hash 校验失败删除临时文件', async () => {
  const source = makeProject('sync13');
  const outRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-transfer-'));
  try {
    const data = Buffer.alloc(1024 * 1024 + 123, 'a');
    for (let index = 0; index < data.length; index += 1) {
      data[index] = index % 251;
    }
    const hash = createHash('sha256').update(data).digest('hex');
    const transfer = startSyncTransfer({
      db: source.project.db,
      projectId: source.project.projectId,
      filename: 'artifact.bin',
      totalSize: data.length,
      chunkSize: 256 * 1024,
      hash,
    });
    assert.equal(transfer.totalChunks, 5);

    // 模拟断线：先传 0/2/4，再查询缺失的 1/3。
    for (const index of [0, 2, 4]) {
      putSyncChunk({
        db: source.project.db,
        transferId: transfer.id,
        index,
        data: data.subarray(index * transfer.chunkSize, Math.min(data.length, (index + 1) * transfer.chunkSize)),
      });
    }
    const resume = resumeSyncTransfer({ db: source.project.db, transferId: transfer.id });
    assert.deepEqual(resume.missing, [1, 3]);
    for (const index of resume.missing) {
      putSyncChunk({
        db: source.project.db,
        transferId: transfer.id,
        index,
        data: data.subarray(index * transfer.chunkSize, Math.min(data.length, (index + 1) * transfer.chunkSize)),
      });
    }
    assert.deepEqual(
      resumeSyncTransfer({ db: source.project.db, transferId: transfer.id }).missing,
      [],
    );

    const outputPath = path.join(outRoot, 'artifact.bin');
    assert.throws(
      () => completeSyncTransfer({
        db: source.project.db,
        transferId: transfer.id,
        outputPath,
        expectedHash: '0'.repeat(64),
      }),
      /hash 校验失败/,
    );
    assert.equal(existsSync(outputPath), false, 'hash 失败必须删除临时文件');

    const done = completeSyncTransfer({
      db: source.project.db,
      transferId: transfer.id,
      outputPath,
      expectedHash: hash,
    });
    assert.equal(done.size, data.length);
    assert.equal(done.hash, hash);
    assert.equal(readFileSync(outputPath).equals(data), true);
  } finally {
    cleanup(source);
    rmSync(outRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
