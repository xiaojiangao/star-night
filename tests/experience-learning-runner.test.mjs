import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createJobService } from '../src/core/job-service.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';
import {
  getActiveExperienceLearningJobIds,
  resumePendingExperienceLearning,
  scheduleExperienceLearning,
} from '../src/core/experience-learning-runner.js';

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-learning-runner-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const at = Date.now();
  project.db.prepare("INSERT INTO agent_runs (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at) VALUES ('run-learning-1', ?, 'query', 'done', 'success', '整理项目报表', '已完成', ?, ?)")
    .run(project.projectId, at, at + 10);
  project.db.prepare("INSERT INTO tool_calls (id, project_id, run_id, tool, status, policy, created_at, finished_at) VALUES ('call-learning-1', ?, 'run-learning-1', 'document.read', 'succeeded', 'allow', ?, ?)")
    .run(project.projectId, at + 1, at + 2);
  const episode = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  }).recordFromRun({ agentRunId: 'run-learning-1' });
  return {
    root,
    project,
    episode,
    close() {
      project.lanes.close();
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

test('experience learning runner persists a batch job and creates a candidate without blocking the caller', async () => {
  const fixture = makeFixture();
  let released = false;
  try {
    const scheduled = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          return {
            text: JSON.stringify({
              title: '先读取数据再整理项目报表',
              summary: '先确认数据来源和范围，再组织报表内容。',
              claims: [{
                claimType: 'strategy',
                statement: '整理报表前先确认数据来源和范围',
                evidenceRefs: ['tool_call:call-learning-1'],
              }],
            }),
          };
        },
      },
      releaseProject() {
        released = true;
      },
    });

    assert.equal(scheduled.status, 'queued');
    assert.ok(scheduled.jobId);
    const jobBefore = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).get(scheduled.jobId);
    assert.equal(jobBefore.kind, 'experience.learn');
    assert.equal(jobBefore.lane, 'batch');

    const result = await scheduled.completion;
    assert.equal(result.operation, 'candidate_created');
    assert.equal(result.learned.status, 'candidate');
    const jobAfter = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).get(scheduled.jobId);
    assert.equal(jobAfter.status, 'done');
    assert.equal(jobAfter.result.learned.experienceId, result.learned.experienceId);
    assert.equal(released, true);
  } finally {
    fixture.close();
  }
});

test('experience learning runner records provider failure without affecting the completed run', async () => {
  const fixture = makeFixture();
  let released = false;
  try {
    const scheduled = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          throw new Error('provider unavailable');
        },
      },
      releaseProject() {
        released = true;
      },
    });

    await assert.rejects(scheduled.completion, /经验候选提炼失败/);
    const job = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).get(scheduled.jobId);
    assert.equal(job.status, 'error');
    assert.match(job.error, /provider unavailable/);
    const run = fixture.project.db.prepare(
      'SELECT status FROM agent_runs WHERE id = ?',
    ).get('run-learning-1');
    assert.equal(run.status, 'done');
    assert.equal(released, true);
  } finally {
    fixture.close();
  }
});


test('experience learning runner retries an interrupted provider job idempotently', async () => {
  const fixture = makeFixture();
  try {
    const first = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          throw new Error('temporary provider failure');
        },
      },
    });
    await assert.rejects(first.completion, /temporary provider failure/);

    const retry = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          return {
            text: JSON.stringify({
              title: '重试后提炼的报表经验',
              summary: '先确认数据来源，再整理报表。',
              claims: [{
                claimType: 'strategy',
                statement: '整理报表前先确认数据来源',
                evidenceRefs: ['tool_call:call-learning-1'],
              }],
            }),
          };
        },
      },
    });
    assert.equal(retry.jobId, first.jobId);
    const result = await retry.completion;
    assert.equal(result.operation, 'candidate_created');
    const job = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).get(retry.jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.attempts, 2);
  } finally {
    fixture.close();
  }
});


