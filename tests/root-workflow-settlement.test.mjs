import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { closeProject, openProject } from '../src/core/db.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-workflow-'));
  const project = openProject(root);
  t.after(() => {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  });
  return project;
}

function addRun(project, { id, workflowId, status = 'done', outcome = 'success' }) {
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, workflow_id, outcome, question,
       answer, created_at, finished_at)
    VALUES (?, ?, 'query', ?, ?, ?, 'test request', 'test result', 1, 2)
  `).run(id, project.projectId, status, workflowId, outcome);
  const snapshot = {
    schemaVersion: 1,
    run: { id, status, outcome, question: 'test request', answer: 'test result',
      workflow: { workflowId, parentRunId: null, stage: 'task', learningEligible: true } },
    events: [{ seq: 1, type: 'tool_call', evidenceRefs: [`tool_call:${id}`] }],
    evidenceRefs: [`agent_run:${id}`, `tool_call:${id}`],
  };
  project.db.prepare(`
    INSERT INTO experience_episodes
      (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
       snapshot_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 2)
  `).run(`episode-${id}`, project.projectId, id, status, outcome,
    JSON.stringify(snapshot), `hash-${id}`);
}

test('Root Workflow settlement stores an immutable package over all Episodes', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-1', workflowType: 'document_edit' });
  addRun(project, { id: 'run-apply', workflowId: 'workflow-1', status: 'partial', outcome: 'partial_success' });
  addRun(project, { id: 'run-save', workflowId: 'workflow-1', status: 'done', outcome: 'success' });

  const settlement = service.settle({
    workflowId: 'workflow-1',
    outcome: 'success',
    trigger: 'host_completed',
  });
  assert.equal(settlement.version, 1);
  assert.equal(settlement.learningReady, true);
  assert.equal(settlement.positiveLearningReady, true);
  assert.equal(settlement.package.episodeRefs.length, 2);
  assert.equal(settlement.packageHash.length, 64);
  assert.throws(() => project.db.prepare(
    'UPDATE workflow_settlements SET outcome = ? WHERE id = ?',
  ).run('failed', settlement.id), /immutable/);
});

test('unverified settlement is retained but not learning-ready', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-2' });
  addRun(project, { id: 'run-unverified', workflowId: 'workflow-2' });

  const settlement = service.settle({ workflowId: 'workflow-2', outcome: 'unverified' });
  assert.equal(settlement.learningReady, false);
  assert.ok(settlement.readiness.reasons.includes('outcome_unverified'));
});

test('late acceptance creates a new settlement version and same evidence is idempotent', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-3' });
  addRun(project, { id: 'run-accepted', workflowId: 'workflow-3' });

  const first = service.settle({
    workflowId: 'workflow-3', outcome: 'success', requireAcceptance: true,
  });
  assert.equal(first.learningReady, false);

  project.db.prepare(`
    INSERT INTO agent_run_acceptances
      (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
    VALUES ('accept-1', ?, 'run-accepted', 'accepted', 'test-user', 3)
  `).run(project.projectId);
  const second = service.settle({
    workflowId: 'workflow-3', outcome: 'success', requireAcceptance: true,
    trigger: 'user_accepted',
  });
  assert.equal(second.version, 2);
  assert.equal(second.learningReady, true);
  const duplicate = service.settle({
    workflowId: 'workflow-3', outcome: 'success', requireAcceptance: true,
    trigger: 'user_accepted',
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.version, 2);
});

test('Agent Tool child runs inherit the stable Root Workflow ID', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  for (const [id, originRunId] of [['tool-root', null], ['tool-verify', 'tool-root'], ['tool-save', 'tool-verify']]) {
    project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, identity, status, created_at, updated_at, origin_run_id)
      VALUES (?, ?, 'test-user', 'queued', 1, 1, ?)
    `).run(id, project.projectId, originRunId);
  }
  const rootWorkflowId = service.resolveForToolRun({ agentToolRunId: 'tool-root' });
  project.db.prepare('UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ?').run(rootWorkflowId, 'tool-root');
  const verifyWorkflowId = service.resolveForToolRun({ agentToolRunId: 'tool-verify', originRunId: 'tool-root' });
  assert.equal(verifyWorkflowId, rootWorkflowId);
  project.db.prepare('UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ?').run(verifyWorkflowId, 'tool-verify');
  const saveWorkflowId = service.resolveForToolRun({ agentToolRunId: 'tool-save', originRunId: 'tool-verify' });
  assert.equal(saveWorkflowId, rootWorkflowId);
  project.db.prepare('UPDATE agent_tool_runs SET workflow_id = ? WHERE id = ?').run(saveWorkflowId, 'tool-save');
  const rows = project.db.prepare(
    'SELECT id, workflow_id FROM agent_tool_runs WHERE project_id = ? ORDER BY id',
  ).all(project.projectId);
  assert.ok(rows.every((row) => row.workflow_id === rootWorkflowId));
  service.settle({ workflowId: rootWorkflowId, outcome: 'success' });
  project.db.prepare(`
    INSERT INTO agent_tool_runs
      (id, project_id, identity, status, created_at, updated_at, origin_run_id)
    VALUES ('tool-late-verify', ?, 'test-user', 'queued', 4, 4, 'tool-root')
  `).run(project.projectId);
  service.resolveForToolRun({ agentToolRunId: 'tool-late-verify', originRunId: 'tool-root' });
  assert.equal(service.get(rootWorkflowId).status, 'open');
});

test('failed and partial workflows can be extracted without becoming positive experience', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-4' });
  addRun(project, { id: 'run-failed', workflowId: 'workflow-4', status: 'failed', outcome: 'failed' });
  const failed = service.settle({ workflowId: 'workflow-4', outcome: 'failed' });
  assert.equal(failed.learningReady, true);
  assert.equal(failed.positiveLearningReady, false);
});
