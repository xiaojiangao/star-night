import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openProject, closeProject } from '../src/core/db.js';

function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-p0-migrations-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return root;
}

test('migration 57 adds observations, acceptances, agent outcome columns', () => {
  const root = makeRoot();
  const project = openProject(root);
  try {
    const tables = project.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all().map((row) => row.name);
    assert.ok(tables.includes('agent_tool_observations'));
    assert.ok(tables.includes('agent_run_acceptances'));

    const agentColumns = project.db.prepare('PRAGMA table_info(agent_runs)')
      .all().map((row) => row.name);
    assert.ok(agentColumns.includes('outcome'));
    assert.ok(agentColumns.includes('verification'));
    assert.ok(agentColumns.includes('technical_verification'));

    const outboxColumns = project.db.prepare('PRAGMA table_info(outbox_events)')
      .all().map((row) => row.name);
    assert.ok(outboxColumns.includes('dedupe_key'));
    assert.ok(tables.includes('bus_event_consumptions'));

    project.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
      VALUES (?, ?, ?, 'accepted', 'local-user', ?)
    `).run('accept-1', project.projectId, 'run-1', Date.now());

    assert.throws(
      () => project.db.prepare(
        "UPDATE agent_run_acceptances SET decision = 'rejected' WHERE id = 'accept-1'",
      ).run(),
      /append-only/,
    );
    assert.throws(
      () => project.db.prepare(
        "DELETE FROM agent_run_acceptances WHERE id = 'accept-1'",
      ).run(),
      /append-only/,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});
