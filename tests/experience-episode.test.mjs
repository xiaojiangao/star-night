import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { episodeEvidenceMap } from '../src/core/experience-evidence.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';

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
  question = null,
  answer = null,
  model = null,
  provider = null,
  workflowId = null,
} = {}) {
  const db = fixture.project.db;
  const projectId = fixture.project.projectId;
  const at = 1000;
  db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, question, answer, model,
       provider, workflow_id, created_at, finished_at)
    VALUES (?, ?, 'query', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    agentRunId,
    projectId,
    status,
    outcome,
    question,
    answer,
    model,
    provider,
    workflowId,
    at,
    at + 500,
  );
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

test('Episode and Root Workflow settlement preserve the host-declared condition profile', () => {
  const fixture = makeProject();
  try {
    const workflowId = 'workflow-condition-profile';
    const conditionProfile = {
      schemaVersion: 1,
      taxonomy: 'incident-recovery',
      dimensions: {
        change_type: 'signing-key-rotation',
        writer_compatibility: 'previous-key',
        rollback_safety: 'safe',
      },
    };
    fixture.project.db.prepare(`
      INSERT INTO root_workflows
        (id, project_id, workflow_type, status, metadata_json, created_at, updated_at)
      VALUES (?, ?, 'agent_tool', 'open', ?, 1000, 1000)
    `).run(workflowId, fixture.project.projectId, JSON.stringify({ conditionProfile }));
    const { agentRunId } = seedRun(fixture, {
      agentRunId: 'run-condition-profile',
      workflowId,
      question: 'Investigate the identity signing-key rotation.',
      answer: 'Rollback is safe after verifying previous-key compatibility.',
    });
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    assert.deepEqual(episode.snapshot.run.workflow.conditionProfile, conditionProfile);

    const workflows = createRootWorkflowService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const settlement = workflows.settle({ workflowId, outcome: 'success' });
    assert.deepEqual(settlement.package.metadata.conditionProfile, conditionProfile);
    assert.equal(settlement.package.episodeRefs[0].episodeId, episode.id);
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

test('episode snapshot preserves redacted request, answer and model metadata', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture, {
      outcome: 'success',
      question: '修复问题 token=super-secret',
      answer: '结果 sk-abcdefghijklmnopqrstuv',
      model: 'test-model',
      provider: 'test-provider',
    });
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    assert.match(episode.snapshot.run.question, /REDACTED/);
    assert.doesNotMatch(episode.snapshot.run.question, /super-secret/);
    assert.match(episode.snapshot.run.answer, /REDACTED/);
    assert.equal(episode.snapshot.run.model, 'test-model');
    assert.equal(episode.snapshot.run.provider, 'test-provider');
    assert.ok(episode.snapshotHash);
    assert.throws(
      () => fixture.project.db.prepare(
        'UPDATE experience_episodes SET snapshot_json = ? WHERE id = ?',
      ).run('{}', episode.id),
      /immutable/,
    );
  } finally {
    fixture.close();
  }
});

test('episode recursively redacts sensitive metadata before persisting the immutable snapshot', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture, {
      question: '检查本次任务',
      answer: '执行完成',
    });
    fixture.project.db.prepare(`
      UPDATE agent_runs
      SET verify_spec = ?, budget = ?, used = ?, verification = ?, technical_verification = ?
      WHERE id = ?
    `).run(
      JSON.stringify({ authorization: 'Bearer run-secret-123' }),
      JSON.stringify({ api_key: 'budget-secret-456' }),
      JSON.stringify({ credential: 'used-secret-789' }),
      JSON.stringify({ details: { password: 'verification-secret-123' } }),
      JSON.stringify({ token: 'technical-secret-456' }),
      agentRunId,
    );
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    const serialized = JSON.stringify(episode.snapshot);
    for (const secret of [
      'run-secret-123',
      'budget-secret-456',
      'used-secret-789',
      'verification-secret-123',
      'technical-secret-456',
    ]) {
      assert.doesNotMatch(serialized, new RegExp(secret));
    }
    assert.equal(episode.snapshot.run.verifySpec.authorization, '[REDACTED]');
    assert.equal(episode.snapshot.run.budget.api_key, '[REDACTED]');
    assert.equal(episode.snapshot.run.used.credential, '[REDACTED]');
    assert.equal(episode.snapshot.run.verification.details.password, '[REDACTED]');
    assert.equal(episode.snapshot.run.technicalVerification.token, '[REDACTED]');
    const stored = fixture.project.db.prepare(
      'SELECT snapshot_json, snapshot_hash FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    assert.equal(stored.snapshot_hash, createHash('sha256')
      .update(stored.snapshot_json, 'utf8').digest('hex'));
  } finally {
    fixture.close();
  }
});

