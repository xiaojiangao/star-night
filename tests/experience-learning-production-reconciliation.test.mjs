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

  function seedWorkflow({ id, condition, task, conditionProfile = null, existingWorkflowId = null, createSettlement = true }) {
    const workflowId = existingWorkflowId ?? `workflow-${id}`;
    const episodeId = `episode-${id}`;
    const runId = `run-${id}`;
    const toolCalls = [
      { id: `search-${id}`, tool: 'file.search', status: 'succeeded' },
      { id: `read-${id}`, tool: 'file.read', status: 'succeeded' },
    ];
    const riskObservation = { id: `direct-evidence-${id}`, contentHash: hash(`direct risk evidence: ${condition}`) };
    const evidenceRefs = [
      `agent_run:${runId}`,
      ...toolCalls.map((call) => `tool_call:${call.id}`),
      `observation:${riskObservation.id}`,
    ];
    const snapshot = {
      schemaVersion: 1,
      run: { id: runId, status: 'done', outcome: 'success', question: task, answer: `Verified ${condition}` },
      events: toolCalls.map((call) => ({
        type: 'tool_call', tool: call.tool, status: call.status,
        evidenceRefs: [`tool_call:${call.id}`], stage: 'task',
      })),
      evidenceRefs,
      toolCalls,
      observations: [riskObservation],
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
      metadata: conditionProfile ? { conditionProfile } : {},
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
      { id: 'billing', condition: 'billing write-contract incompatibility', task: 'Investigate billing schema write-contract incompatibility and choose a safe forward fix.', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe"}} },
      { id: 'identity', condition: 'identity signing-key rotation', task: 'Investigate identity signing-key rotation without a schema migration and assess rollback safety.', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"signing-key-rotation","writer_compatibility":"previous-key","rollback_safety":"safe"}} },
      { id: 'catalog', condition: 'catalog backward-compatible schema evolution', task: 'Investigate catalog schema evolution with backward compatibility and a tested down migration.', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"backward-compatible-schema","writer_compatibility":"compatible","rollback_safety":"safe"}} },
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
          const evidenceRefs = episode.toolCalls.map((call) => `tool_call:${call.id}`);
          const riskEvidenceRef = episode.evidenceCatalog.find((item) => item.sourceType === 'observation')?.ref;
          return {
            assessments: experience.claims.map((claim) => ({
              claimId: claim.id,
              relation: 'supports',
              evidenceRefs: claim.claimType === 'risk' ? [riskEvidenceRef] : evidenceRefs,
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

test('production reconciliation persists not-applicable and insufficient-evidence assessments without counting them as support', async () => {
  const fixture = makeFixture();
  try {
    const billing = fixture.seedWorkflow({
      id: 'billing-assessment-source',
      condition: 'billing write-contract incompatibility',
      task: 'Investigate billing schema write-contract incompatibility and choose a safe forward fix.',
    });
    const identity = fixture.seedWorkflow({
      id: 'identity-not-applicable',
      condition: 'identity signing-key rotation',
      task: 'Investigate identity signing-key rotation without a schema migration.',
    });
    const catalog = fixture.seedWorkflow({
      id: 'catalog-insufficient',
      condition: 'catalog compatibility evidence incomplete',
      task: 'Investigate catalog compatibility with incomplete evidence.',
    });
    const unknown = fixture.seedWorkflow({
      id: 'unknown-relation',
      condition: 'unknown assessment relation',
      task: 'Investigate an unknown assessment relation.',
    });
    const candidate = {
      title: 'Evidence-led recovery method',
      summary: 'Inspect authoritative records and verify the recovery decision.',
      problem: {
        statement: 'Choose a safe recovery path from authoritative evidence.',
        evidenceRefs: ['agent_run:run-billing-assessment-source'],
      },
      problemEvidenceRefs: ['agent_run:run-billing-assessment-source'],
      strategy: {
        objective: 'Build a recovery decision from evidence',
        steps: [
          {
            id: 'discover',
            objective: 'Discover authoritative records',
            action: 'Search the current incident scope',
            dependsOn: [],
            verification: ['Records match the current incident'],
            risk: 'Search may return decoys',
            failureHandling: 'Stop when authoritative records are missing',
            evidenceRefs: ['tool_call:search-billing-assessment-source'],
          },
          {
            id: 'verify',
            objective: 'Verify the recovery decision',
            action: 'Read and compare authoritative records',
            dependsOn: ['discover'],
            verification: ['The decision is supported by evidence'],
            risk: 'Incomplete compatibility evidence',
            failureHandling: 'Do not decide when evidence is incomplete',
            evidenceRefs: ['tool_call:read-billing-assessment-source'],
          },
        ],
      },
      claims: [{
        claimType: 'strategy',
        statement: 'Inspect authoritative records and verify compatibility before choosing a recovery path.',
        stage: 'task',
        scope: { durability: 'reusable' },
        evidenceRefs: [
          'tool_call:search-billing-assessment-source',
          'tool_call:read-billing-assessment-source',
        ],
      }],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate() { return candidate; },
        async compareEpisode({ episode, experience }) {
          const relation = episode.task.includes('identity')
            ? 'not_applicable'
            : (episode.task.includes('unknown') ? 'unsupported_relation' : 'insufficient_evidence');
          const runId = episode.task.includes('identity')
            ? 'run-identity-not-applicable'
            : (episode.task.includes('unknown') ? 'run-unknown-relation' : 'run-catalog-insufficient');
          return {
            assessments: experience.claims.map((claim) => ({
              claimId: claim.id,
              relation,
              evidenceRefs: [`agent_run:${runId}`],
            })),
          };
        },
      },
    });

    const learned = await learning.learnWorkflow({ settlementId: billing.settlementId });
    assert.equal(learned.status, 'candidate');
    const experienceId = learned.experienceId;

    const notApplicable = await learning.reconcileEpisode({
      experienceId,
      episodeId: identity.episodeId,
    });
    assert.equal(notApplicable.status, 'candidate');
    assert.equal(notApplicable.applied[0].relation, 'not_applicable');
    assert.equal(notApplicable.applied[0].assessmentOnly, true);

    const insufficient = await learning.reconcileEpisode({
      experienceId,
      episodeId: catalog.episodeId,
    });
    assert.equal(insufficient.status, 'candidate');
    assert.equal(insufficient.applied[0].relation, 'insufficient_evidence');
    assert.equal(insufficient.applied[0].assessmentOnly, true);

    const persisted = fixture.store.get(experienceId);
    const validation = learning.validateCandidate({ experienceId });
    const support = validation.claimSupportDiagnostics[0];
    assert.equal(persisted.claims[0].evidence.filter((item) => item.relation === 'supports').length, 2);
    assert.deepEqual(support.workflowIds, [billing.workflowId]);
    assert.deepEqual(support.notApplicableWorkflowIds, [identity.workflowId]);
    assert.deepEqual(support.insufficientEvidenceWorkflowIds, [catalog.workflowId]);
    assert.equal(support.workflowCount, 1);
    assert.equal(support.notApplicableWorkflowCount, 1);
    assert.equal(support.insufficientEvidenceWorkflowCount, 1);

    const unsupported = await learning.reconcileEpisode({
      experienceId,
      episodeId: unknown.episodeId,
    });
    assert.equal(unsupported.status, 'unchanged');
    assert.equal(unsupported.applied.length, 0);
    assert.equal(unsupported.rejected[0].reason, 'relation_invalid');
    assert.equal(learning.validateCandidate({ experienceId }).claimSupportDiagnostics[0].workflowCount, 1);
    assert.equal(validation.status, 'candidate');
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode rejects new fact and risk Claims without reusable scope', async () => {
  const fixture = makeFixture();
  try {
    const first = fixture.seedWorkflow({
      id: 'new-claim-scope-origin',
      condition: 'source reconciliation',
      task: 'Investigate source records and reconcile conflicting values.',
    });
    const second = fixture.seedWorkflow({
      id: 'new-claim-scope-followup',
      condition: 'source reconciliation follow-up',
      task: 'Recheck source records and verify the reconciliation boundary.',
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate() {
          return {
            title: 'Evidence-led source reconciliation',
            summary: 'Discover and compare authoritative source records before deciding.',
            problem: { statement: 'Resolve conflicting source records.', evidenceRefs: ['agent_run:run-new-claim-scope-origin'] },
            problemEvidenceRefs: ['agent_run:run-new-claim-scope-origin'],
            strategy: { steps: [
              { id: 'discover', action: 'Search authoritative records', evidenceRefs: ['tool_call:search-new-claim-scope-origin'] },
              { id: 'compare', action: 'Read and compare records', evidenceRefs: ['tool_call:read-new-claim-scope-origin'] },
            ] },
            claims: [{
              claimType: 'strategy',
              statement: 'Search authoritative records, then compare their values before deciding.',
              stage: 'task',
              scope: { durability: 'reusable' },
              evidenceRefs: ['tool_call:search-new-claim-scope-origin', 'tool_call:read-new-claim-scope-origin'],
            }],
          };
        },
        async compareEpisode() {
          return { assessments: [
            {
              relation: 'new_claim',
              claimType: 'fact',
              statement: 'Source records always contain a stable identifier.',
              evidenceRefs: ['tool_call:search-new-claim-scope-followup'],
            },
            {
              relation: 'new_claim',
              claimType: 'risk',
              statement: 'Reconciling before checking source integrity can propagate incorrect values.',
              evidenceRefs: ['tool_call:read-new-claim-scope-followup'],
            },
            {
              relation: 'new_claim',
              claimType: 'verification',
              statement: 'Verify the reconciled result against an independent receipt.',
              scope: { durability: 'reusable' },
              evidenceRefs: ['tool_call:read-new-claim-scope-followup'],
            },
          ] };
        },
      },
    });
    const learned = await learning.learnWorkflow({ settlementId: first.settlementId });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: second.episodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.deepEqual(result.rejected.map((item) => item.reason).sort(), [
      'fact_claim_requires_explicit_reusable_scope',
      'risk_claim_requires_explicit_reusable_scope',
      'verification_claim_requires_verification_evidence',
    ].sort());
    assert.equal(fixture.store.get(learned.experienceId).claims.length, 1);
    assert.equal(fixture.store.get(learned.experienceId).currentVersion, 1);
  } finally {
    fixture.close();
  }
});

test('production extraction keeps task-local verification and unscoped risk claims out of reusable Experience', async () => {
  const fixture = makeFixture();
  try {
    const workflow = fixture.seedWorkflow({
      id: 'claim-scope-quality',
      condition: 'billing write-contract incompatibility',
      task: 'Investigate billing schema write-contract incompatibility and choose a safe forward fix.',
    });
    const candidate = {
      title: 'Evidence-led recovery method',
      summary: 'Inspect authoritative records and verify the recovery decision.',
      problem: {
        statement: 'Choose a safe recovery path from authoritative evidence.',
        evidenceRefs: ['agent_run:run-claim-scope-quality'],
      },
      problemEvidenceRefs: ['agent_run:run-claim-scope-quality'],
      strategy: {
        objective: 'Build a recovery decision from evidence',
        steps: [
          {
            id: 'discover',
            objective: 'Discover authoritative records',
            action: 'Search the current incident scope',
            dependsOn: [],
            verification: ['Records match the current incident'],
            risk: 'Search may return decoys',
            failureHandling: 'Stop when authoritative records are missing',
            evidenceRefs: ['tool_call:search-claim-scope-quality'],
          },
          {
            id: 'verify',
            objective: 'Verify the recovery decision',
            action: 'Read and compare authoritative records',
            dependsOn: ['discover'],
            verification: ['The decision is supported by evidence'],
            risk: 'Incomplete compatibility evidence',
            failureHandling: 'Do not decide when evidence is incomplete',
            evidenceRefs: ['tool_call:read-claim-scope-quality'],
          },
        ],
      },
      claims: [
        {
          claimType: 'strategy',
          statement: 'Inspect authoritative records and verify compatibility before choosing a recovery path.',
          stage: 'task',
          scope: { value: 'reusable' },
          evidenceRefs: [
            'tool_call:search-claim-scope-quality',
            'tool_call:read-claim-scope-quality',
          ],
        },
        {
          claimType: 'risk',
          statement: '当 schema 已迁移且旧 writer 不兼容时，回滚会导致写入失败。',
          stage: 'task',
          scope: { value: 'reusable' },
          evidenceRefs: ['observation:direct-evidence-claim-scope-quality'],
        },
        {
          claimType: 'risk',
          statement: '当 schema 已迁移、旧 writer 不兼容且无已验证 down migration 时，回滚会导致写入失败。',
          stage: 'task',
          scope: {
            durability: 'reusable',
            conditions: [
              'schema migration has occurred',
              'old writer is incompatible',
              'no verified down migration exists',
            ],
          },
          evidenceRefs: ['observation:direct-evidence-claim-scope-quality'],
        },
        {
          claimType: 'verification',
          statement: '本次报告必须包含精确验收短语。',
          stage: 'task',
          scope: { value: null },
          evidenceRefs: ['agent_run:run-claim-scope-quality'],
        },
      ],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate() { return candidate; },
        async compareEpisode() { return { assessments: [] }; },
      },
    });
    const learned = await learning.learnWorkflow({ settlementId: workflow.settlementId });
    assert.equal(learned.status, 'candidate');
    assert.equal(learned.claims.length, 2);
    assert.deepEqual(learned.claims.map((claim) => claim.claimType), ['strategy', 'risk']);
    assert.equal(learned.claims[0].scope.durability, 'reusable');
    assert.equal(learned.claims[1].scope.durability, 'reusable');
    assert.equal(learned.claims[1].scope.conditions.length, 3);
    assert.deepEqual(
      learned.rejectedClaims.map((claim) => claim.reason).sort(),
      [
        'risk_claim_requires_explicit_applicability_conditions',
        'verification_claim_requires_verification_evidence',
      ].sort(),
    );
    assert.equal(fixture.store.get(learned.experienceId).claims.length, 2);
  } finally {
    fixture.close();
  }
});



