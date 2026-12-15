import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SCHEMA_VERSION,
  closeProject,
  openProject,
} from '../src/core/db.js';

test('M0-B：迁移只应用一次，启动时恢复中断的 Run / Agent / Job', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-migrations-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');

  try {
    const first = openProject(root);
    const versions = first.db.prepare(
      'SELECT version FROM schema_migrations ORDER BY version',
    ).all().map((row) => row.version);
    assert.deepEqual(versions, Array.from({ length: SCHEMA_VERSION }, (_, index) => index + 1));
    const runColumns = first.db.prepare('PRAGMA table_info(runs)').all().map((row) => row.name);
    assert.ok(runColumns.includes('verify_spec'));
    const agentRunColumns = first.db.prepare('PRAGMA table_info(agent_runs)').all().map((row) => row.name);
    for (const column of ['question', 'answer', 'model', 'provider']) {
      assert.ok(agentRunColumns.includes(column), `agent_runs 缺少 ${column}`);
    }
    const jobColumns = first.db.prepare('PRAGMA table_info(jobs)').all().map((row) => row.name);
    for (const column of ['deps', 'timeout_ms', 'idempotency_key', 'verification']) {
      assert.ok(jobColumns.includes(column), `jobs 缺少 ${column}`);
    }
    const toolColumns = first.db.prepare('PRAGMA table_info(tool_calls)').all().map((row) => row.name);
    for (const column of ['approval_identity', 'approval_device_id', 'reconcile_hash']) {
      assert.ok(toolColumns.includes(column), `tool_calls 缺少 ${column}`);
    }
    const memoryColumns = first.db.prepare('PRAGMA table_info(memories)').all().map((row) => row.name);
    assert.ok(memoryColumns.includes('taint'), 'memories 缺少 taint');

    const runId = randomUUID();
    first.db.prepare(`
      INSERT INTO runs (id, project_id, question, status, started_at)
      VALUES (?, ?, '崩溃前的问题', 'running', ?)
    `).run(runId, first.projectId, Date.now());
    const agentId = randomUUID();
    first.db.prepare(`
      INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
      VALUES (?, ?, 'query', 'running', ?)
    `).run(agentId, first.projectId, Date.now());
    const jobId = randomUUID();
    first.db.prepare(`
      INSERT INTO jobs (id, project_id, kind, lane, status, created_at, updated_at)
      VALUES (?, ?, 'index', 'index', 'running', ?, ?)
    `).run(jobId, first.projectId, Date.now(), Date.now());
    closeProject(first);

    const reopened = openProject(root);
    try {
      const run = reopened.db.prepare('SELECT status FROM runs WHERE id = ?').get(runId);
      const agent = reopened.db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(agentId);
      const job = reopened.db.prepare('SELECT status FROM jobs WHERE id = ?').get(jobId);
      assert.equal(run.status, 'interrupted');
      assert.equal(agent.status, 'failed');
      assert.equal(job.status, 'interrupted');
    } finally {
      closeProject(reopened);
    }

    const again = openProject(root);
    try {
      const run = again.db.prepare('SELECT status FROM runs WHERE id = ?').get(runId);
      assert.equal(run.status, 'interrupted', '第二次打开不应重复迁移或改写终态');
    } finally {
      closeProject(again);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
