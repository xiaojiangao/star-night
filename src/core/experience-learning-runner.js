import { createJobService } from './job-service.js';
import { ExperienceLearning } from './experience-learning.js';
import { createExperienceModelAdapter } from './experience-model-adapter.js';
import { createExperienceService } from './experience-service.js';
import { createExperienceStore } from './experience-store.js';

const ACTIVE_JOBS = new Set();

export function getActiveExperienceLearningJobIds() {
  return [...ACTIVE_JOBS];
}

function experienceUsageIds(snapshot) {
  const feedbackStages = new Set(['presented', 'adopted', 'executed', 'outcome']);
  return [...new Set((Array.isArray(snapshot?.experienceUsages) ? snapshot.experienceUsages : [])
    .filter((usage) => feedbackStages.has(String(usage?.stage ?? '')))
    .map((usage) => String(usage?.experienceId ?? '').trim())
    .filter(Boolean))];
}

function reconciliationCandidatePool({
  experienceService,
  store,
  task,
  episodeRefs = [],
  episodeId = null,
  usedExperienceIds = [],
  limit = 20,
} = {}) {
  const eligible = (experience) => {
    if (!experience || !['candidate', 'verified', 'accepted'].includes(experience.status)) return false;
    const sourceEpisodeIds = Array.isArray(experience.sourceEpisodeIds)
      ? experience.sourceEpisodeIds
      : [];
    const alreadyContainsInput = episodeRefs.length
      ? episodeRefs.every((item) => sourceEpisodeIds.includes(item?.episodeId))
      : Boolean(episodeId && sourceEpisodeIds.includes(episodeId));
    return !alreadyContainsInput;
  };
  // Explicitly used Experiences must not depend on a second semantic/FTS
  // recall pass. Otherwise a low-ranked but actually-used method can fall
  // outside the bounded recent pool and never receive its execution feedback.
  const directlyUsed = [...new Set(usedExperienceIds ?? [])]
    .map((id) => store.get(String(id)))
    .filter(eligible);
  const directlyUsedIds = new Set(directlyUsed.map((item) => item.id));
  const lexical = experienceService.searchExperiences(task, {
    limit,
    includeUnverified: true,
  }).filter(eligible).filter((item) => !directlyUsedIds.has(item.id));
  // Learning recall is intentionally broader than production retrieval:
  // FTS is a high-precision first pass, while a bounded project-local recent
  // pool prevents paraphrased/multilingual Episodes from creating duplicate
  // Candidates without ever bypassing claim-level model reconciliation.
  const lexicalIds = new Set(lexical.map((item) => item.id));
  const fallback = store.list({ limit: 1000 })
    .filter(eligible)
    .filter((item) => !directlyUsedIds.has(item.id) && !lexicalIds.has(item.id));
  const experiences = [...directlyUsed, ...lexical, ...fallback]
    .slice(0, Math.max(limit, directlyUsed.length));
  return {
    experiences,
    diagnostics: {
      directUsageCount: directlyUsed.length,
      lexicalCount: lexical.length,
      fallbackCount: experiences.filter((item) => (
        !directlyUsedIds.has(item.id) && !lexicalIds.has(item.id)
      )).length,
      candidateCount: experiences.length,
      limit,
    },
  };
}

/**
 * Persist and schedule learning after a user-facing Agent Run has already
 * completed. The learning job is project-scoped, idempotent and isolated on
 * the bounded batch lane. A failed admission leaves a queued durable job for
 * later diagnosis or retry; it never changes the completed user run.
 */
