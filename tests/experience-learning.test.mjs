import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import {
  ExperienceLearningError,
  createExperienceLearning,
} from '../src/core/experience-learning.js';
import { createExperienceModelAdapter } from '../src/core/experience-model-adapter.js';
import { episodeEvidenceMap } from '../src/core/experience-evidence.js';

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-learning-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  return {
    root,
    project,
    store,
    seedEpisode({
      id = 'ep-1',
      outcome = 'success',
      evidenceRefs = [
        'tool_call:call-1',
        'transaction:tx-1',
        'edit_verification:v-1',
        'task_acceptance:a-1',
      ],
      events = [
        {
          type: 'tool_call',
          tool: 'document.save',
          status: 'succeeded',
          evidenceRefs: ['tool_call:call-1'],
        },
      ],
      toolCalls = [{
        id: 'call-1',
        tool: 'document.save',
        status: 'succeeded',
      }],
      observations = [],
      experienceUsages = [],
      workflowId = null,
      workflowExists = false,
      task = '统一日期口径',
      answer = null,
      stage = 'task',
      conditionProfile = null,
    } = {}) {
      const snapshot = {
        schemaVersion: 1,
        run: {
          id: `run-${id}`,
          status: 'done',
          outcome,
          question: task,
          answer,
          workflow: {
            stage,
            ...(conditionProfile ? { conditionProfile } : {}),
          },
        },
        events,
        evidenceRefs,
        toolCalls,
        observations,
        acceptances: [],
        experienceUsages,
        agentToolRuns: [],
        reviewAcceptances: [],
        saveReceipts: [],
      };
      if (workflowId) {
        const now = Date.now();
        if (!workflowExists) {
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
        `).run(`run-${id}`, project.projectId, `run-${id}`, now, workflowId);
      }
      const snapshotJson = JSON.stringify(snapshot);
      project.db.prepare(`
        INSERT INTO experience_episodes
          (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
           snapshot_hash, started_at, finished_at, created_at)
        VALUES (?, ?, ?, 'done', ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        project.projectId,
        `run-${id}`,
        outcome,
        snapshotJson,
        hash(snapshotJson),
        Date.now() - 1000,
        Date.now(),
        Date.now(),
      );
      return id;
    },
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function settleEpisode(fixture, episodeId, {
  workflowId = `workflow-${episodeId}`,
  outcome = 'success',
  learningReady = 1,
  positiveLearningReady = 1,
  conditionProfile = null,
} = {}) {
  const { db, projectId } = fixture.project;
  const now = Date.now();
  const packageJson = JSON.stringify({
    workflowId,
    evidenceRefs: [{
      sourceType: 'work_verification',
      sourceRef: `work_verification:run-${episodeId}`,
    }],
    metadata: conditionProfile ? { conditionProfile } : {},
  });
  db.prepare(`
    INSERT INTO workflow_settlements
      (id, project_id, workflow_id, version, trigger, outcome,
       learning_ready, positive_learning_ready, readiness_json,
       evidence_view_json, package_json, package_hash, created_at)
    VALUES (?, ?, ?, 1, 'test', ?, ?, ?, '{}', '{}', ?, ?, ?)
  `).run(
    `settlement-${episodeId}`, projectId, workflowId, outcome,
    learningReady, positiveLearningReady, packageJson, hash(packageJson), now,
  );
}

function seedWorkflowPackage(fixture, {
  id,
  task = 'Investigate incident evidence and produce a verified recovery decision',
  answer = 'Read the authoritative records, correlate the evidence, and choose the safe recovery method.',
  toolCalls = [
    { id: 'call-search', tool: 'file.search', status: 'succeeded' },
    { id: 'call-read', tool: 'file.read', status: 'succeeded' },
  ],
  stage = 'task',
  additionalEpisodes = [],
  experienceUsages = [],
} = {}) {
  const workflowId = `workflow-${id}`;
  const evidenceRefs = [
    `agent_run:run-${id}`,
    ...toolCalls.map((call) => `tool_call:${call.id}`),
    ...experienceUsages.map((usage) => `experience_usage:${usage.id}`),
  ];
  const episodeId = fixture.seedEpisode({
    id,
    workflowId,
    task,
    answer,
    stage,
    evidenceRefs,
    toolCalls,
    experienceUsages,
    events: toolCalls.map((call) => ({
      type: 'tool_call',
      tool: call.tool,
      status: call.status,
      evidenceRefs: [`tool_call:${call.id}`],
      stage,
    })),
  });
  const episode = fixture.project.db.prepare(
    'SELECT snapshot_hash FROM experience_episodes WHERE id = ? AND project_id = ?',
  ).get(episodeId, fixture.project.projectId);
  const settlementId = `settlement-${id}`;
  const additionalEpisodeRefs = additionalEpisodes.map((additional) => {
    const additionalEpisodeId = fixture.seedEpisode({
      ...additional,
      workflowId,
      workflowExists: true,
    });
    const additionalSnapshot = fixture.project.db.prepare(
      'SELECT snapshot_hash FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(additionalEpisodeId, fixture.project.projectId);
    return {
      episodeId: additionalEpisodeId,
      snapshotHash: additionalSnapshot.snapshot_hash,
      stage: additional.stage ?? 'task',
      learningEligible: true,
      evidenceRefs: additional.evidenceRefs ?? [],
    };
  });
  const packageEvidenceRefs = [
    ...evidenceRefs,
    ...additionalEpisodeRefs.flatMap((item) => item.evidenceRefs),
  ];
  const packageCore = {
    outcome: 'success',
    episodeRefs: [{
      episodeId,
      snapshotHash: episode.snapshot_hash,
      stage,
      learningEligible: true,
    }, ...additionalEpisodeRefs.map(({ evidenceRefs: _evidenceRefs, ...item }) => item)],
    evidenceRefs: packageEvidenceRefs.map((sourceRef) => ({
      sourceType: sourceRef.slice(0, sourceRef.indexOf(':')),
      sourceRef,
    })),
    runs: [{ question: task, answer }],
  };
  const packageHash = hash(JSON.stringify(packageCore));
  const workflowPackage = {
    ...packageCore,
    settlementId,
    settlementVersion: 1,
    packageHash,
  };
  fixture.project.db.prepare(`
    INSERT INTO workflow_settlements
      (id, project_id, workflow_id, version, trigger, outcome,
       learning_ready, positive_learning_ready, readiness_json,
       evidence_view_json, package_json, package_hash, created_at)
    VALUES (?, ?, ?, 1, 'test', 'success', 1, 1, '{}', '{}', ?, ?, ?)
  `).run(
    settlementId,
    fixture.project.projectId,
    workflowId,
    JSON.stringify(workflowPackage),
    packageHash,
    Date.now(),
  );
  return { episodeId, workflowId, settlementId, evidenceRefs, answer };
}

function fakeAdapter(candidate) {
  return {
    async extractCandidate() {
      return candidate;
    },
  };
}

const VALID_CANDIDATE = {
  title: '统一日期口径后再修正合计行',
  summary: '修改报表日期格式时同时检查合计行引用',
  problem: { goal: '统一日期格式' },
  strategy: { steps: [
    {
      action: 'edit',
      description: '统一日期格式',
      verification: ['日期格式符合目标口径'],
      evidenceRefs: ['tool_call:call-1'],
    },
    {
      action: 'verify',
      description: '检查合计行引用',
      verification: ['合计行引用与明细一致'],
      evidenceRefs: ['transaction:tx-1'],
    },
  ] },
  applicability: ['存在合计行'],
  exclusions: ['独立明细表'],
  claims: [
    {
      claimType: 'strategy',
      statement: '先统一日期格式，再修正合计行',
      evidenceRefs: ['tool_call:call-1', 'transaction:tx-1'],
    },
    {
      claimType: 'verification',
      statement: '保存后必须重新验证',
      evidenceRefs: ['edit_verification:v-1'],
    },
    {
      claimType: 'applicability',
      statement: '存在合计行时适用',
      evidenceRefs: ['task_acceptance:a-1'],
    },
  ],
};

test('learnWorkflow retains a problem-grounded multi-step read-only method and supplies the final answer', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, {
      id: 'workflow-read-only-method',
      experienceUsages: [{
        id: 'prior-step-failure',
        experienceId: 'experience-prior',
        experienceVersionId: 'version-4',
        stage: 'executed',
        decision: 'failed',
        outcome: 'failed',
        detail: { stepId: 'correlate-recovery-constraints', reason: 'The compatibility check failed.' },
      }],
    });
    let receivedEpisode = null;
    const candidate = {
      title: 'Evidence-led incident recovery analysis',
      summary: 'Discover authoritative records, read them, then correlate constraints before selecting recovery.',
      problem: {
        statement: 'Choose a safe recovery path from conflicting incident, schema and runbook evidence.',
        evidenceRefs: [`agent_run:run-workflow-read-only-method`],
      },
      problemEvidenceRefs: [`agent_run:run-workflow-read-only-method`],
      strategy: {
        objective: 'Build a verified recovery decision from authoritative evidence',
        steps: [
          {
            id: 'discover-authoritative-records',
            objective: 'Locate the authoritative incident evidence',
            action: 'Search only the task-defined authoritative record scope',
            dependsOn: [],
            verification: ['The results identify the authoritative records'],
            risk: 'A broad search may include stale or decoy records',
            failureHandling: 'Keep the search scoped and stop if authoritative records are absent',
            evidenceRefs: ['tool_call:call-search'],
          },
          {
            id: 'correlate-recovery-constraints',
            objective: 'Correlate the incident, deployment, schema and recovery evidence',
            action: 'Read the authoritative records and compare compatibility and rollback evidence',
            dependsOn: ['discover-authoritative-records'],
            verification: ['The recovery decision is supported by the source records'],
            risk: 'Deployment chronology alone may be mistaken for rollback safety',
            failureHandling: 'Do not select a recovery branch when compatibility evidence is incomplete',
            evidenceRefs: ['tool_call:call-read'],
          },
        ],
      },
      applicability: { conditions: ['multi-source incident recovery analysis'] },
      exclusions: { conditions: [] },
      claims: [{
        claimType: 'strategy',
        statement: 'Search authoritative records first, then correlate schema compatibility and recovery evidence before choosing a recovery path.',
        stage: 'workflow',
        scope: { durability: 'reusable' },
        evidenceRefs: ['tool_call:call-search', 'tool_call:call-read'],
      }],
    };
    Object.defineProperty(candidate, '_extractionRepair', {
      value: { attempted: true, repaired: true, missingBefore: ['claims.structure'], missingAfter: [] },
      enumerable: false,
    });
    Object.defineProperty(candidate, '_modelUsage', {
      value: { calls: 2, inputTokens: 30, outputTokens: 12 },
      enumerable: false,
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        async extractCandidate({ episode }) {
          receivedEpisode = episode;
          return candidate;
        },
      },
    });
    const result = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    assert.ok(receivedEpisode.answer.includes(seeded.answer));
    assert.ok(receivedEpisode.evidenceCatalog.some((item) => (
      item.ref === 'tool_call:call-search' && item.sourceType === 'tool_call'
    )));
    assert.equal(receivedEpisode.toolCalls.length, 2);
    assert.deepEqual(receivedEpisode.experienceUsages, [{
      id: 'prior-step-failure',
      experienceId: 'experience-prior',
      experienceVersionId: 'version-4',
      stage: 'executed',
      decision: 'failed',
      outcome: 'failed',
      detail: {
        stepId: 'correlate-recovery-constraints',
        stepIndex: null,
        stepStatus: 'failed',
        verificationStatus: null,
        sourceStepId: null,
        adaptationDecision: null,
        reason: 'The compatibility check failed.',
        failureReason: null,
        relevanceScore: null,
        applicabilityScore: null,
        riskScore: null,
        differences: [],
        requiredChecks: [],
        evidenceRefs: [],
      },
      episodeId: seeded.episodeId,
    }]);
    assert.equal(result.extractionDiagnostics.workflowEvidenceDiagnostics.snapshotToolCallCount, 2);
    assert.equal(result.extractionDiagnostics.workflowEvidenceDiagnostics.packageToolCallEvidenceCount, 2);
    assert.equal(result.extractionDiagnostics.workflowEvidenceDiagnostics.modelVisibleToolCallCount, 2);
    assert.equal(result.status, 'candidate');
    assert.equal(result.qualityAssessment.workflowType, 'read_only');
    assert.equal(result.qualityAssessment.readOnlyWithoutDiagnostic, false);
    assert.equal(result.qualityAssessment.reusableSignal, true);
    assert.equal(result.extractionDiagnostics.structuredStepCount, 2);
    assert.equal(result.extractionDiagnostics.capabilityGroundedStepCount, 2);
    assert.deepEqual(result.extractionDiagnostics.semanticRepair, {
      attempted: true, repaired: true, missingBefore: ['claims.structure'], missingAfter: [],
    });
    assert.deepEqual(result.extractionDiagnostics.modelUsage, {
      calls: 2, inputTokens: 30, outputTokens: 12,
    });
    assert.deepEqual(result.extractionDiagnostics.claimShapeDiagnostics, [{
      claimIndex: 0,
      keys: ['claimType', 'evidenceRefs', 'scope', 'stage', 'statement'],
      claimType: 'strategy',
      typeAlias: null,
      hasStatement: true,
      hasTextAlias: false,
    }]);
    assert.equal(fixture.store.get(result.experienceId).claims.length, 1);
    assert.equal(fixture.store.get(result.experienceId).claims[0].scope.stage, 'task');
  } finally {
    fixture.close();
  }
});

