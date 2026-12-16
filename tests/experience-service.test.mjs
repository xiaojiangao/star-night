import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { createExperienceService } from '../src/core/experience-service.js';
import { createDefaultContextManager } from '../src/core/context-manager.js';

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function seedEpisode(db, projectId, id = 'ep-1') {
  const snapshot = {
    schemaVersion: 1,
    run: { id: `run-${id}`, status: 'done', outcome: 'success', question: '统一日期口径' },
    events: [],
    evidenceRefs: [`agent_run:run-${id}`],
    toolCalls: [],
    observations: [],
    acceptances: [],
    experienceUsages: [],
    agentToolRuns: [],
  };
  const snapshotJson = JSON.stringify(snapshot);
  db.prepare(`
    INSERT OR IGNORE INTO experience_episodes
      (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
       snapshot_hash, started_at, finished_at, created_at)
    VALUES (?, ?, ?, 'done', 'success', ?, ?, ?, ?, ?)
  `).run(id, projectId, `run-${id}`, snapshotJson, hash(snapshotJson), Date.now(), Date.now(), Date.now());
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-service-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  seedEpisode(project.db, project.projectId, 'ep-1');
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  const service = createExperienceService({
    db: project.db,
    projectId: project.projectId,
    store,
  });
  return {
    root,
    project,
    store,
    service,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function createCandidate(store, overrides = {}) {
  return store.create({
    title: '统一日期口径后再修正合计行',
    summary: '修改报表日期格式时要同时检查合计行引用',
    problem: { goal: '统一日期口径' },
    strategy: {
      steps: [
        { action: 'edit', description: '先统一日期格式' },
        { action: 'verify', description: '再检查合计行' },
      ],
      verification: ['重新打开页面核对合计行'],
    },
    applicability: ['存在合计行'],
    exclusions: ['独立明细表'],
    claims: [
      {
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: ['tool_call:call-1'],
      },
    ],
    sourceEpisodeIds: ['ep-1'],
    ...overrides,
  });
}

test('experience context exposes selected tools without capability parameters', () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      strategy: { steps: [
        { action: 'read', tool: 'file.read', toolArguments: { path: 'README.md' }, description: '读取指定文件', evidenceRefs: ['tool_call:call-1'] },
        { tool: 'file.stat', toolArguments: { path: 'README.md' }, evidenceRefs: ['tool_call:call-2'] },
      ] },
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    const ctx = fixture.service.prepare({ task: '统一日期口径', stage: 'plan' });
    const item = ctx.items.find((candidate) => candidate.id === verified.id);
    assert.deepEqual(item.strategyTools, ['file.read', 'file.stat']);
    assert.equal(JSON.stringify(item).includes('toolArguments'), false);
    assert.match(ctx.modelText, /经验中的工具选择：file.read/);
    assert.ok(ctx.modelText.includes(`经验 ID：${verified.id}`));
  } finally {
    fixture.close();
  }
});

test('only verified/accepted experiences are retrieved, candidates are not', () => {
  const fixture = makeFixture();
  try {
    const candidate = createCandidate(fixture.store, {
      title: '统一日期口径（候选）',
      summary: '候选经验不应被检索',
    });
    const verified = createCandidate(fixture.store, {
      title: '统一日期口径（已验证）',
      summary: '已验证经验可以被检索',
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });

    const ctx = fixture.service.prepare({ task: '统一日期口径', stage: 'plan' });
    assert.ok(ctx.experienceIds.includes(verified.id));
    assert.equal(ctx.experienceIds.includes(candidate.id), false);
    assert.match(ctx.modelText, /\[经验 E1\]/);
    assert.ok(ctx.background.length > 0);
    assert.ok(ctx.guidance.length > 0);
    assert.ok(ctx.verification.length > 0);
  } finally {
    fixture.close();
  }
});

test('no lexical match returns no experience instead of newest unrelated experience', () => {
  const fixture = makeFixture();
  try {
    const unrelated = createCandidate(fixture.store, {
      title: '最近更新的无关经验：数据库连接池',
      summary: '处理连接池耗尽与连接泄漏',
    });
    fixture.store.setStatus(unrelated.id, 'verified', { reason: 'evidence complete' });

    const ctx = fixture.service.prepare({ task: '完全不同领域的量子物理问题' });
    assert.deepEqual(ctx.experienceIds, []);
    assert.equal(ctx.items.length, 0);
    assert.equal(ctx.modelText, '');
  } finally {
    fixture.close();
  }
});

