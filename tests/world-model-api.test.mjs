import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

async function getJson(url) {
  const response = await fetch(url);
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-world-api-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'a.js'), 'export function foo() {}\n');
  return root;
}

function seed(project) {
  const now = 1_700_000_000_000;
  const { db, projectId } = project;
  db.prepare(`
    INSERT INTO files (id, project_id, rel_path, ext, size, mtime, hash, index_status)
    VALUES ('f1', ?, 'src/a.js', 'js', 24, ?, 'hash-f1', 'ready')
  `).run(projectId, now);
  db.prepare(`
    INSERT INTO code_symbols (id, file_id, name, kind, line, source_kind)
    VALUES ('s1', 'f1', 'foo', 'function', 1, 'production')
  `).run();
  db.prepare(`
    INSERT INTO todos (id, project_id, title, status, priority, created_at, updated_at)
    VALUES ('t1', ?, '核对菜单栏遮挡', 'open', 1, ?, ?)
  `).run(projectId, now, now);
}

test('M1 world API：返回对象图、过滤与错误码', async () => {
  const root = makeRoot();
  const project = openProject(root);
  seed(project);
  closeProject(project);

  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const qs = `root=${encodeURIComponent(root)}`;
  try {
    const all = await getJson(`${base}/api/world/objects?${qs}`);
    assert.equal(all.response.status, 200);
    assert.equal(all.data.projectId.length > 0, true);
    const ids = all.data.objects.map((o) => o.id);
    assert.ok(ids.includes('project:' + all.data.projectId));
    assert.ok(ids.includes('file:f1'));
    assert.ok(ids.includes('symbol:s1'));
    assert.ok(ids.includes('todo:t1'));
    assert.ok(all.data.relations.some(
      (r) => r.from === 'file:f1' && r.type === 'contains' && r.to === 'symbol:s1',
    ));

    const filtered = await getJson(`${base}/api/world/objects?${qs}&types=file`);
    assert.equal(filtered.response.status, 200);
    assert.deepEqual(
      new Set(filtered.data.objects.map((o) => o.type)),
      new Set(['project', 'file']),
    );

    const detail = await getJson(`${base}/api/world/object?${qs}&id=file:f1`);
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.object.id, 'file:f1');
    assert.ok(detail.data.relations.length >= 1);

    const missing = await getJson(`${base}/api/world/object?${qs}&id=file:nope`);
    assert.equal(missing.response.status, 404);

    const noId = await getJson(`${base}/api/world/object?${qs}`);
    assert.equal(noId.response.status, 400);

    const badRoot = await getJson(`${base}/api/world/objects?root=${encodeURIComponent(path.join(root, 'nope'))}`);
    assert.equal(badRoot.response.status, 400);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});
