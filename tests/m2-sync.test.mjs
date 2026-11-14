import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
import { exportProjectSync, importProjectSync } from '../src/core/sync-service.js';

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
