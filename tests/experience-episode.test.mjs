import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-episode-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  return {
    root,
    project,
    recorder: createEpisodeRecorder({ db: project.db, projectId: project.projectId }),
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function seedRun(fixture, {
  agentRunId = 'run-1',
  outcome = 'success',
  status = 'done',
} = {}) {
  const db = fixture.project.db;
  const projectId = fixture.project.projectId;
  const at = 1000;
  db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, created_at, finished_at)
    VALUES (?, ?, 'query', ?, ?, ?, ?)
  `).run(agentRunId, projectId, status, outcome, at, at + 500);
  const toolRunId = `tool-run-${agentRunId}`;
  db.prepare(`
    INSERT INTO agent_tool_runs
      (id, project_id, agent_run_id, identity, status, result_json, created_at, updated_at)
    VALUES (?, ?, ?, 'local-user', 'done', ?, ?, ?)
  `).run(
    toolRunId,
    projectId,
    agentRunId,
    JSON.stringify({ question: '统一报表日期口径', answer: '已保存。', status: 'done' }),
    at,
    at + 500,
  );
  return { agentRunId, toolRunId, at };
}

function seedToolCall(fixture, agentRunId, id, tool, status, at, error = null) {
  fixture.project.db.prepare(`
    INSERT INTO tool_calls
      (id, project_id, run_id, tool, status, policy, error, created_at, finished_at)
    VALUES (?, ?, ?, ?, ?, 'allow', ?, ?, ?)
  `).run(id, fixture.project.projectId, agentRunId, tool, status, error, at, at + 1);
}

function seedTransaction(fixture, agentRunId, {
  documentId,
  target,
  at,
}) {
  const db = fixture.project.db;
  const projectId = fixture.project.projectId;
  const suffix = `${documentId}-${at}`;
  const applyId = `apply-${suffix}`;
  const saveId = target === 'saved' ? `save-${suffix}` : null;
  seedToolCall(fixture, agentRunId, applyId, 'document.apply_edit', 'succeeded', at);
  if (saveId) seedToolCall(fixture, agentRunId, saveId, 'document.save', 'succeeded', at + 4);
  const txId = randomUUID();
  const workingHash = `working-${suffix}`;
  db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at, apply_tool_call_id,
       save_tool_call_id)
    VALUES (?, ?, ?, ?, 'base-1', 'base-hash', '[]', ?, '.startnight/working.json',
            ?, ?, ?, ?)
  `).run(
    txId,
    `proposal-${suffix}`,
    documentId,
    `session-${suffix}`,
    workingHash,
    target === 'verify_failed' ? 'applied' : target === 'saved' ? 'applied' : target,
    at + 1,
    applyId,
    saveId,
  );
  if (target === 'verify_failed') {
    db.prepare("UPDATE edit_transactions SET status = 'verify_failed' WHERE id = ?").run(txId);
    db.prepare(`
      INSERT INTO edit_verifications
        (id, transaction_id, status, evidence, verified_by, created_at)
      VALUES (?, ?, 'failed', NULL, 'test', ?)
    `).run(randomUUID(), txId, at + 2);
    return txId;
  }
  if (target === 'saved') {
    db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(txId);
    db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(txId);
    db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(txId);
    db.prepare(`
      INSERT INTO edit_verifications
        (id, transaction_id, status, evidence, verified_by, created_at)
      VALUES (?, ?, 'verified', NULL, 'test', ?)
    `).run(randomUUID(), txId, at + 2);
    db.prepare(`
      INSERT INTO document_save_receipts
        (id, session_id, document_id, version_id, content_hash, bytes,
         status, created_at, transaction_id)
      VALUES (?, ?, ?, 'v2', ?, 10, 'saved', ?, ?)
    `).run(randomUUID(), `session-${suffix}`, documentId, workingHash, at + 5, txId);
  }
  return txId;
}

test('episode records failure, correction and final outcome', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture);
    seedTransaction(fixture, agentRunId, {
      documentId: 'doc-1',
      target: 'verify_failed',
      at: 1010,
    });
    seedTransaction(fixture, agentRunId, {
      documentId: 'doc-1',
      target: 'saved',
      at: 1040,
    });
    fixture.project.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
      VALUES (?, ?, ?, 'accepted', 'local-user', ?)
    `).run(randomUUID(), fixture.project.projectId, agentRunId, 1100);

    const episode = fixture.recorder.recordFromRun({ agentRunId });
    assert.equal(episode.outcome_status, 'success');
    const eventsText = JSON.stringify(episode.events_json);
    assert.match(eventsText, /verification_failed/);
    assert.match(eventsText, /strategy_changed/);
    assert.match(eventsText, /re_propose/);
    assert.match(eventsText, /acceptance/);
    const refs = episode.evidence_refs_json;
    assert.ok(refs.some((ref) => ref.startsWith('tool_call:')));
    assert.ok(refs.some((ref) => ref.startsWith('transaction:')));
    assert.ok(refs.some((ref) => ref.startsWith('task_acceptance:')));
    assert.ok(refs.some((ref) => ref.startsWith('edit_verification:')));
  } finally {
    fixture.close();
  }
});

test('episode is idempotent per agent_run_id', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture);
    const first = fixture.recorder.recordFromRun({ agentRunId });
    const second = fixture.recorder.recordFromRun({ agentRunId });
    assert.equal(first.id, second.id);
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_episodes WHERE agent_run_id = ?',
      ).get(agentRunId).n,
      1,
    );
  } finally {
    fixture.close();
  }
});

test('episode preserves unverified outcome', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture, { outcome: 'unverified' });
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    assert.equal(episode.outcome_status, 'unverified');
    assert.equal(fixture.recorder.get(episode.id).outcome_status, 'unverified');
    assert.equal(fixture.recorder.list().length, 1);
  } finally {
    fixture.close();
  }
});
