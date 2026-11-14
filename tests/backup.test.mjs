import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  closeProject,
  inspectDatabaseFile,
  openProject,
} from '../src/core/db.js';
import {
  BackupError,
  createProjectBackup,
  restoreProjectBackup,
  verifyProjectBackup,
} from '../src/core/backup-service.js';

function tempDir(prefix) {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function seedProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# 支付回调验签\n\n使用 HMAC-SHA256。\n');
  const project = openProject(root);
  const projectId = project.projectId;
  const now = Date.now();
  const fileId = randomUUID();
  const chunkId = randomUUID();
  const runId = randomUUID();
  const memoryId = randomUUID();

  project.db.prepare(`
    INSERT INTO files (id, project_id, rel_path, ext, size, mtime, hash, index_status, collection_id, display_path)
    VALUES (?, ?, 'docs/a.md', '.md', 40, ?, 'file-hash', 'ready', ?, 'docs/a.md')
  `).run(fileId, projectId, now, projectId);
  project.db.prepare(`
    INSERT INTO chunks (id, file_id, ordinal, kind, heading, start_line, end_line, content, token_count)
    VALUES (?, ?, 0, 'markdown', '支付回调验签', 1, 3, '使用 HMAC-SHA256 验签。', 12)
  `).run(chunkId, fileId);
  project.db.prepare(`
    INSERT INTO chunk_vectors (chunk_id, model, dim, vector, updated_at)
    VALUES (?, 'hash', 3, ?, ?)
  `).run(chunkId, Buffer.from([1, 2, 3]), now);
  project.db.prepare(`
    INSERT INTO memories (id, project_id, type, mem_key, content, status, created_at, updated_at)
    VALUES (?, ?, 'decision', 'pay-sign', '支付回调使用 HMAC-SHA256 验签', 'active', ?, ?)
  `).run(memoryId, projectId, now, now);
  project.db.prepare(`
    INSERT INTO runs (id, project_id, question, status, started_at, finished_at)
    VALUES (?, ?, '支付回调怎么验签？', 'done', ?, ?)
  `).run(runId, projectId, now, now);
  project.db.prepare(`
    INSERT INTO citations (id, run_id, chunk_id, file_id, file_path, locator, quote, supported)
    VALUES (?, ?, ?, ?, 'docs/a.md', 'L1-L3', '使用 HMAC-SHA256 验签。', 1)
  `).run(randomUUID(), runId, chunkId, fileId);
  project.db.prepare(`
    INSERT INTO jobs (id, project_id, kind, lane, status, created_at, updated_at)
    VALUES (?, ?, 'index', 'index', 'done', ?, ?)
  `).run(randomUUID(), projectId, now, now);
  project.db.prepare(`
    INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at)
    VALUES (?, ?, ?, 'search', 'done', 'allow', ?)
  `).run(randomUUID(), projectId, runId, now);
  project.db.prepare(`
    INSERT INTO agent_runs (id, project_id, run_id, root_agent, status, created_at)
    VALUES (?, ?, ?, 'query', 'done', ?)
  `).run(randomUUID(), projectId, runId, now);
  project.db.prepare(`
    INSERT INTO clarifications (id, project_id, question, card, status, created_at)
    VALUES (?, ?, '范围？', '{}', 'answered', ?)
  `).run(randomUUID(), projectId, now);
  writeFileSync(path.join(root, '.startnight', 'rules.md'), '# 项目规则\n\n回答必须引用证据。\n');
  closeProject(project);
  return { projectId, fileId, chunkId, runId, memoryId };
}

function readProject(root) {
  return openProject(root);
}

test('R1.1-A：备份是一致的 SQLite 快照，可校验并恢复到新目录', () => {
  const workspace = tempDir('startnight-backup-');
  const root = path.join(workspace, 'project');
  const backupDir = path.join(workspace, 'backup');
  const restoredRoot = path.join(workspace, 'restored');
  mkdirSync(root, { recursive: true });
  const seeded = seedProject(root);

  try {
    const project = readProject(root);
    let backup;
    try {
      backup = createProjectBackup({
        db: project.db,
        projectId: project.projectId,
        root,
        outputDir: backupDir,
      });
    } finally {
      closeProject(project);
    }

    assert.equal(backup.verified, true);
    assert.equal(backup.manifest.sourceFilesIncluded, false);
    assert.equal(backup.manifest.providerConfigIncluded, false);
    assert.ok(!existsSync(path.join(backupDir, 'docs')), '源文件不进入备份');
    assert.ok(!existsSync(path.join(backupDir, '.startnight')), '备份目录不嵌套状态目录');
    assert.equal(backup.manifest.checksums['startnight.db'], sha256(path.join(backupDir, 'startnight.db')));
    assert.equal(backup.manifest.counts.memories, 1);
    assert.equal(backup.manifest.counts.citations, 1);

    const verified = verifyProjectBackup({ backupDir });
    assert.equal(verified.valid, true);
    assert.equal(verified.manifest.project.id, seeded.projectId);
    assert.equal(verified.manifest.counts.runs, 1);

    const restored = restoreProjectBackup({ backupDir, targetRoot: restoredRoot });
    assert.equal(restored.restored, true);
    assert.equal(restored.projectId, seeded.projectId);
    assert.equal(restored.targetRoot, path.resolve(restoredRoot));
    assert.ok(!existsSync(path.join(restoredRoot, 'docs', 'a.md')), '恢复不复制源文件');

    const reopened = readProject(restoredRoot);
    try {
      assert.equal(reopened.db.prepare('SELECT root FROM projects WHERE id = ?').get(seeded.projectId).root, path.resolve(restoredRoot));
      assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM memories WHERE id = ?').get(seeded.memoryId).n, 1);
      assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM citations WHERE run_id = ?').get(seeded.runId).n, 1);
      assert.equal(reopened.db.prepare('SELECT COUNT(*) AS n FROM chunk_vectors WHERE chunk_id = ?').get(seeded.chunkId).n, 1);
      assert.equal(
        readFileSync(path.join(restoredRoot, '.startnight', 'rules.md'), 'utf8'),
        '# 项目规则\n\n回答必须引用证据。\n',
      );
      const inspected = inspectDatabaseFile(reopened.dbPath);
      assert.equal(inspected.schemaVersion, backup.manifest.appSchemaVersion);
      assert.deepEqual(inspected.counts, backup.manifest.counts);
    } finally {
      closeProject(reopened);
    }
  } finally {
    cleanup(workspace);
  }
});

