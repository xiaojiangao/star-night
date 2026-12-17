import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { createProvider } from '../src/core/provider.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
import { createJobService } from '../src/core/job-service.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createExperienceStore } from '../src/core/experience-store.js';

const enabled = process.env.STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS === '1'
  && Boolean(process.env.DEEPSEEK_API_KEY);

test('live DeepSeek completes Episode → candidate Experience persistence', {
  skip: !enabled,
  timeout: 180_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-live-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'report-source.md'),
    '# 报表任务记录\n先确认数据来源、统计口径和时间范围，再生成项目报表。\n',
  );

  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const runId = randomUUID();
  const toolCallId = randomUUID();
  const now = Date.now();
  try {
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'success', ?, ?, ?, ?)
    `).run(
      runId,
      project.projectId,
      '整理项目报表：先确认数据来源、统计口径和时间范围，再生成报表。',
      '已根据记录整理报表。',
      now,
      now + 10,
    );
    project.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, tool, status, policy, created_at, finished_at)
      VALUES (?, ?, ?, 'document.read', 'succeeded', 'allow', ?, ?)
    `).run(
      toolCallId,
      project.projectId,
      runId,
      now + 1,
      now + 2,
    );

    const episode = createEpisodeRecorder({
      db: project.db,
      projectId: project.projectId,
    }).recordFromRun({ agentRunId: runId });
    const provider = createProvider({
      provider: 'deepseek',
      apiKey: process.env.DEEPSEEK_API_KEY,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 120_000,
    });
    const scheduled = scheduleExperienceLearning({
      project,
      episodeId: episode.id,
      agentRunId: runId,
      task: '整理项目报表：先确认数据来源、统计口径和时间范围，再生成报表。',
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 120_000,
    });

    const result = await scheduled.completion;
    assert.equal(result.operation, 'candidate_created');
    assert.ok(result.learned?.experienceId);
    assert.equal(result.learned.status, 'candidate');

    const experience = createExperienceStore({
      db: project.db,
      projectId: project.projectId,
    }).get(result.learned.experienceId);
    assert.ok(experience);
    assert.equal(experience.status, 'candidate');
    assert.ok(experience.sourceEpisodeIds.includes(episode.id));

    const job = createJobService({
      db: project.db,
      projectId: project.projectId,
    }).get(scheduled.jobId);
    assert.equal(job.status, 'done');
    assert.equal(job.result.learned.experienceId, experience.id);
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('live DeepSeek learns from one settled workflow and promotes only after independent workflow reproduction', {
  skip: !enabled,
  timeout: 300_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-workflow-learning-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'weekly-report.md'),
    '# 项目周报\n数据来源、统计口径、时间范围、摘要与合计。\n');

  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const workflowService = createRootWorkflowService({
    db: project.db,
    projectId: project.projectId,
  });
  const recorder = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  });
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  const provider = createProvider({
    provider: 'deepseek',
    apiKey: process.env.DEEPSEEK_API_KEY,
    model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
    timeoutMs: 120_000,
  });
  const task = '整理项目周报：读取数据源，统一统计口径，修正摘要和合计，完成独立验证并保存最终文档。';

  async function createSuccessfulWorkflowRun() {
    const workflowId = randomUUID();
    const runId = randomUUID();
    const now = Date.now();
    workflowService.create({ workflowId, workflowType: 'document_edit' });
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, workflow_id, outcome, question, answer, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', ?, 'success', ?, ?, ?, ?)
    `).run(runId, project.projectId, workflowId, task, '周报已整理、验证并保存。', now, now + 10);

    for (const [index, tool] of [
      'file.search', 'file.read', 'document.apply_edit', 'document.verify_edit', 'document.save',
    ].entries()) {
      project.db.prepare(`
        INSERT INTO tool_calls
          (id, project_id, run_id, tool, status, policy, created_at, finished_at)
        VALUES (?, ?, ?, ?, 'succeeded', 'allow', ?, ?)
      `).run(randomUUID(), project.projectId, runId, tool, now + index + 1, now + index + 2);
    }

    const episode = recorder.recordFromRun({ agentRunId: runId });
    const settlement = workflowService.settle({ workflowId, outcome: 'success' });
    assert.equal(settlement.learningReady, true);
    assert.equal(settlement.positiveLearningReady, true);
    return { workflowId, runId, episodeId: episode.id, settlementId: settlement.id };
  }

  try {
    const first = await createSuccessfulWorkflowRun();
    const firstJob = scheduleExperienceLearning({
      project,
      settlementId: first.settlementId,
      workflowId: first.workflowId,
      agentRunId: first.runId,
      task,
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 240_000,
    });
    const firstResult = await firstJob.completion;
    assert.equal(firstResult.operation, 'candidate_created');
    assert.equal(firstResult.learned.status, 'candidate');
    assert.equal(store.get(firstResult.learned.experienceId).status, 'candidate');
    assert.ok(firstResult.validations.some((item) => (
      item.status === 'candidate'
      && item.checks.some((check) => check.name === 'independent_workflow_reproduction' && !check.ok)
    )));

    const second = await createSuccessfulWorkflowRun();
    const secondJob = scheduleExperienceLearning({
      project,
      settlementId: second.settlementId,
      workflowId: second.workflowId,
      agentRunId: second.runId,
      task,
      provider,
      model: process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
      timeoutMs: 240_000,
    });
    const secondResult = await secondJob.completion;
    assert.equal(secondResult.operation, 'experience_reconciled');
    assert.ok(secondResult.validations.some((item) => item.status === 'verified'),
      JSON.stringify(secondResult.validations));
    const verified = store.get(firstResult.learned.experienceId);
    assert.equal(verified.status, 'verified');
    assert.ok(verified.sourceEpisodeIds.includes(first.episodeId));
    assert.ok(verified.sourceEpisodeIds.includes(second.episodeId));
    assert.ok(verified.claims.every((claim) => {
      const workflows = new Set(claim.evidence.map((item) => item.episodeId));
      return workflows.size >= 2;
    }));
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