test('episode reads recursively redact legacy snapshots created before redaction', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture, { agentRunId: 'legacy-unredacted-run' });
    const snapshot = {
      schemaVersion: 1,
      run: {
        question: 'legacy task token=legacy-task-secret-123',
        answer: 'legacy result',
        metadata: { apiKey: 'legacy-api-secret-456' },
      },
      events: [{
        type: 'tool_result',
        metadata: { nested: { privateKey: 'legacy-private-secret-789' } },
      }],
    };
    const snapshotJson = JSON.stringify(snapshot);
    fixture.project.db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES ('legacy-episode', ?, ?, 'done', 'success', ?, ?, 1000, 1500, 2000)
    `).run(
      fixture.project.projectId,
      agentRunId,
      snapshotJson,
      createHash('sha256').update(snapshotJson, 'utf8').digest('hex'),
    );

    const episode = fixture.recorder.get('legacy-episode');
    const serialized = JSON.stringify(episode);
    for (const secret of [
      'legacy-task-secret-123',
      'legacy-api-secret-456',
      'legacy-private-secret-789',
    ]) {
      assert.doesNotMatch(serialized, new RegExp(secret));
    }
    assert.equal(episode.snapshot.run.metadata.apiKey, '[REDACTED]');
    assert.equal(
      episode.snapshot.events[0].metadata.nested.privateKey,
      '[REDACTED]',
    );
    assert.match(episode.task, /REDACTED/);
    assert.doesNotMatch(JSON.stringify(fixture.recorder.list()), /legacy-private-secret-789/);
  } finally {
    fixture.close();
  }
});

test('episode capture attaches late acceptance evidence without mutating snapshot', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture);
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    const before = fixture.project.db.prepare(
      'SELECT snapshot_json, snapshot_hash FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    const row = fixture.project.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    const beforeMap = episodeEvidenceMap(
      fixture.project.db,
      fixture.project.projectId,
      row,
    );
    assert.equal(beforeMap.has('task_acceptance:late-acceptance'), false);

    fixture.project.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
      VALUES ('late-acceptance', ?, ?, 'accepted', 'local-user', ?)
    `).run(fixture.project.projectId, agentRunId, 2000);

    const afterMap = episodeEvidenceMap(
      fixture.project.db,
      fixture.project.projectId,
      row,
    );
    assert.equal(afterMap.has('task_acceptance:late-acceptance'), true);
    const after = fixture.project.db.prepare(
      'SELECT snapshot_json, snapshot_hash FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    assert.equal(after.snapshot_json, before.snapshot_json);
    assert.equal(after.snapshot_hash, before.snapshot_hash);
  } finally {
    fixture.close();
  }
});