test('learnWorkflow keeps routine one-step read-only browsing as an Episode', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, { id: 'workflow-routine-read-only' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        title: 'Routine source lookup',
        summary: 'Read a source file.',
        problem: null,
        causal: null,
        strategy: {
          steps: [{
            id: 'read-source',
            objective: 'Read the requested source',
            action: 'Read the requested source file',
            dependsOn: [],
            verification: ['The requested source is returned'],
            risk: 'The source may be unavailable',
            failureHandling: 'Report the missing source',
            evidenceRefs: ['tool_call:call-read'],
          }],
        },
        claims: [{
          claimType: 'strategy',
          statement: 'Read the requested source file.',
          stage: 'task',
          scope: { durability: 'reusable' },
          evidenceRefs: ['tool_call:call-read'],
        }],
      }),
    });
    const result = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    assert.equal(result.status, 'not_candidate');
    assert.equal(result.reason, 'no_reusable_signal');
    assert.equal(result.qualityAssessment.readOnlyWithoutDiagnostic, true);
    assert.equal(result.extractionDiagnostics.structuredStepCount, 1);
    assert.equal(result.experienceId, null);
  } finally {
    fixture.close();
  }
});

test('extractCandidate repairs malformed Claims before evidence-bound learning', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      id: 'ep-repaired-claims',
      task: 'Review record_type: incident evidence in the current project',
      evidenceRefs: ['tool_call:call-1', 'transaction:tx-1'],
      toolCalls: [{
        id: 'call-1',
        tool: 'file.search',
        status: 'succeeded',
        argsRedacted: { query: 'record_type: incident' },
      }],
      events: [{
        type: 'tool_call',
        tool: 'file.search',
        status: 'succeeded',
        evidenceRefs: ['tool_call:call-1'],
      }],
    });
    let calls = 0;
    const adapter = createExperienceModelAdapter({
      provider: {
        async generate() {
          calls += 1;
          return {
            text: JSON.stringify(calls === 1 ? {
              title: 'Scoped incident evidence review',
              summary: 'Search authorized evidence and preserve verified results.',
              problem: { statement: 'Identify authoritative incident evidence' },
              strategy: { steps: [{
                id: 'search-authorized-evidence',
                objective: 'Search authorized incident evidence',
                action: 'Search the scoped records and retain the result',
                dependsOn: [],
                verification: ['The result is limited to the authorized scope'],
                risk: 'Decoy records may be returned',
                failureHandling: 'Preserve the failed search result and stop',
                evidenceRefs: ['tool_call:call-1'],
              }] },
              applicability: { methodMatch: {
                operationClass: 'scoped_read_only_investigation',
                scope: 'Current project incident evidence',
                selection: { kind: 'exact_text', value: 'record_type: incident' },
                sourceQuotes: { operationClass: 'Review record_type: incident evidence', scope: 'current project', selection: 'record_type: incident' },
                exclusions: [],
              } },
              exclusions: { conditions: [] },
              claims: [{ type: 'strategy', text: 'Malformed first-pass claim' }],
            } : {
              claims: [{
                claimType: 'strategy',
                statement: 'Search authorized incident records before drawing conclusions.',
                stage: 'workflow',
                scope: { durability: 'reusable' },
                evidenceRefs: ['tool_call:call-1'],
              }],
            }),
          };
        },
      },
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: adapter,
    });
    const result = await learning.learn({ episodeId });
    assert.equal(calls, 3);
    assert.equal(result.status, 'candidate');
    assert.equal(result.claims.length, 1);
    assert.equal(result.claims[0].claimType, 'strategy');
    assert.deepEqual(result.rejectedClaims, []);
    const persisted = fixture.store.get(result.experienceId);
    assert.equal(persisted.claims.length, 1);
    assert.equal(persisted.claims[0].evidence[0].sourceRef, 'tool_call:call-1');
  } finally {
    fixture.close();
  }
});

test('candidate claims without episode evidence are rejected', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        claims: [{
          claimType: 'strategy',
          statement: '无证据策略',
          evidenceRefs: ['missing', 'tool_call:not-in-episode'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'not_candidate');
    assert.equal(result.reason, 'empty_extraction');
    assert.equal(result.experienceId, null);
    assert.equal(result.claims.length, 0);
    assert.equal(result.rejectedClaims.length, 1);
    assert.equal(fixture.store.list().length, 0);
  } finally {
    fixture.close();
  }
});

test('malformed model Claims are rejected individually without aborting valid extraction', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        claims: [
          { statement: 'missing claim type', evidenceRefs: ['tool_call:call-1'] },
          {
            claimType: 'strategy',
            statement: '先执行有证据支持的方法步骤',
            evidenceRefs: ['tool_call:call-1'],
          },
        ],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'candidate');
    assert.equal(result.claims.length, 1);
    assert.equal(result.claims[0].claimType, 'strategy');
    assert.equal(result.rejectedClaims.length, 1);
    assert.equal(result.rejectedClaims[0].reason, 'invalid_claim_type');
  } finally {
    fixture.close();
  }
});

test('strategy claims reject non-tool executed evidence and retain the Episode', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      evidenceRefs: ['observation:obs-1', 'transaction:tx-1'],
      toolCalls: [],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        strategy: { steps: [{
          action: 'Inspect the source',
          verification: ['The source was inspected'],
          evidenceRefs: ['observation:obs-1'],
        }] },
        claims: [{
          claimType: 'strategy',
          statement: 'Inspect the source before reporting',
          evidenceRefs: ['observation:obs-1', 'transaction:tx-1'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'not_candidate');
    assert.equal(result.reason, 'empty_extraction');
    assert.equal(result.experienceId, null);
    assert.equal(result.rejectedClaims[0].reason, 'strategy_claim_requires_executed_evidence');
    assert.ok(fixture.project.db.prepare(
      'SELECT id FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(episodeId, fixture.project.projectId));
  } finally {
    fixture.close();
  }
});

test('strategy claims require executed tool evidence, not task acceptance evidence', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        claims: [{
          claimType: 'strategy',
          statement: '只凭任务验收描述推断策略已执行',
          evidenceRefs: ['task_acceptance:a-1'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.claims.length, 0);
    assert.equal(result.rejectedClaims[0].reason, 'strategy_claim_requires_executed_evidence');
  } finally {
    fixture.close();
  }
});

test('learning never writes verified or accepted directly', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(VALID_CANDIDATE),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'candidate');
    assert.notEqual(result.status, 'verified');
    assert.equal(fixture.store.get(result.experienceId).status, 'candidate');
    assert.equal(result.claims.length, 3);
    assert.equal(result.rejectedClaims.length, 0);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode skips model comparison for legacy Experiences without Claims', async () => {
  const fixture = makeFixture();
  try {
    const sourceEpisodeId = fixture.seedEpisode({ id: 'ep-empty-claims-source' });
    const nextEpisodeId = fixture.seedEpisode({ id: 'ep-empty-claims-next' });
    const experience = fixture.store.create({
      title: 'Legacy empty Experience',
      summary: 'A historical record without persisted Claims.',
      sourceEpisodeIds: [sourceEpisodeId],
      claims: [],
    });
    let comparisonCalls = 0;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode() {
          comparisonCalls += 1;
          return { assessments: [] };
        },
      },
    });
    const result = await learning.reconcileEpisode({
      experienceId: experience.id,
      episodeId: nextEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.reason, 'no_claims_to_reconcile');
    assert.equal(comparisonCalls, 0);
    assert.equal(fixture.store.get(experience.id).currentVersion, 1);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode preserves structured model-response diagnostics without retaining raw completions', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode({ id: 'ep-diagnostics-source' });
    const learned = await createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(VALID_CANDIDATE),
    }).learn({ episodeId: firstEpisodeId });
    const nextEpisodeId = fixture.seedEpisode({ id: 'ep-diagnostics-next' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode() {
          const error = new Error('模型返回的 JSON 无法解析。');
          error.code = 'EXPERIENCE_MODEL_BAD_JSON';
          error.responseDiagnostics = {
            first: { finishReason: 'length', completionTokens: 4096, textLength: 12000 },
            retry: { finishReason: 'stop', completionTokens: 512, textLength: 1400 },
          };
          error.raw = 'must-not-be-retained';
          throw error;
        },
      },
    });

    await assert.rejects(
      () => learning.reconcileEpisode({ experienceId: learned.experienceId, episodeId: nextEpisodeId }),
      (error) => {
        assert.equal(error.code, 'EXPERIENCE_COMPARISON_FAILED');
        assert.equal(error.causeCode, 'EXPERIENCE_MODEL_BAD_JSON');
        assert.deepEqual(error.responseDiagnostics, {
          first: { finishReason: 'length', completionTokens: 4096, textLength: 12000 },
          retry: { finishReason: 'stop', completionTokens: 512, textLength: 1400 },
        });
        assert.equal(JSON.stringify(error).includes('must-not-be-retained'), false);
        return true;
      },
    );
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode adds supporting evidence from a second successful Episode', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'supports',
              evidenceRefs: ['tool_call:call-2', 'transaction:tx-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      evidenceRefs: ['tool_call:call-2', 'transaction:tx-2'],
      toolCalls: [{ id: 'call-2', tool: 'file.read', status: 'succeeded' }],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'candidate');
    assert.equal(result.version, 2);
    const updated = fixture.store.get(learned.experienceId);
    assert.deepEqual(updated.sourceEpisodeIds, ['ep-1', 'ep-2']);
    const strategy = updated.claims.find((claim) => claim.claimType === 'strategy');
    assert.ok(strategy.evidence.some((evidence) => (
      evidence.sourceRef === 'tool_call:call-2' && evidence.episodeId === 'ep-2'
    )));
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode exposes Episode-owned Experience usage outcomes as structured learning feedback', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode({ id: 'ep-usage-source' });
    let comparedEpisode = null;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ episode, experience }) {
          comparedEpisode = episode;
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'applicability').id,
              relation: 'supports',
              evidenceRefs: ['experience_usage:usage-step-failed'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const usage = {
      id: 'usage-step-failed',
      experienceId: learned.experienceId,
      experienceVersionId: 'experience-version-1',
      stage: 'executed',
      decision: 'direct',
      outcome: 'failed',
      detail: {
        stepId: 'cross-check',
        stepIndex: 1,
        stepStatus: 'failed',
        verificationStatus: 'failed',
        reason: 'The cross-check did not match the expected result.',
        toolArguments: { path: '/must-not-enter-learning-context.txt' },
        evidence: ['tool_call:call-2', 'missing:evidence'],
      },
    };
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-usage-feedback',
      outcome: 'success',
      evidenceRefs: ['tool_call:call-2', 'experience_usage:usage-step-failed'],
      toolCalls: [{ id: 'call-2', tool: 'file.read', status: 'succeeded' }],
      experienceUsages: [usage],
    });

    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });

    assert.equal(result.status, 'unchanged');
    assert.equal(result.applied.length, 0);
    assert.equal(result.rejected[0].reason, 'evidence_not_usable_for_claim_type');
    assert.equal(comparedEpisode.experienceUsages.length, 1);
    assert.deepEqual(comparedEpisode.experienceUsages[0], {
      id: 'usage-step-failed',
      experienceId: learned.experienceId,
      experienceVersionId: 'experience-version-1',
      stage: 'executed',
      decision: 'direct',
      outcome: 'failed',
      detail: {
        stepId: 'cross-check',
        stepIndex: 1,
        stepStatus: 'failed',
        verificationStatus: 'failed',
        sourceStepId: null,
        adaptationDecision: null,
        reason: 'The cross-check did not match the expected result.',
        failureReason: null,
        relevanceScore: null,
        applicabilityScore: null,
        riskScore: null,
        differences: [],
        requiredChecks: [],
        evidenceRefs: ['tool_call:call-2'],
      },
      episodeId: 'ep-usage-feedback',
    });
    assert.ok(comparedEpisode.evidenceRefs.includes('experience_usage:usage-step-failed'));
    assert.equal(JSON.stringify(comparedEpisode).includes('/must-not-enter-learning-context.txt'), false);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode never treats Experience usage telemetry as applicability assessment evidence', async () => {
  for (const relation of ['not_applicable', 'insufficient_evidence']) {
    const fixture = makeFixture();
    try {
      const firstEpisodeId = fixture.seedEpisode({ id: `ep-usage-assessment-source-${relation}` });
      let claimId = null;
      const learning = createExperienceLearning({
        db: fixture.project.db,
        projectId: fixture.project.projectId,
        store: fixture.store,
        modelAdapter: {
          ...fakeAdapter(VALID_CANDIDATE),
          async compareEpisode({ experience }) {
            claimId = experience.claims.find((claim) => claim.claimType === 'applicability').id;
            return {
              assessments: [{
                claimId,
                relation,
                evidenceRefs: ['experience_usage:usage-assessment-only'],
              }],
            };
          },
        },
      });
      const learned = await learning.learn({ episodeId: firstEpisodeId });
      const usage = {
        id: 'usage-assessment-only',
        experienceId: learned.experienceId,
        experienceVersionId: 'experience-version-1',
        stage: 'adopted',
        decision: 'runtime_work_plan_authorized',
        outcome: null,
        detail: { stepId: null },
      };
      const secondEpisodeId = fixture.seedEpisode({
        id: `ep-usage-assessment-feedback-${relation}`,
        outcome: 'success',
        evidenceRefs: ['experience_usage:usage-assessment-only'],
        experienceUsages: [usage],
      });
      const result = await learning.reconcileEpisode({
        experienceId: learned.experienceId,
        episodeId: secondEpisodeId,
      });

      assert.equal(result.status, 'unchanged');
      assert.equal(result.applied.filter((item) => item.applied).length, 0);
      assert.equal(result.rejected[0].claimId, claimId);
      assert.equal(result.rejected[0].reason, 'evidence_not_usable_for_claim_type');
      assert.equal(fixture.store.get(learned.experienceId).claims
        .find((claim) => claim.id === claimId).evidence
        .some((item) => item.sourceRef === 'experience_usage:usage-assessment-only'), false);
    } finally {
      fixture.close();
    }
  }
});

