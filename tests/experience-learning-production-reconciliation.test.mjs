import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { createExperienceLearning } from '../src/core/experience-learning.js';

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-production-learning-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'evidence.md'), '# Evidence\n');
  const project = openProject(root);
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });

  function seedWorkflow({ id, condition, task, existingWorkflowId = null, createSettlement = true }) {
    const workflowId = existingWorkflowId ?? `workflow-${id}`;
    const episodeId = `episode-${id}`;
    const runId = `run-${id}`;
    const toolCalls = [
      { id: `search-${id}`, tool: 'file.search', status: 'succeeded' },
      { id: `read-${id}`, tool: 'file.read', status: 'succeeded' },
    ];
    const evidenceRefs = [`agent_run:${runId}`, ...toolCalls.map((call) => `tool_call:${call.id}`)];
    const snapshot = {
      schemaVersion: 1,
      run: { id: runId, status: 'done', outcome: 'success', question: task, answer: `Verified ${condition}` },
      events: toolCalls.map((call) => ({
        type: 'tool_call', tool: call.tool, status: call.status,
        evidenceRefs: [`tool_call:${call.id}`], stage: 'task',
      })),
      evidenceRefs,
      toolCalls,
      observations: [],
      acceptances: [],
      experienceUsages: [],
      agentToolRuns: [],
      reviewAcceptances: [],
      saveReceipts: [],
    };
    const snapshotJson = JSON.stringify(snapshot);
    const now = Date.now();
    if (!existingWorkflowId) {
      project.db.prepare(`
        INSERT INTO root_workflows
          (id, project_id, workflow_type, status, metadata_json, created_at, updated_at)
        VALUES (?, ?, 'read_only', 'settled', '{}', ?, ?)
      `).run(workflowId, project.projectId, now, now);
    }
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, run_id, root_agent, status, created_at, workflow_id)
      VALUES (?, ?, ?, 'query', 'done', ?, ?)
    `).run(runId, project.projectId, runId, now, workflowId);
    project.db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES (?, ?, ?, 'done', 'success', ?, ?, ?, ?, ?)
    `).run(episodeId, project.projectId, runId, snapshotJson, hash(snapshotJson), now - 1000, now, now);

    const episode = project.db.prepare(
      'SELECT snapshot_hash FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(episodeId, project.projectId);
    const packageCore = {
      outcome: 'success',
      episodeRefs: [{ episodeId, snapshotHash: episode.snapshot_hash, stage: 'task', learningEligible: true }],
      evidenceRefs: evidenceRefs.map((sourceRef) => ({
        sourceType: sourceRef.slice(0, sourceRef.indexOf(':')),
        sourceRef,
      })),
      runs: [{ question: task, answer: `Verified ${condition}` }],
    };
    const packageHash = hash(JSON.stringify(packageCore));
    const settlementId = `settlement-${id}`;
    const workflowPackage = {
      ...packageCore, settlementId, settlementVersion: 1, packageHash,
    };
    if (createSettlement) {
      project.db.prepare(`
        INSERT INTO workflow_settlements
          (id, project_id, workflow_id, version, trigger, outcome,
           learning_ready, positive_learning_ready, readiness_json,
           evidence_view_json, package_json, package_hash, created_at)
        VALUES (?, ?, ?, 1, 'test', 'success', 1, 1, '{}', '{}', ?, ?, ?)
      `).run(settlementId, project.projectId, workflowId, JSON.stringify(workflowPackage), packageHash, now);
    }

    return { episodeId, workflowId, settlementId, toolCalls };
  }

  return {
    project,
    store,
    seedWorkflow,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

test('production learnWorkflow reconciles three distinct successful Root Workflows into per-Claim Verified evidence', async () => {
  const fixture = makeFixture();
  try {
    const conditions = [
      { id: 'billing', condition: 'billing write-contract incompatibility', task: 'Investigate billing schema write-contract incompatibility and choose a safe forward fix.' },
      { id: 'identity', condition: 'identity signing-key rotation', task: 'Investigate identity signing-key rotation without a schema migration and assess rollback safety.' },
      { id: 'catalog', condition: 'catalog backward-compatible schema evolution', task: 'Investigate catalog schema evolution with backward compatibility and a tested down migration.' },
    ];
    const workflows = conditions.map((condition) => fixture.seedWorkflow(condition));
    const candidate = {
      title: 'Evidence-led incident recovery method',
      summary: 'Discover authoritative records, read them, then verify the recovery decision against the evidence.',
      problem: {
        statement: 'Choose a safe recovery path from authoritative incident evidence.',
        evidenceRefs: ['agent_run:run-billing'],
      },
      problemEvidenceRefs: ['agent_run:run-billing'],
      strategy: {
        objective: 'Build a recovery decision from authoritative evidence',
        steps: [
          { id: 'discover', objective: 'Discover authoritative records', action: 'Search within the current incident scope', dependsOn: [], verification: ['The records match the current incident'], risk: 'Search may return decoys', failureHandling: 'Stop if authoritative records are missing', evidenceRefs: ['tool_call:search-billing'] },
          { id: 'read', objective: 'Read authoritative records', action: 'Read and compare the selected records', dependsOn: ['discover'], verification: ['The recovery decision is supported by source evidence'], risk: 'Chronology alone may misstate rollback safety', failureHandling: 'Do not decide when compatibility evidence is incomplete', evidenceRefs: ['tool_call:read-billing'] },
        ],
      },
      claims: [{
        claimType: 'strategy',
        statement: 'Discover authoritative records first, then compare compatibility and recovery evidence before selecting a recovery path.',
        stage: 'task',
        scope: { durability: 'reusable' },
        evidenceRefs: ['tool_call:search-billing', 'tool_call:read-billing'],
      }],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate() { return candidate; },
        async compareEpisode({ episode, experience }) {
          const suffix = episode.id.split('-').at(-1);
          return {
            assessments: experience.claims.map((claim) => ({
              claimId: claim.id,
              relation: 'supports',
              evidenceRefs: [`tool_call:search-${suffix}`, `tool_call:read-${suffix}`],
            })),
          };
        },
      },
    });

    const first = await learning.learnWorkflow({ settlementId: workflows[0].settlementId });
    assert.equal(first.status, 'candidate');
    assert.equal(first.claims.length, 1);
    const experienceId = first.experienceId;

    const repeatedEpisode = fixture.seedWorkflow({
      id: 'billing-repeat',
      condition: 'billing write-contract incompatibility',
      task: 'Recheck the billing write-contract incompatibility using the same incident workflow.',
      existingWorkflowId: workflows[0].workflowId,
      createSettlement: false,
    });
    const repeated = await learning.reconcileEpisode({
      experienceId,
      episodeId: repeatedEpisode.episodeId,
    });
    assert.equal(repeated.status, 'candidate');
    assert.equal(repeated.applied.length, 1);
    const repeatedValidation = learning.validateCandidate({ experienceId });
    assert.equal(repeatedValidation.claimSupportDiagnostics[0].workflowCount, 1);
    assert.equal(repeatedValidation.status, 'candidate');
    assert.equal(fixture.store.get(experienceId).status, 'candidate');

    for (const workflow of workflows.slice(1)) {
      const reconciled = await learning.reconcileEpisode({
        experienceId,
        episodeId: workflow.episodeId,
      });
      assert.equal(reconciled.status, 'candidate');
      assert.equal(reconciled.applied.length, 1);
      const validation = learning.validateCandidate({ experienceId });
      if (workflow === workflows[1]) {
        assert.equal(validation.claimSupportDiagnostics[0].workflowCount, 2);
        assert.equal(validation.status, 'candidate');
        assert.equal(fixture.store.get(experienceId).status, 'candidate');
      } else {
        assert.equal(validation.claimSupportDiagnostics[0].workflowCount, 3);
        assert.equal(validation.status, 'verified');
        assert.equal(fixture.store.get(experienceId).status, 'verified');
        assert.ok(validation.checks.every((check) => check.ok), JSON.stringify(validation.checks));
      }
    }

    const persisted = fixture.store.get(experienceId);
    const expectedEpisodeIds = [
      workflows[0].episodeId,
      repeatedEpisode.episodeId,
      ...workflows.slice(1).map((item) => item.episodeId),
    ];
    assert.deepEqual(persisted.sourceEpisodeIds, expectedEpisodeIds);
    assert.equal(persisted.claims.length, 1);
    assert.deepEqual(
      [...new Set(persisted.claims[0].evidence.map((item) => item.episodeId))].sort(),
      expectedEpisodeIds.sort(),
    );
  } finally {
    fixture.close();
  }
});