test('FTS errors return no matches and never fall back to recent experiences', () => {
  const service = createExperienceService({
    db: {
      prepare() {
        return {
          all() {
            throw new Error('simulated FTS failure');
          },
        };
      },
    },
    projectId: 'project-1',
  });
  assert.deepEqual(service.searchExperiences('some query'), []);
});

test('experience context respects budget and project scope', () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      title: '统一日期口径（预算）',
      summary: '很长的说明'.repeat(80),
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });

    const ctx = fixture.service.prepare({
      task: '统一日期口径',
      budget: { maxChars: 100 },
    });
    assert.ok(ctx.chars <= 100);
    assert.ok(ctx.modelText.length <= 100);

    const other = createExperienceService({
      db: fixture.project.db,
      projectId: 'other-project',
      store: createExperienceStore({
        db: fixture.project.db,
        projectId: 'other-project',
      }),
    });
    assert.deepEqual(other.prepare({ task: '统一日期口径' }).experienceIds, []);
  } finally {
    fixture.close();
  }
});

test('experience service records stage-based idempotent usage', () => {
  const fixture = makeFixture();
  try {
    const exp = createCandidate(fixture.store);
    fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence complete' });
    const ctx = fixture.service.prepare({ task: '统一日期口径' });
    assert.ok(ctx.experienceIds.length > 0);

    const presented = fixture.service.recordUsage({
      experienceId: exp.id,
      agentRunId: null,
      stage: 'presented',
      decision: 'included_in_model_context',
      idempotencyKey: 'usage-1:presented',
    });
    assert.equal(presented.stage, 'presented');
    assert.equal(presented.decision, 'included_in_model_context');

    const replay = fixture.service.recordUsage({
      experienceId: exp.id,
      agentRunId: null,
      stage: 'presented',
      decision: 'included_in_model_context',
      idempotencyKey: 'usage-1:presented',
    });
    assert.equal(replay.id, presented.id);

    assert.throws(
      () => fixture.service.recordUsage({
        experienceId: exp.id,
        agentRunId: null,
        stage: 'presented',
        decision: 'changed',
        idempotencyKey: 'usage-1:presented',
      }),
      (error) => error.code === 'EXPERIENCE_USAGE_IDEMPOTENCY_CONFLICT',
    );

    const outcome = fixture.service.recordUsage({
      experienceId: exp.id,
      agentRunId: null,
      stage: 'outcome',
      outcome: 'success',
      detail: { verificationStatus: 'verified' },
      idempotencyKey: 'usage-1:outcome',
    });
    assert.equal(outcome.stage, 'outcome');
    assert.equal(outcome.outcome, 'success');
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = ?',
      ).get(exp.id).n,
      2,
    );
  } finally {
    fixture.close();
  }
});

test('ContextManager assembles experience context separately from evidence', () => {
  const manager = createDefaultContextManager();
  const prompt = manager.assemble({
    question: '统一日期口径',
    evidence: [],
    experiences: [{
      id: 'e1',
      label: 'E1',
      title: '统一日期口径',
      background: '过去处理过同类报表',
      guidance: '先统一日期格式，再检查合计行',
      warnings: '不要遗漏合计行',
      verification: '重新打开页面核对',
    }],
  });
  assert.match(prompt.user, /过往经验/);
  assert.match(prompt.user, /\[经验 E1\]/);
  assert.match(prompt.user, /过时或不适用/);
});


