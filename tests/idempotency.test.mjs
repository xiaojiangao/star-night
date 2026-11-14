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
import { withIdempotency } from '../src/core/idempotency.js';

test('DBW-03：同一 requestId 的写入只执行一次', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-idem-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  try {
    let calls = 0;
    const first = withIdempotency({
      db: project.db,
      projectId: project.projectId,
      requestId: 'req-1',
      operation: 'memory:remember',
    }, () => {
      calls += 1;
      return { id: 'memory-1', ok: true };
    });
    assert.deepEqual(first, { id: 'memory-1', ok: true });
    assert.equal(calls, 1);

    const second = withIdempotency({
      db: project.db,
      projectId: project.projectId,
      requestId: 'req-1',
      operation: 'memory:remember',
    }, () => {
      calls += 1;
      return { id: 'memory-2', ok: true };
    });
    assert.equal(second.id, 'memory-1');
    assert.equal(second.idempotentReplay, true);
    assert.equal(calls, 1, '重试不能再执行写函数');

    assert.throws(
      () => withIdempotency({
        db: project.db,
        projectId: project.projectId,
        requestId: 'req-1',
        operation: 'memory:forget',
      }, () => ({ ok: true })),
      /不能复用/,
    );

    let noIdCalls = 0;
    const run = () => withIdempotency({
      db: project.db,
      projectId: project.projectId,
    }, () => {
      noIdCalls += 1;
      return { ok: true };
    });
    run();
    run();
    assert.equal(noIdCalls, 2, '没有 requestId 时保持非幂等语义');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