test('experience learning runner persists a queued job when the original provider is unavailable', async () => {
  const fixture = makeFixture();
  let released = false;
  try {
    const deferred = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-no-provider',
      task: '整理项目报表',
      provider: null,
      releaseProject() { released = true; },
    });
    assert.equal(deferred.status, 'queued');
    assert.equal(deferred.deferred, true);
    assert.equal(deferred.reason, 'provider_unavailable');
    assert.equal(released, true);
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const persisted = jobs.get(deferred.jobId);
    assert.equal(persisted.kind, 'experience.learn');
    assert.equal(persisted.status, 'queued');
    assert.equal(persisted.payload.episodeId, fixture.episode.id);
    assert.equal(persisted.payload.agentRunId, 'run-learning-no-provider');

    const resumed = resumePendingExperienceLearning({
      acquireProject: () => fixture.project,
      releaseProject() {},
      provider: {
        async generate() {
          return { text: JSON.stringify({
            title: 'Provider 恢复后的候选',
            summary: '等待中的 Episode 在 Provider 恢复后继续学习。',
            claims: [{
              claimType: 'strategy',
              statement: '先确认数据来源再整理报表',
              evidenceRefs: ['tool_call:call-learning-1'],
            }],
          }) };
        },
      },
    });
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].jobId, deferred.jobId);
    await resumed[0].completion;
    assert.equal(jobs.get(deferred.jobId).status, 'done');
  } finally {
    fixture.close();
  }
});

test('experience learning runner resumes durable queued jobs when a provider becomes available', async () => {
  const fixture = makeFixture();
  try {
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const queued = jobs.create({
      kind: 'experience.learn',
      lane: 'batch',
      payload: {
        episodeId: fixture.episode.id,
        agentRunId: 'run-learning-1',
      },
      idempotencyKey: 'experience.learn:' + fixture.episode.id,
    }).job;

    const resumed = resumePendingExperienceLearning({
      acquireProject: () => fixture.project,
      releaseProject: () => {},
      provider: {
        async generate() {
          return {
            text: JSON.stringify({
              title: '恢复执行的经验候选',
              summary: '从已持久化 Episode 恢复提炼。',
              claims: [{
                claimType: 'strategy',
                statement: '先检查任务数据再整理报表',
                evidenceRefs: ['tool_call:call-learning-1'],
              }],
            }),
          };
        },
      },
    });

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].jobId, queued.id);
    const result = await resumed[0].completion;
    assert.equal(result.operation, 'candidate_created');
    assert.equal(jobs.get(queued.id).status, 'done');
  } finally {
    fixture.close();
  }
});

