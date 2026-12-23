import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createAgentRunAcceptanceService } from '../src/core/agent-run-acceptance-service.js';
import { createAgentRunWaitService } from '../src/core/agent-run-wait-service.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createExperienceLearning } from '../src/core/experience-learning.js';
import { createExperienceService } from '../src/core/experience-service.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { assembleExperienceContext } from '../src/core/experience-context.js';

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-slice-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  const service = createExperienceService({
    db: project.db,
    projectId: project.projectId,
    store,
  });
  const recorder = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  });
  const waitService = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
  const acceptanceService = createAgentRunAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    waitService,
  });
  return {
    root,
    project,
    db: project.db,
    projectId: project.projectId,
    store,
    service,
    recorder,
    acceptanceService,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function seedRun(fixture, { agentRunId = 'run-1', outcome = null } = {}) {
  const at = 1000;
  fixture.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, created_at, finished_at)
    VALUES (?, ?, 'query', 'done', ?, ?, ?)
  `).run(agentRunId, fixture.projectId, outcome, at, at + 500);
  fixture.db.prepare(`
    INSERT INTO agent_tool_runs
      (id, project_id, agent_run_id, identity, status, result_json, created_at, updated_at)
    VALUES (?, ?, ?, 'local-user', 'done', ?, ?, ?)
  `).run(
    `tool-run-${agentRunId}`,
    fixture.projectId,
    agentRunId,
    JSON.stringify({ question: '统一报表日期口径', answer: '已保存。', status: 'done' }),
    at,
    at + 500,
  );
}

function seedToolCall(fixture, agentRunId, id, tool, status, at) {
  fixture.db.prepare(`
    INSERT INTO tool_calls
      (id, project_id, run_id, tool, status, policy, created_at, finished_at)
    VALUES (?, ?, ?, ?, ?, 'allow', ?, ?)
  `).run(id, fixture.projectId, agentRunId, tool, status, at, at + 1);
}

function seedTransaction(fixture, agentRunId, { documentId, target, at }) {
  const suffix = `${documentId}-${at}`;
  const applyId = `apply-${suffix}`;
  const saveId = target === 'saved' ? `save-${suffix}` : null;
  seedToolCall(fixture, agentRunId, applyId, 'document.apply_edit', 'succeeded', at);
  if (saveId) {
    seedToolCall(fixture, agentRunId, saveId, 'document.save', 'succeeded', at + 4);
  }
  const txId = randomUUID();
  const workingHash = `working-${suffix}`;
  fixture.db.prepare(`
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
    'applied',
    at + 1,
    applyId,
    saveId,
  );
  if (target === 'verify_failed') {
    fixture.db.prepare("UPDATE edit_transactions SET status = 'verify_failed' WHERE id = ?").run(txId);
    fixture.db.prepare(`
      INSERT INTO edit_verifications
        (id, transaction_id, status, evidence, verified_by, created_at)
      VALUES (?, ?, 'failed', NULL, 'test', ?)
    `).run(randomUUID(), txId, at + 2);
  } else {
    fixture.db.prepare("UPDATE edit_transactions SET status = 'verified' WHERE id = ?").run(txId);
    fixture.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(txId);
    fixture.db.prepare("UPDATE edit_transactions SET status = 'saved' WHERE id = ?").run(txId);
    fixture.db.prepare(`
      INSERT INTO edit_verifications
        (id, transaction_id, status, evidence, verified_by, created_at)
      VALUES (?, ?, 'verified', NULL, 'test', ?)
    `).run(randomUUID(), txId, at + 2);
    fixture.db.prepare(`
      INSERT INTO document_save_receipts
        (id, session_id, document_id, version_id, content_hash, bytes,
         status, created_at, transaction_id)
      VALUES (?, ?, ?, 'v2', ?, 10, 'saved', ?, ?)
    `).run(randomUUID(), `session-${suffix}`, documentId, workingHash, at + 5, txId);
  }
  return txId;
}

function adapterFrom(fn) {
  return {
    async extractCandidate(args) {
      return fn(args);
    },
  };
}

function findRef(episode, prefix) {
  return episode.evidenceRefs.find(
    (ref) => typeof ref === 'string' && ref.startsWith(prefix),
  );
}

