import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { createProvider } from '../src/core/provider.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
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
