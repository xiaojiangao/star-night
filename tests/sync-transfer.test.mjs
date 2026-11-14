import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import { createJobService } from '../src/core/job-service.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import {
  SyncError,
  exportProjectSync,
  importProjectSync,
} from '../src/core/sync-service.js';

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
    '同步后保留项目规则。\n',
  );
  return { root, project: openProject(root) };
}

function cleanup({ root, project }) {
  closeProject(project);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function seed({ root, project }) {
  indexProject({ db: project.db, projectId: project.projectId, root });
  const memory = createMemoryService({ db: project.db, projectId: project.projectId });
  const proposed = memory.propose({
    content: '支付回调统一使用 HMAC-SHA256。',
    type: 'decision',
    memKey: '支付回调验签',
  });
  memory.activate(proposed.memory.id);

  await ask({
    db: project.db,
    projectId: project.projectId,
    question: '支付回调怎么验签？',
    provider: new MockProvider(),
    model: 'mock',
  });

  const jobs = createJobService({ db: project.db, projectId: project.projectId });
  const parent = jobs.create({ kind: 'batch', lane: 'batch', payload: { step: 1 } });
  jobs.start(parent.job.id);
  jobs.complete(parent.job.id, {
    result: { ok: true },
    verification: { passed: true, checks: [{ name: 'batch', passed: true }] },
  });
  jobs.create({ kind: 'batch', lane: 'batch', payload: { step: 2 }, deps: [parent.job.id] });
  return { memory, parentId: parent.job.id };
}

test('SYNC-02：全量同步后项目 / 会话 / 记忆 / 任务 / 产物数量与 hash 一致', async () => {
  const source = makeProject('sync-src');
  const target = makeProject('sync-dst');
  try {
    const { memory } = await seed(source);

    const first = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    const second = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    assert.equal(first.digest, second.digest, '同一快照的 digest 必须稳定');
    assert.equal(first.kind, 'startnight.sync');
    assert.equal(first.counts.projects, 1);
    assert.equal(first.counts.memories, 1);
    assert.equal(first.counts.runs, 1);
    assert.equal(first.counts.sessions, 1);
    assert.equal(first.counts.tasks, 2);
    assert.equal(first.counts.artifacts, 1);
    assert.ok(first.counts.steps >= 4);
    assert.ok(first.counts.citations >= 1);
    assert.equal(first.files[0].path, 'docs/auth.md');
    assert.doesNotMatch(JSON.stringify(first), new RegExp(source.root.replace(/\\/g, '\\\\')));
    assert.equal(first.memories[0].content, '支付回调统一使用 HMAC-SHA256。');

    const imported = importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: first,
    });
    assert.equal(imported.memories, 1);
    assert.equal(imported.runs, 1);
    assert.equal(imported.tasks, 2);
    assert.equal(imported.artifacts, 1);
    assert.equal(imported.rulesWritten, true);
    assert.match(
      readFileSync(path.join(target.root, '.startnight', 'rules.md'), 'utf8'),
      /同步后保留项目规则/,
    );

    const after = exportProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
    });
    assert.equal(after.digest, first.digest, '同步后 digest 必须一致');
    assert.deepEqual(after.counts, first.counts);
    assert.equal(after.project.name, first.project.name);

    // 记忆全文检索在导入后可用。
    const targetMemory = createMemoryService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    assert.ok(targetMemory.retrieve('HMAC', { limit: 5 }).length >= 1);

    // 重复导入幂等。
    importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: first,
    });
    const again = exportProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
    });
    assert.equal(again.digest, first.digest);

    // 同步包防篡改。
    const tampered = {
      ...first,
      memories: [{ ...first.memories[0], content: '被篡改的记忆。' }],
    };
    assert.throws(
      () => importProjectSync({
        db: target.project.db,
        projectId: target.project.projectId,
        root: target.root,
        packageData: tampered,
      }),
      (err) => err instanceof SyncError && err.code === 'PACKAGE_DIGEST',
    );
    assert.equal(memory.list({ status: 'all' }).length, 1);
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('SYNC-03：按项目同步只带选中项目与依赖闭包，其他项目不出现', async () => {
  const source = makeProject('sync-scope-src');
  const target = makeProject('sync-scope-dst');
  try {
    const { parentId } = await seed(source);

    // 在同一个数据库里伪造第二个项目，验证导出按 projectId 隔离。
    const otherId = `other-${randomUUID()}`;
    const now = Date.now();
    source.project.db.prepare(`
      INSERT INTO projects (id, root, name, created_at) VALUES (?, ?, ?, ?)
    `).run(otherId, path.join(source.root, '..', 'other-project'), '其他项目', now);
    source.project.db.prepare(`
      INSERT INTO memories
        (id, scope, project_id, type, content, status, created_at, updated_at)
      VALUES (?, 'project', ?, 'fact', '其他项目的秘密记忆。', 'active', ?, ?)
    `).run(`other-memory-${randomUUID()}`, otherId, now, now);
    source.project.db.prepare(`
      INSERT INTO runs (id, project_id, question, status, started_at)
      VALUES (?, ?, '其他项目的问题', 'completed', ?)
    `).run(`other-run-${randomUUID()}`, otherId, now);
    source.project.db.prepare(`
      INSERT INTO jobs (id, project_id, kind, lane, status, created_at, updated_at)
      VALUES (?, ?, 'batch', 'batch', 'queued', ?, ?)
    `).run(`other-job-${randomUUID()}`, otherId, now, now);

    const pkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    assert.equal(pkg.counts.projects, 1);
    assert.equal(pkg.counts.memories, 1);
    assert.equal(pkg.counts.runs, 1);
    assert.equal(pkg.counts.tasks, 2);
    assert.doesNotMatch(JSON.stringify(pkg), /其他项目/);
    assert.doesNotMatch(JSON.stringify(pkg), /秘密记忆/);

    // 依赖闭包：会话引用的文件在清单里，任务依赖的父任务也在包内。
    const run = pkg.runs[0];
    assert.ok(run.citations.length >= 1);
    for (const citation of run.citations) {
      if (!citation.filePath) continue;
      assert.ok(
        pkg.files.some((file) => file.path === citation.filePath),
        `缺少引用依赖文件 ${citation.filePath}`,
      );
    }
    const child = pkg.jobs.find((job) => job.deps.includes(parentId));
    assert.ok(child, '子任务应该随父任务一起同步');
    assert.ok(pkg.jobs.some((job) => job.id === parentId));
    assert.ok(pkg.jobs.every((job) => !job.id.startsWith('other-job')));

    // 导入目标后，目标库中只有选中项目的内容。
    importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: pkg,
    });
    const targetPkg = exportProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
    });
    assert.equal(targetPkg.digest, pkg.digest);
    assert.doesNotMatch(JSON.stringify(targetPkg), /其他项目|秘密记忆/);

    // 请求不存在的项目被拒绝。
    assert.throws(
      () => exportProjectSync({
        db: source.project.db,
        projectId: `missing-${randomUUID()}`,
        root: source.root,
      }),
      (err) => err instanceof SyncError && err.code === 'PROJECT_NOT_FOUND',
    );
  } finally {
    cleanup(source);
    cleanup(target);
  }
});