test('production prepareForTask semantically gates lexical candidates by applicability and exclusions', async () => {
  const fixture = makeFixture();
  try {
    const applicable = createCandidate(fixture.store, {
      title: '统一日期口径并核对合计行',
      summary: '报表日期格式变化时同步检查汇总公式',
      applicability: ['报表包含日期字段和合计行'],
      exclusions: ['不适用于无需审批的离线批量改写'],
    });
    fixture.store.setStatus(applicable.id, 'verified', { reason: 'evidence complete' });
    const excluded = createCandidate(fixture.store, {
      title: '统一日期口径并核对合计行（排除场景）',
      summary: '处理报表日期格式变化',
      applicability: ['报表包含日期字段'],
      exclusions: ['不适用于无需审批的离线批量改写'],
    });
    fixture.store.setStatus(excluded.id, 'verified', { reason: 'evidence complete' });

    let promptSeen = '';
    const context = await fixture.service.prepareForTask({
      task: '统一日期口径并核对合计行',
      provider: {
        async generate({ prompt }) {
          promptSeen = prompt.user;
          return { text: JSON.stringify({
            matches: [
              {
                experienceId: applicable.id,
                decision: 'direct',
                relevance: 0.98,
                applicability: 0.95,
                risk: 0.05,
                reason: '目标、报表结构和验证方式一致',
              },
              {
                experienceId: excluded.id,
                decision: 'rejected',
                relevance: 0.96,
                applicability: 0.1,
                risk: 0.9,
                reason: '当前任务触发经验排除条件',
              },
              {
                experienceId: 'not-in-candidate-pool',
                decision: 'direct',
                relevance: 1,
                applicability: 1,
                risk: 0,
                reason: 'invalid ID must be ignored',
              },
            ],
          }) };
        },
      },
    });
    assert.match(promptSeen, /exclusions/);
    assert.match(promptSeen, /problem/);
    assert.deepEqual(context.experienceIds, [applicable.id]);
    assert.deepEqual(context.rejectedByApplicability, [excluded.id]);
    assert.equal(context.matchDecisions.length, 2);
    assert.deepEqual([...context.retrievalDiagnostics.candidateIds].sort(), [applicable.id, excluded.id].sort());
    assert.deepEqual(context.retrievalDiagnostics.selectedIds, [applicable.id]);
    assert.deepEqual(context.retrievalDiagnostics.contextItemIds, [applicable.id]);
    assert.deepEqual(context.retrievalDiagnostics.contextRejectedIds, []);
    assert.deepEqual(context.retrievalDiagnostics.matchDecisions.map((item) => item.experienceId), [applicable.id, excluded.id]);
  } finally {
    fixture.close();
  }
});

test('production prepareForTask fails closed when semantic applicability matching fails', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store);
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    await assert.rejects(
      fixture.service.prepareForTask({
        task: '统一日期口径',
        provider: {
          async generate() {
            return { text: 'not-json' };
          },
        },
      }),
      (error) => error.code === 'EXPERIENCE_MODEL_NO_JSON',
    );
  } finally {
    fixture.close();
  }
});


test('evaluation-only Candidate retrieval cannot promote an unverified Candidate to executable guidance', async () => {
  const fixture = makeFixture();
  try {
    const candidate = createCandidate(fixture.store, {
      title: '统一日期口径（候选）',
      summary: '尚未验证的候选方法',
    });
    const context = await fixture.service.prepareForTask({
      task: '统一日期口径',
      includeUnverified: true,
      provider: {
        async generate() {
          return { text: JSON.stringify({
            matches: [{
              experienceId: candidate.id,
              decision: 'direct',
              relevance: 0.99,
              applicability: 0.99,
              risk: 0,
              reason: '模型试图直接使用未验证 Candidate',
            }],
          }) };
        },
      },
    });
    assert.deepEqual(context.experienceIds, [candidate.id]);
    assert.equal(context.items[0].retrievalDecision, 'reference');
    assert.match(context.modelText, /适用性判断：reference/);
    assert.match(context.modelText, /参考方法（不得直接照搬）/);
    assert.doesNotMatch(context.modelText, /建议：/);
  } finally {
    fixture.close();
  }
});


test('production prepareForTask fails closed when no semantic matcher is available', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store);
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    const context = await fixture.service.prepareForTask({ task: '统一日期口径' });
    assert.deepEqual(context.experienceIds, []);
    assert.equal(context.skippedReason, 'semantic_matcher_unavailable');
  } finally {
    fixture.close();
  }
});


test('low-applicability reference matches are excluded from model context', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      title: '旧费用口径参考经验',
      summary: '仅在部分历史条件下适用',
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    const context = await fixture.service.prepareForTask({
      task: '当前费用报表按新规范处理',
      provider: {
        async generate() {
          return { text: JSON.stringify({
            matches: [{
              experienceId: verified.id,
              decision: 'reference',
              relevance: 0.45,
              applicability: 0.25,
              risk: 0.4,
              reason: '存在部分历史相似性，但适用条件不足',
            }],
          }) };
        },
      },
    });
    assert.deepEqual(context.experienceIds, []);
    assert.equal(context.items.length, 0);
    assert.equal(context.modelText, '');
    assert.equal(context.matchDecisions[0].decision, 'reference');
  } finally {
    fixture.close();
  }
});

