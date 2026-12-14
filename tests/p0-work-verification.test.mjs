import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { verifyWork } from '../src/core/work-verification.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-work-verification-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  return {
    root,
    project,
    db: project.db,
    projectId: project.projectId,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function seedRun(fixture, agentRunId = 'run-1') {
  fixture.db.prepare(`
    INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
    VALUES (?, ?, 'query', 'running', ?)
  `).run(agentRunId, fixture.projectId, Date.now());
  return agentRunId;
}

function seedToolCall(fixture, agentRunId, id, tool, status = 'succeeded') {
  fixture.db.prepare(`
    INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at)
    VALUES (?, ?, ?, ?, ?, 'allow', ?)
  `).run(id, fixture.projectId, agentRunId, tool, status, Date.now());
}

function seedSavedEdit(fixture, agentRunId) {
  seedToolCall(fixture, agentRunId, 'apply-call', 'document.apply_edit');
  seedToolCall(fixture, agentRunId, 'save-call', 'document.save');
  const transactionId = randomUUID();
  fixture.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at, apply_tool_call_id,
       save_tool_call_id)
    VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, 'applied', ?, ?, ?)
  `).run(
    transactionId,
    'proposal-1',
    'document-1',
    'session-1',
    'base-1',
    'base-hash',
    'working-hash',
    '.startnight/working.json',
    Date.now(),
    'apply-call',
    'save-call',
  );
  fixture.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(transactionId);
  fixture.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(transactionId);
  fixture.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(transactionId);
  fixture.db.prepare(`
    INSERT INTO edit_verifications
      (id, transaction_id, status, evidence, verified_by, created_at)
    VALUES (?, ?, 'verified', NULL, 'test', ?)
  `).run(randomUUID(), transactionId, Date.now());
  fixture.db.prepare(`
    INSERT INTO document_save_receipts
      (id, session_id, document_id, version_id, content_hash, bytes,
       status, created_at, transaction_id)
    VALUES (?, 'session-1', 'document-1', 'version-1', 'working-hash', 10,
            'saved', ?, ?)
  `).run(randomUUID(), Date.now(), transactionId);
  return transactionId;
}

function seedAcceptance(fixture, agentRunId, decision) {
  fixture.db.prepare(`
    INSERT INTO agent_run_acceptances
      (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
    VALUES (?, ?, ?, ?, 'local-user', ?)
  `).run(randomUUID(), fixture.projectId, agentRunId, decision, Date.now());
}

test('loop succeeded without acceptance is partial, not success', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    seedSavedEdit(fixture, agentRunId);
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'succeeded',
    });
    assert.equal(result.status, 'partial');
    assert.equal(result.outcome, 'partial_success');
  } finally {
    fixture.close();
  }
});

test('saved edit plus accepted run is verified success', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    seedSavedEdit(fixture, agentRunId);
    seedAcceptance(fixture, agentRunId, 'accepted');
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'succeeded',
    });
    assert.equal(result.status, 'verified');
    assert.equal(result.outcome, 'success');
  } finally {
    fixture.close();
  }
});

test('rejected acceptance stays partial', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    seedSavedEdit(fixture, agentRunId);
    seedAcceptance(fixture, agentRunId, 'rejected');
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'succeeded',
    });
    assert.equal(result.status, 'partial');
    assert.equal(result.outcome, 'partial_success');
  } finally {
    fixture.close();
  }
});

test('waiting approval is blocked, not success', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'waiting_approval',
    });
    assert.equal(result.status, 'blocked');
    assert.equal(result.outcome, 'blocked');
  } finally {
    fixture.close();
  }
});

test('loop succeeded without any task evidence is unverified', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    seedToolCall(fixture, agentRunId, 'read-call', 'file.read');
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'succeeded',
    });
    assert.equal(result.status, 'unverified');
    assert.equal(result.outcome, 'unverified');
  } finally {
    fixture.close();
  }
});

test('acceptance from another project is not read', () => {
  const fixture = makeProject();
  try {
    const agentRunId = seedRun(fixture);
    seedSavedEdit(fixture, agentRunId);
    fixture.db.prepare(`
      INSERT INTO projects (id, root, name, created_at)
      VALUES ('other-project', ?, 'Other', ?)
    `).run(path.join(fixture.root, 'other'), Date.now());
    fixture.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
      VALUES (?, 'other-project', ?, 'accepted', 'local-user', ?)
    `).run(randomUUID(), agentRunId, Date.now());
    const result = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId,
      loopStatus: 'succeeded',
    });
    assert.equal(result.status, 'partial');
  } finally {
    fixture.close();
  }
});