test('reconcileEpisode returns auditable diagnostics for a Claim comparison rejected by the context budget', async () => {
  const fixture = makeFixture();
  try {
    const origin = fixture.seedWorkflow({
      id: 'comparison-budget-origin',
      condition: 'comparison budget origin',
      task: 'Inspect authoritative records before choosing a recovery path.',
    });
    const followup = fixture.seedWorkflow({
      id: 'comparison-budget-followup',
      condition: 'comparison budget followup',
      task: 'Reassess the recovery path with the available execution evidence.',
      existingWorkflowId: origin.workflowId,
      createSettlement: false,
    });
    // Seed a valid Candidate directly: this test targets reconciliation's
    // over-budget comparison handling, not the extractor's candidate-quality gate.
    const experience = fixture.store.create({
      originEpisodeId: origin.episodeId,
      title: 'Evidence-led recovery',
      summary: 'Inspect authoritative records before deciding.',
      strategy: {
        objective: 'Ground the decision in source evidence',
        steps: [{
          id: 'inspect',
          objective: 'Inspect authoritative records',
          action: 'Read the selected source records',
          dependsOn: [],
          verification: ['The selected records support the decision'],
          risk: 'A stale record may mislead the decision',
          failureHandling: 'Stop when source evidence is incomplete',
        }],
      },
      claims: [{
        claimType: 'strategy',
        statement: 'Inspect authoritative records before choosing a recovery path.',
        scope: { durability: 'reusable', conditions: ['Authoritative records are available'] },
        evidenceRefs: ['tool_call:search-comparison-budget-origin'],
      }],
    });
    const claimId = experience.claims[0].id;
    const reconciler = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate() { return null; },
        async compareEpisode() {
          return { assessments: [{
            claimId,
            relation: 'insufficient_evidence',
            evidenceRefs: [],
            assessmentSource: 'runtime_retry_context_too_large',
            assessmentReason: '完整 Claim 与映射证据超过比较预算；未发送截断数据。',
            contextChars: 17001,
            contextBudgetChars: 16000,
          }] };
        },
      },
    });
    const result = await reconciler.reconcileEpisode({
      experienceId: experience.id,
      episodeId: followup.episodeId,
    });
    assert.equal(result.applied.length, 1);
    assert.equal(result.applied[0].applied, false);
    assert.equal(result.applied[0].reason, 'assessment_has_no_episode_evidence');
    assert.equal(result.applied[0].assessmentSource, 'runtime_retry_context_too_large');
    assert.equal(result.applied[0].assessmentReason, '完整 Claim 与映射证据超过比较预算；未发送截断数据。');
    assert.equal(result.applied[0].contextChars, 17001);
    assert.equal(result.applied[0].contextBudgetChars, 16000);
    assert.equal(fixture.store.get(experience.id).status, 'candidate');
  } finally {
    fixture.close();
  }
});