test('resumed workflow learning restores its task from immutable Episode snapshots', async () => {
  const fixture = makeFixture();
  try {
    const at = Date.now();
    const workflowId = 'workflow-deferred-task-restore';
    const runId = 'run-deferred-task-restore';
    const task = 'Prepare consolidated report from source data';
    fixture.project.db.prepare(`
      INSERT INTO root_workflows
        (id, project_id, workflow_type, status, metadata_json, created_at, updated_at)
      VALUES (?, ?, 'read_only', 'settled', '{}', ?, ?)
    `).run(workflowId, fixture.project.projectId, at, at);
    fixture.project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, workflow_id, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'success', ?, 'Report prepared', ?, ?, ?)
    `).run(runId, fixture.project.projectId, task, workflowId, at, at + 10);
    fixture.project.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, tool, status, policy, created_at, finished_at)
      VALUES ('call-deferred-task-restore', ?, ?, 'document.read', 'succeeded', 'allow', ?, ?)
    `).run(fixture.project.projectId, runId, at + 1, at + 2);
    const episode = createEpisodeRecorder({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).recordFromRun({ agentRunId: runId, workflowId });
    const store = createExperienceStore({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const target = store.create({
      title: 'Prepare consolidated report from source data',
      summary: 'Review source data before preparing the consolidated report.',
      status: 'candidate',
      sourceEpisodeIds: [fixture.episode.id],
      claims: [{
        claimType: 'fact',
        statement: 'The source data can be consolidated into a report.',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-learning-1',
          episodeId: fixture.episode.id,
        }],
      }],
    });
    for (let index = 0; index < 25; index += 1) {
      store.create({
        title: `Unrelated deferred candidate ${index}`,
        summary: 'No shared vocabulary with the deferred task.',
        status: 'candidate',
        claims: [],
        sourceEpisodeIds: [],
      });
    }
    const packageJson = JSON.stringify({
      episodeRefs: [{
        episodeId: episode.id,
        agentRunId: runId,
        outcome: 'success',
        runStatus: 'done',
        stage: 'task',
        learningEligible: true,
        snapshotHash: episode.snapshotHash,
      }],
    });
    fixture.project.db.prepare(`
      INSERT INTO workflow_settlements
        (id, project_id, workflow_id, version, trigger, outcome,
         learning_ready, positive_learning_ready, readiness_json,
         evidence_view_json, package_json, package_hash, created_at)
      VALUES ('settlement-deferred-task-restore', ?, ?, 1, 'test', 'success',
        1, 1, '{}', '{}', ?, 'package-hash-deferred-task-restore', ?)
    `).run(fixture.project.projectId, workflowId, packageJson, at);
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const queued = jobs.create({
      kind: 'experience.learn',
      lane: 'batch',
      payload: {
        settlementId: 'settlement-deferred-task-restore',
        workflowId,
        settlementVersion: 1,
        packageHash: 'package-hash-deferred-task-restore',
      },
      idempotencyKey: 'experience.learn:' + workflowId + ':1:package-hash-deferred-task-restore',
    }).job;

    const resumed = resumePendingExperienceLearning({
      acquireProject: () => fixture.project,
      releaseProject() {},
      provider: {
        async generate({ prompt }) {
          const payload = JSON.parse(prompt.user);
          assert.equal(payload.existingExperience.id, target.id);
          return { text: JSON.stringify({ assessments: [{
            claimId: payload.existingExperience.claims[0].id,
            relation: 'supports',
            evidenceRefs: ['tool_call:call-deferred-task-restore'],
          }] }) };
        },
      },
    });

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].jobId, queued.id);
    const result = await resumed[0].completion;
    assert.equal(result.operation, 'experience_reconciled');
    assert.equal(result.candidateRecall.lexicalCount, 1);
    assert.equal(result.candidateRecall.fallbackCount, 19);
  } finally {
    fixture.close();
  }
});

