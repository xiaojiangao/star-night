import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { closeProject, openProject, SCHEMA_VERSION } from '../src/core/db.js';
import { createExperienceService, ExperienceError } from '../src/core/experience-service.js';

function settledRun(db, projectId, { id = randomUUID(), status = 'done' } = {}) {
  db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, verify_spec, budget,
       used, trace_id, verification, technical_verification, question, answer,
       model, provider, created_at, finished_at)
    VALUES (?, ?, 'query', ?, 'success', '{}', '{}', '{}', ?, '{}', '{}',
            'test question', 'test answer', 'test-model', 'test-provider', ?, ?)
  `).run(id, projectId, status, `trace-${id}`, Date.now() - 1000, Date.now());
  return id;
}

test('Experience migration installs seven domain tables without replacing Memory', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'experience-schema-'));
  let project;
  try {
    project = openProject(root);
    assert.equal(SCHEMA_VERSION, 62);
    for (const table of [
      'experience_episodes', 'experiences', 'experience_versions',
      'experience_claims', 'experience_evidence', 'experience_relations',
      'experience_usages', 'memories',
    ]) {
      const row = project.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      ).get(table);
      assert.ok(row, `missing table ${table}`);
    }
  } finally {
    if (project) closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});

test('Episode reconstruction is project-scoped, immutable and idempotent', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'experience-episode-'));
  let project;
  let other;
  try {
    project = openProject(root);
    const service = createExperienceService({ db: project.db, projectId: project.projectId });
    const runId = settledRun(project.db, project.projectId);
    const first = service.reconstructEpisode(runId);
    const second = service.reconstructEpisode(runId);
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(first.episode.id, second.episode.id);
    assert.equal(first.episode.snapshotHash, second.episode.snapshotHash);
    assert.equal(first.episode.snapshot.run.question, 'test question');
    assert.equal(first.episode.snapshot.run.answer, 'test answer');
    assert.equal(first.episode.snapshot.run.model, 'test-model');
    assert.throws(() => project.db.prepare(
      'UPDATE experience_episodes SET snapshot_json = ? WHERE id = ?',
    ).run('{}', first.episode.id), /immutable/);
    const secondRunId = settledRun(project.db, project.projectId);
    const pending = service.capturePendingEpisodes();
    assert.equal(pending.attempted, 1);
    assert.equal(pending.captured, 1);
    assert.equal(pending.results[0].episode.agentRunId, secondRunId);
    assert.equal(service.listEpisodes().length, 2);

    assert.throws(
      () => service.reconstructEpisode('missing-run'),
      (error) => error instanceof ExperienceError && error.code === 'RUN_NOT_FOUND',
    );
    const runningId = randomUUID();
    project.db.prepare(`
      INSERT INTO agent_runs (id, project_id, root_agent, status, created_at)
      VALUES (?, ?, 'query', 'running', ?)
    `).run(runningId, project.projectId, Date.now());
    assert.throws(
      () => service.reconstructEpisode(runningId),
      (error) => error.code === 'RUN_NOT_SETTLED',
    );

    other = openProject(mkdtempSync(path.join(os.tmpdir(), 'experience-other-')));
    const otherService = createExperienceService({ db: other.db, projectId: other.projectId });
    assert.throws(
      () => otherService.reconstructEpisode(runId),
      (error) => error.code === 'RUN_NOT_FOUND',
    );
  } finally {
    if (other) {
      const otherRoot = other.root;
      closeProject(other);
      rmSync(otherRoot, { recursive: true, force: true });
    }
    if (project) {
      const projectRoot = project.root;
      closeProject(project);
      rmSync(projectRoot, { recursive: true, force: true });
    }
  }
});

test('Experience claims require evidence from their originating Episode and versions are immutable', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'experience-claims-'));
  let project;
  try {
    project = openProject(root);
    const service = createExperienceService({ db: project.db, projectId: project.projectId });
    const runId = settledRun(project.db, project.projectId);
    const episode = service.reconstructEpisode(runId).episode;
    project.db.prepare(`
      INSERT INTO agent_run_acceptances
        (id, project_id, agent_run_id, decision, reviewer_identity, created_at)
      VALUES ('late-acceptance', ?, ?, 'accepted', 'test-reviewer', ?)
    `).run(project.projectId, runId, Date.now());
    const experience = service.proposeExperience({
      episodeId: episode.id,
      title: '先验证再交付',
      summary: '任务完成必须由独立证据支持。',
      content: {
        problem: { goal: '可靠交付' },
        strategy: { steps: ['执行', '独立验证'] },
        applicability: { when: ['存在可检查的交付物'] },
      },
      claims: [{
        type: 'strategy',
        content: { rule: '工具成功不等于任务成功' },
        evidenceRefs: [`agent_run:${runId}`, 'acceptance:late-acceptance'],
      }],
    });
    assert.equal(experience.currentVersion, 1);
    assert.equal(experience.claims.length, 1);
    const evidenceTypes = experience.claims[0].evidence.map((item) => item.sourceType);
    assert.ok(evidenceTypes.includes('agent_run'));
    assert.ok(evidenceTypes.includes('acceptance'));
    assert.equal(service.searchExperiences('工具成功 任务成功').length, 0);
    assert.equal(service.searchExperiences('工具成功 任务成功', { includeProposed: true }).length, 1);
    assert.throws(() => project.db.prepare(
      'UPDATE experience_claims SET content_json = ? WHERE id = ?',
    ).run('{}', experience.claims[0].id), /immutable/);
    assert.throws(() => project.db.prepare(
      'UPDATE experience_evidence SET source_hash = ? WHERE claim_id = ?',
    ).run('tampered', experience.claims[0].id), /immutable/);

    assert.throws(() => service.proposeExperience({
      episodeId: episode.id,
      title: '没有证据',
      content: {},
      claims: [{ type: 'fact', content: {}, evidenceRefs: ['tool_call:not-in-episode'] }],
    }), (error) => error.code === 'EVIDENCE_OUT_OF_EPISODE');
    assert.throws(() => service.proposeExperience({
      episodeId: episode.id,
      title: '敏感信息',
      content: { token: 'sk-12345678901234567890' },
      claims: [{
        type: 'fact', content: {}, evidenceRefs: [`agent_run:${runId}`],
      }],
    }), (error) => error.code === 'SECRET_REJECTED');

    const revised = service.reviseExperience({
      experienceId: experience.id,
      expectedVersion: 1,
      content: { strategy: { steps: ['执行', '验证', '复盘'] } },
      claims: [{
        type: 'strategy',
        content: { rule: '验证失败时必须保留失败路径' },
        evidenceRefs: [`agent_run:${runId}`],
      }],
      changeNote: '补充失败路径',
    });
    assert.equal(revised.currentVersion, 2);
    assert.equal(revised.version.number, 2);
    const supported = service.setLifecycle({
      experienceId: experience.id,
      expectedVersion: 2,
      status: 'supported',
      reason: 'Claim 已绑定可追溯的 Run 证据',
    });
    assert.equal(supported.status, 'supported');
    assert.equal(supported.currentVersion, 3);
    assert.equal(supported.claims[0].evidence[0].sourceRef, runId);
    assert.equal(service.searchExperiences('工具成功 任务成功').length, 1);
    assert.throws(() => service.setLifecycle({
      experienceId: experience.id,
      expectedVersion: 3,
      status: 'mature',
      reason: '缺少跨 Episode 可复现性评估',
    }), (error) => error.code === 'MATURITY_GATE_NOT_IMPLEMENTED');
    const contested = service.setLifecycle({
      experienceId: experience.id,
      expectedVersion: 3,
      status: 'contested',
      reason: '发现需要进一步核验的反例',
    });
    assert.equal(contested.status, 'contested');
    assert.equal(contested.currentVersion, 4);
    assert.throws(() => service.reviseExperience({
      experienceId: experience.id,
      expectedVersion: 1,
      content: {},
      claims: [{
        type: 'strategy', content: {}, evidenceRefs: [`agent_run:${runId}`],
      }],
    }), (error) => error.code === 'VERSION_CONFLICT');

    assert.throws(() => project.db.prepare(
      'UPDATE experience_versions SET change_note = ? WHERE id = ?',
    ).run('mutated', experience.version.id), /immutable/);
  } finally {
    if (project) {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('Experience usage records bind to a concrete version and deduplicate retries', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'experience-usage-'));
  let project;
  try {
    project = openProject(root);
    const service = createExperienceService({ db: project.db, projectId: project.projectId });
    const runId = settledRun(project.db, project.projectId);
    const episode = service.reconstructEpisode(runId).episode;
    const experience = service.proposeExperience({
      episodeId: episode.id,
      title: '运行记录',
      content: { strategy: ['observe', 'verify'] },
      claims: [{
        type: 'verification',
        content: { check: 'result exists' },
        evidenceRefs: [`agent_run:${runId}`],
      }],
    });
    const first = service.recordUsage({
      experienceId: experience.id,
      agentRunId: runId,
      stage: 'presented',
      decision: 'considered',
      idempotencyKey: 'usage-once',
    });
    const retry = service.recordUsage({
      experienceId: experience.id,
      agentRunId: runId,
      stage: 'presented',
      decision: 'considered',
      idempotencyKey: 'usage-once',
    });
    assert.equal(first.id, retry.id);
    assert.equal(first.versionId, retry.versionId);
    assert.throws(() => project.db.prepare(
      'UPDATE experience_usages SET outcome = ? WHERE id = ?',
    ).run('tampered', first.id), /immutable/);
    assert.throws(() => service.recordUsage({
      experienceId: experience.id,
      agentRunId: runId,
      stage: 'executed',
      decision: 'different request',
      idempotencyKey: 'usage-once',
    }), (error) => error.code === 'IDEMPOTENCY_CONFLICT');
    assert.throws(() => service.recordUsage({
      experienceId: experience.id,
      agentRunId: 'foreign-run',
      stage: 'executed',
    }), (error) => error.code === 'RUN_NOT_FOUND');
  } finally {
    if (project) {
      closeProject(project);
      rmSync(root, { recursive: true, force: true });
    }
  }
});
