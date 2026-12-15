import { createJobService } from './job-service.js';
import { ExperienceLearning } from './experience-learning.js';
import { createExperienceModelAdapter } from './experience-model-adapter.js';
import { createExperienceService } from './experience-service.js';
import { createExperienceStore } from './experience-store.js';

const ACTIVE_JOBS = new Set();

/**
 * Persist and schedule learning after a user-facing Agent Run has already
 * completed. The learning job is project-scoped, idempotent and isolated on
 * the bounded batch lane. A failed admission leaves a queued durable job for
 * later diagnosis or retry; it never changes the completed user run.
 */
export function scheduleExperienceLearning({
  project,
  releaseProject = () => {},
  episodeId,
  agentRunId,
  provider,
  model = null,
  task = '',
  timeoutMs = 120_000,
} = {}) {
  if (!project?.db || !project?.projectId || !project?.lanes) {
    throw new Error('Experience learning scheduler 需要完整的 project runtime。');
  }
  if (!episodeId) {
    throw new Error('Experience learning scheduler 缺少 Episode。');
  }
  if (['mock', 'mock-tools'].includes(provider?.name)) {
    releaseProject();
    return { status: 'skipped', reason: 'mock_provider' };
  }

  const { db, projectId, lanes } = project;
  const episodeRow = db.prepare(
    'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
  ).get(episodeId, projectId);
  const episodeSnapshot = parseSnapshot(episodeRow?.snapshot_json);
  const workflow = episodeSnapshot.run?.workflow ?? null;
  if (workflow?.learningEligible === false || workflow?.parentRunId) {
    releaseProject();
    return {
      status: 'skipped',
      reason: 'workflow_child_episode',
      parentRunId: workflow.parentRunId ?? null,
      stage: workflow.stage ?? 'unknown',
    };
  }
  const resolvedTimeoutMs = Math.max(1, Math.min(Number(timeoutMs) || 120_000, 600_000));
  const jobs = createJobService({ db, projectId });
  let { job, duplicate } = jobs.create({
    kind: 'experience.learn',
    lane: 'batch',
    payload: { episodeId, agentRunId: agentRunId ?? null },
    timeoutMs: resolvedTimeoutMs,
    idempotencyKey: 'experience.learn:' + episodeId,
  });

  if (duplicate && ['error', 'interrupted'].includes(job.status) && job.attempts < 3) {
    job = jobs.retry(job.id);
  }

  // Persist the learning intent even when the original provider is no longer
  // configured. A later authorized request can resume this queued job.
  if (!provider || typeof provider.generate !== 'function') {
    releaseProject();
    return {
      jobId: job.id,
      duplicate,
      status: job.status,
      deferred: job.status === 'queued',
      reason: 'provider_unavailable',
    };
  }

  if (job.status !== 'queued' || ACTIVE_JOBS.has(job.id)) {
    releaseProject();
    return { jobId: job.id, duplicate: true, status: job.status };
  }

  ACTIVE_JOBS.add(job.id);
  const store = createExperienceStore({ db, projectId });
  const experienceService = createExperienceService({ db, projectId, store });
  const adapter = createExperienceModelAdapter({ provider, model });
  const learning = new ExperienceLearning({ db, projectId, store, modelAdapter: adapter });

  const execution = lanes.run('batch', async () => {
    const latest = jobs.get(job.id);
    if (!latest || latest.status !== 'queued') return latest;
    jobs.start(job.id);
    const timeoutSignal = AbortSignal.timeout(resolvedTimeoutMs);
    try {
      const matches = experienceService.searchExperiences(task, {
        limit: 5,
        includeUnverified: true,
      }).filter((experience) => !experience.sourceEpisodeIds?.includes(episodeId));

      const reconciliations = [];
      for (const experience of matches) {
        reconciliations.push(await learning.reconcileEpisode({
          experienceId: experience.id,
          episodeId,
          signal: timeoutSignal,
        }));
      }

      const learned = reconciliations.some((item) => (
        item.applied?.some((assessment) => assessment.applied)
      ))
        ? null
        : await learning.learn({ episodeId, signal: timeoutSignal });

      const result = {
        episodeId,
        agentRunId: agentRunId ?? null,
        operation: learned ? 'candidate_created' : 'experience_reconciled',
        learned,
        reconciliations,
      };
      jobs.complete(job.id, {
        result,
        verification: {
          kind: 'generic',
          passed: true,
          checks: [{
            name: 'result-present',
            ok: Boolean(result.operation),
            detail: '学习结果已持久化；此检查不代表经验已验证或成熟。',
          }],
        },
      });
      return result;
    } catch (error) {
      try {
        jobs.fail(job.id, {
          error: String(error?.message ?? error).slice(0, 1000),
        });
      } catch {
        // Preserve the original learning failure; task delivery is independent.
      }
      throw error;
    }
  });

  const completion = execution.finally(() => {
    ACTIVE_JOBS.delete(job.id);
    releaseProject();
  });
  completion.catch(() => {
    // The queued/running job record remains available for diagnosis or retry.
  });

  return {
    jobId: job.id,
    duplicate,
    status: 'queued',
    completion,
  };
}


function parseSnapshot(value) {
  try {
    return JSON.parse(value ?? '{}');
  } catch {
    return {};
  }
}

/**
 * Opportunistically resume durable learning jobs whenever a provider becomes
 * available through a normal Agent request. No provider credentials are stored
 * in the job payload; the current authorized request supplies the client.
 */
export function resumePendingExperienceLearning({
  acquireProject,
  releaseProject = () => {},
  provider,
  model = null,
  limit = 5,
} = {}) {
  if (typeof acquireProject !== 'function') {
    throw new Error('resumePendingExperienceLearning 需要 acquireProject。');
  }
  if (!provider || typeof provider.generate !== 'function'
    || ['mock', 'mock-tools'].includes(provider.name)) return [];
  const scanProject = acquireProject();
  const scheduled = [];
  try {
    const jobs = createJobService({
      db: scanProject.db,
      projectId: scanProject.projectId,
    });
    const pending = jobs.list({ limit: 1000 })
      .filter((job) => (
        job.kind === 'experience.learn'
        && ['queued', 'error', 'interrupted'].includes(job.status)
        && job.attempts < 3
      ))
      .slice(0, Math.max(1, Math.min(Number(limit) || 5, 20)));

    for (const job of pending) {
      const episodeId = job.payload?.episodeId;
      if (!episodeId) continue;
      const episode = scanProject.db.prepare(
        'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
      ).get(episodeId, scanProject.projectId);
      if (!episode) continue;
      const snapshot = parseSnapshot(episode.snapshot_json);
      const run = snapshot.run ?? {};
      const project = acquireProject();
      try {
        scheduled.push(scheduleExperienceLearning({
          project,
          releaseProject: () => releaseProject(project),
          episodeId,
          agentRunId: job.payload?.agentRunId ?? run.id ?? null,
          provider,
          model,
          task: run.question ?? snapshot.task ?? '',
        }));
      } catch (error) {
        releaseProject(project);
        throw error;
      }
    }
  } finally {
    releaseProject(scanProject);
  }
  return scheduled;
}