test('workflow learning falls back to a bounded project candidate pool when task wording has no FTS overlap', async () => {
  const fixture = makeFixture();
  try {
    const first = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          return { text: JSON.stringify({
            title: '先核对来源再汇总数据',
            summary: '核对来源证据与字段完整性后再生成汇总报表。',
            claims: [{
              claimType: 'causal',
              statement: '来源字段未核验会使最终汇总缺少可靠依据',
              scope: {
                durability: 'reusable',
                conditions: ['来源字段尚未核验'],
              },
              evidenceRefs: ['tool_call:call-learning-1'],
            }],
          }) };
        },
      },
    });
    const firstResult = await first.completion;
    const experienceId = firstResult.learned.experienceId;
    assert.ok(experienceId);

    const workflowId = 'workflow-learning-2';
    const runId = 'run-learning-2';
    const at = Date.now();
    fixture.project.db.prepare(`
      INSERT INTO root_workflows
        (id, project_id, workflow_type, status, metadata_json, created_at, updated_at)
      VALUES (?, ?, 'read_only', 'settled', '{}', ?, ?)
    `).run(workflowId, fixture.project.projectId, at, at);
    fixture.project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at, workflow_id)
      VALUES (?, ?, 'query', 'done', 'success',
        'Prepare a consolidated report after reviewing the source data',
        'The report was prepared after reviewing the source data.', ?, ?, ?)
    `).run(runId, fixture.project.projectId, at, at + 1, workflowId);
    fixture.project.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, tool, status, policy, created_at, finished_at)
      VALUES ('call-learning-2', ?, ?, 'file.read', 'succeeded', 'allow', ?, ?)
    `).run(fixture.project.projectId, runId, at + 1, at + 2);
    const usageStore = createExperienceStore({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    usageStore.recordUsage({
      experienceId,
      version: 1,
      agentRunId: runId,
      stage: 'executed',
      decision: 'failed',
      outcome: 'failed',
      detail: { stepId: 'cross-check', reason: 'The used method step failed.' },
      idempotencyKey: `${runId}:${experienceId}:executed:cross-check`,
    });
    const secondEpisode = createEpisodeRecorder({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).recordFromRun({ agentRunId: runId });
    const packageJson = JSON.stringify({
      episodeRefs: [{ episodeId: secondEpisode.id }],
      runs: [{ question: 'Prepare a consolidated report after reviewing the source data' }],
    });
    fixture.project.db.prepare(`
      INSERT INTO workflow_settlements
        (id, project_id, workflow_id, version, trigger, outcome,
         learning_ready, positive_learning_ready, readiness_json,
         evidence_view_json, package_json, package_hash, created_at)
      VALUES ('settlement-learning-2', ?, ?, 1, 'test', 'success',
        1, 1, '{}', '{}', ?, 'package-hash-learning-2', ?)
    `).run(fixture.project.projectId, workflowId, packageJson, at);
    // Put more than the bounded fallback limit ahead of the used Experience.
    // Explicit usage must still force its reconciliation.
    for (let index = 0; index < 25; index += 1) {
      usageStore.create({
        title: `Unrelated recent candidate ${index}`,
        summary: 'No shared vocabulary.',
        status: 'candidate',
        claims: [],
        sourceEpisodeIds: [],
      });
    }

    let comparisonCalls = 0;
    const second = scheduleExperienceLearning({
      project: fixture.project,
      settlementId: 'settlement-learning-2',
      workflowId,
      agentRunId: runId,
      task: 'Prepare a consolidated report after reviewing the source data',
      provider: {
        async generate({ prompt }) {
          comparisonCalls += 1;
          const payload = JSON.parse(prompt.user);
          assert.equal(payload.existingExperience.id, experienceId);
          return { text: JSON.stringify({
            assessments: [{
              claimId: payload.existingExperience.claims[0].id,
              relation: 'supports',
              evidenceRefs: ['tool_call:call-learning-2'],
            }],
          }) };
        },
      },
    });
    const secondResult = await second.completion;
    assert.equal(comparisonCalls, 1, 'the existing Candidate must reach claim-level reconciliation');
    assert.equal(secondResult.operation, 'experience_reconciled');
    assert.equal(secondResult.candidateRecall.lexicalCount, 0);
    assert.equal(secondResult.candidateRecall.directUsageCount, 1);
    assert.equal(secondResult.candidateRecall.fallbackCount, 19);
    assert.equal(secondResult.learned.experienceId, experienceId);
    const reconciled = fixture.project.db.prepare(
      'SELECT id, current_version FROM experiences WHERE id = ? AND project_id = ?',
    ).get(experienceId, fixture.project.projectId);
    assert.ok(reconciled);
    assert.equal(reconciled.current_version, 2);
    const supportingEvidence = fixture.project.db.prepare(`
      SELECT source_ref, episode_id FROM experience_evidence
      WHERE experience_id = ? AND project_id = ? AND source_ref = ?
    `).get(experienceId, fixture.project.projectId, 'tool_call:call-learning-2');
    assert.equal(supportingEvidence?.episode_id, secondEpisode.id,
      'the second Workflow evidence must be persisted against its owning Episode');
  } finally {
    fixture.close();
  }
});

