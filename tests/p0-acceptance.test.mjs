import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import {
  AgentRunAcceptanceError,
  createAgentRunAcceptanceService,
} from '../src/core/agent-run-acceptance-service.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-acceptance-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const service = createAgentRunAcceptanceService({
    db: project.db,
    projectId: project.projectId,
  });
  return {
    root,
    project,
    db: project.db,
    service,
    seedRun(agentRunId, status = 'done') {
      project.db.prepare(`
        INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
        VALUES (?, ?, 'query', ?, ?)
      `).run(agentRunId, project.projectId, status, Date.now());
    },
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('acceptance is append-only and scoped to the run identity', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const saved = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      note: 'looks good',
      identity: 'local-user',
      deviceId: 'dev-1',
    });
    assert.equal(saved.decision, 'accepted');
    assert.equal(fixture.service.latest('run-1').id, saved.id);
    assert.throws(
      () => fixture.db.prepare(
        "UPDATE agent_run_acceptances SET decision = 'rejected' WHERE id = ?",
      ).run(saved.id),
      /append-only/,
    );
  } finally {
    fixture.close();
  }
});

test('acceptance is rejected while the run is still running or waiting', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-running', 'running');
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'run-running',
        decision: 'accepted',
        identity: 'local-user',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'AGENT_RUN_NOT_TERMINAL',
    );
  } finally {
    fixture.close();
  }
});

test('acceptance idempotency key replays the existing decision', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    const first = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
      idempotencyKey: 'accept-key-1',
    });
    const second = fixture.service.record({
      agentRunId: 'run-1',
      decision: 'rejected',
      identity: 'local-user',
      idempotencyKey: 'accept-key-1',
    });
    assert.equal(second.id, first.id);
    assert.equal(second.decision, 'accepted');
    assert.equal(fixture.service.list('run-1').length, 1);
  } finally {
    fixture.close();
  }
});

test('acceptance rejects an unknown run and a missing identity', () => {
  const fixture = makeProject();
  try {
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'missing-run',
        decision: 'accepted',
        identity: 'local-user',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'AGENT_RUN_NOT_FOUND',
    );
    fixture.seedRun('run-1');
    assert.throws(
      () => fixture.service.record({
        agentRunId: 'run-1',
        decision: 'accepted',
        identity: '',
      }),
      (error) => error instanceof AgentRunAcceptanceError
        && error.code === 'ACCEPTANCE_IDENTITY_REQUIRED',
    );
  } finally {
    fixture.close();
  }
});

test('acceptance from another project is not visible', () => {
  const fixture = makeProject();
  try {
    fixture.seedRun('run-1');
    fixture.service.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });
    const other = createAgentRunAcceptanceService({
      db: fixture.db,
      projectId: 'other-project',
    });
    assert.equal(other.latest('run-1'), null);
    assert.deepEqual(other.list('run-1'), []);
  } finally {
    fixture.close();
  }
});