test('a verified direct match is compacted into the default context budget instead of rejected', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      title: '月度报销汇总文档的提案编辑、独立验证与保存流程',
      summary: '报销汇总工作流。'.repeat(80),
      strategy: {
        objective: '按审批后的提案执行并验证保存'.repeat(15),
        steps: [
          { action: '应用提案并核对工作副本'.repeat(20), tool: 'document.apply_edit' },
          { action: '独立验证结果并保存'.repeat(20), tool: 'document.save' },
        ],
        verification: ['重新读取文档并核对关键金额'.repeat(20)],
        failureModes: ['验证证据缺失时不得保存'.repeat(20)],
      },
      exclusions: ['不适用于未审批或验证未通过的文档'.repeat(20)],
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    const context = await fixture.service.prepareForTask({
      task: '执行月度报销汇总文档的提案编辑、独立验证与保存流程',
      provider: {
        async generate() {
          return { text: JSON.stringify({
            matches: [{
              experienceId: verified.id,
              decision: 'direct',
              relevance: 0.96,
              applicability: 0.92,
              risk: 0.12,
              reason: '目标、工作流阶段和验证机制一致'.repeat(20),
              differences: ['无显著差异'],
              requiredChecks: ['确认当前审批与验证证据'],
            }],
          }) };
        },
      },
    });
    assert.deepEqual(context.experienceIds, [verified.id]);
    assert.equal(context.items[0].contextCompacted, true);
    assert.ok(context.chars <= 1500);
    assert.ok(context.modelText.length > 0);
    assert.match(context.modelText, /建议：/);
  } finally {
    fixture.close();
  }
});

test('context budget reserves compact representations for multiple ranked experiences before expansion', async () => {
  const fixture = makeFixture();
  try {
    const verbose = createCandidate(fixture.store, {
      title: '检查文件内容并验证结果：高相关的复杂工作流经验',
      summary: '长背景说明。'.repeat(100),
      strategy: {
        objective: '先分析，再执行，最后验证。'.repeat(30),
        steps: [{ action: '执行复杂检查并保留证据。'.repeat(30), tool: 'file.read' }],
        verification: ['独立核对结果。'.repeat(30)],
      },
    });
    fixture.store.setStatus(verbose.id, 'verified', { reason: 'evidence complete' });
    const concise = createCandidate(fixture.store, {
      title: '检查文件内容并验证结果：具体验证经验',
      summary: '核对目标文件中的实际变更。',
      strategy: {
        objective: '读取目标文件并核对目标内容。',
        steps: [{ action: '读取并验证目标内容。', tool: 'file.read' }],
        verification: ['确认目标内容存在。'],
      },
    });
    fixture.store.setStatus(concise.id, 'verified', { reason: 'evidence complete' });

    const context = await fixture.service.prepareForTask({
      task: '检查文件内容并验证结果',
      budget: { maxChars: 1500 },
      provider: {
        async generate() {
          return { text: JSON.stringify({ matches: [
            {
              experienceId: verbose.id,
              decision: 'direct',
              relevance: 0.99,
              applicability: 0.98,
              risk: 0.02,
              reason: '目标结构高度一致',
            },
            {
              experienceId: concise.id,
              decision: 'adaptable',
              relevance: 0.91,
              applicability: 0.90,
              risk: 0.05,
              reason: '验证机制可迁移',
              differences: ['对象名称不同'],
              requiredChecks: ['确认目标文件路径'],
            },
          ] }) };
        },
      },
    });

    assert.deepEqual(context.experienceIds, [verbose.id, concise.id]);
    assert.deepEqual(context.retrievalDiagnostics.contextRejectedIds, []);
    assert.ok(context.chars <= 1500);
    assert.ok(context.modelText.includes('高相关的复杂工作流经验'));
    assert.ok(context.modelText.includes('具体验证经验'));
    assert.ok(context.items.some((item) => item.contextCompacted === true));
  } finally {
    fixture.close();
  }
});

test('warning semantic matches are exposed as risk metadata but never injected as experience guidance', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      title: '统一日期口径并核对合计行',
      summary: '报表日期格式变化时同步检查汇总公式',
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    const context = await fixture.service.prepareForTask({
      task: '统一日期口径并核对合计行',
      provider: {
        async generate() {
          return { text: JSON.stringify({
            matches: [{
              experienceId: verified.id,
              decision: 'warning',
              relevance: 0.95,
              applicability: 0.2,
              risk: 0.8,
              reason: '当前任务不满足审批和验证前提',
              differences: ['缺少审批步骤'],
              requiredChecks: ['确认是否需要审批'],
            }],
          }) };
        },
      },
    });
    assert.deepEqual(context.experienceIds, []);
    assert.equal(context.items.length, 0);
    assert.equal(context.warningMatches.length, 1);
    assert.equal(context.warningMatches[0].experienceId, verified.id);
    assert.equal(context.warningMatches[0].risk, 0.8);
    assert.doesNotMatch(context.modelText, /统一日期口径并核对合计行/);
  } finally {
    fixture.close();
  }
});