test('R1.1-A：备份被篡改时拒绝恢复', () => {
  const workspace = tempDir('startnight-backup-tamper-');
  const root = path.join(workspace, 'project');
  const backupDir = path.join(workspace, 'backup');
  const tampered = path.join(workspace, 'tampered');
  mkdirSync(root, { recursive: true });
  seedProject(root);

  try {
    const project = readProject(root);
    try {
      createProjectBackup({ db: project.db, projectId: project.projectId, root, outputDir: backupDir });
    } finally {
      closeProject(project);
    }

    cpSync(backupDir, tampered, { recursive: true });
    appendFileSync(path.join(tampered, 'rules.md'), '\n被篡改\n');
    assert.throws(
      () => verifyProjectBackup({ backupDir: tampered }),
      (err) => err instanceof BackupError && err.code === 'CHECKSUM_MISMATCH',
    );

    const target = path.join(workspace, 'tampered-target');
    assert.throws(
      () => restoreProjectBackup({ backupDir: tampered, targetRoot: target }),
      (err) => err instanceof BackupError && err.code === 'CHECKSUM_MISMATCH',
    );
    assert.ok(!existsSync(path.join(target, '.startnight', 'startnight.db')));
  } finally {
    cleanup(workspace);
  }
});

test('R1.1-A：恢复失败时回滚到原有 .startnight，不留下半恢复目录', () => {
  const workspace = tempDir('startnight-restore-rollback-');
  const root = path.join(workspace, 'project');
  const badBackup = path.join(workspace, 'bad-backup');
  mkdirSync(root, { recursive: true });
  seedProject(root);

  try {
    mkdirSync(badBackup, { recursive: true });
    const badDb = path.join(badBackup, 'startnight.db');
    const raw = new DatabaseSync(badDb);
    try {
      raw.exec(`
        CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
        CREATE TABLE projects (
          id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL
        );
      `);
    } finally {
      raw.close();
    }
    writeFileSync(path.join(badBackup, 'manifest.json'), `${JSON.stringify({
      schemaVersion: 1,
      appSchemaVersion: 30,
      createdAt: Date.now(),
      project: { id: 'missing', name: 'bad', rootName: 'bad' },
      sourceFilesIncluded: false,
      indexIncluded: true,
      providerConfigIncluded: false,
      checksums: { 'startnight.db': sha256(badDb) },
      counts: {},
    }, null, 2)}\n`);

    const project = readProject(root);
    const before = inspectDatabaseFile(project.dbPath);
    closeProject(project);

    assert.throws(
      () => restoreProjectBackup({ backupDir: badBackup, targetRoot: root, force: true }),
      /没有项目记录/,
    );

    const after = readProject(root);
    try {
      assert.equal(after.db.prepare('SELECT COUNT(*) AS n FROM memories').get().n, before.counts.memories);
      assert.equal(after.db.prepare('SELECT COUNT(*) AS n FROM runs').get().n, before.counts.runs);
      assert.ok(after.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get());
    } finally {
      closeProject(after);
    }
    assert.ok(
      !readdirSync(root).some((name) => name.startsWith('.startnight.before-restore-')),
      '回滚成功后不应遗留暂存目录',
    );
  } finally {
    cleanup(workspace);
  }
});

test('R1.1-A：迁移失败自动回滚到迁移前快照，原数据可重新打开', () => {
  const workspace = tempDir('startnight-migration-rollback-');
  const root = path.join(workspace, 'project');
  mkdirSync(root, { recursive: true });
  const seeded = seedProject(root);

  try {
    const raw = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    try {
      raw.exec(`
        DELETE FROM schema_migrations WHERE version >= 29;
        DROP TABLE IF EXISTS reminders;
        DROP TABLE IF EXISTS todos;
        CREATE VIEW todos AS SELECT 1 AS x;
      `);
    } finally {
      raw.close();
    }

    let failure = null;
    try {
      openProject(root);
    } catch (err) {
      failure = err;
    }
    assert.ok(failure, '迁移应失败');
    assert.equal(failure.migrationFromVersion, 28);
    assert.equal(failure.migrationRolledBack, true);
    assert.ok(existsSync(failure.migrationSnapshot), '应保留迁移前快照');

    const restored = inspectDatabaseFile(path.join(root, '.startnight', 'startnight.db'));
    assert.equal(restored.valid, true);
    assert.equal(restored.schemaVersion, 28);
    assert.equal(restored.counts.memories, 1);
    assert.equal(restored.counts.citations, 1);

    const verifyRaw = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'), { readOnly: true });
    try {
      assert.equal(
        verifyRaw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'reminders'").get().n,
        0,
        '失败迁移创建的表必须回滚',
      );
      assert.equal(
        verifyRaw.prepare('SELECT COUNT(*) AS n FROM memories WHERE id = ?').get(seeded.memoryId).n,
        1,
      );
    } finally {
      verifyRaw.close();
    }
  } finally {
    cleanup(workspace);
  }
});
