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

import { createProjectStore } from '../src/core/project-store.js';

test('DBW-01：同一项目只复用一个 DatabaseWriter 连接', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-dbw-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const store = createProjectStore();

  try {
    const first = store.acquire(root);
    const second = store.acquire(root);
    assert.equal(first.db, second.db, '并发请求必须共享同一个连接');
    assert.equal(first.refs, 2);

    store.release(first);
    store.release(second);
    assert.equal(first.refs, 0);

    store.closeIdle();
    const reopened = store.acquire(root);
    assert.notEqual(reopened.db, first.db, '空闲关闭后重新打开新连接');
    store.release(reopened);

    assert.deepEqual(store.roots(), [root]);
  } finally {
    store.closeAll();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
