import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { SyncOutbox } from '../src/core/sync-outbox.js';

test('SYNC-01：记忆写入与 sync_ops 同事务，seq 单调，崩溃回滚不留半条', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-sync-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  try {
    const memory = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const sync = new SyncOutbox({
      db: project.db,
      projectId: project.projectId,
    });

    const created = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(created.memory.id);
    memory.forget(created.memory.id);

    const pending = sync.pending();
    assert.equal(pending.length, 3);
    assert.deepEqual(pending.map((op) => op.seq), [1, 2, 3]);
    assert.equal(pending[0].op, 'upsert');
    assert.equal(pending[0].entityType, 'memory');
    assert.equal(pending[0].payload.status, 'proposed');
    assert.equal(pending[1].payload.status, 'active');
    assert.equal(pending[2].payload.status, 'archived');

    sync.markSynced(pending[0].seq);
    assert.equal(sync.countPending(), 2);
    assert.deepEqual(sync.pending().map((op) => op.seq), [2, 3]);

    // A failed sync_ops insert must roll back the memory write.
    project.db.exec(`
      CREATE TRIGGER fail_sync BEFORE INSERT ON sync_ops
      BEGIN
        SELECT RAISE(ABORT, 'sync down');
      END;
    `);
    const before = project.db.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
    assert.throws(
      () => memory.propose({
        content: '这条记忆不应落库。',
        type: 'fact',
        memKey: '回滚测试',
      }),
      /sync down/,
    );
    const after = project.db.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
    assert.equal(after, before, 'sync op 失败时记忆必须回滚');
    project.db.exec('DROP TRIGGER fail_sync;');

    // The old memory is archived, so the same content can be proposed again;
    // this is a new upsert op, not a silent duplicate.
    const reproposed = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      memKey: '支付回调验签',
    });
    assert.equal(reproposed.duplicate, false);
    assert.equal(sync.countPending(), 3);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
