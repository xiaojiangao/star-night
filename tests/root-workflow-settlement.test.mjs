import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { closeProject, openProject } from '../src/core/db.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { createExperienceLearning } from '../src/core/experience-learning.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-workflow-'));
  const project = openProject(root);
  project.lanes = createLaneScheduler();
  t.after(() => {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  });
  return project;
}

function addRun(project, { id, workflowId, status = 'done', outcome = 'success', stage = 'task', additionalEvidenceRefs = [] }) {
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, workflow_id, outcome, question,
       answer, created_at, finished_at)
    VALUES (?, ?, 'query', ?, ?, ?, 'test request', 'test result', 1, 2)
  `).run(id, project.projectId, status, workflowId, outcome);
  const snapshot = {
    schemaVersion: 1,
    run: { id, status, outcome, question: 'test request', answer: 'test result',
      workflow: { workflowId, parentRunId: null, stage, learningEligible: true } },
    events: [{ seq: 1, type: 'tool_call', evidenceRefs: [`tool_call:${id}`] }],
    toolCalls: [{ id, tool: 'file.read', status: 'succeeded' }],
    evidenceRefs: [`agent_run:${id}`, `tool_call:${id}`, ...additionalEvidenceRefs],
  };
  project.db.prepare(`
    INSERT INTO experience_episodes
      (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
       snapshot_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 2)
  `).run(`episode-${id}`, project.projectId, id, status, outcome,
    JSON.stringify(snapshot), `hash-${id}`);
}


test('Candidate requires independent successful workflow reproduction before production promotion', async (t) => {
  const project = fixture(t);
  const workflows = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const conditionProfiles = [
    { schemaVersion: 1, taxonomy: 'document-workflow', dimensions: { task_shape: 'source-to-result', verification_mode: 'independent' } },
    { schemaVersion: 1, taxonomy: 'document-workflow', dimensions: { task_shape: 'multi-source-reconciliation', verification_mode: 'independent' } },
    { schemaVersion: 1, taxonomy: 'document-workflow', dimensions: { task_shape: 'cross-file-audit', verification_mode: 'independent' } },
  ];

  workflows.create({ workflowId: 'workflow-independent-a', workflowType: 'document_edit' });
  addRun(project, { id: 'run-independent-a', workflowId: 'workflow-independent-a' });
  workflows.settle({
    workflowId: 'workflow-independent-a',
    outcome: 'success',
    metadata: { conditionProfile: conditionProfiles[0] },
  });

  const experience = store.create({
    title: '可复用的独立验证经验',
    summary: '先执行，再检查结果。',
    status: 'candidate',
    strategy: {
      objective: '执行任务并独立检查结果',
      steps: [
        {
          action: '执行任务',
          verification: ['任务执行产生可追溯的结果'],
          evidenceRefs: ['tool_call:run-independent-a', 'tool_call:run-independent-b'],
        },
        {
          action: '检查结果',
          verification: ['检查结果与任务目标一致'],
          evidenceRefs: ['tool_call:run-independent-c'],
        },
      ],
    },
    claims: [{
      claimType: 'strategy',
      statement: '执行后必须检查实际结果',
      evidenceRefs: ['tool_call:run-independent-a'],
    }],
    sourceEpisodeIds: ['episode-run-independent-a'],
  });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() { throw new Error('not used'); },
      async compareEpisode({ experience: current, episode }) {
        const runId = String(episode.id).replace(/^episode-/, '');
        return {
          assessments: [{
            claimId: current.claims[0].id,
            relation: 'supports',
            evidenceRefs: ['tool_call:' + runId],
          }],
        };
      },
    },
  });

  const first = learning.validateCandidate({ experienceId: experience.id });
  assert.equal(first.status, 'candidate');
  assert.ok(first.checks.some((check) => check.name === 'independent_workflow_reproduction' && !check.ok));

  workflows.create({ workflowId: 'workflow-independent-b', workflowType: 'document_edit' });
  addRun(project, { id: 'run-independent-b', workflowId: 'workflow-independent-b' });
  workflows.settle({
    workflowId: 'workflow-independent-b',
    outcome: 'success',
    metadata: { conditionProfile: conditionProfiles[1] },
  });
  const reconciled = await learning.reconcileEpisode({
    experienceId: experience.id,
    episodeId: 'episode-run-independent-b',
  });
  assert.ok(reconciled.applied.some((item) => item.applied));

  const second = learning.validateCandidate({ experienceId: experience.id });
  assert.equal(second.status, 'candidate');
  assert.equal(store.get(experience.id).status, 'candidate');
  assert.equal(second.claimSupportDiagnostics[0].workflowCount, 2);

  workflows.create({ workflowId: 'workflow-independent-c', workflowType: 'document_edit' });
  addRun(project, { id: 'run-independent-c', workflowId: 'workflow-independent-c' });
  workflows.settle({
    workflowId: 'workflow-independent-c',
    outcome: 'success',
    metadata: { conditionProfile: conditionProfiles[2] },
  });
  const thirdReconciled = await learning.reconcileEpisode({
    experienceId: experience.id,
    episodeId: 'episode-run-independent-c',
  });
  assert.ok(thirdReconciled.applied.some((item) => item.applied));
  const third = learning.validateCandidate({ experienceId: experience.id });
  assert.equal(third.status, 'verified');
  assert.equal(store.get(experience.id).status, 'verified');
  assert.ok(third.checks.every((check) => check.ok));
});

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

test('workflow-type evidence policy blocks readiness until required receipt evidence exists', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-policy', workflowType: 'document_edit' });
  addRun(project, { id: 'run-policy', workflowId: 'workflow-policy' });
  const settlement = service.settle({
    workflowId: 'workflow-policy',
    outcome: 'success',
    metadata: { requireSaveReceipt: true, requireTechnicalVerification: true },
  });
  assert.equal(settlement.learningReady, false);
  assert.ok(settlement.readiness.reasons.includes('save_receipt_missing'));
  assert.ok(settlement.readiness.reasons.includes('technical_verification_missing'));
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
    workflowId: 'workflow-3',
    outcome: 'success',
    requireAcceptance: true,
    metadata: { requiredEvidence: ['tool_call'], policyVersion: 'document-edit-v1' },
  });
  assert.equal(first.learningReady, false);

  project.db.prepare(`
    INSERT INTO agent_run_acceptances
      (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
    VALUES ('accept-1', ?, 'run-accepted', 'accepted', 'test-user', 3)
  `).run(project.projectId);
  const second = service.settle({
    workflowId: 'workflow-3', outcome: 'success', requireAcceptance: true,
    trigger: 'user_acceptance',
  });
  assert.equal(second.version, 2);
  assert.equal(second.learningReady, true);
  assert.deepEqual(second.package.metadata.requiredEvidence, ['tool_call']);
  assert.equal(second.package.metadata.policyVersion, 'document-edit-v1');
  assert.deepEqual(second.readiness.requiredEvidence, ['tool_call']);
  const duplicate = service.settle({
    workflowId: 'workflow-3', outcome: 'success', requireAcceptance: true,
    trigger: 'user_acceptance',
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


test('shared Workflow evidence keeps one deterministic Episode owner', (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-shared-evidence' });
  addRun(project, {
    id: 'run-shared-a',
    workflowId: 'workflow-shared-evidence',
    additionalEvidenceRefs: ['source_record:shared-document'],
  });
  addRun(project, {
    id: 'run-shared-b',
    workflowId: 'workflow-shared-evidence',
    additionalEvidenceRefs: ['source_record:shared-document'],
  });

  const settlement = service.settle({
    workflowId: 'workflow-shared-evidence',
    outcome: 'success',
  });
  const shared = settlement.package.evidenceRefs.filter(
    (item) => item.sourceRef === 'source_record:shared-document',
  );
  assert.equal(shared.length, 1);
  assert.equal(shared[0].episodeId, 'episode-run-shared-a');
  assert.equal(shared[0].agentRunId, 'run-shared-a');
});

test('settled workflow package is the learning input and Claims retain per-Episode evidence ownership', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-package' });
  addRun(project, { id: 'run-package-apply', workflowId: 'workflow-package', stage: 'apply' });
  addRun(project, { id: 'run-package-save', workflowId: 'workflow-package', stage: 'save' });
  const settlement = service.settle({ workflowId: 'workflow-package', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate({ episode, evidence }) {
        assert.equal(episode.workflowId, 'workflow-package');
        assert.equal(episode.outcomeStatus, 'success');
        assert.equal(evidence.length >= 2, true);
        return {
          title: '工作流级经验',
          summary: '跨阶段汇总后的经验',
          problem: {
            statement: '需要在保持阶段边界的前提下完成文档交付',
            goal: '完成已验证并保存的文档',
            evidenceRefs: ['agent_run:run-package-apply'],
          },
          causal: {
            hypothesis: '先应用、再验证、最后保存可避免未验证内容被交付',
            mechanism: '阶段顺序将修改、验证和持久化分离',
            evidenceRefs: ['tool_call:run-package-apply', 'tool_call:run-package-save'],
          },
          strategy: {
            objective: '完成可追溯的文档交付',
            steps: [
              { stage: 'apply', action: '提出并应用修改', tool: 'document.apply_edit' },
              { stage: 'verify', action: '验证修改结果', tool: 'document.verify_edit' },
              { stage: 'save', action: '保存已验证内容', tool: 'document.save' },
            ],
            verification: ['检查验证结果和保存回执'],
          },
          claims: [{
            claimType: 'strategy',
            statement: '执行阶段证据和保存阶段证据共同支持该策略',
            stage: 'workflow',
            evidenceRefs: ['tool_call:run-package-apply', 'tool_call:run-package-save'],
          }],
        };
      },
    },
  });
  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.status, 'candidate');
  assert.deepEqual(result.sourceEpisodeIds, ['episode-run-package-apply', 'episode-run-package-save']);
  const experience = store.get(result.experienceId);
  const claim = experience.claims[0];
  assert.deepEqual(
    claim.evidence.map((item) => item.episodeId).sort(),
    ['episode-run-package-apply', 'episode-run-package-save'],
  );
});

test('workflow Claims cannot attribute Save evidence to the Apply stage', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-stage-boundary' });
  addRun(project, { id: 'run-stage-apply', workflowId: 'workflow-stage-boundary', stage: 'apply' });
  addRun(project, { id: 'run-stage-save', workflowId: 'workflow-stage-boundary', stage: 'save', additionalEvidenceRefs: ['observation:direct-save-evidence'] });
  const settlement = service.settle({ workflowId: 'workflow-stage-boundary', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() {
        return {
          title: '阶段边界经验',
          summary: '分别识别 Apply 与 Save 阶段职责',
          claims: [
            {
              claimType: 'risk',
              statement: 'Apply 阶段违反了不得保存的约束',
              stage: 'apply',
              evidenceRefs: ['observation:direct-save-evidence'],
            },
            {
              claimType: 'fact',
              scope: { durability: 'reusable' },
              statement: 'Save 阶段存在对应工具执行证据',
              stage: 'save',
              evidenceRefs: ['tool_call:run-stage-save'],
            },
          ],
        };
      },
    },
  });
  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.claims.length, 1);
  assert.equal(result.claims[0].scope.stage, 'save');
  assert.equal(result.rejectedClaims.length, 1);
  assert.equal(result.rejectedClaims[0].reason, 'stage_evidence_mismatch');
});

test('malformed workflow Claims are rejected individually without aborting the Learning Job', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-malformed-claim' });
  addRun(project, { id: 'run-malformed-apply', workflowId: 'workflow-malformed-claim', stage: 'apply' });
  addRun(project, { id: 'run-malformed-save', workflowId: 'workflow-malformed-claim', stage: 'save' });
  const settlement = service.settle({ workflowId: 'workflow-malformed-claim', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() {
        return {
          title: '保留有效 Claim 的工作流经验',
          summary: '一条格式错误的 Claim 不应使整个学习任务失败',
          strategy: {
            steps: [
              { stage: 'apply', action: '应用已接受的修改', tool: 'document.apply_edit' },
              { stage: 'save', action: '保存已验证内容', tool: 'document.save' },
            ],
          },
          claims: [
            null,
            {
              claimType: 'unknown_type',
              statement: '不支持的 Claim 类型',
              stage: 'workflow',
              evidenceRefs: ['tool_call:run-malformed-apply', 'tool_call:run-malformed-save'],
            },
            {
              claimType: 'strategy',
              statement: 'Apply 与 Save 阶段均应保留可追溯工具证据',
              stage: 'workflow',
              evidenceRefs: ['tool_call:run-malformed-apply', 'tool_call:run-malformed-save'],
            },
          ],
        };
      },
    },
  });
  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.status, 'candidate');
  assert.equal(result.claims.length, 1);
  assert.equal(result.claims[0].claimType, 'strategy');
  assert.equal(result.rejectedClaims.length, 2);
  assert.deepEqual(
    result.rejectedClaims.map((claim) => claim.reason),
    ['claim_structure_invalid', 'claim_structure_invalid'],
  );
});

test('workflow verification Claims require independent verification evidence, not Apply receipts', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-verification-claim' });
  addRun(project, { id: 'run-vf-apply', workflowId: 'workflow-verification-claim', stage: 'apply' });
  addRun(project, { id: 'run-vf-save', workflowId: 'workflow-verification-claim', stage: 'save' });
  const settlement = service.settle({ workflowId: 'workflow-verification-claim', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() {
        return {
          title: '按阶段执行并保留验证边界',
          summary: 'Apply 执行事实不能替代独立验证证据',
          strategy: {
            steps: [
              { stage: 'apply', action: '应用已接受的修改', tool: 'document.apply_edit' },
              { stage: 'save', action: '保存已验证内容', tool: 'document.save' },
            ],
          },
          claims: [
            {
              claimType: 'strategy',
              statement: '按 Apply 到 Save 的顺序执行工作流',
              stage: 'workflow',
              evidenceRefs: ['tool_call:run-vf-apply', 'tool_call:run-vf-save'],
            },
            {
              claimType: 'verification',
              statement: 'Apply 事务状态为 applied，因此工作已验证',
              stage: 'apply',
              evidenceRefs: ['tool_call:run-vf-apply'],
            },
            {
              claimType: 'fact',
              scope: { durability: 'reusable' },
              statement: 'Save 阶段调用了保存工具',
              stage: 'save',
              evidenceRefs: ['tool_call:run-vf-save'],
            },
          ],
        };
      },
    },
  });
  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.status, 'candidate');
  assert.equal(result.claims.length, 2);
  assert.equal(result.rejectedClaims.length, 1);
  assert.equal(
    result.rejectedClaims[0].reason,
    'verification_claim_requires_verification_evidence',
  );
  const validation = learning.validateCandidate({ experienceId: result.experienceId });
  assert.equal(validation.status, 'candidate');
  assert.ok(validation.checks.some((check) => (
    check.name === 'independent_workflow_reproduction' && !check.ok
  )));
  assert.ok(validation.checks.some((check) => (
    check.name === 'claims_have_independent_workflow_support' && !check.ok
  )));
});

test('settlement-based learning runner creates a package-keyed Job and learns from it', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-job' });
  addRun(project, { id: 'run-job', workflowId: 'workflow-job' });
  const settlement = service.settle({ workflowId: 'workflow-job', outcome: 'success' });
  const scheduled = scheduleExperienceLearning({
    project,
    settlementId: settlement.id,
    workflowId: 'workflow-job',
    provider: {
      async generate() {
        return { text: JSON.stringify({
          title: 'Job 生成的工作流经验',
          summary: '由已结算学习包生成',
          strategy: {
            steps: [
              { action: '读取任务输入', tool: 'file.read' },
              { action: '验证结果', tool: 'document.verify_edit' },
            ],
          },
          claims: [{
            claimType: 'strategy',
            statement: '执行时应保留工具证据',
            stage: 'task',
            evidenceRefs: ['tool_call:run-job'],
          }],
        }) };
      },
    },
  });
  assert.equal(scheduled.status, 'queued');
  const result = await scheduled.completion;
  assert.equal(result.operation, 'candidate_created');
  assert.equal(result.learned.settlementId, settlement.id);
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


test('workflow learning does not persist a proposed method without an evidence-backed Strategy Claim', async (t) => {
  const project = fixture(t);
  const workflows = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  workflows.create({ workflowId: 'workflow-causal-only', workflowType: 'document_edit' });
  addRun(project, { id: 'run-causal-only', workflowId: 'workflow-causal-only' });
  const settlement = workflows.settle({ workflowId: 'workflow-causal-only', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() {
        return {
          title: '证据支持的因果经验',
          summary: '因果结论有证据，但没有可复用方法 Claim。',
          causal: {
            hypothesis: '先读取来源再核对结果可以发现差异。',
            mechanism: '来源证据与结果证据提供交叉检查。',
            evidenceRefs: ['tool_call:run-causal-only'],
          },
          strategy: {
            steps: [
              {
                id: 'unclaimed-read',
                action: '读取来源文件',
                verification: ['读取回执存在'],
                evidenceRefs: ['tool_call:run-causal-only'],
              },
              {
                id: 'unclaimed-check',
                action: '检查读取结果',
                verification: ['检查结果已记录'],
                evidenceRefs: ['tool_call:run-causal-only'],
              },
            ],
          },
          claims: [{
            claimType: 'causal',
            statement: '读取来源并交叉检查结果有助于发现差异。',
            stage: 'task',
            scope: { durability: 'reusable' },
            evidenceRefs: ['tool_call:run-causal-only'],
          }],
        };
      },
    },
  });

  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.status, 'candidate');
  const experience = store.get(result.experienceId);
  assert.equal(experience.claims.some((claim) => claim.claimType === 'strategy'), false);
  assert.equal(experience.strategy, null);
  assert.equal(result.qualityAssessment.structuredStrategyStepCount, 2);
  assert.equal(result.qualityAssessment.persistedStrategyStepCount, 0);
  assert.ok(result.qualityAssessment.limitations.includes(
    'strategy_without_evidence_backed_strategy_claim',
  ));
});

test('workflow learning retains ordinary read-only Episodes without creating shallow Candidates', async (t) => {
  const project = fixture(t);
  const service = createRootWorkflowService({ db: project.db, projectId: project.projectId });
  service.create({ workflowId: 'workflow-read-only-shallow', workflowType: 'read_only' });
  addRun(project, { id: 'run-read-only-shallow', workflowId: 'workflow-read-only-shallow', stage: 'task' });
  const settlement = service.settle({ workflowId: 'workflow-read-only-shallow', outcome: 'success' });
  const store = createExperienceStore({ db: project.db, projectId: project.projectId });
  const learning = createExperienceLearning({
    db: project.db,
    projectId: project.projectId,
    store,
    modelAdapter: {
      async extractCandidate() {
        return {
          title: '读取文件',
          summary: '调用 file.read 读取文件',
          strategy: { description: '读取并总结文件' },
          claims: [{
            claimType: 'fact',
            statement: '工作流读取了文件',
            stage: 'task',
            evidenceRefs: ['tool_call:run-read-only-shallow'],
          }],
        };
      },
    },
  });
  const result = await learning.learnWorkflow({ settlementId: settlement.id });
  assert.equal(result.status, 'not_candidate');
  assert.equal(result.reason, 'no_reusable_signal');
  assert.equal(result.experienceId, null);
  assert.equal(result.qualityAssessment.reusableSignal, false);
  assert.equal(project.db.prepare(
    'SELECT COUNT(*) AS count FROM experiences WHERE project_id = ?',
  ).get(project.projectId).count, 0);
});