test('reconcileEpisode trusts a positive Root Workflow settlement when a read-only Episode is unverified', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode({
      id: 'ep-settled-1',
      outcome: 'success',
      workflowId: 'workflow-settled-1',
      evidenceRefs: ['tool_call:call-1', 'tool_call:call-1b', 'transaction:tx-1', 'edit_verification:v-1', 'task_acceptance:a-1'],
      toolCalls: [
        { id: 'call-1', tool: 'file.search', status: 'succeeded' },
        { id: 'call-1b', tool: 'file.read', status: 'succeeded' },
      ],
    });
    settleEpisode(fixture, firstEpisodeId, { workflowId: 'workflow-settled-1', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe"}} });
    const settledCandidate = {
      ...VALID_CANDIDATE,
      strategy: {
        steps: [
          { id: 'find-source', action: 'Find the authoritative source.', verification: ['The source is located.'], evidenceRefs: ['tool_call:call-1'] },
          { id: 'read-source', action: 'Read and compare the source.', verification: ['The source values are confirmed.'], evidenceRefs: ['tool_call:call-1b'] },
        ],
      },
      claims: VALID_CANDIDATE.claims.map((claim) => claim.claimType === 'strategy'
        ? { ...claim, evidenceRefs: ['tool_call:call-1', 'tool_call:call-1b'] }
        : claim),
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(settledCandidate),
        async compareEpisode({ experience, episode }) {
          const suffix = episode.id === 'ep-settled-3' ? '3'
            : episode.id === 'ep-settled-4' ? '4'
              : episode.id === 'ep-settled-5' ? '5' : '2';
          return {
            assessments: experience.claims.map((claim) => {
              const sourceRef = ({
                strategy: 'tool_call:call-' + suffix,
                verification: 'edit_verification:v-' + suffix,
                applicability: 'task_acceptance:a-' + suffix,
              }[claim.claimType] ?? 'tool_call:call-' + suffix);
              return {
                claimId: claim.id,
                relation: 'supports',
                evidenceRefs: suffix === '3'
                  ? [{ sourceRef, episodeId: secondEpisodeId }]
                  : [sourceRef],
              };
            }),
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-settled-2',
      workflowId: 'workflow-settled-2',
      outcome: 'unverified',
      evidenceRefs: ['tool_call:call-2', 'edit_verification:v-2', 'task_acceptance:a-2'],
      toolCalls: [{ id: 'call-2', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, secondEpisodeId, { workflowId: 'workflow-settled-2', outcome: 'success', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"signing-key-rotation","writer_compatibility":"previous-key","rollback_safety":"safe"}} });

    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'candidate');
    assert.equal(result.applied.length, 3);
    const secondValidation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(secondValidation.status, 'candidate');
    assert.ok(secondValidation.claimSupportDiagnostics.every((item) => item.workflowCount === 2));
    const thirdEpisodeId = fixture.seedEpisode({
      id: 'ep-settled-3',
      workflowId: 'workflow-settled-3',
      outcome: 'unverified',
      evidenceRefs: ['tool_call:call-3', 'edit_verification:v-3', 'task_acceptance:a-3'],
      toolCalls: [{ id: 'call-3', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, thirdEpisodeId, { workflowId: 'workflow-settled-3', outcome: 'success', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"backward-compatible-schema","writer_compatibility":"compatible","rollback_safety":"safe"}} });
    const thirdResult = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: thirdEpisodeId,
    });
    // Reconciliation must ignore the model-proposed episodeId and bind each
    // accepted ref to the Episode currently being reconciled.
    assert.equal(thirdResult.status, 'candidate');
    assert.equal(thirdResult.applied.length, 3);

    // Simulate a malformed legacy/versioned record through the Store API,
    // not direct SQL mutation: the third Episode's refs are persisted under
    // the second Episode. Validation must not count that false independence.
    const beforeCorruption = fixture.store.get(learned.experienceId);
    fixture.store.addVersion(learned.experienceId, {
      claims: beforeCorruption.claims.map((claim) => ({
        claimType: claim.claimType,
        statement: claim.statement,
        scope: claim.scope,
        status: claim.status,
        confidence: claim.confidence,
        evidenceRefs: claim.evidence.map((evidence) => ({
          ...evidence,
          ...(evidence.episodeId === thirdEpisodeId ? { episodeId: secondEpisodeId } : {}),
        })),
      })),
    }, { reason: 'test malformed historical evidence ownership', actor: 'test' });
    const misattributedValidation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(misattributedValidation.status, 'candidate');
    assert.ok(misattributedValidation.claimSupportDiagnostics.every((item) => item.workflowCount === 2));

    const fourthEpisodeId = fixture.seedEpisode({
      id: 'ep-settled-4',
      workflowId: 'workflow-settled-4',
      outcome: 'unverified',
      evidenceRefs: ['tool_call:call-4', 'edit_verification:v-4', 'task_acceptance:a-4'],
      toolCalls: [{ id: 'call-4', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, fourthEpisodeId, { workflowId: 'workflow-settled-4', outcome: 'success', conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe"}} });
    const fourthResult = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: fourthEpisodeId,
    });
    assert.equal(fourthResult.status, 'candidate');
    assert.equal(fourthResult.applied.length, 3);
    const fourthValidation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(fourthValidation.status, 'candidate');
    assert.ok(fourthValidation.claimSupportDiagnostics.every((item) => item.workflowCount === 3));
    assert.ok(fourthValidation.claimSupportDiagnostics.every((item) => item.distinctConditionCount === 2));
    assert.equal(fourthValidation.evidenceAssessment.crossConditionValidation, 'insufficient_evidence');

    const fifthEpisodeId = fixture.seedEpisode({
      id: 'ep-settled-5',
      workflowId: 'workflow-settled-5',
      outcome: 'unverified',
      evidenceRefs: ['tool_call:call-5', 'edit_verification:v-5', 'task_acceptance:a-5'],
      toolCalls: [{ id: 'call-5', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, fifthEpisodeId, {
      workflowId: 'workflow-settled-5',
      outcome: 'success',
      conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"backward-compatible-schema","writer_compatibility":"compatible","rollback_safety":"safe"}},
    });
    const fifthResult = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: fifthEpisodeId,
    });
    assert.equal(fifthResult.status, 'candidate');
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'verified', JSON.stringify({
      sourceEpisodeIds: fixture.store.get(learned.experienceId).sourceEpisodeIds,
      claimSupport: validation.claimSupportDiagnostics,
      checks: validation.checks,
    }));
    assert.ok(validation.claimSupportDiagnostics.every((item) => item.workflowCount >= 3));
    assert.ok(validation.claimSupportDiagnostics.every((item) => item.distinctConditionCount === 3));
    assert.equal(validation.evidenceAssessment.crossConditionValidation, 'passed');
    assert.equal(validation.evidenceAssessment.distinctConditionCount, 3);
    assert.ok(validation.checks.every((check) => check.ok));
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode does not accept support from a workflow without positive learning readiness', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode({ id: 'ep-positive-1', workflowId: 'workflow-positive-1' });
    settleEpisode(fixture, firstEpisodeId, { workflowId: 'workflow-positive-1' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'supports',
              evidenceRefs: ['tool_call:call-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-diagnostic-only',
      workflowId: 'workflow-diagnostic-only',
      outcome: 'success',
      evidenceRefs: ['tool_call:call-2'],
    });
    settleEpisode(fixture, secondEpisodeId, {
      workflowId: 'workflow-diagnostic-only',
      positiveLearningReady: 0,
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.rejected[0].reason, 'episode_outcome_not_successful');
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode skips terminal Experiences without invoking model comparison', async () => {
  for (const terminalStatus of ['overturned', 'deprecated', 'rejected']) {
    const fixture = makeFixture();
    try {
      const originEpisodeId = fixture.seedEpisode({ id: `terminal-origin-${terminalStatus}` });
      const nextEpisodeId = fixture.seedEpisode({
        id: `terminal-next-${terminalStatus}`,
        evidenceRefs: ['tool_call:call-next'],
        toolCalls: [{ id: 'call-next', tool: 'file.read', status: 'succeeded' }],
      });
      let compareCalls = 0;
      const learning = createExperienceLearning({
        db: fixture.project.db,
        projectId: fixture.project.projectId,
        store: fixture.store,
        modelAdapter: {
          ...fakeAdapter(VALID_CANDIDATE),
          async compareEpisode() {
            compareCalls += 1;
            return { assessments: [] };
          },
        },
      });
      const learned = await learning.learn({ episodeId: originEpisodeId });
      if (terminalStatus === 'overturned') {
        fixture.store.setStatus(learned.experienceId, 'verified', { reason: 'seed terminal state' });
        fixture.store.setStatus(learned.experienceId, 'overturned', { reason: 'seed terminal state' });
      } else {
        fixture.store.setStatus(learned.experienceId, terminalStatus, { reason: 'seed terminal state' });
      }
      const versionBefore = fixture.store.get(learned.experienceId).currentVersion;

      const result = await learning.reconcileEpisode({
        experienceId: learned.experienceId,
        episodeId: nextEpisodeId,
      });

      assert.equal(result.status, terminalStatus);
      assert.equal(result.reason, 'terminal_experience');
      assert.deepEqual(result.applied, []);
      assert.deepEqual(result.rejected, []);
      assert.equal(compareCalls, 0);
      assert.equal(fixture.store.get(learned.experienceId).currentVersion, versionBefore);
    } finally {
      fixture.close();
    }
  }
});

test('reconcileEpisode preserves a learning-ready failed Root Workflow for contradiction review', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    let comparedOutcome = null;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ episode, experience }) {
          comparedOutcome = episode.outcomeStatus;
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'contradicts',
              evidenceRefs: ['edit_verification:v-failed-root'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const workflowId = 'workflow-failed-root-reconciliation';
    const failedEpisodeId = fixture.seedEpisode({
      id: 'ep-failed-root-reconciliation',
      workflowId,
      outcome: 'failed',
      evidenceRefs: ['edit_verification:v-failed-root'],
    });
    settleEpisode(fixture, failedEpisodeId, {
      workflowId,
      outcome: 'failed',
      learningReady: 1,
      positiveLearningReady: 0,
    });

    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: failedEpisodeId,
    });

    assert.equal(comparedOutcome, 'failed');
    assert.equal(result.status, 'contested');
    assert.ok(fixture.store.get(learned.experienceId).claims
      .find((claim) => claim.claimType === 'strategy').evidence
      .some((evidence) => evidence.relation === 'contradicts'
        && evidence.episodeId === failedEpisodeId));
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode marks an experience contested when a later Episode contradicts a claim', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'contradicts',
              evidenceRefs: ['edit_verification:v-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      outcome: 'failed',
      evidenceRefs: ['edit_verification:v-2'],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'contested');
    const updated = fixture.store.get(learned.experienceId);
    assert.equal(updated.status, 'contested');
    const strategy = updated.claims.find((claim) => claim.claimType === 'strategy');
    assert.ok(strategy.evidence.some((evidence) => (
      evidence.relation === 'contradicts' && evidence.episodeId === 'ep-2'
    )));
  } finally {
    fixture.close();
  }
});