export function scheduleExperienceLearning({
  project,
  releaseProject = () => {},
  episodeId = null,
  settlementId = null,
  workflowId = null,
  agentRunId,
  provider,
  model = null,
  task = '',
  timeoutMs = 120_000,
} = {}) {
  if (!project?.db || !project?.projectId || !project?.lanes) {
    throw new Error('Experience learning scheduler 需要完整的 project runtime。');
  }
  if (!episodeId && !settlementId) {
    throw new Error('Experience learning scheduler 缺少 Episode 或 Settlement。');
  }
  if (['mock', 'mock-tools'].includes(provider?.name)) {
    releaseProject();
    return { status: 'skipped', reason: 'mock_provider' };
  }

  const { db, projectId, lanes } = project;
  let episodeSnapshot = {};
  let workflow = null;
  let resolvedWorkflowId = workflowId;
  let resolvedTask = task;
  let settlementRow = null;
  if (settlementId) {
    settlementRow = db.prepare(
      'SELECT workflow_id, version, learning_ready, package_json, package_hash FROM workflow_settlements WHERE id = ? AND project_id = ?',
    ).get(settlementId, projectId);
    if (!settlementRow) {
      throw new Error('找不到 Workflow Settlement，无法创建学习任务。');
    }
    if (settlementRow.learning_ready !== 1) {
      releaseProject();
      return { status: 'skipped', reason: 'workflow_not_learning_ready' };
    }
    const workflowPackage = parseSnapshot(settlementRow.package_json);
    resolvedWorkflowId = settlementRow.workflow_id;
    resolvedTask = resolvedTask || workflowPackage.runs?.find((run) => run.question)?.question || '';
    if (!resolvedTask && Array.isArray(workflowPackage.episodeRefs)) {
      // Settlement packages intentionally reference immutable Episodes rather
      // than duplicating task text. Deferred jobs must reconstruct the root
      // task from those snapshots instead of falling back to an empty query.
      for (const reference of workflowPackage.episodeRefs) {
        if (reference?.learningEligible === false) continue;
        const episode = db.prepare(
          'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
        ).get(reference?.episodeId, projectId);
        const snapshot = parseSnapshot(episode?.snapshot_json);
        const task = snapshot.run?.question ?? snapshot.task ?? '';
        if (typeof task === 'string' && task.trim()) {
          resolvedTask = task.trim();
          break;
        }
      }
    }
  } else {
    const episodeRow = db.prepare(
      'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(episodeId, projectId);
    episodeSnapshot = parseSnapshot(episodeRow?.snapshot_json);
    workflow = episodeSnapshot.run?.workflow ?? null;
  }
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
    payload: settlementId
      ? {
        settlementId,
        workflowId: resolvedWorkflowId,
        settlementVersion: settlementRow.version,
        packageHash: settlementRow.package_hash,
      }
      : { episodeId, agentRunId: agentRunId ?? null },
    timeoutMs: resolvedTimeoutMs,
    idempotencyKey: settlementId
      ? `experience.learn:${resolvedWorkflowId}:${settlementRow.version}:${settlementRow.package_hash}`
      : 'experience.learn:' + episodeId,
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
    const claimed = jobs.start(job.id);
    if (!claimed) return jobs.get(job.id);
    const timeoutSignal = AbortSignal.timeout(resolvedTimeoutMs);
    try {
      let learned;
      let reconciliations = [];
      let operation;
      let candidateRecall = null;
      const validations = [];
      if (settlementId) {
        const workflowPackage = parseSnapshot(settlementRow.package_json);
        const episodeRefs = Array.isArray(workflowPackage.episodeRefs)
          ? workflowPackage.episodeRefs
          : [];
        const usedExperienceIds = new Set();
        for (const reference of episodeRefs) {
          const row = db.prepare(
            'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
          ).get(reference.episodeId, projectId);
          for (const id of experienceUsageIds(parseSnapshot(row?.snapshot_json))) {
            usedExperienceIds.add(id);
          }
        }
        const candidatePool = reconciliationCandidatePool({
          experienceService,
          store,
          task: resolvedTask,
          episodeRefs,
          usedExperienceIds: [...usedExperienceIds],
          limit: 20,
        });
        const matches = candidatePool.experiences;
        candidateRecall = candidatePool.diagnostics;

        for (const experience of matches) {
          let applied = false;
          for (const reference of episodeRefs) {
            if (experience.sourceEpisodeIds?.includes(reference.episodeId)) continue;
            const reconciliation = await learning.reconcileEpisode({
              experienceId: experience.id,
              episodeId: reference.episodeId,
              signal: timeoutSignal,
            });
            reconciliations.push({ experienceId: experience.id, ...reconciliation });
            applied = applied || reconciliation.applied?.some((item) => item.applied) === true;
          }
          if (applied) {
            const validation = learning.validateCandidate({ experienceId: experience.id });
            validations.push({ experienceId: experience.id, ...validation });
          }
        }

        const reconciled = reconciliations.some((item) => (
          item.applied?.some((assessment) => assessment.applied)
        ));
        if (reconciled) {
          const latestValidation = validations.at(-1) ?? null;
          learned = {
            experienceId: latestValidation?.experienceId ?? null,
            status: latestValidation?.status ?? 'candidate',
            validation: latestValidation,
          };
          operation = 'experience_reconciled';
        } else {
          learned = await learning.learnWorkflow({ settlementId, signal: timeoutSignal });
          if (learned?.experienceId) {
            const validation = learning.validateCandidate({ experienceId: learned.experienceId });
            validations.push({ experienceId: learned.experienceId, ...validation });
            learned = { ...learned, validation };
          }
          operation = learned?.status === 'not_candidate'
            ? 'episode_retained'
            : 'candidate_created';
        }
      } else {
        const candidatePool = reconciliationCandidatePool({
          experienceService,
          store,
          task: resolvedTask,
          episodeId,
          usedExperienceIds: experienceUsageIds(episodeSnapshot),
          limit: 5,
        });
        const matches = candidatePool.experiences;
        candidateRecall = candidatePool.diagnostics;
        for (const experience of matches) {
          reconciliations.push(await learning.reconcileEpisode({
            experienceId: experience.id,
            episodeId,
            signal: timeoutSignal,
          }));
        }
        const reconciled = reconciliations.some((item) => (
          item.applied?.some((assessment) => assessment.applied)
        ));
        if (reconciled) {
          operation = 'experience_reconciled';
          for (const item of reconciliations.filter((entry) => (
            entry.applied?.some((assessment) => assessment.applied)
          ))) {
            validations.push({
              experienceId: item.experienceId,
              ...learning.validateCandidate({ experienceId: item.experienceId }),
            });
          }
        } else {
          learned = await learning.learn({ episodeId, signal: timeoutSignal });
          if (learned?.experienceId) {
            const validation = learning.validateCandidate({ experienceId: learned.experienceId });
            validations.push({ experienceId: learned.experienceId, ...validation });
            learned = { ...learned, validation };
          }
          operation = learned?.status === 'not_candidate'
            ? 'episode_retained'
            : 'candidate_created';
        }
      }
      const result = {
        episodeId,
        settlementId,
        workflowId: resolvedWorkflowId,
        candidateRecall,
        agentRunId: agentRunId ?? null,
        operation,
        learned,
        reconciliations,
        validations,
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
      const settlementId = job.payload?.settlementId;
      const episodeId = job.payload?.episodeId;
      let episode = null;
      let snapshot = {};
      if (!settlementId && episodeId) {
        episode = scanProject.db.prepare(
          'SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?',
        ).get(episodeId, scanProject.projectId);
        if (!episode) continue;
        snapshot = parseSnapshot(episode.snapshot_json);
      } else if (!settlementId) {
        continue;
      }
      const run = snapshot.run ?? {};
      const project = acquireProject();
      try {
        scheduled.push(scheduleExperienceLearning({
          project,
          releaseProject: () => releaseProject(project),
          episodeId,
          settlementId,
          workflowId: job.payload?.workflowId ?? null,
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