test('Episode evidence map preserves the hash captured in the immutable snapshot', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture);
    seedToolCall(fixture, agentRunId, 'call-immutable-hash', 'file.read', 'succeeded', 1100);
    fixture.project.db.prepare(
      'UPDATE tool_calls SET result_hash = ? WHERE id = ?',
    ).run('snapshot-result-hash', 'call-immutable-hash');

    const episode = fixture.recorder.recordFromRun({ agentRunId });
    const row = fixture.project.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    assert.equal(
      JSON.parse(row.snapshot_json).toolCalls.find(
        (call) => call.id === 'call-immutable-hash',
      ).resultHash,
      'snapshot-result-hash',
    );

    fixture.project.db.prepare(
      'UPDATE tool_calls SET result_hash = ? WHERE id = ?',
    ).run('later-mutated-result-hash', 'call-immutable-hash');
    const evidence = episodeEvidenceMap(
      fixture.project.db,
      fixture.project.projectId,
      row,
    ).get('tool_call:call-immutable-hash');
    assert.equal(evidence.sourceHash, 'snapshot-result-hash');
  } finally {
    fixture.close();
  }
});

test('pending episode capture retries missed settled runs idempotently', () => {
  const fixture = makeProject();
  try {
    seedRun(fixture, { agentRunId: 'run-pending-1' });
    seedRun(fixture, { agentRunId: 'run-pending-2' });
    const first = fixture.recorder.capturePendingEpisodes();
    assert.equal(first.attempted, 2);
    assert.equal(first.captured, 2);
    const second = fixture.recorder.capturePendingEpisodes();
    assert.equal(second.attempted, 0);
    assert.equal(fixture.recorder.list().length, 2);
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


test('episode marks child workflow stages and does not treat them as independent learning tasks', () => {
  const fixture = makeProject();
  try {
    const { agentRunId } = seedRun(fixture, {
      agentRunId: 'verify-child-run',
      outcome: 'unverified',
      status: 'done',
      question: '验证编辑结果',
    });
    fixture.project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, status, result_json,
         created_at, updated_at, origin_run_id, proposal_id, transaction_id)
      VALUES ('tool-projection-verify', ?, ?, 'local-user', 'done', '{}',
              1000, 1500, 'parent-workflow-run', 'proposal-1', 'transaction-1')
    `).run(fixture.project.projectId, agentRunId);
    seedToolCall(fixture, agentRunId, 'verify-call', 'document.verify_edit', 'succeeded', 1200);
    const episode = fixture.recorder.recordFromRun({ agentRunId });
    assert.equal(episode.workflow.parentRunId, 'parent-workflow-run');
    assert.equal(episode.workflow.stage, 'verify');
    assert.equal(episode.workflow.learningEligible, false);
    // Preserve the observed stage outcome; classification prevents it from
    // being mistaken for the outcome of the parent user task.
    assert.equal(episode.outcome_status, 'unverified');
  } finally {
    fixture.close();
  }
});


test('episode captures workflow parent from an unlinked AgentToolRun before projection settlement', () => {
  const fixture = makeProject();
  try {
    const { agentRunId, toolRunId } = seedRun(fixture, {
      agentRunId: 'verify-run-before-projection-link',
      outcome: 'unverified',
      status: 'done',
    });
    const db = fixture.project.db;
    db.prepare(`
      UPDATE agent_tool_runs
      SET agent_run_id = NULL, origin_run_id = 'parent-apply-tool-run'
      WHERE id = ? AND project_id = ?
    `).run(toolRunId, fixture.project.projectId);
    seedToolCall(fixture, agentRunId, 'verify-stage-call', 'document.verify_edit', 'succeeded', 1200);

    const episode = fixture.recorder.recordFromRun({
      agentRunId,
      agentToolRunId: toolRunId,
      workflowParentRunId: 'parent-apply-tool-run',
    });

    assert.equal(episode.snapshot.run.workflow.stage, 'verify');
    assert.equal(episode.snapshot.run.workflow.parentRunId, 'parent-apply-tool-run');
    assert.equal(episode.snapshot.run.workflow.learningEligible, false);
    assert.ok(episode.snapshot.agentToolRuns.some((item) => item.id === toolRunId));
    assert.equal(db.prepare(
      'SELECT agent_run_id FROM agent_tool_runs WHERE id = ?',
    ).get(toolRunId).agent_run_id, null);
  } finally {
    fixture.close();
  }
});