test('validateCandidate restores a contested Experience only after a revised Claim passes every gate', async () => {
  const fixture = makeFixture();
  try {
    const profile = (changeType) => ({
      schemaVersion: 1,
      taxonomy: 'incident-recovery',
      dimensions: {
        change_type: changeType,
        writer_compatibility: 'compatible',
        rollback_safety: 'safe',
      },
    });
    const seedPositiveWorkflow = (index, changeType) => {
      const episodeId = fixture.seedEpisode({
        id: `ep-revalidation-${index}`,
        workflowId: `workflow-revalidation-${index}`,
        outcome: 'success',
        evidenceRefs: [
          `tool_call:call-${index}a`,
          `tool_call:call-${index}b`,
          `edit_verification:v-${index}`,
          `task_acceptance:a-${index}`,
        ],
        toolCalls: [
          { id: `call-${index}a`, tool: 'file.read', status: 'succeeded' },
          { id: `call-${index}b`, tool: 'file.read', status: 'succeeded' },
        ],
      });
      settleEpisode(fixture, episodeId, {
        workflowId: `workflow-revalidation-${index}`,
        outcome: 'success',
        conditionProfile: profile(changeType),
      });
      return episodeId;
    };

    const firstEpisodeId = seedPositiveWorkflow(1, 'schema-write');
    const candidate = {
      ...VALID_CANDIDATE,
      strategy: {
        steps: [
          { id: 'read-primary', action: 'Read primary source', verification: ['Primary source is present'], evidenceRefs: ['tool_call:call-1a'] },
          { id: 'cross-check', action: 'Cross-check source', verification: ['Values agree'], evidenceRefs: ['tool_call:call-1b'] },
        ],
      },
      claims: VALID_CANDIDATE.claims.map((claim) => ({
        ...claim,
        evidenceRefs: claim.claimType === 'strategy'
          ? ['tool_call:call-1a', 'tool_call:call-1b']
          : claim.claimType === 'verification'
            ? ['edit_verification:v-1']
            : ['task_acceptance:a-1'],
      })),
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(candidate),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'contradicts',
              evidenceRefs: ['edit_verification:v-4'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    assert.ok(learned.experienceId);

    const secondEpisodeId = seedPositiveWorkflow(2, 'key-rotation');
    const thirdEpisodeId = seedPositiveWorkflow(3, 'compatible-migration');
    const current = fixture.store.get(learned.experienceId);
    const support = (sourceType, sourceRef, episodeId) => ({
      sourceType,
      sourceRef,
      episodeId,
      relation: 'supports',
    });
    const expandedClaims = current.claims.map((claim) => {
      const additions = claim.claimType === 'strategy'
        ? [
          support('tool_call', 'tool_call:call-2a', secondEpisodeId),
          support('tool_call', 'tool_call:call-2b', secondEpisodeId),
          support('tool_call', 'tool_call:call-3a', thirdEpisodeId),
          support('tool_call', 'tool_call:call-3b', thirdEpisodeId),
        ]
        : claim.claimType === 'verification'
          ? [
            support('edit_verification', 'edit_verification:v-2', secondEpisodeId),
            support('edit_verification', 'edit_verification:v-3', thirdEpisodeId),
          ]
          : [
            support('task_acceptance', 'task_acceptance:a-2', secondEpisodeId),
            support('task_acceptance', 'task_acceptance:a-3', thirdEpisodeId),
          ];
      return {
        claimType: claim.claimType,
        statement: claim.statement,
        scope: claim.scope,
        confidence: claim.confidence,
        evidenceRefs: [...claim.evidence, ...additions],
      };
    });
    fixture.store.addVersion(learned.experienceId, {
      claims: expandedClaims,
      sourceEpisodeIds: [secondEpisodeId, thirdEpisodeId],
    }, { reason: 'add independent positive workflow support' });
    const firstValidation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(firstValidation.status, 'verified');
    assert.ok(firstValidation.checks.every((check) => check.ok));

    const fourthEpisodeId = fixture.seedEpisode({
      id: 'ep-revalidation-4',
      workflowId: 'workflow-revalidation-4',
      outcome: 'success',
      evidenceRefs: ['edit_verification:v-4'],
      toolCalls: [],
    });
    settleEpisode(fixture, fourthEpisodeId, {
      workflowId: 'workflow-revalidation-4',
      outcome: 'success',
      conditionProfile: profile('concurrent-write'),
    });
    const contested = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: fourthEpisodeId,
    });
    assert.equal(contested.status, 'contested');
    assert.equal(fixture.store.get(learned.experienceId).status, 'contested');

    const disputed = fixture.store.get(learned.experienceId);
    const revisedClaims = disputed.claims.map((claim) => ({
      claimType: claim.claimType,
      statement: claim.statement,
      scope: claim.scope,
      confidence: claim.confidence,
      evidenceRefs: claim.evidence
        .filter((item) => item.relation !== 'contradicts')
        .map((item) => ({
          sourceType: item.sourceType,
          sourceRef: item.sourceRef,
          sourceHash: item.sourceHash ?? null,
          relation: item.relation ?? 'supports',
          episodeId: item.episodeId ?? null,
        })),
    }));
    fixture.store.addVersion(learned.experienceId, { claims: revisedClaims }, {
      reason: 'reviewed Claim revision explicitly supersedes the counterexample',
      actor: 'reviewer',
    });

    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'verified', JSON.stringify(validation.checks));
    assert.ok(validation.checks.every((check) => check.ok));
    const restored = fixture.store.get(learned.experienceId);
    assert.equal(restored.status, 'verified');
    assert.ok(restored.events.some((event) => (
      event.eventType === 'validation'
      && event.status === 'verified'
      && event.reason === 'validateCandidate: contested Claim revision revalidated'
    )));
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode maps an exact duplicate new claim to the existing Claim and merges evidence', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode() {
          return {
            assessments: [{
              relation: 'new_claim',
              claimType: 'strategy',
              statement: '  先统一日期格式，再修正合计行  ',
              evidenceRefs: ['tool_call:call-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      evidenceRefs: ['tool_call:call-2'],
      toolCalls: [{ id: 'call-2', tool: 'file.read', status: 'succeeded' }],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'candidate');
    assert.equal(result.applied[0].mergedExistingClaim, true);
    const updated = fixture.store.get(learned.experienceId);
    assert.equal(updated.claims.length, VALID_CANDIDATE.claims.length);
    const strategy = updated.claims.find((claim) => claim.claimType === 'strategy');
    assert.ok(strategy.evidence.some((item) => item.episodeId === 'ep-1'));
    assert.ok(strategy.evidence.some((item) => item.episodeId === 'ep-2'));
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode rejects evidence that does not belong to the new Episode', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'supports',
              evidenceRefs: ['tool_call:not-in-episode'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      evidenceRefs: ['tool_call:call-2'],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.rejected[0].reason, 'evidence_not_in_episode');
    assert.equal(fixture.store.get(learned.experienceId).currentVersion, 1);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode does not accept support from an unsuccessful Episode', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'supports',
              evidenceRefs: ['tool_call:call-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      outcome: 'failed',
      evidenceRefs: ['tool_call:call-2'],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.rejected[0].reason, 'episode_outcome_not_successful');
  } finally {
    fixture.close();
  }
});

test('validateCandidate keeps a single successful episode as Candidate until independent reproduction', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({ outcome: 'success' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(VALID_CANDIDATE),
    });
    const learned = await learning.learn({ episodeId });
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'candidate');
    assert.ok(validation.checks.some((check) => (
      check.name === 'independent_workflow_reproduction' && !check.ok
    )));
    assert.equal(validation.evidenceAssessment.episodeCount, 1);
    assert.equal(validation.evidenceAssessment.crossConditionValidation, 'insufficient_evidence');
    assert.equal(validation.evidenceAssessment.distinctConditionCount, 0);
    assert.equal(validation.evidenceAssessment.requiredDistinctConditionCount, 3);
    assert.equal(validation.evidenceAssessment.maturity, 'not_assessed');
    assert.equal(fixture.store.get(learned.experienceId).status, 'candidate');
  } finally {
    fixture.close();
  }
});