test('experience learning runner aborts provider work when the persisted timeout elapses', async () => {
  const fixture = makeFixture();
  let observedSignal = null;
  try {
    const scheduled = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      timeoutMs: 20,
      provider: {
        async generate({ signal }) {
          observedSignal = signal;
          return new Promise((resolve, reject) => {
            if (signal.aborted) return reject(signal.reason);
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
        },
      },
    });

    // AbortSignal.timeout() uses an unref'ed timer in Node. Keep the test
    // process alive until the timeout fires so the pending provider Promise
    // cannot be cancelled by the test runner before the abort event.
    const keepAlive = setTimeout(() => {}, 1000);
    try {
      await assert.rejects(scheduled.completion, (error) => (
        error?.name === 'TimeoutError' || /timed out|timeout|超时/i.test(error?.message ?? '')
      ));
    } finally {
      clearTimeout(keepAlive);
    }
    assert.ok(observedSignal);
    assert.equal(observedSignal.aborted, true);
    const job = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).get(scheduled.jobId);
    assert.equal(job.status, 'error');
    assert.match(job.error, /timeout|超时/i);
  } finally {
    fixture.close();
  }
});

test('experience learning runner skips deterministic mock providers without creating false experience', () => {
  const fixture = makeFixture();
  let released = false;
  try {
    const result = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      provider: {
        name: 'mock',
        async generate() {
          throw new Error('mock must not be called for experience learning');
        },
      },
      releaseProject() {
        released = true;
      },
    });
    assert.deepEqual(result, { status: 'skipped', reason: 'mock_provider' });
    assert.equal(released, true);
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).list({ limit: 100 });
    assert.equal(jobs.some((job) => job.kind === 'experience.learn'), false);
  } finally {
    fixture.close();
  }
});


test('experience learning skips child workflow Episodes without creating a job', () => {
  const fixture = makeFixture();
  try {
    const childRunId = 'run-learning-child';
    const at = Date.now();
    fixture.project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'unverified', '验证文档', '已验证', ?, ?)
    `).run(childRunId, fixture.project.projectId, at, at + 1);
    fixture.project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, status, result_json,
         created_at, updated_at, origin_run_id, transaction_id)
      VALUES ('tool-child-projection', ?, ?, 'local-user', 'done', '{}',
              ?, ?, 'parent-user-workflow', 'transaction-child')
    `).run(fixture.project.projectId, childRunId, at, at + 1);
    const childEpisode = createEpisodeRecorder({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).recordFromRun({ agentRunId: childRunId });
    let released = false;
    const result = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: childEpisode.id,
      agentRunId: childRunId,
      provider: { name: 'deepseek', async generate() { throw new Error('must not be called'); } },
      releaseProject() { released = true; },
    });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'workflow_child_episode');
    assert.equal(result.parentRunId, 'parent-user-workflow');
    assert.equal(released, true);
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    }).list({ limit: 100 });
    assert.equal(jobs.some((job) => job.kind === 'experience.learn'
      && job.payload?.episodeId === childEpisode.id), false);
  } finally {
    fixture.close();
  }
});


test('experience learning runner resumes an interrupted job after a service restart', async () => {
  const fixture = makeFixture();
  try {
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    const queued = jobs.create({
      kind: 'experience.learn',
      lane: 'batch',
      payload: {
        episodeId: fixture.episode.id,
        agentRunId: 'run-learning-1',
      },
      idempotencyKey: 'experience.learn:' + fixture.episode.id,
    }).job;

    jobs.start(queued.id);
    assert.equal(jobs.get(queued.id).status, 'running');
    assert.equal(jobs.markStale(), 1);
    assert.equal(jobs.get(queued.id).status, 'interrupted');

    const resumed = resumePendingExperienceLearning({
      acquireProject: () => fixture.project,
      releaseProject() {},
      provider: {
        async generate() {
          return { text: JSON.stringify({
            title: '服务重启后恢复的候选',
            summary: '从持久化 Episode 继续完成经验提炼。',
            claims: [{
              claimType: 'strategy',
              statement: '先检查来源数据再整理报表',
              evidenceRefs: ['tool_call:call-learning-1'],
            }],
          }) };
        },
      },
    });

    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].jobId, queued.id);
    await resumed[0].completion;
    const recovered = jobs.get(queued.id);
    assert.equal(recovered.status, 'done');
    assert.equal(recovered.attempts, 2);
    assert.ok(recovered.result.learned.experienceId);
  } finally {
    fixture.close();
  }
});

