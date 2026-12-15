import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createAgentRunAcceptanceService } from '../src/core/agent-run-acceptance-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createObservationRecorder } from '../src/core/agent-tool-observation.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createResultVerifier } from '../src/core/result-verifier.js';
import { verifyWork } from '../src/core/work-verification.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-p0-e2e-'));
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

function seedRun(fixture, agentRunId, status = 'done') {
  fixture.db.prepare(`
    INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
    VALUES (?, ?, 'query', ?, ?)
  `).run(agentRunId, fixture.projectId, status, Date.now());
}

function seedToolCall(fixture, agentRunId, id, tool) {
  fixture.db.prepare(`
    INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at)
    VALUES (?, ?, ?, ?, 'succeeded', 'allow', ?)
  `).run(id, fixture.projectId, agentRunId, tool, Date.now());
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
    VALUES (?, 'proposal-1', 'document-1', 'session-1', 'base-1',
            'base-hash', '[]', 'working-hash', '.startnight/working.json',
            'applied', ?, 'apply-call', 'save-call')
  `).run(transactionId, Date.now());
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

test('P0 baseline links a run to tools, observations, edit evidence and acceptance', () => {
  const fixture = makeProject();
  try {
    seedRun(fixture, 'run-1');
    seedSavedEdit(fixture, 'run-1');
    createObservationRecorder({
      db: fixture.db,
      projectId: fixture.projectId,
      root: fixture.root,
    }).record({
      agentRunId: 'run-1',
      toolCallId: 'save-call',
      tool: 'document.save',
      status: 'succeeded',
      result: {
        type: 'tool_result',
        callId: 'save-call',
        tool: 'document.save',
        status: 'succeeded',
        summary: 'saved',
        data: { content: { versionId: 'version-1' } },
      },
    });
    const acceptanceService = createAgentRunAcceptanceService({
      db: fixture.db,
      projectId: fixture.projectId,
      waitService: createAgentRunWaitService({
        db: fixture.db,
        projectId: fixture.projectId,
      }),
    });
    acceptanceService.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });

    const work = verifyWork({
      db: fixture.db,
      projectId: fixture.projectId,
      agentRunId: 'run-1',
      loopStatus: 'succeeded',
    });
    assert.equal(work.status, 'verified');
    assert.equal(work.outcome, 'success');

    const calls = fixture.db.prepare(
      'SELECT COUNT(*) AS n FROM tool_calls WHERE project_id = ? AND run_id = ?',
    ).get(fixture.projectId, 'run-1');
    const observations = fixture.db.prepare(
      'SELECT COUNT(*) AS n FROM agent_tool_observations WHERE project_id = ? AND agent_run_id = ?',
    ).get(fixture.projectId, 'run-1');
    const transactions = fixture.db.prepare(`
      SELECT COUNT(DISTINCT et.id) AS n FROM edit_transactions et
      JOIN tool_calls tc ON tc.id = et.apply_tool_call_id OR tc.id = et.save_tool_call_id
      WHERE tc.project_id = ? AND tc.run_id = ?
    `).get(fixture.projectId, 'run-1');
    assert.equal(calls.n, 2);
    assert.equal(observations.n, 1);
    assert.equal(transactions.n, 1);
    assert.equal(acceptanceService.latest('run-1').decision, 'accepted');
    const runRow = fixture.db.prepare(
      'SELECT outcome, technical_verification, verification FROM agent_runs WHERE id = ?',
    ).get('run-1');
    assert.equal(runRow.outcome, 'success');
    assert.equal(JSON.parse(runRow.technical_verification).status, 'verified');
    assert.equal(JSON.parse(runRow.verification).technical.status, 'verified');
    assert.equal(JSON.parse(runRow.verification).acceptance.decision, 'accepted');
  } finally {
    fixture.close();
  }
});

test('P0 baseline does not trust a verify_edit claim without a durable record', () => {
  const fixture = makeProject();
  try {
    const verifier = createResultVerifier({
      db: fixture.db,
      projectId: fixture.projectId,
      root: fixture.root,
    });
    const result = verifier.verify({
      tool: 'document.verify_edit',
      args: { transactionId: 'tx-missing' },
      content: { status: 'verified', ok: true },
    });
    assert.equal(result.status, 'verification_incomplete');
  } finally {
    fixture.close();
  }
});

test('P0 baseline observation redacts secrets and keeps large content in an artifact', () => {
  const fixture = makeProject();
  try {
    const recorder = createObservationRecorder({
      db: fixture.db,
      projectId: fixture.projectId,
      root: fixture.root,
      maxInlineBytes: 64,
      previewChars: 24,
    });
    const saved = recorder.record({
      agentRunId: 'run-1',
      toolCallId: 'call-secret',
      tool: 'file.read',
      status: 'succeeded',
      result: {
        type: 'tool_result',
        callId: 'call-secret',
        tool: 'file.read',
        status: 'succeeded',
        data: { content: `token=super-secret ${'x'.repeat(500)}` },
      },
    });
    assert.equal(saved.truncated, true);
    const row = recorder.get(saved.id);
    assert.doesNotMatch(row.content_json, /super-secret/);
    const artifact = readFileSync(path.join(fixture.root, saved.artifactRef), 'utf8');
    assert.match(artifact, /REDACTED/);
    assert.doesNotMatch(artifact, /super-secret/);
  } finally {
    fixture.close();
  }
});