test('local shadow matching uses project-scoped Experience data without provider or usage side effects', () => {
  const fixture = makeFixture();
  try {
    const fingerprint = {
      target: ['统一日期口径'],
      object: ['xlsx report'],
      relations: ['date column feeds total row'],
      mechanism: ['formula reference'],
      constraints: ['preserve formulas'],
      capabilities: [],
      outcomes: ['reopened workbook validates'],
    };
    const exp = createCandidate(fixture.store, {
      title: '统一日期口径并核对合计行',
      summary: '统一日期口径后检查公式引用',
      fingerprint,
      applicability: ['preserve formulas'],
      exclusions: [],
    });
    fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence complete' });
    const before = fixture.project.db.prepare(
      'SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = ?',
    ).get(exp.id).n;
    const shadow = fixture.service.prepareShadowMatch({
      task: '统一日期口径',
      taskFingerprint: fingerprint,
      now: Date.now(),
    });
    const after = fixture.project.db.prepare(
      'SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = ?',
    ).get(exp.id).n;
    assert.equal(shadow.mode, 'shadow');
    assert.equal(shadow.providerCalls, 0);
    assert.equal(shadow.sideEffects, false);
    assert.deepEqual(shadow.candidateExperienceIds, [exp.id]);
    assert.deepEqual(shadow.matchedExperienceIds, [exp.id]);
    assert.equal(before, after);
  } finally {
    fixture.close();
  }
});

test('local shadow matching fails closed for incomplete task fingerprints', () => {
  const fixture = makeFixture();
  try {
    assert.throws(
      () => fixture.service.prepareShadowMatch({
        task: '统一日期口径',
      }),
      /requires a structured task fingerprint/,
    );
  } finally {
    fixture.close();
  }
});


test('production semantic matcher receives structured Experience fingerprints as supplemental evidence', async () => {
  const fixture = makeFixture();
  try {
    const verified = createCandidate(fixture.store, {
      title: '跨项目 Agent 生命周期验证经验',
      summary: '通过状态迁移、证据归档和回滚验证生命周期。',
      problem: {
        goal: '验证 Agent 生命周期状态迁移',
        object: ['Agent runtime'],
        relations: ['state transition requires evidence'],
        constraints: ['preserve project scope'],
      },
      causal: {
        mechanism: '状态机迁移由可验证证据驱动',
        relations: ['evidence gates transition'],
      },
      strategy: {
        objective: '按状态迁移顺序验证',
        steps: [{ action: '核对状态与证据', expectedOutcome: '状态迁移可追溯' }],
        verification: ['重新读取状态与证据记录'],
      },
    });
    fixture.store.setStatus(verified.id, 'verified', { reason: 'evidence complete' });
    let userPayload = null;
    const context = await fixture.service.prepareForTask({
      task: '验证 Agent 生命周期状态迁移及证据归档',
      provider: {
        async generate({ prompt }) {
          userPayload = JSON.parse(prompt.user);
          return { text: JSON.stringify({ matches: [{
            experienceId: verified.id,
            decision: 'adaptable',
            relevance: 0.92,
            applicability: 0.86,
            risk: 0.1,
            reason: '状态迁移机制一致，需核对当前运行时的状态定义',
            differences: ['当前 Agent 生命周期状态名称可能不同'],
            requiredChecks: ['核对当前状态枚举和迁移约束'],
          }] }) };
        },
      },
    });
    const supplied = userPayload.candidates.find((item) => item.experienceId === verified.id);
    assert.ok(supplied.fingerprint);
    assert.ok(Array.isArray(supplied.fingerprint.target));
    assert.ok(Array.isArray(supplied.fingerprint.mechanism));
    assert.ok(Array.isArray(supplied.fingerprint.constraints));
    assert.deepEqual(context.experienceIds, [verified.id]);
    assert.equal(context.items[0].retrievalDecision, 'adaptable');
  } finally {
    fixture.close();
  }
});