test('first experience slice keeps one successful Episode as Candidate and excludes it from retrieval', async () => {
  const fixture = makeFixture();
  try {
    seedRun(fixture, { agentRunId: 'run-1' });
    seedTransaction(fixture, 'run-1', {
      documentId: 'doc-1',
      target: 'verify_failed',
      at: 1010,
    });
    seedTransaction(fixture, 'run-1', {
      documentId: 'doc-1',
      target: 'saved',
      at: 1040,
    });
    fixture.acceptanceService.record({
      agentRunId: 'run-1',
      decision: 'accepted',
      identity: 'local-user',
    });

    const episode = fixture.recorder.recordFromRun({ agentRunId: 'run-1' });
    assert.equal(episode.outcome_status, 'success');
    const eventsText = JSON.stringify(episode.events_json);
    assert.match(eventsText, /verification_failed/);
    assert.match(eventsText, /strategy_changed/);

    const learning = createExperienceLearning({
      db: fixture.db,
      projectId: fixture.projectId,
      store: fixture.store,
      modelAdapter: adapterFrom(({ episode: ep }) => {
        const toolCall = findRef(ep, 'tool_call:');
        const transaction = findRef(ep, 'transaction:');
        const verification = findRef(ep, 'edit_verification:');
        const acceptance = findRef(ep, 'task_acceptance:');
        return {
          title: '统一报表日期口径并核对合计行',
          summary: '先统一日期格式，再修正合计行并重新验证保存',
          problem: { goal: '统一日期口径' },
          strategy: {
            steps: [
              { action: 'edit', description: '统一日期格式' },
              { action: 'verify', description: '重新验证并保存' },
            ],
            verification: ['重新打开页面核对合计行'],
          },
          applicability: ['存在合计行'],
          exclusions: ['独立明细表'],
          claims: [
            {
              claimType: 'strategy',
              statement: '先统一日期格式，再修正合计行',
              evidenceRefs: [toolCall, transaction].filter(Boolean),
            },
            {
              claimType: 'verification',
              statement: '保存后必须重新验证',
              scope: { durability: 'reusable' },
              evidenceRefs: [verification].filter(Boolean),
            },
            {
              claimType: 'applicability',
              statement: '存在合计行时适用',
              evidenceRefs: [acceptance].filter(Boolean),
            },
          ],
        };
      }),
    });

    const learned = await learning.learn({ episodeId: episode.id });
    assert.equal(learned.status, 'candidate');
    assert.equal(learned.claims.length, 3);

    // Candidate must not be retrievable before explicit validation.
    const before = fixture.service.prepare({ task: '统一报表日期口径' });
    assert.equal(before.experienceIds.includes(learned.experienceId), false);

    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'candidate');
    assert.ok(validation.checks.some((check) => (
      check.name === 'independent_workflow_reproduction' && !check.ok
    )));

    const afterValidation = fixture.service.prepare({ task: '统一报表日期口径' });
    assert.equal(afterValidation.experienceIds.includes(learned.experienceId), false);

    const other = createExperienceService({
      db: fixture.db,
      projectId: 'other-project',
      store: createExperienceStore({
        db: fixture.db,
        projectId: 'other-project',
      }),
    });
    assert.deepEqual(other.prepare({ task: '统一报表日期口径' }).experienceIds, []);
  } finally {
    fixture.close();
  }
});

test('late acceptance after episode capture still requires independent reproduction without mutating snapshot', async () => {
  const fixture = makeFixture();
  try {
    seedRun(fixture, { agentRunId: 'run-late', outcome: 'unverified' });
    seedTransaction(fixture, 'run-late', {
      documentId: 'doc-late',
      target: 'saved',
      at: 1100,
    });
    const episode = fixture.recorder.recordFromRun({ agentRunId: 'run-late' });
    assert.equal(episode.outcome_status, 'unverified');
    const before = fixture.db.prepare(
      'SELECT snapshot_json, snapshot_hash FROM experience_episodes WHERE id = ?',
    ).get(episode.id);

    const accepted = fixture.acceptanceService.record({
      agentRunId: 'run-late',
      decision: 'accepted',
      identity: 'local-user',
    });
    assert.equal(accepted.outcome, 'success');

    const learning = createExperienceLearning({
      db: fixture.db,
      projectId: fixture.projectId,
      store: fixture.store,
      modelAdapter: adapterFrom(({ episode: ep }) => ({
        title: '迟到验收仍可提炼经验',
        summary: '用户验收在 Episode 捕获后到达，仍作为证据参与验证',
        claims: [
          {
            claimType: 'strategy',
            statement: '先编辑保存再验证',
            evidenceRefs: [
              findRef(ep, 'tool_call:'),
              findRef(ep, 'transaction:'),
            ].filter(Boolean),
          },
          {
            claimType: 'verification',
            statement: '保存后重新验证',
            evidenceRefs: [findRef(ep, 'edit_verification:')].filter(Boolean),
          },
          {
            claimType: 'applicability',
            statement: '用户迟到验收通过时适用',
            evidenceRefs: [findRef(ep, 'task_acceptance:')].filter(Boolean),
          },
        ],
      })),
    });
    const learned = await learning.learn({ episodeId: episode.id });
    const validation = learning.validateCandidate({ experienceId: learned.experienceId });
    assert.equal(validation.status, 'candidate');
    assert.ok(validation.checks.some((check) => (
      check.name === 'independent_workflow_reproduction' && !check.ok
    )));

    const after = fixture.db.prepare(
      'SELECT snapshot_json, snapshot_hash FROM experience_episodes WHERE id = ?',
    ).get(episode.id);
    assert.equal(after.snapshot_json, before.snapshot_json);
    assert.equal(after.snapshot_hash, before.snapshot_hash);
  } finally {
    fixture.close();
  }
});