test('validateCandidate rejects a one-step strategy Claim even when its receipt is executed', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({ outcome: 'success' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        strategy: { steps: [{
          action: 'Read the source report',
          verification: ['The source report was opened'],
          evidenceRefs: ['tool_call:call-1'],
        }] },
        claims: [{
          claimType: 'strategy',
          statement: 'Read the source report before preparing the summary',
          evidenceRefs: ['tool_call:call-1'],
        }],
      }),
    });
    const learned = await learning.learn({ episodeId });
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    const check = validation.checks.find((item) => (
      item.name === 'strategy_claims_have_complete_method_steps'
    ));
    assert.equal(validation.status, 'candidate');
    assert.equal(check.ok, false);
    const detail = JSON.parse(check.detail);
    assert.deepEqual(detail.claims[0], {
      claimId: detail.claims[0].claimId,
      linkedStepCount: 1,
      completeStepCount: 1,
      uniqueExecutedEvidenceCount: 1,
      requiredStepCount: 2,
      requiredDistinctEvidenceCount: 2,
    });
    assert.equal(fixture.store.get(learned.experienceId).status, 'candidate');
  } finally {
    fixture.close();
  }
});


test('validateCandidate reports per-Claim workflow evidence diagnostics', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode({ outcome: 'success' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(VALID_CANDIDATE),
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'candidate');
    assert.equal(validation.claimSupportDiagnostics.length, 3);
    assert.ok(validation.claimSupportDiagnostics.every((item) => (
      item.workflowCount < 3
        && item.missingWorkflowCount === 3 - item.workflowCount
    )), JSON.stringify(validation.claimSupportDiagnostics));
    const check = validation.checks.find((item) => item.name === 'claims_have_independent_workflow_support');
    const detail = JSON.parse(check.detail);
    assert.equal(detail.claims.length, 3);
    assert.ok(detail.claims.every((item) => (
      item.workflowIds.length < 3
        && item.missingWorkflowCount === 3 - item.workflowIds.length
    )));
  } finally {
    fixture.close();
  }
});

test('validateCandidate does not promote an unverified episode', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({ outcome: 'unverified' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(VALID_CANDIDATE),
    });
    const learned = await learning.learn({ episodeId });
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'candidate');
    assert.equal(fixture.store.get(learned.experienceId).status, 'candidate');
    assert.ok(validation.checks.some((check) => !check.ok));
  } finally {
    fixture.close();
  }
});

test('episode-local and unclassified fact claims stay out of reusable Experience', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        claims: [
          ...VALID_CANDIDATE.claims,
          {
            claimType: 'fact',
            statement: '本次执行只调用 file.read，未观察到写入操作。',
            scope: { durability: 'episode_local' },
            evidenceRefs: ['tool_call:call-1'],
          },
          {
            claimType: 'fact',
            statement: '未明确可复用范围的事实。',
            evidenceRefs: ['tool_call:call-1'],
          },
        ],
      }),
    });
    const learned = await learning.learn({ episodeId });
    const experience = fixture.store.get(learned.experienceId);
    assert.equal(experience.claims.some((claim) => claim.statement.includes('本次执行只调用')), false);
    assert.equal(experience.claims.some((claim) => claim.statement.includes('未明确可复用范围')), false);
    assert.deepEqual(
      learned.rejectedClaims.map((claim) => claim.reason).sort(),
      [
        'episode_local_observation_not_reusable',
        'fact_claim_requires_explicit_reusable_scope',
      ].sort(),
    );
  } finally {
    fixture.close();
  }
});

test('validateCandidate invalidates mature Experiences but preserves overturned terminal state', async () => {
  for (const initialStatus of ['verified', 'accepted', 'overturned']) {
    const fixture = makeFixture();
    try {
      const episodeId = fixture.seedEpisode();
      const learning = createExperienceLearning({
        db: fixture.project.db,
        projectId: fixture.project.projectId,
        store: fixture.store,
        modelAdapter: fakeAdapter(VALID_CANDIDATE),
      });
      const learned = await learning.learn({ episodeId });
      const verified = fixture.store.setStatus(learned.experienceId, 'verified', {
        reason: 'seed mature lifecycle state',
      });
      if (initialStatus === 'accepted' || initialStatus === 'overturned') {
        fixture.store.accept(learned.experienceId, {
          reviewerId: 'reviewer:test-fixture',
          reason: 'Seed an explicitly reviewed accepted lifecycle state.',
          evidenceRefs: [verified.claims[0].evidence[0].sourceRef],
          expectedVersion: verified.currentVersion,
        });
      }
      const current = fixture.store.get(learned.experienceId);
      fixture.store.addVersion(learned.experienceId, {
        claims: [
          ...current.claims.map((claim) => ({
            claimType: claim.claimType,
            statement: claim.statement,
            scope: claim.scope,
            confidence: claim.confidence,
            evidenceRefs: claim.evidence.map((evidence) => ({
              sourceType: evidence.sourceType,
              sourceRef: evidence.sourceRef,
              sourceHash: evidence.sourceHash ?? null,
              relation: evidence.relation ?? 'supports',
              episodeId: evidence.episodeId ?? null,
            })),
          })),
          {
            claimType: 'fact',
            statement: '存在相反证据',
            scope: { durability: 'reusable' },
            evidenceRefs: [{
              sourceType: 'edit_verification',
              sourceRef: 'edit_verification:v-1',
              relation: 'contradicts',
              episodeId,
            }],
          },
        ],
      }, { reason: 'append an independently grounded counterexample' });

      const validation = learning.validateCandidate({ experienceId: learned.experienceId });
      let persisted = fixture.store.get(learned.experienceId);
      if (initialStatus === 'overturned') {
        fixture.store.setStatus(learned.experienceId, 'overturned', { reason: 'seed terminal lifecycle state' });
        const terminalValidation = learning.validateCandidate({ experienceId: learned.experienceId });
        assert.equal(terminalValidation.status, 'overturned');
        persisted = fixture.store.get(learned.experienceId);
      }
      const expectedStatus = initialStatus === 'overturned' ? 'overturned' : 'contested';
      assert.equal(validation.status, 'contested');
      assert.equal(persisted.status, expectedStatus);
      if (expectedStatus === 'contested') {
        const contestEvent = persisted.events.filter((item) => item.eventType === 'contest').at(-1);
        assert.ok(contestEvent, 'contradiction must create a persisted contest event');
        assert.ok(contestEvent.evidenceRefs.includes('edit_verification:v-1'));
      }
    } finally {
      fixture.close();
    }
  }
});


test('model extraction receives evidence-backed tool identity but never Capability parameters', async () => {
  let promptSeen = null;
  const adapter = createExperienceModelAdapter({
    maxChars: 1400,
    provider: { async generate({ prompt }) {
      promptSeen ??= prompt;
      return { text: JSON.stringify({ title: 'candidate', summary: 'summary', claims: [] }) };
    } },
  });
  await adapter.extractCandidate({
    episode: {
      id: 'ep-1', task: 'edit document', outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'document.apply_edit', status: 'succeeded',
        argsRedacted: { proposalId: 'proposal-1', idempotencyKey: 'key-1' } }],
      events: Array.from({ length: 30 }, (_, index) => ({ type: 'large_event', index, detail: 'x'.repeat(100) })),
      evidenceRefs: ['tool_call:call-1'],
    },
    evidence: ['tool_call:call-1'],
  });
  const payload = JSON.parse(promptSeen.user);
  assert.deepEqual(payload.episode.toolCalls, [{ id: 'call-1', tool: 'document.apply_edit', status: 'succeeded' }]);
  assert.equal(JSON.stringify(payload).includes('idempotencyKey'), false);
  assert.equal(JSON.stringify(payload).includes('proposalId'), false);
  assert.ok(payload.episode.events.length < 30);
  assert.equal(payload.episode.eventsTruncated, true);
});

test('model extraction makes one evidence-grounded repair pass for incomplete method structure', async () => {
  const responses = [
    {
      title: 'candidate',
      summary: 'summary',
      problem: { statement: 'A scoped evidence task', evidenceRefs: ['agent_run:run-1'] },
      strategy: { steps: [] },
      applicability: {
        methodMatch: {
          operationClass: 'read_only_evidence_review',
          scope: 'current project evidence',
          selection: { kind: 'frontmatter_field', field: 'record_type', value: 'source' },
          sourceQuotes: { operationClass: 'Inspect record_type: source', scope: 'current project', selection: 'record_type: source' },
          exclusions: [],
        },
      },
      exclusions: { conditions: [] },
      claims: [],
    },
    {
      title: 'candidate',
      summary: 'summary',
      problem: { statement: 'A scoped evidence task', evidenceRefs: ['agent_run:run-1'] },
      problemEvidenceRefs: ['agent_run:run-1'],
      strategy: {
        objective: 'Find and verify authoritative evidence',
        steps: [{
          id: 'search-authoritative-records',
          objective: 'Find authoritative records',
          action: 'Search the task-defined record type within the authorized scope',
          dependsOn: [],
          verification: ['Search results are limited to the requested record type'],
          risk: 'Broad searches may include decoy records',
          failureHandling: 'Keep empty results scoped and do not broaden the search',
          evidenceRefs: ['tool_call:call-1'],
        }],
      },
      applicability: {
        methodMatch: {
          operationClass: 'read_only_evidence_review',
          scope: 'current project evidence',
          selection: { kind: 'frontmatter_field', field: 'record_type', value: 'source' },
          sourceQuotes: { operationClass: 'Inspect record_type: source', scope: 'current project', selection: 'record_type: source' },
          exclusions: [],
        },
        runtimeMatch: {
          matchPhrases: ['Inspect record_type: source in the current project'],
          requiredTerms: [],
          excludedTerms: [],
        },
      },
      exclusions: { conditions: [] },
      claims: [{
        claimType: 'strategy',
        statement: 'Keep evidence discovery scoped to the authoritative record type',
        stage: 'task',
        scope: { durability: 'reusable' },
        evidenceRefs: ['tool_call:call-1'],
      }],
    },
  ];
  let calls = 0;
  const adapter = createExperienceModelAdapter({
    provider: {
      async generate() {
        const value = responses[calls++];
        return {
          text: JSON.stringify(value),
          usage: { inputTokens: 10, outputTokens: 5 },
        };
      },
    },
  });
  const result = await adapter.extractCandidate({
    episode: {
      id: 'ep-repair',
      task: 'Inspect record_type: source in the current project',
      outcomeStatus: 'success',
      toolCalls: [{ id: 'call-1', tool: 'file.search', status: 'succeeded' }],
      evidenceRefs: ['agent_run:run-1', 'tool_call:call-1'],
    },
    evidence: ['agent_run:run-1', 'tool_call:call-1'],
  });
  assert.equal(calls, 2);
  assert.equal(result.strategy.steps[0].id, 'search-authoritative-records');
  assert.equal(result.claims[0].claimType, 'strategy');
  assert.equal(result._modelUsage.calls, 2);
  assert.equal(result._modelUsage.inputTokens, 20);
  assert.equal(result._modelUsage.outputTokens, 10);
  assert.equal(result._extractionRepair.attempted, true);
  assert.equal(result._extractionRepair.repaired, true);
  assert.deepEqual(result._extractionRepair.missingAfter, []);
});