test('experience learning runner stops retrying after three total attempts', async () => {
  const fixture = makeFixture();
  try {
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    let providerCalls = 0;

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const scheduled = scheduleExperienceLearning({
        project: fixture.project,
        episodeId: fixture.episode.id,
        agentRunId: 'run-learning-1',
        task: '整理项目报表',
        provider: {
          async generate() {
            providerCalls += 1;
            throw new Error('persistent provider failure');
          },
        },
      });
      await assert.rejects(scheduled.completion, /persistent provider failure/);
      const job = jobs.get(scheduled.jobId);
      assert.equal(job.status, 'error');
      assert.equal(job.attempts, attempt);
    }

    const exhausted = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          providerCalls += 1;
          throw new Error('must not run after retry exhaustion');
        },
      },
    });

    assert.equal(exhausted.status, 'error');
    assert.equal(exhausted.duplicate, true);
    assert.equal(exhausted.completion, undefined);
    assert.equal(providerCalls, 3);
    assert.equal(jobs.get(exhausted.jobId).attempts, 3);
  } finally {
    fixture.close();
  }
});


test('stale-job reconciliation does not interrupt a learning job active in this process', async () => {
  const fixture = makeFixture();
  try {
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    let releaseProvider;
    let enteredProvider;
    const providerEntered = new Promise((resolve) => { enteredProvider = resolve; });
    const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
    const scheduled = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          enteredProvider();
          await providerGate;
          return { text: JSON.stringify({
            title: '活动任务完成后的候选',
            summary: '确认数据来源后再整理报表。',
            claims: [{
              claimType: 'strategy',
              statement: '先核对数据来源再整理报表',
              evidenceRefs: ['tool_call:call-learning-1'],
            }],
          }) };
        },
      },
    });

    await providerEntered;
    assert.equal(jobs.get(scheduled.jobId).status, 'running');
    const activeIds = getActiveExperienceLearningJobIds();
    assert.ok(activeIds.includes(scheduled.jobId));
    assert.equal(jobs.markStale({ excludeIds: activeIds }), 0);
    assert.equal(jobs.get(scheduled.jobId).status, 'running');

    releaseProvider();
    await scheduled.completion;
    assert.equal(jobs.get(scheduled.jobId).status, 'done');
    assert.deepEqual(getActiveExperienceLearningJobIds(), []);
  } finally {
    fixture.close();
  }
});


test('experience learning runner does not execute provider work after losing the atomic job claim', async () => {
  const fixture = makeFixture();
  try {
    const jobs = createJobService({
      db: fixture.project.db,
      projectId: fixture.project.projectId,
    });
    let providerCalls = 0;
    const scheduled = scheduleExperienceLearning({
      project: fixture.project,
      episodeId: fixture.episode.id,
      agentRunId: 'run-learning-1',
      task: '整理项目报表',
      provider: {
        async generate() {
          providerCalls += 1;
          throw new Error('provider must not execute when claim is lost');
        },
      },
    });

    // Simulate another worker winning the database claim before this
    // scheduler's lane callback reaches its own claim attempt.
    const competing = jobs.start(scheduled.jobId);
    assert.equal(competing.status, 'running');
    const result = await scheduled.completion;
    assert.equal(result.status, 'running');
    assert.equal(providerCalls, 0);
    assert.equal(jobs.get(scheduled.jobId).status, 'running');
  } finally {
    fixture.close();
  }
});