test('first slice negatives: unverified episode without reusable evidence stays Episode-only; rejected acceptance stays partial', async () => {
  const fixture = makeFixture();
  try {
    seedRun(fixture, { agentRunId: 'run-unverified', outcome: 'unverified' });
    const episode = fixture.recorder.recordFromRun({ agentRunId: 'run-unverified' });
    assert.equal(episode.outcome_status, 'unverified');
    const learning = createExperienceLearning({
      db: fixture.db,
      projectId: fixture.projectId,
      store: fixture.store,
      modelAdapter: adapterFrom(() => ({
        title: '不能验证的经验',
        summary: 'Episode 未验证，不应晋升',
        problem: {
          statement: '本次任务缺少足够的完成验证。',
          evidenceRefs: ['agent_run:run-unverified'],
        },
        problemEvidenceRefs: ['agent_run:run-unverified'],
        claims: [{
          claimType: 'fact',
          statement: '这次任务没有足够验证',
          evidenceRefs: ['agent_run:run-unverified'],
        }],
      })),
    });
    const learned = await learning.learn({ episodeId: episode.id });
    assert.equal(learned.status, 'not_candidate');
    assert.equal(learned.reason, 'empty_extraction');
    assert.equal(learned.experienceId, null);
    assert.equal(fixture.store.list().length, 0);

    seedRun(fixture, { agentRunId: 'run-rejected' });
    seedTransaction(fixture, 'run-rejected', {
      documentId: 'doc-2',
      target: 'saved',
      at: 2000,
    });
    const rejected = fixture.acceptanceService.record({
      agentRunId: 'run-rejected',
      decision: 'rejected',
      identity: 'local-user',
    });
    assert.equal(rejected.outcome, 'partial_success');
    assert.equal(rejected.technical.status, 'verified');
  } finally {
    fixture.close();
  }
});


test('experience context keeps legacy applicability arrays readable', () => {
  const context = assembleExperienceContext([{
    id: 'legacy-applicability',
    title: 'Legacy method',
    summary: 'Legacy applicability remains visible.',
    status: 'verified',
    applicability: ['only when source metadata is present'],
    strategy: { steps: [{ action: 'Compare source records' }] },
    claims: [],
  }]);
  assert.match(context.modelText, /适用范围：only when source metadata is present/);
});

test('experience context preserves structured applicability and strategy claim scope boundaries', () => {
  const context = assembleExperienceContext([{
    id: 'conditional-method',
    title: 'Conditional source reconciliation',
    summary: 'Use the reconciliation method only for matching source classes.',
    status: 'verified',
    applicability: {
      conditions: ['source metadata has been validated'],
      methodMatch: {
        operationClass: 'source reconciliation',
        scope: 'authoritative source records',
        selection: { kind: 'frontmatter_field', field: 'record_type', value: 'primary' },
        exclusions: ['record_type: decoy'],
      },
      runtimeMatch: { matchPhrases: ['source reconciliation'] },
    },
    strategy: { steps: [{ action: 'Compare authoritative records' }] },
    claims: [{
      claimType: 'strategy',
      statement: 'Compare authoritative records only after validating source metadata.',
      scope: {
        durability: 'reusable',
        conditions: ['the primary source record is present'],
        exclusions: ['decoy records are quarantined'],
      },
    }],
  }]);
  assert.match(context.modelText, /适用范围：/);
  assert.match(context.modelText, /source metadata has been validated/);
  assert.match(context.modelText, /the primary source record is present/);
  assert.match(context.modelText, /排除：record_type: decoy/);
  assert.match(context.modelText, /排除：decoy records are quarantined/);
});