test('reconciliation receives typed, run-owned evidence without tool arguments', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    let receivedEpisode = null;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ episode }) {
          receivedEpisode = episode;
          return { assessments: [] };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-2',
      workflowId: 'workflow-2',
      evidenceRefs: ['tool_call:call-2', 'work_verification:run-ep-2'],
      toolCalls: [{
        id: 'call-2',
        tool: 'file.read',
        status: 'succeeded',
        argsRedacted: { path: 'docs/private.md' },
      }],
    });
    settleEpisode(fixture, secondEpisodeId, { workflowId: 'workflow-2' });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(receivedEpisode.toolCalls.length, 1);
    assert.deepEqual(receivedEpisode.toolCalls[0], {
      id: 'call-2',
      tool: 'file.read',
      status: 'succeeded',
    });
    const verification = receivedEpisode.evidenceCatalog.find((item) => (
      item.ref === 'work_verification:run-ep-2'
    ));
    assert.equal(verification.sourceType, 'work_verification');
    assert.equal(verification.metadata.settlementId, 'settlement-ep-2');
    assert.equal(verification.metadata.workflowId, 'workflow-2');
    assert.equal(JSON.stringify(receivedEpisode).includes('docs/private.md'), false);
    const firstRow = fixture.project.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ?',
    ).get(firstEpisodeId);
    assert.equal(
      [...episodeEvidenceMap(fixture.project.db, fixture.project.projectId, firstRow).keys()]
        .some((ref) => ref.startsWith('work_verification:')),
      false,
      'an Agent Run ID alone must not be fabricated into a verification receipt',
    );
  } finally {
    fixture.close();
  }
});

test('compareEpisode prompt includes typed evidence and redacted tool calls', async () => {
  let promptSeen = null;
  const adapter = createExperienceModelAdapter({
    provider: { async generate({ prompt }) {
      promptSeen = prompt;
      return { text: JSON.stringify({ assessments: [{ claimId: 'claim-1', relation: 'not_relevant', evidenceRefs: [] }] }) };
    } },
  });
  await adapter.compareEpisode({
    episode: {
      id: 'ep-compare',
      task: 'review incident recovery',
      outcomeStatus: 'success',
      answer: 'FORWARD_FIX after verification',
      events: [{ type: 'verification', status: 'passed' }],
      toolCalls: [{ id: 'call-1', tool: 'file.read', status: 'succeeded' }],
      evidenceCatalog: [{
        ref: 'work_verification:run-1',
        sourceType: 'work_verification',
        metadata: { settlementId: 'settlement-1', workflowId: 'workflow-1' },
      }],
      evidenceRefs: ['tool_call:call-1', 'work_verification:run-1'],
    },
    experience: {
      id: 'experience-1',
      claims: [{ id: 'claim-1', claimType: 'verification', statement: 'verify recovery report' }],
    },
  });
  const payload = JSON.parse(promptSeen.user);
  assert.equal(payload.currentEpisode.answer, 'FORWARD_FIX after verification');
  assert.deepEqual(payload.currentEpisode.toolCalls, [
    { id: 'call-1', tool: 'file.read', status: 'succeeded' },
  ]);
  assert.equal(payload.currentEpisode.evidenceCatalog[0].sourceType, 'work_verification');
  assert.equal(payload.currentEpisode.evidenceCatalog[0].metadata.settlementId, 'settlement-1');
});

test('Experience strips Capability-owned parameters and grounds tool choices in Episode evidence', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      evidenceRefs: ['tool_call:call-1', 'tool_call:call-3', 'tool_call:call-4'],
      toolCalls: [
        { id: 'call-1', tool: 'file.read', status: 'succeeded', argsRedacted: { path: 'docs/a.md' } },
        { id: 'call-2', tool: 'file.stat', status: 'awaiting_approval', argsRedacted: { path: 'docs/b.md' } },
        { id: 'call-3', tool: 'file.search', status: 'succeeded', argsRedacted: { query: 'term' } },
        { id: 'call-4', tool: 'document.apply_edit', status: 'succeeded', argsRedacted: { proposalId: 'p' } },
      ],
    });
    let receivedEpisode = null;
    const learning = createExperienceLearning({
      db: fixture.project.db, projectId: fixture.project.projectId, store: fixture.store,
      modelAdapter: { async extractCandidate({ episode }) {
        receivedEpisode = episode;
        return { ...VALID_CANDIDATE, strategy: { steps: [
          { action: 'read', tool: 'file.read', toolArguments: { path: 'docs/a.md' },
            capabilityId: 'tool:document.apply_edit',
            operationRef: { kind: 'capability', id: 'tool:document.apply_edit', toolName: 'document.apply_edit' },
            metadata: { parameterSchema: { path: 'string' } }, evidenceRefs: ['tool_call:call-1'] },
          { action: 'inspect', tool: 'file.stat', toolArguments: { path: 'docs/b.md' },
            evidenceRefs: ['tool_call:call-2'] },
          { action: 'search', tool: 'file.search', query: 'term', evidenceRefs: ['tool_call:call-3'] },
          { action: 'edit', tool: 'document.apply_edit', evidenceRefs: ['tool_call:call-4'] },
          { action: 'evidence-only read', capabilityId: 'tool:document.apply_edit',
            operationRef: { kind: 'capability', id: 'tool:document.apply_edit' },
            evidenceRefs: ['tool_call:call-1'] },
          { action: 'mixed read and search', evidenceRefs: ['tool_call:call-1', 'tool_call:call-3'] },
        ] } };
      } },
    });
    const learned = await learning.learn({ episodeId });
    assert.deepEqual(receivedEpisode.toolCalls, [
      { id: 'call-1', tool: 'file.read', status: 'succeeded' },
      { id: 'call-3', tool: 'file.search', status: 'succeeded' },
      { id: 'call-4', tool: 'document.apply_edit', status: 'succeeded' },
    ]);
    const experience = fixture.store.get(learned.experienceId);
    assert.equal(Object.hasOwn(experience.strategy.steps[0], 'toolArguments'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[0].metadata, 'parameterSchema'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[0], 'tool'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[0], 'capabilityId'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[0], 'operationRef'), false);
    assert.equal(experience.strategy.steps[0].capability, 'repository.read');
    assert.equal(Object.hasOwn(experience.strategy.steps[0], 'path'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[1], 'tool'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[1], 'capability'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[1], 'toolArguments'), false);
    assert.equal(experience.strategy.steps[2].capability, 'repository.search');
    assert.equal(Object.hasOwn(experience.strategy.steps[2], 'tool'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[2], 'query'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[3], 'tool'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[3], 'capability'), false,
      'unmapped edit tools must not become invented abstract capabilities');
    assert.equal(experience.strategy.steps[4].capability, 'repository.read',
      'Capability should be derived from tool_call evidence, never from model-supplied concrete bindings');
    assert.equal(Object.hasOwn(experience.strategy.steps[4], 'tool'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[4], 'capabilityId'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[4], 'operationRef'), false);
    assert.equal(Object.hasOwn(experience.strategy.steps[5], 'capability'), false,
      'a step spanning different observed capabilities must remain unbound');
  } finally { fixture.close(); }
});

test('runtime applicability keeps only exact task-grounded phrases and never trusts model fingerprints', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({ task: '统一日期口径; Filter source evidence records by record_type: source in the current project' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        applicability: {
          conditions: ['存在合计行'],
          methodMatch: {
            operationClass: 'filter_records',
            scope: 'source evidence records',
            selection: { kind: 'frontmatter_field', field: 'record_type', value: 'source' },
            sourceQuotes: { operationClass: 'Filter source evidence records', scope: 'source evidence records', selection: 'record_type: source' },
            exclusions: ['decoy records'],
          },
          runtimeMatch: {
            matchPhrases: ['统一日期口径', '模型编造的任务'],
            requiredTerms: ['统一日期口径'],
            excludedTerms: ['模型编造的任务'],
            taskFingerprint: { unsafe: true },
          },
          taskFingerprint: { unsafe: true },
        },
      }),
    });
    const learned = await learning.learn({ episodeId });
    const experience = fixture.store.get(learned.experienceId);
    assert.deepEqual(experience.applicability.conditions, ['存在合计行']);
    assert.deepEqual(experience.applicability.methodMatch.selection, {
      kind: 'frontmatter_field', field: 'record_type', value: 'source',
    }, 'semantic selector kind must survive Capability-parameter sanitization');
    assert.deepEqual(experience.applicability.methodMatch.sourceQuotes, {
      operationClass: 'Filter source evidence records', scope: 'source evidence records', selection: 'record_type: source',
    }, 'methodMatch must retain exact task-source quotes for every semantic field');
    assert.deepEqual(experience.applicability.runtimeMatch, {
      matchPhrases: ['统一日期口径'],
      requiredTerms: ['统一日期口径'],
      excludedTerms: [],
    });
    assert.equal(Object.hasOwn(experience.applicability, 'taskFingerprint'), false);
  } finally {
    fixture.close();
  }
});

test('learning rejects malformed adapter output with a typed error', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({ title: '', summary: '', claims: 'bad' }),
    });
    await assert.rejects(
      () => learning.learn({ episodeId }),
      (error) => error instanceof ExperienceLearningError
        && error.code === 'EXPERIENCE_CANDIDATE_INVALID',
    );
  } finally {
    fixture.close();
  }
});


test('learn does not persist a Candidate when every proposed Claim is rejected', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const before = fixture.store.list().length;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        title: 'episode-local tool trace',
        summary: 'This run used one tool call.',
        problem: null,
        causal: null,
        strategy: { steps: [] },
        claims: [{
          claimType: 'fact',
          statement: 'This run used file.read once.',
          evidenceRefs: ['tool_call:call-1'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'not_candidate');
    assert.equal(result.reason, 'empty_extraction');
    assert.equal(result.experienceId, null);
    assert.deepEqual(result.rejectedClaims.map((item) => item.reason), [
      'fact_claim_requires_explicit_reusable_scope',
    ]);
    assert.equal(fixture.store.list().length, before);
  } finally {
    fixture.close();
  }
});

test('learn does not persist an empty Candidate without reusable evidence-backed content', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode();
    const before = fixture.store.list().length;
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        title: 'empty extraction',
        summary: 'no reusable method or claim',
        problem: null,
        causal: null,
        strategy: { steps: [] },
        claims: [],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.status, 'not_candidate');
    assert.equal(result.reason, 'empty_extraction');
    assert.equal(result.experienceId, null);
    assert.equal(fixture.store.list().length, before);
  } finally {
    fixture.close();
  }
});


test('learning reports proposed and evidence-grounded strategy step counts without persisting tool parameters', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      toolCalls: [{ id: 'call-1', tool: 'file.read', status: 'succeeded' }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        strategy: {
          steps: [{
            id: 'inspect-source',
            action: 'Read the source evidence and record the relevant facts.',
            evidenceRefs: ['tool_call:call-1'],
          }],
        },
        claims: [{
          claimType: 'strategy',
          statement: 'Read source evidence before drawing a conclusion.',
          evidenceRefs: ['tool_call:call-1'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.extractionDiagnostics.proposedStepCount, 1);
    assert.equal(result.extractionDiagnostics.proposedSteps[0].hasAction, true);
    assert.equal(result.extractionDiagnostics.proposedSteps[0].toolCallEvidenceCount, 1);
    assert.equal(result.extractionDiagnostics.structuredStepCount, 1);
    assert.equal(result.extractionDiagnostics.capabilityGroundedStepCount, 1);
    const saved = fixture.store.get(result.experienceId);
    assert.equal(saved.strategy.steps[0].capability, 'repository.read');
    assert.equal(Object.hasOwn(saved.strategy.steps[0], 'tool'), false);
  } finally {
    fixture.close();
  }
});

test('learning normalizes a scalar verification string without inventing criteria', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      evidenceRefs: ['tool_call:call-verify'],
      toolCalls: [{ id: 'call-verify', tool: 'file.read', status: 'succeeded' }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        strategy: {
          steps: [{
            id: 'inspect-source',
            action: 'Read the source evidence.',
            verification: 'The source marker is present.',
            evidenceRefs: ['tool_call:call-verify'],
          }],
        },
        claims: [{
          claimType: 'strategy',
          statement: 'Read source evidence before drawing a conclusion.',
          evidenceRefs: ['tool_call:call-verify'],
        }],
      }),
    });
    const result = await learning.learn({ episodeId });
    const saved = fixture.store.get(result.experienceId);
    assert.deepEqual(saved.strategy.steps[0].verification, ['The source marker is present.']);
  } finally {
    fixture.close();
  }
});

