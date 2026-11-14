import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

test('R1.1-A API：创建备份、校验、恢复到新目录，并拒绝覆盖使用中的项目', async () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'startnight-backup-api-'));
  const root = path.join(workspace, 'project');
  const backupDir = path.join(workspace, 'backup');
  const restoredRoot = path.join(workspace, 'restored');
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\n内容\n');
  const seeded = openProject(root);
  seeded.db.prepare(`
    INSERT INTO memories (id, project_id, type, content, status, created_at, updated_at)
    VALUES ('m-api', ?, 'note', 'API 备份测试', 'active', ?, ?)
  `).run(seeded.projectId, Date.now(), Date.now());
  closeProject(seeded);

  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  try {
    const created = await requestJson(`${base}/api/backup`, {
      method: 'POST',
      body: JSON.stringify({ root, outputDir: backupDir }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.verified, true);
    assert.equal(created.data.manifest.counts.memories, 1);
    assert.ok(existsSync(path.join(backupDir, 'startnight.db')));

    const verified = await requestJson(
      `${base}/api/backup/verify?dir=${encodeURIComponent(backupDir)}`,
    );
    assert.equal(verified.response.status, 200);
    assert.equal(verified.data.valid, true);
    assert.equal(verified.data.inspected.counts.memories, 1);

    const noDir = await requestJson(`${base}/api/backup/verify`);
    assert.equal(noDir.response.status, 400);

    const active = await requestJson(`${base}/api/backup/restore`, {
      method: 'POST',
      body: JSON.stringify({ backupDir, targetRoot: root, force: true }),
    });
    assert.equal(active.response.status, 409);

    const restored = await requestJson(`${base}/api/backup/restore`, {
      method: 'POST',
      body: JSON.stringify({ backupDir, targetRoot: restoredRoot }),
    });
    assert.equal(restored.response.status, 200);
    assert.equal(restored.data.restored, true);
    assert.equal(restored.data.counts.memories, 1);

    const reopened = openProject(restoredRoot);
    try {
      assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM memories').get().n, 1);
      assert.equal(
        reopened.db.prepare('SELECT root FROM projects WHERE id = ?').get(seeded.projectId).root,
        path.resolve(restoredRoot),
      );
    } finally {
      closeProject(reopened);
    }
  } finally {
    await close(server);
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
