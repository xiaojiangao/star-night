import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { FileLock } from '../src/core/file-lock.js';

test('file lock is exclusive, owner-checked and reclaims dead owners', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-file-lock-'));
  const file = path.join(root, 'migration.lock');
  try {
    const first = new FileLock(file);
    first.acquire('owner-a');
    assert.ok(existsSync(file));

    const second = new FileLock(file);
    assert.throws(
      () => second.acquire('owner-b', { waitMs: 20 }),
      (error) => error.code === 'LOCKED',
    );
    second.release('owner-b');
    assert.ok(existsSync(file));
    first.release('owner-a');
    assert.equal(existsSync(file), false);

    writeFileSync(file, JSON.stringify({ owner: 'dead', pid: 999_999, at: Date.now() }));
    const reclaimed = new FileLock(file);
    reclaimed.acquire('owner-c');
    assert.ok(existsSync(file));
    reclaimed.release('owner-c');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