test('learning diagnostics distinguish proposed steps with ungrounded tool evidence', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      toolCalls: [{ id: 'call-1', tool: 'file.read', status: 'succeeded' }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        ...VALID_CANDIDATE,
        strategy: {
          steps: [{
            id: 'unsupported-step',
            action: 'Read a source file.',
            evidenceRefs: ['tool_call:not-in-episode'],
          }],
        },
      }),
    });
    const result = await learning.learn({ episodeId });
    assert.equal(result.extractionDiagnostics.proposedStepCount, 1);
    assert.equal(result.extractionDiagnostics.proposedSteps[0].toolCallEvidenceCount, 1);
    assert.equal(result.extractionDiagnostics.capabilityGroundedStepCount, 0);
  } finally {
    fixture.close();
  }
});

test('strategy method validation counts only the exact receipts cited by each step', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      evidenceRefs: ['tool_call:call-1', 'tool_call:call-2'],
      toolCalls: [
        { id: 'call-1', tool: 'file.read', status: 'succeeded' },
        { id: 'call-2', tool: 'file.read', status: 'succeeded' },
      ],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        title: '同一回执不能证明两个方法步骤',
        summary: '两个步骤重复引用同一条成功读取回执。',
        strategy: {
          steps: [
            { id: 'step-a', action: 'Read the source.', verification: ['Source is present.'], evidenceRefs: ['tool_call:call-1'] },
            { id: 'step-b', action: 'Compare the source.', verification: ['Comparison is complete.'], evidenceRefs: ['tool_call:call-1'] },
          ],
        },
        claims: [{
          claimType: 'strategy',
          statement: 'Read then compare the source.',
          evidenceRefs: ['tool_call:call-1'],
        }],
      }),
    });
    const learned = await learning.learn({ episodeId });
    assert.equal(learned.status, 'candidate');
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    const methodCheck = validation.checks.find((check) => check.name === 'strategy_claims_have_complete_method_steps');
    assert.equal(methodCheck.ok, false);
    assert.match(methodCheck.detail, /uniqueExecutedEvidenceCount":1/);
  } finally {
    fixture.close();
  }
});


test('strategy method validation rejects observation-only step evidence even when the Claim has a tool receipt', async () => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      evidenceRefs: [
        'tool_call:call-1',
        'observation:obs-1',
        'observation:obs-2',
      ],
      toolCalls: [{ id: 'call-1', tool: 'file.read', status: 'succeeded' }],
      observations: [
        { id: 'obs-1', contentHash: 'hash-1' },
        { id: 'obs-2', contentHash: 'hash-2' },
      ],
    });
    const experience = fixture.store.create({
      title: '方法步骤必须引用执行回执',
      summary: '观察记录可以辅助解释，但不能替代方法步骤的工具执行回执。',
      strategy: {
        steps: [
          { id: 'step-a', action: 'Inspect the first observation.', verification: ['First observation is present.'], evidenceRefs: ['observation:obs-1'] },
          { id: 'step-b', action: 'Compare the second observation.', verification: ['Comparison is complete.'], evidenceRefs: ['observation:obs-2'] },
        ],
      },
      status: 'candidate',
      claims: [{
        claimType: 'strategy',
        statement: 'Inspect and compare the source evidence.',
        evidenceRefs: [
          'tool_call:call-1',
          'observation:obs-1',
          'observation:obs-2',
        ],
      }],
      sourceEpisodeIds: [episodeId],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({}),
    });
    const validation = learning.validateCandidate({ experienceId: experience.id });
    const methodCheck = validation.checks.find((check) => check.name === 'strategy_claims_have_complete_method_steps');
    assert.equal(methodCheck.ok, false);
    assert.match(methodCheck.detail, /completeStepCount":0/);
    const claimCheck = validation.checks.find((check) => check.name === 'strategy_has_executed_evidence');
    assert.equal(claimCheck.ok, true, 'the Claim-level tool receipt remains valid');
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode rejects a failed tool-call receipt as strategy support even when the Episode succeeded', async () => {
  const fixture = makeFixture();
  try {
    const firstEpisodeId = fixture.seedEpisode();
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(VALID_CANDIDATE),
        async compareEpisode({ experience }) {
          return {
            assessments: [{
              claimId: experience.claims.find((claim) => claim.claimType === 'strategy').id,
              relation: 'supports',
              evidenceRefs: ['tool_call:call-2'],
            }],
          };
        },
      },
    });
    const learned = await learning.learn({ episodeId: firstEpisodeId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-failed-tool-call',
      outcome: 'success',
      evidenceRefs: ['tool_call:call-2'],
      toolCalls: [{ id: 'call-2', tool: 'file.read', status: 'failed' }],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.equal(result.rejected[0].reason, 'strategy_claim_requires_executed_evidence');
    assert.equal(fixture.store.get(learned.experienceId).currentVersion, 1);
  } finally {
    fixture.close();
  }
});

test('learnWorkflow derives a workflow Claim stage only from Claim-valid executed evidence', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, {
      id: 'workflow-claim-stage-scope',
      additionalEpisodes: [{
        id: 'workflow-claim-stage-scope-secondary',
        evidenceRefs: ['observation:obs-secondary'],
        observations: [{ id: 'obs-secondary', contentHash: 'secondary-hash' }],
        toolCalls: [],
        stage: 'review',
      }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({
        title: 'Stage-scoped evidence method',
        summary: 'Use executed source retrieval before forming the recovery decision.',
        problem: { goal: 'Locate and read the authoritative recovery source' },
        problemEvidenceRefs: ['tool_call:call-search'],
        causal: null,
        strategy: {
          steps: [
            {
              id: 'locate-authoritative-source',
              objective: 'Locate the authoritative source',
              action: 'Search the authorized project scope for the source',
              dependsOn: [],
              verification: ['The source location is identified'],
              risk: 'The source may not be present',
              failureHandling: 'Stop if no authoritative source is found',
              evidenceRefs: ['tool_call:call-search'],
            },
            {
              id: 'retrieve-authoritative-source',
              objective: 'Retrieve the authoritative source',
              action: 'Read the source using the authorized file capability',
              dependsOn: ['locate-authoritative-source'],
              verification: ['The source receipt is present'],
              risk: 'The source may be unavailable',
              failureHandling: 'Stop if the source cannot be read',
              evidenceRefs: ['tool_call:call-read'],
            },
          ],
        },
        claims: [{
          claimType: 'strategy',
          statement: 'Read the authoritative source before forming the decision.',
          stage: 'workflow',
          scope: { durability: 'reusable' },
          evidenceRefs: ['tool_call:call-search', 'tool_call:call-read', 'observation:obs-secondary'],
        }],
      }),
    });
    const result = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    assert.equal(result.status, 'candidate');
    assert.equal(fixture.store.get(result.experienceId).claims[0].scope.stage, 'task');
    assert.deepEqual(
      fixture.store.get(result.experienceId).claims[0].evidence
        .map((item) => item.sourceRef)
        .sort(),
      ['tool_call:call-read', 'tool_call:call-search'],
    );
  } finally {
    fixture.close();
  }
});


test('learnWorkflow rejects reusable risk claims grounded only by successful read-only tool calls', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, {
      id: 'safety-only-read-evidence',
      task: '只读核对周报与来源文件，形成可复核的差异结论。',
      toolCalls: [
        { id: 'safety-search', tool: 'file.search', status: 'succeeded' },
        { id: 'safety-read', tool: 'file.read', status: 'succeeded' },
      ],
    });
    const runRef = 'agent_run:run-safety-only-read-evidence';
    const candidate = {
      title: '只读差异核对方法',
      summary: '先定位来源，再读取并逐项核对。',
      problem: {
        statement: '需要从来源文件核对周报差异。',
        evidenceRefs: [runRef],
      },
      problemEvidenceRefs: [runRef],
      strategy: {
        objective: '按来源证据核对差异',
        steps: [
          {
            id: 'locate-source',
            objective: '定位来源文件',
            action: '检索周报与原始来源',
            dependsOn: [],
            verification: ['找到任务指定的来源文件'],
            risk: '检索范围可能包含无关文件',
            failureHandling: '仅保留任务指定来源',
            evidenceRefs: ['tool_call:safety-search'],
          },
          {
            id: 'read-source',
            objective: '读取并核对来源',
            action: '读取周报与原始明细并逐项比较',
            dependsOn: ['locate-source'],
            verification: ['汇总、明细与统计窗口均已核对'],
            risk: '来源内容可能不完整',
            failureHandling: '记录缺失项并停止推断',
            evidenceRefs: ['tool_call:safety-read'],
          },
        ],
      },
      claims: [
        {
          claimType: 'strategy',
          statement: '先定位来源文件，再读取并逐项核对周报与原始明细。',
          stage: 'task',
          scope: { durability: 'reusable', conditions: ['任务要求只读核对来源数据'] },
          evidenceRefs: ['tool_call:safety-search', 'tool_call:safety-read'],
        },
        {
          claimType: 'risk',
          statement: '修改原始周报或明细会破坏只读差异排查的证据链。',
          stage: 'task',
          scope: { durability: 'reusable', conditions: ['任务要求只读差异排查'] },
          evidenceRefs: ['tool_call:safety-read'],
        },
      ],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(candidate),
    });
    const result = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    assert.equal(result.status, 'candidate');
    assert.deepEqual(result.claims.map((claim) => claim.claimType), ['strategy']);
    assert.ok(result.rejectedClaims.some((claim) => (
      claim.claimType === 'risk'
      && claim.reason === 'risk_claim_requires_direct_evidence'
    )));
    const stored = fixture.store.get(result.experienceId);
    assert.deepEqual(stored.claims.map((claim) => claim.claimType), ['strategy']);
    assert.equal(stored.strategy.steps.length, 2);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode requires safety-specific evidence and does not count a routine read receipt', async () => {
  const fixture = makeFixture();
  try {
    const sourceEpisodeId = fixture.seedEpisode({
      id: 'safety-claim-source',
      workflowId: 'workflow-safety-claim-source',
      evidenceRefs: ['tool_call:safety-source-read'],
      toolCalls: [{ id: 'safety-source-read', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, sourceEpisodeId, { workflowId: 'workflow-safety-claim-source' });
    const experience = fixture.store.create({
      title: '只读流程中的风险边界',
      summary: '保留已观察到的风险边界。',
      status: 'candidate',
      sourceEpisodeIds: [sourceEpisodeId],
      claims: [{
        claimType: 'risk',
        statement: '在只读差异排查中修改来源文件会破坏证据链。',
        scope: { durability: 'reusable', conditions: ['任务要求只读差异排查'] },
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:safety-source-read',
          episodeId: sourceEpisodeId,
        }],
      }],
    });
    const readEpisodeId = fixture.seedEpisode({
      id: 'safety-routine-read-reproduction',
      workflowId: 'workflow-safety-routine-read-reproduction',
      evidenceRefs: ['tool_call:safety-routine-read'],
      toolCalls: [{ id: 'safety-routine-read', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, readEpisodeId, { workflowId: 'workflow-safety-routine-read-reproduction' });
    const observedEpisodeId = fixture.seedEpisode({
      id: 'safety-direct-observation',
      workflowId: 'workflow-safety-direct-observation',
      evidenceRefs: ['tool_call:safety-observation-read', 'observation:safety-observation'],
      toolCalls: [{ id: 'safety-observation-read', tool: 'file.read', status: 'succeeded' }],
      observations: [{ id: 'safety-observation', contentHash: hash('observed risk') }],
    });
    settleEpisode(fixture, observedEpisodeId, { workflowId: 'workflow-safety-direct-observation' });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter({}),
        async compareEpisode({ episode, experience: current }) {
          return {
            assessments: [{
              claimId: current.claims[0].id,
              relation: 'supports',
              evidenceRefs: [episode.id === readEpisodeId
                ? 'tool_call:safety-routine-read'
                : 'observation:safety-observation'],
            }],
          };
        },
      },
    });

    const readOnlyResult = await learning.reconcileEpisode({
      experienceId: experience.id,
      episodeId: readEpisodeId,
    });
    assert.equal(readOnlyResult.status, 'unchanged');
    assert.ok(readOnlyResult.rejected.some((item) => (
      item.reason === 'risk_claim_requires_direct_evidence'
    )));
    assert.equal(fixture.store.get(experience.id).claims[0].evidence.length, 1);

    const directEvidenceResult = await learning.reconcileEpisode({
      experienceId: experience.id,
      episodeId: observedEpisodeId,
    });
    assert.equal(directEvidenceResult.status, 'candidate');
    assert.ok(directEvidenceResult.applied.some((item) => item.applied));
    assert.equal(fixture.store.get(experience.id).claims[0].evidence.length, 2);
    const validation = learning.validateCandidate({ experienceId: experience.id });
    assert.equal(validation.claimSupportDiagnostics[0].workflowCount, 1,
      'the legacy ordinary-read receipt must not count as risk support');
    assert.equal(validation.claimSupportDiagnostics[0].evidenceCount, 1);
    assert.deepEqual(validation.claimSupportDiagnostics[0].episodeIds, [observedEpisodeId]);
  } finally {
    fixture.close();
  }
});


