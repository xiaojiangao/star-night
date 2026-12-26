const LEARNING_OUTCOMES = new Set([
  'success', 'partial_success', 'failed', 'blocked', 'unverified', 'overturned',
]);

function recoveryOutcome(workflow, project) {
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

/**
 * Recover Episodes lost between AgentRun completion and Episode persistence,
 * then restore the corresponding durable learning intent. Child stage Episodes
 * are only included in their root workflow settlement, never scheduled alone.
 *
 * The caller owns project acquisition/release and supplies a schedule callback
 * so each durable job can retain the normal project-lifetime contract.
 */
export function recoverPendingExperienceEpisodes({
  project,
  episodeRecorder,
  rootWorkflowService,
  schedule,
  batchSize = 50,
} = {}) {
  if (!project?.db || !project?.projectId) {
    throw new Error('Episode recovery 需要 project runtime。');
  }
  if (!episodeRecorder || typeof episodeRecorder.capturePendingEpisodes !== 'function') {
    throw new Error('Episode recovery 需要 EpisodeRecorder。');
  }
  if (!rootWorkflowService || typeof rootWorkflowService.settle !== 'function') {
    throw new Error('Episode recovery 需要 RootWorkflowService。');
  }
  if (typeof schedule !== 'function') {
    throw new Error('Episode recovery 需要 learning scheduler。');
  }

  const recovered = [];
  const failures = [];
  let attempted = 0;
  // A full batch is not proof that the queue is drained. Continue until a
  // short batch; any capture failure aborts settlement for this recovery pass.
  while (true) {
    const batch = episodeRecorder.capturePendingEpisodes({ limit: batchSize });
    attempted += batch.attempted;
    for (const item of batch.results ?? []) {
      if (item.captured && item.episode) recovered.push(item.episode);
      else failures.push(item);
    }
    if (failures.length || batch.attempted < batchSize) break;
  }

  if (failures.length) {
    return {
      status: 'partial',
      attempted,
      captured: recovered.length,
      failed: failures.length,
      scheduled: [],
      failures,
      reason: 'episode_capture_incomplete',
    };
  }

  const standalone = [];
  const workflowIds = new Set();
  for (const episode of recovered) {
    const workflow = episode.workflow ?? episode.snapshot?.run?.workflow ?? {};
    if (workflow.learningEligible === false || workflow.parentRunId) continue;
    if (workflow.workflowId) workflowIds.add(workflow.workflowId);
    else standalone.push(episode);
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
    if (!workflow) continue;
    const outcome = recoveryOutcome(workflow, project);
    const previousSettlement = rootWorkflowService.latestSettlement?.(workflowId);
    const settlement = rootWorkflowService.settle({
      workflowId,
      outcome,
      trigger: 'episode_recovery',
      metadata: {
        ...(workflow.metadata ?? {}),
        ...(previousSettlement?.package?.metadata ?? {}),
        recovery: true,
      },
    });
    if (!settlement.learningReady) continue;
    const rootEpisode = recovered.find((episode) => (
      episode.workflow?.workflowId === workflowId
      && episode.workflow?.learningEligible !== false
    ));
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
