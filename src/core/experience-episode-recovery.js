const LEARNING_OUTCOMES = new Set([
  'success', 'partial_success', 'failed', 'blocked', 'unverified', 'overturned',
]);
function recoveryOutcome(workflow, project, previousSettlement = null) {
  if (LEARNING_OUTCOMES.has(previousSettlement?.outcome)) return previousSettlement.outcome;
  if (LEARNING_OUTCOMES.has(workflow?.finalOutcome)) return workflow.finalOutcome;
  const rootRunId = workflow?.rootAgentRunId;
  if (!rootRunId) return 'unverified';
  const run = project.db.prepare(
    'SELECT status, outcome FROM agent_runs WHERE id = ? AND project_id = ?',
  ).get(rootRunId, project.projectId);
  if (LEARNING_OUTCOMES.has(run?.outcome)) return run.outcome;
  if (run?.status === 'failed') return 'failed';
  if (run?.status === 'canceled') return 'blocked';
  if (run?.status === 'partial') return 'partial_success';
  return 'unverified';
}

const TERMINAL_RUN_STATUSES = new Set([
  'done', 'partial', 'failed', 'canceled', 'interrupted', 'blocked',
  'denied', 'expired', 'unknown', 'recovery_required',
]);

function workflowRunsAreTerminal(project, workflowId) {
  const runs = project.db.prepare(
    'SELECT status FROM agent_runs WHERE project_id = ? AND workflow_id = ?',
  ).all(project.projectId, workflowId);
  const toolRuns = project.db.prepare(
    'SELECT status FROM agent_tool_runs WHERE project_id = ? AND workflow_id = ?',
  ).all(project.projectId, workflowId);
  return (runs.length + toolRuns.length) > 0
    && runs.every((run) => TERMINAL_RUN_STATUSES.has(run.status))
    && toolRuns.every((run) => TERMINAL_RUN_STATUSES.has(run.status));
}

/**
 * Recover Episodes lost between AgentRun completion and Episode persistence,
 * then restore the corresponding durable learning intent. Child stage Episodes
 * join their Root Workflow settlement and are never scheduled independently.
 */
export function recoverPendingExperienceEpisodes({
  project,
  episodeRecorder,
  rootWorkflowService,
  schedule,
  batchSize = 50,
  maxBatches = 100,
} = {}) {
  if (!project?.db || !project?.projectId) {
    throw new Error('Episode recovery 需要 project runtime。');
  }
  if (!episodeRecorder || typeof episodeRecorder.capturePendingEpisodes !== 'function') {
    throw new Error('Episode recovery 需要 EpisodeRecorder。');
  }
  if (!rootWorkflowService || typeof rootWorkflowService.settle !== 'function'
    || typeof rootWorkflowService.latestSettlement !== 'function') {
    throw new Error('Episode recovery 需要 RootWorkflowService。');
  }
  if (typeof schedule !== 'function') {
    throw new Error('Episode recovery 需要 learning scheduler。');
  }

  const limit = Math.max(1, Math.min(Number(batchSize) || 50, 200));
  const batchLimit = Math.max(1, Math.min(Number(maxBatches) || 100, 500));
  const recovered = [];
  const failures = [];
  let attempted = 0;
  let drained = false;

  // A full batch is not proof that the queue is drained. Any failed capture
  // prevents settlement so an incomplete workflow package cannot be learned.
  for (let index = 0; index < batchLimit; index += 1) {
    const batch = episodeRecorder.capturePendingEpisodes({ limit });
    attempted += Number(batch.attempted) || 0;
    for (const item of batch.results ?? []) {
      if (item.captured && item.episode) recovered.push(item.episode);
      else failures.push(item);
    }
    if (failures.length) break;
    if (batch.attempted < limit) {
      drained = true;
      break;
    }
  }

  if (failures.length || !drained) {
    return {
      status: 'partial',
      attempted,
      captured: recovered.length,
      failed: failures.length,
      scheduled: [],
      failures,
      reason: failures.length ? 'episode_capture_incomplete' : 'episode_batch_limit_reached',
    };
  }

  const standalone = [];
  const workflowIds = new Set();
  for (const episode of recovered) {
    const workflow = episode.workflow ?? episode.snapshot?.run?.workflow ?? {};
    if (workflow.workflowId) {
      // Child Episodes still change the root package, even though they are not
      // independently eligible for learning.
      workflowIds.add(workflow.workflowId);
    } else if (workflow.learningEligible !== false && !workflow.parentRunId) {
      standalone.push(episode);
    }
  }

  const scheduled = [];
  for (const episode of standalone) {
    const result = schedule({
      episodeId: episode.id,
      agentRunId: episode.agentRunId,
      task: episode.task ?? episode.snapshot?.run?.question ?? '',
    });
    scheduled.push({ kind: 'episode', episodeId: episode.id, result });
  }

  for (const workflowId of workflowIds) {
    const workflow = rootWorkflowService.get(workflowId);
    if (!workflow || !workflowRunsAreTerminal(project, workflowId)) continue;
    const previousSettlement = rootWorkflowService.latestSettlement(workflowId);
    // Automatic AgentRuntime runs may have missed the original settlement
    // because Episode persistence failed. AgentTool workflows require their
    // explicit host settlement, whose policy cannot be inferred safely.
    if (!previousSettlement && workflow.workflowType !== 'agent') continue;
    if (previousSettlement && workflow.status !== 'settled') continue;

    const outcome = recoveryOutcome(workflow, project, previousSettlement);
    const settlement = rootWorkflowService.settle({
      workflowId,
      outcome,
      trigger: 'episode_recovery',
      requireAcceptance: Boolean(
        previousSettlement?.readiness?.requireAcceptance ?? workflow.metadata?.requireAcceptance,
      ),
      metadata: {
        ...(workflow.metadata ?? {}),
        ...(previousSettlement?.package?.metadata ?? {}),
        recovery: true,
      },
    });
    if (!settlement.learningReady) continue;

    const rootEpisode = recovered.find((episode) => {
      const itemWorkflow = episode.workflow ?? episode.snapshot?.run?.workflow ?? {};
      return itemWorkflow.workflowId === workflowId
        && itemWorkflow.learningEligible !== false
        && !itemWorkflow.parentRunId;
    });
    const task = rootEpisode?.task ?? rootEpisode?.snapshot?.run?.question ?? '';
    const result = schedule({
      settlementId: settlement.id,
      workflowId,
      task,
    });
    scheduled.push({ kind: 'workflow', workflowId, settlementId: settlement.id, result });
  }

  return {
    status: 'completed',
    attempted,
    captured: recovered.length,
    failed: 0,
    scheduled,
  };
}