test('learnWorkflow rejects strategy Claims that are not linked to complete executed method steps', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, {
      id: 'workflow-orphan-strategy-claim',
      toolCalls: [
        { id: 'call-search', tool: 'file.search', status: 'succeeded' },
        { id: 'call-read', tool: 'file.read', status: 'succeeded' },
        { id: 'call-extra', tool: 'file.read', status: 'succeeded' },
      ],
    });
    const candidate = {
      title: 'Evidence-led report reconciliation',
      summary: 'Locate authoritative report sources and read them before reconciling the reporting period.',
      problem: { statement: 'Resolve a report discrepancy from authoritative source records.' },
      problemEvidenceRefs: [`agent_run:run-workflow-orphan-strategy-claim`],
      strategy: {
        steps: [
          {
            id: 'locate-sources',
            action: 'Search for the report and authoritative source records',
            verification: ['Both authoritative source records are located'],
            evidenceRefs: ['tool_call:call-search'],
          },
          {
            id: 'read-sources',
            action: 'Read the located report and source records',
            verification: ['Both records are read and available for comparison'],
            evidenceRefs: ['tool_call:call-read'],
          },
        ],
      },
      applicability: ['A report discrepancy requires source reconciliation'],
      claims: [
        {
          claimType: 'strategy',
          statement: 'Locate the report and source records, then read both before reconciliation.',
          stage: 'task',
          evidenceRefs: ['tool_call:call-search', 'tool_call:call-read'],
        },
        {
          claimType: 'strategy',
          statement: 'After reading the weekly summary and raw details, compare each item and confirm the reporting window.',
          stage: 'task',
          evidenceRefs: ['tool_call:call-extra'],
        },
      ],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter(candidate),
    });
    const learned = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    assert.equal(learned.status, 'candidate');
    assert.equal(learned.claims.filter((claim) => claim.claimType === 'strategy').length, 1);
    assert.ok(learned.claims.some((claim) => claim.statement.startsWith('Locate the report')));
    assert.ok(learned.rejectedClaims.some((claim) => (
      claim.statement.startsWith('After reading the weekly summary')
      && claim.reason === 'strategy_claim_requires_linked_complete_method_steps'
      && claim.methodCoverage.linkedStepCount === 0
    )));
    assert.equal(fixture.store.get(learned.experienceId).claims.length, 1);
  } finally {
    fixture.close();
  }
});

test('reconcileEpisode rejects a new strategy Claim without existing evidence-backed method steps', async () => {
  const fixture = makeFixture();
  try {
    const seeded = seedWorkflowPackage(fixture, {
      id: 'workflow-existing-method',
      toolCalls: [
        { id: 'call-search', tool: 'file.search', status: 'succeeded' },
        { id: 'call-read', tool: 'file.read', status: 'succeeded' },
      ],
    });
    const candidate = {
      title: 'Evidence-led report reconciliation',
      summary: 'Locate authoritative report sources and read them before reconciling the reporting period.',
      problem: { statement: 'Resolve a report discrepancy from authoritative source records.' },
      problemEvidenceRefs: [`agent_run:run-workflow-existing-method`],
      strategy: {
        steps: [
          {
            id: 'locate-sources',
            action: 'Search for the report and authoritative source records',
            verification: ['Both authoritative source records are located'],
            evidenceRefs: ['tool_call:call-search'],
          },
          {
            id: 'read-sources',
            action: 'Read the located report and source records',
            verification: ['Both records are read and available for comparison'],
            evidenceRefs: ['tool_call:call-read'],
          },
        ],
      },
      applicability: ['A report discrepancy requires source reconciliation'],
      claims: [{
        claimType: 'strategy',
        statement: 'Locate the report and source records, then read both before reconciliation.',
        stage: 'task',
        evidenceRefs: ['tool_call:call-search', 'tool_call:call-read'],
      }],
    };
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: {
        ...fakeAdapter(candidate),
        async compareEpisode() {
          return {
            assessments: [{
              relation: 'new_claim',
              claimType: 'strategy',
              statement: 'After reading the report, compare every detail and confirm the reporting window.',
              evidenceRefs: ['tool_call:call-orphan'],
            }],
          };
        },
      },
    });
    const learned = await learning.learnWorkflow({ settlementId: seeded.settlementId });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-orphan-strategy-reconciliation',
      outcome: 'success',
      evidenceRefs: ['tool_call:call-orphan'],
      toolCalls: [{ id: 'call-orphan', tool: 'file.read', status: 'succeeded' }],
    });
    const result = await learning.reconcileEpisode({
      experienceId: learned.experienceId,
      episodeId: secondEpisodeId,
    });
    assert.equal(result.status, 'unchanged');
    assert.ok(result.rejected.some((item) => (
      item.reason === 'strategy_claim_requires_linked_complete_method_steps'
      && item.methodCoverage.linkedStepCount === 0
    )));
    assert.equal(fixture.store.get(learned.experienceId).claims.length, 1);
  } finally {
    fixture.close();
  }
});

test('validateCandidate does not trust an Episode snapshot condition profile without a Root Workflow settlement profile', (t) => {
  const fixture = makeFixture();
  try {
    const episodeId = fixture.seedEpisode({
      id: 'ep-untrusted-condition-profile',
      workflowId: 'workflow-untrusted-condition-profile',
      conditionProfile: {
        schemaVersion: 1,
        taxonomy: 'incident-recovery',
        dimensions: {
          change_type: 'schema-write-contract',
          writer_compatibility: 'incompatible',
          rollback_safety: 'unsafe',
        },
      },
    });

    // The immutable settlement deliberately has no authoritative condition profile.
    settleEpisode(fixture, episodeId, { workflowId: 'workflow-untrusted-condition-profile' });
    const experience = fixture.store.create({
      title: 'Settlement-owned condition profile',
      summary: 'An Episode snapshot cannot self-assert the conditions under which its workflow ran.',
      status: 'candidate',
      sourceEpisodeIds: [episodeId],
      claims: [{
        claimType: 'applicability',
        statement: 'Use the workflow method only within its verified execution conditions.',
        evidenceRefs: ['tool_call:call-1'],
      }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({}),
    });
    const validation = learning.validateCandidate({ experienceId: experience.id });
    const crossConditionCheck = validation.checks.find(
      (check) => check.name === 'cross_condition_validation',
    );
    assert.equal(crossConditionCheck.ok, false);
    assert.equal(validation.evidenceAssessment.crossConditionValidation, 'insufficient_evidence');
    assert.equal(validation.evidenceAssessment.distinctConditionCount, 0);
    assert.match(crossConditionCheck.detail, /conditionProfile/);
  } finally {
    fixture.close();
  }
});

test('validateCandidate counts a reused evidence reference for only its first Episode owner across workflows', (t) => {
  const fixture = makeFixture();
  try {
    const profileA = {
      schemaVersion: 1,
      taxonomy: 'document-workflow',
      dimensions: { task_shape: 'source-review', verification_mode: 'independent' },
    };
    const profileB = {
      schemaVersion: 1,
      taxonomy: 'document-workflow',
      dimensions: { task_shape: 'cross-file-audit', verification_mode: 'independent' },
    };
    const firstEpisodeId = fixture.seedEpisode({
      id: 'ep-shared-receipt-a',
      workflowId: 'workflow-shared-receipt-a',
      evidenceRefs: ['tool_call:shared-receipt'],
      toolCalls: [{ id: 'shared-receipt', tool: 'file.read', status: 'succeeded' }],
    });
    const secondEpisodeId = fixture.seedEpisode({
      id: 'ep-shared-receipt-b',
      workflowId: 'workflow-shared-receipt-b',
      evidenceRefs: ['tool_call:shared-receipt'],
      toolCalls: [{ id: 'shared-receipt', tool: 'file.read', status: 'succeeded' }],
    });
    settleEpisode(fixture, firstEpisodeId, {
      workflowId: 'workflow-shared-receipt-a',
      conditionProfile: profileA,
    });
    settleEpisode(fixture, secondEpisodeId, {
      workflowId: 'workflow-shared-receipt-b',
      conditionProfile: profileB,
    });
    const experience = fixture.store.create({
      title: 'Shared evidence must not become independent support',
      summary: 'A reused receipt has one Episode owner even when it appears in multiple workflows.',
      status: 'candidate',
      sourceEpisodeIds: [firstEpisodeId, secondEpisodeId],
      claims: [{
        claimType: 'applicability',
        statement: 'Apply the method only when the source is independently checked.',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'shared-receipt',
          episodeId: firstEpisodeId,
        }],
      }],
    });
    const learning = createExperienceLearning({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
      store: fixture.store,
      modelAdapter: fakeAdapter({}),
    });
    const validation = learning.validateCandidate({ experienceId: experience.id });
    assert.equal(validation.claimSupportDiagnostics[0].workflowCount, 1);
    assert.equal(validation.claimSupportDiagnostics[0].distinctConditionCount, 1);
    assert.equal(validation.checks.find(
      (check) => check.name === 'claims_have_independent_workflow_support',
    ).ok, false);
    assert.equal(validation.evidenceAssessment.crossConditionValidation, 'insufficient_evidence');
  } finally {
    fixture.close();
  }
});
