import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createWorldModelService, fileSubtype } from '../src/core/world-model.js';

const NOW = 1_700_000_000_000;

function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-world-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'a.js'), 'export function foo() {}\n');
  return root;
}

function seed(db, projectId) {
  db.prepare(`
    INSERT INTO files (id, project_id, rel_path, ext, size, mtime, hash, index_status)
    VALUES ('f1', ?, 'src/a.js', 'js', 24, ?, 'hash-f1', 'ready')
  `).run(projectId, NOW);

  db.prepare(`
    INSERT INTO code_symbols (id, file_id, name, kind, owner, line, end_line, source_kind)
    VALUES ('s1', 'f1', 'foo', 'function', 'a.js', 1, 1, 'production')
  `).run();

  db.prepare(`
    INSERT INTO documents
      (id, project_id, rel_path, kind, current_hash, size, mtime, created_at, updated_at)
    VALUES ('d1', ?, 'src/a.js', 'code', 'hash-f1', 24, ?, ?, ?)
  `).run(projectId, NOW, NOW, NOW);

  db.prepare(`
    INSERT INTO jobs (id, project_id, kind, lane, status, created_at, updated_at)
    VALUES ('j1', ?, 'index', 'index', 'done', ?, ?)
  `).run(projectId, NOW, NOW);

  db.prepare(`
    INSERT INTO todos (id, project_id, title, status, priority, created_at, updated_at)
    VALUES ('t1', ?, '核对按钮遮挡', 'open', 2, ?, ?)
  `).run(projectId, NOW, NOW);

  db.prepare(`
    INSERT INTO memories
      (id, project_id, type, content, sensitivity, evidence_status, status, created_at, updated_at)
    VALUES ('m1', ?, 'fact', '机构树被菜单栏遮挡', 'normal', 'verified', 'active', ?, ?)
  `).run(projectId, NOW, NOW);

  db.prepare(`
    INSERT INTO runs (id, project_id, question, model, status, started_at, finished_at)
    VALUES ('r1', ?, '菜单栏为什么挡住机构树？', 'mock', 'completed', ?, ?)
  `).run(projectId, NOW, NOW);

  db.prepare(`
    INSERT INTO citations (id, run_id, file_id, file_path, locator, quote, supported)
    VALUES ('c1', 'r1', 'f1', 'src/a.js', '1', 'export function foo() {}', 1)
  `).run();

  db.prepare(`
    INSERT INTO change_proposals
      (id, project_id, goal, target_file, status, proposal_json, created_at, updated_at)
    VALUES ('p1', ?, '调整菜单栏层级', 'src/a.js', 'draft', '{}', ?, ?)
  `).run(projectId, NOW, NOW);
}

function openSeeded() {
  const root = makeRoot();
  const project = openProject(root);
  seed(project.db, project.projectId);
  return { root, project };
}

function cleanup({ root, project }) {
  closeProject(project);
  rmSync(root, { recursive: true, force: true });
}

test('M1 对象模型：把现有表投影为统一对象，并保留来源', () => {
  const ctx = openSeeded();
  try {
    const service = createWorldModelService({ db: ctx.project.db, projectId: ctx.project.projectId });
    const snapshot = service.list({ limit: 200 });
    const types = new Set(snapshot.objects.map((o) => o.type));
    for (const type of ['project', 'file', 'document', 'symbol', 'job', 'todo', 'memory', 'run', 'citation', 'proposal']) {
      assert.ok(types.has(type), `缺少对象类型：${type}`);
    }

    const file = snapshot.objects.find((o) => o.id === 'file:f1');
    assert.equal(file.subtype, 'code');
    assert.equal(file.label, 'src/a.js');
    assert.deepEqual(file.source, { table: 'files', id: 'f1' });

    const has = (from, type, to) => snapshot.relations.some(
      (r) => r.from === from && r.type === type && r.to === to,
    );
    assert.ok(has('project:' + ctx.project.projectId, 'contains', 'file:f1'));
    assert.ok(has('file:f1', 'contains', 'symbol:s1'));
    assert.ok(has('citation:c1', 'cites', 'file:f1'));
    assert.ok(has('proposal:p1', 'targets', 'file:f1'));
    assert.ok(has('run:r1', 'contains', 'citation:c1'));
    assert.ok(snapshot.counts.file >= 1);
  } finally {
    cleanup(ctx);
  }
});

test('M1 对象模型：按类型过滤、数量上限与敏感记忆脱敏', () => {
  const ctx = openSeeded();
  try {
    const db = ctx.project.db;
    db.prepare(`
      INSERT INTO memories
        (id, project_id, type, content, sensitivity, evidence_status, status, created_at, updated_at)
      VALUES ('m2', ?, 'preference', '不要动生产配置', 'private', 'verified', 'active', ?, ?)
    `).run(ctx.project.projectId, NOW, NOW);

    const service = createWorldModelService({ db, projectId: ctx.project.projectId });
    const onlyFiles = service.list({ types: ['file'] });
    assert.deepEqual(new Set(onlyFiles.objects.map((o) => o.type)), new Set(['project', 'file']));

    const limited = service.list({ limit: 3 });
    assert.equal(limited.objects.length, 3);
    assert.equal(limited.truncated, true);
    assert.ok(limited.objects.some((o) => o.type === 'project'), '项目对象必须始终保留');

    const sensitive = service.list({ types: ['memory'] }).objects.find((o) => o.id === 'memory:m2');
    assert.match(sensitive.label, /^\[敏感记忆\]/);
    assert.ok(!sensitive.label.includes('生产配置'));
  } finally {
    cleanup(ctx);
  }
});

test('M1 对象模型：按 id 取对象与关系，未知 id 返回 null', () => {
  const ctx = openSeeded();
  try {
    const service = createWorldModelService({ db: ctx.project.db, projectId: ctx.project.projectId });
    const detail = service.get('file:f1');
    assert.equal(detail.object.id, 'file:f1');
    assert.ok(detail.relations.some((r) => r.type === 'cites' && r.to === 'file:f1'));
    assert.ok(detail.relations.some((r) => r.type === 'contains' && r.from === 'file:f1'));

    assert.equal(service.get('file:missing'), null);
    assert.equal(service.get('not-an-object-id'), null);
  } finally {
    cleanup(ctx);
  }
});

test('M1 对象模型：不同项目互相隔离', () => {
  const first = openSeeded();
  const secondRoot = makeRoot();
  const second = openProject(secondRoot);
  try {
    seed(second.db, second.projectId);
    const secondService = createWorldModelService({
      db: second.db,
      projectId: second.projectId,
    });
    const secondSnapshot = secondService.list();
    assert.ok(secondSnapshot.objects.every((o) => o.id !== 'project:' + first.project.projectId));
    assert.equal(
      secondSnapshot.objects.find((o) => o.id === 'file:f1').source.id,
      'f1',
    );
    const firstService = createWorldModelService({
      db: first.project.db,
      projectId: first.project.projectId,
    });
    assert.equal(firstService.list().projectId, first.project.projectId);
  } finally {
    closeProject(second);
    rmSync(secondRoot, { recursive: true, force: true });
    cleanup(first);
  }
});

test('M1 对象模型：文件类型分类', () => {
  assert.equal(fileSubtype('js'), 'code');
  assert.equal(fileSubtype('.tsx'), 'code');
  assert.equal(fileSubtype('md'), 'document');
  assert.equal(fileSubtype('csv'), 'dataset');
  assert.equal(fileSubtype('bin'), 'other');
});
