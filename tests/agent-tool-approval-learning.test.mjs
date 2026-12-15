import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentToolService } from '../src/core/agent-tool-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createJobService } from '../src/core/job-service.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';

test('approved AgentTool execution records an Episode and persists a learning job without its original provider', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-approved-learning-'));
  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const events = [];
  const usageRecords = [];
  const at = Date.now();
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
    VALUES ('agent-run-1', ?, 'query', 'running', NULL, '审批后继续学习', NULL, ?, NULL)
  `).run(project.projectId, at);
  const episodeRecorder = createEpisodeRecorder({ db: project.db, projectId: project.projectId });
  const recordEpisode = episodeRecorder.recordFromRun.bind(episodeRecorder);
  episodeRecorder.recordFromRun = (input) => {
    events.push('episode');
    return recordEpisode(input);
  };
  let scheduledEpisodeId = null;
  const args = { proposalId: 'proposal-1' };
  const wait = {
    id: 'wait-1',
    runId: 'agent-run-1',
    status: 'pending',
    approvalKind: 'apply',
    proposalId: 'proposal-1',
    modelCallId: 'call-1',
    tool: 'document.apply_edit',
    argsHash: toolArgsHash(args),
  };
  const ticket = {
    resumed: true,
    decision: 'approved',
    approvalId: 'approval-1',
    waitId: wait.id,
    runId: wait.runId,
    grant: { id: 'grant-1' },
    originalCall: {
      modelCallId: wait.modelCallId,
      tool: wait.tool,
      argsHash: wait.argsHash,
    },
    checkpoint: {
      experienceExecutionAttributions: [{
        experienceId: 'experience-approval-1',
        version: 2,
        strategy: 'structured-tool:document.apply_edit',
        declarationCallId: 'runtime:call-1',
        source: 'runtime_inferred',
      }],
      experienceUsageItems: [{ experienceId: 'experience-approval-1', version: 2 }],
      pendingCall: {
        callId: wait.modelCallId,
        name: wait.tool,
        arguments: args,
      },
    },
  };
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    db: project.db,
    projectId: project.projectId,
    processInstanceId: 'process-1',
    identity: 'local-user',
    deviceId: 'device-1',
    experienceLearningScheduler: (request) => {
      scheduledEpisodeId = request.episodeId;
      return scheduleExperienceLearning({
        project,
        releaseProject() {},
        ...request,
      });
    },
    services: {
      waitService: { get: () => wait },
      approvalHost: {
        issueApply: () => ({ approval: { id: 'approval-1', token: 'one-time-token' } }),
      },
      resumeService: { resumeApproved: () => ticket },
      executionService: {
        prepareExecution: () => ({
          action: 'execute',
          execution: { id: 'execution-1' },
          wait,
        }),
        settle: () => ({ id: 'execution-1', status: 'settled' }),
      },
      toolRuntime: {
        createContext: () => ({}),
        async execute() {
          return {
            status: 'succeeded',
            result: {
              callId: 'call-1',
              tool: wait.tool,
              status: 'succeeded',
              data: { content: { transactionId: 'transaction-1' } },
            },
            data: { content: { transactionId: 'transaction-1' } },
          };
        },
      },
      messageBus: { publish() {} },
      observationRecorder: { record() {} },
      sessionLifecycle: { closeForRun: () => ({ failures: [] }) },
      episodeRecorder,
      experienceService: {
        recordUsage(event) { usageRecords.push(event); },
      },
    },
  });
  service._assertWaitAccess = () => {};
  service._settleResumedRun = () => {
    project.db.prepare(`
      UPDATE agent_runs SET status = 'done', outcome = 'success', finished_at = ?
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), wait.runId, project.projectId);
    return { finalStatus: 'done', work: { outcome: 'success', status: 'verified' } };
  };
  service._mapExecutionStatus = () => 'done';
  service._updateRun = () => { events.push('run-settled'); };

  try {
    const result = await service._approveInternal({
      waitId: wait.id,
      runId: 'tool-run-1',
      decisions: null,
      acceptanceId: 'acceptance-1',
      identity: 'local-user',
      deviceId: 'device-1',
      provider: null,
      model: null,
    });

    assert.equal(result.status, 'done');
    assert.deepEqual(events, ['run-settled', 'episode']);
    assert.deepEqual(usageRecords.map((event) => event.stage), ['adopted', 'executed', 'outcome']);
    assert.equal(usageRecords[0].decision, 'runtime_inferred_exact_tool_binding');
    assert.equal(usageRecords[0].detail.resumedAfterApproval, true);
    assert.equal(usageRecords[1].decision, 'execution_succeeded');
    assert.equal(usageRecords[1].detail.resumedAfterApproval, true);
    assert.equal(usageRecords[2].outcome, 'success');
    assert.equal(usageRecords[2].detail.verificationStatus, 'verified');
    const jobs = createJobService({
      db: project.db,
      projectId: project.projectId,
    }).list({ limit: 20 });
    const learningJobs = jobs.filter((job) => job.kind === 'experience.learn');
    assert.equal(learningJobs.length, 1);
    assert.equal(learningJobs[0].status, 'queued');
    assert.ok(scheduledEpisodeId);
    assert.equal(learningJobs[0].payload.episodeId, scheduledEpisodeId);
    assert.equal(learningJobs[0].payload.agentRunId, 'agent-run-1');
    const episode = project.db.prepare(`
      SELECT id, agent_run_id, run_status, outcome
      FROM experience_episodes WHERE id = ? AND project_id = ?
    `).get(scheduledEpisodeId, project.projectId);
    assert.equal(episode.agent_run_id, 'agent-run-1');
    assert.equal(episode.run_status, 'done');
    assert.equal(episode.outcome, 'success');
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentToolService passes workflow ancestry before AgentRuntime projection is linked', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-workflow-context-'));
  const project = openProject(root);
  const at = Date.now();
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
    VALUES ('child-agent-run', ?, 'query', 'done', 'unverified', 'verify', 'done', ?, ?)
  `).run(project.projectId, at, at + 1);
  project.db.prepare(`
    INSERT INTO agent_tool_runs
      (id, project_id, agent_run_id, identity, status, result_json,
       created_at, updated_at, origin_run_id)
    VALUES ('child-tool-run', ?, NULL, 'local-user', 'queued', NULL, ?, ?, 'parent-apply-run')
  `).run(project.projectId, at, at);
  let runnerOptions = null;
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    db: project.db,
    projectId: project.projectId,
    services: { messageBus: { publish() {} } },
    runnerFactory(options) {
      runnerOptions = options;
      return {
        async run() {
          return {
            agentStatus: 'done',
            outcome: 'unverified',
            verification: { outcome: 'unverified' },
            agentRunId: 'child-agent-run',
            answer: 'verified',
            sessionCleanup: null,
          };
        },
      };
    },
    audit: { append() {} },
    controllers: new Set(),
    now: () => at + 2,
  });

  try {
    await service._runBackground({
      runId: 'child-tool-run',
      question: 'verify',
      role: 'query',
      provider: { name: 'test' },
      model: 'test-model',
      toolBudget: { maxSteps: 1, maxToolCalls: 1 },
      identity: 'local-user',
      deviceId: 'device-1',
      controller: null,
    });
    assert.equal(runnerOptions.agentToolRunId, 'child-tool-run');
    assert.equal(runnerOptions.workflowParentRunId, 'parent-apply-run');
    assert.equal(project.db.prepare(
      'SELECT agent_run_id FROM agent_tool_runs WHERE id = ?',
    ).get('child-tool-run').agent_run_id, 'child-agent-run');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('denied AgentTool approval records blocked experience outcome without executed usage', async () => {
  const usageRecords = [];
  const wait = {
    id: 'wait-denied-experience',
    runId: 'agent-run-denied-experience',
    conversation: {
      experienceUsageItems: [{ experienceId: 'experience-denied-1', version: 4 }],
    },
  };
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    identity: 'local-user',
    deviceId: 'device-1',
    processInstanceId: 'process-1',
    services: {
      waitService: { get: () => wait },
      resumeService: { resumeDenied: () => ({ resumed: true, decision: 'denied' }) },
      experienceService: {
        recordUsage(event) { usageRecords.push(event); },
      },
    },
    _beginOperation: () => ({ replay: false, inProgress: false }),
    _assertWaitAccess() {},
    _updateRun() {},
    _finishOperation() {},
  });
  const result = await service.deny({
    requestId: 'deny-request-1',
    waitId: wait.id,
    runId: 'tool-run-denied-experience',
    reason: 'user rejected',
    identity: 'local-user',
    deviceId: 'device-1',
  });
  assert.equal(result.status, 'denied');
  assert.deepEqual(usageRecords.map((event) => event.stage), ['outcome']);
  assert.equal(usageRecords[0].outcome, 'blocked');
  assert.equal(usageRecords[0].detail.verificationStatus, 'approval_denied');
});
