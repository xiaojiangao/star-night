import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentToolService, reconcileAgentToolState } from '../src/core/agent-tool-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createJobService } from '../src/core/job-service.js';
import { createLaneScheduler } from '../src/core/lane-scheduler.js';
import { toolArgsHash } from '../src/core/tool-runtime.js';

test('AgentToolService getRun redacts legacy persisted tool results before returning them', () => {
  const raw = {
    status: 'succeeded',
    toolResult: {
      authorization: 'Bearer legacy-api-secret-123',
      nested: { api_key: 'legacy-nested-secret-456' },
      note: 'token=legacy-inline-secret-789',
    },
  };
  const row = {
    id: 'agent-tool-run-legacy',
    project_id: 'project-legacy',
    identity: 'local-user',
    device_id: 'device-1',
    agent_run_id: null,
    origin_run_id: null,
    workflow_id: null,
    proposal_id: null,
    transaction_id: null,
    status: 'done',
    result_json: JSON.stringify(raw),
    error: 'credential=legacy-error-secret-012',
    created_at: 1,
    updated_at: 2,
  };
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    projectId: 'project-legacy',
    identity: 'local-user',
    deviceId: 'device-1',
    db: {
      prepare() {
        return { get: () => row, all: () => [] };
      },
    },
    services: { waitService: { listForRun: () => [] } },
  });

  const result = service.getRun({ runId: row.id });
  const serialized = JSON.stringify(result);
  for (const secret of [
    'legacy-api-secret-123',
    'legacy-nested-secret-456',
    'legacy-inline-secret-789',
    'legacy-error-secret-012',
  ]) {
    assert.equal(serialized.includes(secret), false);
  }
  assert.equal(result.execution.result.toolResult.authorization, '[REDACTED]');
  assert.equal(result.execution.result.toolResult.nested.api_key, '[REDACTED]');
});

test('approved AgentTool execution records an Episode and persists a learning job without its original provider', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-approved-learning-'));
  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const events = [];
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
  let runOptions = null;
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    db: project.db,
    projectId: project.projectId,
    services: { messageBus: { publish() {} } },
    runnerFactory(options) {
      runnerOptions = options;
      return {
        async run(options) {
          runOptions = options;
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
      workPlanTaskContext: { capabilityInputs: { 'tool:file.read': { path: 'README.md' } } },
      identity: 'local-user',
      deviceId: 'device-1',
      controller: null,
    });
    assert.equal(runnerOptions.agentToolRunId, 'child-tool-run');
    assert.equal(runnerOptions.workflowParentRunId, 'parent-apply-run');
    assert.deepEqual(runOptions.workPlanTaskContext, { capabilityInputs: { 'tool:file.read': { path: 'README.md' } } });
    assert.equal(project.db.prepare(
      'SELECT agent_run_id FROM agent_tool_runs WHERE id = ?',
    ).get('child-tool-run').agent_run_id, 'child-agent-run');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('production AgentTool settlement durably queues Experience learning from the immutable workflow package', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-agent-tool-settlement-learning-'));
  const project = openProject(root);
  project.lanes = createLaneScheduler();
  const at = Date.now();
  const workflowId = 'workflow-agent-tool-learning';
  const toolRunId = 'agent-tool-run-learning';
  const agentRunId = 'agent-run-learning';
  const rootWorkflowService = createRootWorkflowService({
    db: project.db,
    projectId: project.projectId,
  });
  const episodeRecorder = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  });
  rootWorkflowService.create({
    workflowId,
    workflowType: 'agent_tool',
    rootAgentToolRunId: toolRunId,
  });
  project.db.prepare(`
    INSERT INTO agent_tool_runs
      (id, project_id, agent_run_id, identity, device_id, status,
       result_json, cleanup_json, error, created_at, updated_at, workflow_id)
    VALUES (?, ?, ?, 'local-user', 'device-1', 'done', '{}', NULL, NULL, ?, ?, ?)
  `).run(toolRunId, project.projectId, agentRunId, at, at + 2, workflowId);
  project.db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, outcome, question, answer,
       workflow_id, created_at, finished_at)
    VALUES (?, ?, 'query', 'done', 'success', '整理已验证的工作结果',
            '结果已验证。', ?, ?, ?)
  `).run(agentRunId, project.projectId, workflowId, at, at + 1);
  rootWorkflowService.attachAgentRun(workflowId, agentRunId, { root: true });
  const episode = episodeRecorder.recordFromRun({ agentRunId, workflowId });
  assert.ok(episode?.id);

  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    db: project.db,
    projectId: project.projectId,
    identity: 'local-user',
    deviceId: 'device-1',
    services: { rootWorkflowService },
    experienceLearningScheduler: (request) => scheduleExperienceLearning({
      project,
      releaseProject() {},
      provider: null,
      model: null,
      ...request,
    }),
  });

  try {
    const result = service.settleWorkflow({
      runId: toolRunId,
      outcome: 'success',
      trigger: 'host_completed',
    });
    assert.equal(result.settlement.learningReady, true);
    assert.equal(result.settlement.positiveLearningReady, true);
    assert.equal(result.settlement.package.episodeRefs[0].episodeId, episode.id);
    assert.equal(result.learningJob.status, 'queued');
    assert.equal(result.learningJob.reason, 'provider_unavailable');

    const jobs = createJobService({
      db: project.db,
      projectId: project.projectId,
    }).list({ limit: 20 });
    const learningJobs = jobs.filter((job) => job.kind === 'experience.learn');
    assert.equal(learningJobs.length, 1);
    assert.equal(learningJobs[0].status, 'queued');
    assert.equal(learningJobs[0].payload.settlementId, result.settlement.id);
    assert.equal(learningJobs[0].payload.workflowId, workflowId);
  } finally {
    project.lanes.close();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('getRun exposes only the active Wait and hides resolved Waits for terminal runs', () => {
  const baseRun = {
    id: 'tool-run-active-wait',
    project_id: 'project-active-wait',
    identity: 'local-user',
    device_id: 'device-1',
    agent_run_id: 'agent-run-active-wait',
    origin_run_id: null,
    workflow_id: null,
    proposal_id: null,
    transaction_id: null,
    result_json: '{}',
    error: null,
    created_at: 1,
    updated_at: 2,
  };
  const approvedWait = { id: 'wait-old', status: 'approved', tool: 'project.command' };
  const pendingWait = { id: 'wait-current', status: 'pending', tool: 'project.file_update' };
  function readRun(status, waits) {
    const row = { ...baseRun, status };
    const service = Object.create(AgentToolService.prototype);
    Object.assign(service, {
      projectId: row.project_id,
      identity: row.identity,
      deviceId: row.device_id,
      db: {
        prepare(sql) {
          return {
            get() {
              if (sql.includes('FROM agent_tool_runs')) return row;
              if (sql.includes('SELECT question FROM agent_runs')) return { question: 'continue project work' };
              return null;
            },
            all() { return []; },
          };
        },
      },
      services: { waitService: { listForRun: () => waits } },
    });
    return service.getRun({ runId: row.id });
  }

  assert.equal(readRun('done', [approvedWait]).wait, null);
  assert.equal(readRun('failed', [approvedWait]).wait, null);
  assert.equal(readRun('waiting_approval', [approvedWait, pendingWait]).wait.waitId, 'wait-current');
  assert.equal(readRun('waiting_approval', [approvedWait]).wait.waitId, 'wait-old');
});


test('confirmed failed execution evidence remains failed through startup reconciliation', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-reconcile-confirmed-failure-'));
  const project = openProject(root);
  const at = Date.now();
  const agentRunId = 'agent-run-confirmed-failure';
  const toolRunId = 'agent-tool-run-confirmed-failure';
  try {
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, created_at, finished_at)
      VALUES (?, ?, 'query', 'failed', 'failure', 'npm test failed', ?, ?)
    `).run(agentRunId, project.projectId, at, at + 1);
    project.db.prepare(`
      INSERT INTO agent_tool_runs
        (id, project_id, agent_run_id, identity, device_id, status,
         result_json, cleanup_json, error, created_at, updated_at)
      VALUES (?, ?, ?, 'local-user', 'device-1', 'waiting_approval',
              NULL, NULL, NULL, ?, ?)
    `).run(toolRunId, project.projectId, agentRunId, at, at + 1);
    project.db.prepare(`
      INSERT INTO agent_run_waits
        (id, project_id, run_id, status, tool, tool_version, model_call_id,
         args_hash, approval_kind, identity, device_id, conversation_json,
         counters_json, created_at, expires_at, process_instance_id)
      VALUES ('wait-confirmed-failure', ?, ?, 'approved', 'project.command', '1.0.0',
              'call-confirmed-failure', 'args-hash', 'apply', 'local-user', 'device-1',
              '{}', '{}', ?, ?, 'process-1')
    `).run(project.projectId, agentRunId, at, at + 60000);
    project.db.prepare(`
      INSERT INTO agent_run_executions
        (id, project_id, run_id, wait_id, model_call_id, tool, args_hash,
         approval_id, status, transaction_id, evidence_json,
         process_instance_id, created_at, updated_at, error)
      VALUES ('execution-confirmed-failure', ?, ?, 'wait-confirmed-failure',
              'call-confirmed-failure', 'project.command', 'args-hash',
              'approval-confirmed-failure', 'settled', NULL,
              '{"toolStatus":"failed","code":"PROJECT_COMMAND_FAILED"}',
              'process-1', ?, ?, NULL)
    `).run(project.projectId, agentRunId, at, at + 2);

    const result = reconcileAgentToolState({ db: project.db, projectId: project.projectId });
    assert.equal(result.recoveredRuns, 1);
    assert.equal(project.db.prepare(
      'SELECT status FROM agent_tool_runs WHERE id = ?',
    ).get(toolRunId).status, 'failed');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('already-settled confirmed tool failure maps to a failed Agent Tool Run', () => {
  const service = Object.create(AgentToolService.prototype);
  const result = service._mapExecutionStatus({
    status: 'already_settled',
    execution: { status: 'settled', evidence: { toolStatus: 'failed' } },
  });
  assert.equal(result, 'failed');
});

test('getRun exposes ordered, redacted Root Workflow history for continuation reports', () => {
  const run = {
    id: 'tool-run-history',
    project_id: 'project-history',
    identity: 'local-user',
    device_id: 'device-1',
    agent_run_id: 'agent-run-latest',
    origin_run_id: null,
    workflow_id: 'workflow-history',
    proposal_id: null,
    transaction_id: null,
    status: 'done',
    result_json: JSON.stringify({ status: 'done', answer: '只包含最后一轮的回答' }),
    error: null,
    created_at: 1,
    updated_at: 3,
  };
  const historyRows = [
    {
      id: 'agent-run-diagnosis',
      question: '定位语法错误',
      status: 'done',
      outcome: 'failure',
      answer: '发现 parser.js 括号失配。',
      verification: JSON.stringify({ status: 'failed' }),
      technical_verification: JSON.stringify({ status: 'failed' }),
      created_at: 1,
    },
    {
      id: 'agent-run-latest',
      question: '生成最终报告',
      status: 'done',
      outcome: 'success',
      answer: '最新一轮只生成了报告。',
      verification: JSON.stringify({ status: 'verified' }),
      technical_verification: JSON.stringify({ status: 'passed' }),
      created_at: 3,
    },
  ];
  const observations = [{
    tool: 'project.command',
    status: 'failed',
    summary: 'npm run check exited with code 1',
    content_json: JSON.stringify({
      tool: 'project.command',
      status: 'failed',
      data: { content: { exitCode: 1, stderr: 'SyntaxError: missing )', api_key: 'workflow-secret-123' } },
    }),
    content_hash: 'sha256:observation',
    truncated: 0,
    created_at: 2,
  }];
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    projectId: run.project_id,
    identity: run.identity,
    deviceId: run.device_id,
    db: {
      prepare(sql) {
        return {
          get() {
            if (sql.includes('FROM agent_tool_runs')) return run;
            if (sql.includes('SELECT question FROM agent_runs')) return { question: '原始开发任务' };
            return null;
          },
          all(...args) {
            if (sql.includes('FROM agent_runs') && sql.includes('workflow_id')) {
              assert.deepEqual(args, [run.project_id, run.workflow_id]);
              return historyRows;
            }
            if (sql.includes('FROM agent_tool_observations')) {
              return args[1] === historyRows[0].id ? observations : [];
            }
            return [];
          },
        };
      },
    },
    services: { waitService: { listForRun: () => [] } },
  });

  const result = service.getRun({ runId: run.id });
  assert.equal(result.workflowHistory.length, 2);
  assert.equal(result.workflowHistory[0].agentRunId, 'agent-run-diagnosis');
  assert.match(result.workflowHistory[0].answer, /括号失配/);
  assert.equal(result.workflowHistory[0].observations[0].tool, 'project.command');
  assert.match(result.workflowHistory[0].observations[0].content, /SyntaxError/);
  assert.equal(JSON.stringify(result).includes('workflow-secret-123'), false);
});

test('workflow history keeps the root run and latest runs when a task exceeds the history window', () => {
  const run = {
    id: 'tool-run-long-history',
    project_id: 'project-long-history',
    identity: 'local-user',
    device_id: null,
    agent_run_id: 'run-14',
    workflow_id: 'workflow-long',
    status: 'done',
    result_json: '{}',
    created_at: 14,
    updated_at: 14,
  };
  const makeRun = (n) => ({
    id: `run-${n}`,
    question: `round ${n}`,
    status: 'done',
    outcome: 'success',
    answer: `answer ${n}`,
    verification: null,
    technical_verification: null,
    created_at: n,
  });
  const rootRun = makeRun(1);
  const recentRuns = Array.from({ length: 12 }, (_, index) => makeRun(index + 3));
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    projectId: run.project_id,
    identity: run.identity,
    deviceId: run.device_id,
    db: {
      prepare(sql) {
        return {
          get() {
            if (sql.includes('FROM agent_tool_runs')) return run;
            if (sql.includes('FROM root_workflows')) return { root_agent_run_id: rootRun.id };
            if (sql.includes('SELECT question FROM agent_runs')) return { question: 'round 14' };
            if (sql.includes('FROM agent_runs') && sql.includes('workflow_id') && sql.includes('id = ?')) return rootRun;
            return null;
          },
          all() {
            if (sql.includes('FROM agent_runs') && sql.includes('workflow_id')) return recentRuns;
            return [];
          },
        };
      },
    },
    services: { waitService: { listForRun: () => [] } },
  });

  const result = service.getRun({ runId: run.id });
  assert.equal(result.workflowHistory.length, 13);
  assert.equal(result.workflowHistory[0].agentRunId, 'run-1');
  assert.equal(result.workflowHistory.at(-1).agentRunId, 'run-14');
});


test('workflow history keeps later approved edits and verification when the root run has oversized observations', () => {
  const run = {
    id: 'tool-run-oversized-root-history',
    project_id: 'project-oversized-root-history',
    identity: 'local-user',
    device_id: null,
    agent_run_id: 'agent-run-final-report',
    workflow_id: 'workflow-oversized-root',
    status: 'done',
    result_json: '{}',
    created_at: 4,
    updated_at: 4,
  };
  const makeRun = (id, question, answer, created_at, status = 'done', outcome = 'success') => ({
    id, question, answer, created_at, status, outcome,
    verification: null,
    technical_verification: null,
  });
  const rows = [
    makeRun('agent-run-root', '修复 src/parser.js 的语法错误', '原始诊断 '.repeat(5000), 1, 'failed', 'failure'),
    makeRun('agent-run-diagnosis', '确认 missing ) 根因', '已定位 parser.js 第 2 行。', 2, 'done', 'failure'),
    makeRun('agent-run-update', '批准并修改文件', 'project.file_update 已成功修改 src/parser.js。', 3),
    makeRun('agent-run-final-report', '复测并生成最终报告', 'npm run check 退出码 0。', 4),
  ];
  const observations = {
    'agent-run-root': Array.from({ length: 8 }, (_, index) => ({
      tool: 'project.command',
      status: 'failed',
      summary: '初始检查输出 '.repeat(100),
      content_json: JSON.stringify({ stderr: 'SyntaxError: missing ) '.repeat(400) }),
      content_hash: 'sha256:root-' + index,
      truncated: 0,
      created_at: index + 1,
    })).reverse(),
    'agent-run-diagnosis': [{
      tool: 'project.command',
      status: 'failed',
      summary: 'npm run check exited with code 1',
      content_json: JSON.stringify({ stderr: 'SyntaxError: missing ) after argument list' }),
      content_hash: 'sha256:diagnosis',
      truncated: 0,
      created_at: 20,
    }],
    'agent-run-update': [{
      tool: 'project.file_update',
      status: 'succeeded',
      summary: 'Updated src/parser.js after approval',
      content_json: JSON.stringify({ path: 'src/parser.js', changed: true, expectedSha256: 'sha256:before', newSha256: 'sha256:after' }),
      content_hash: 'sha256:update',
      truncated: 0,
      created_at: 30,
    }],
    'agent-run-final-report': [{
      tool: 'project.command',
      status: 'succeeded',
      summary: 'npm run check exited with code 0',
      content_json: JSON.stringify({ command: 'npm run check', exitCode: 0, success: true, stdout: 'check passed' }),
      content_hash: 'sha256:verification',
      truncated: 0,
      created_at: 40,
    }],
  };
  const service = Object.create(AgentToolService.prototype);
  Object.assign(service, {
    projectId: run.project_id,
    identity: run.identity,
    deviceId: run.device_id,
    db: {
      prepare(sql) {
        return {
          get() {
            if (sql.includes('FROM agent_tool_runs')) return run;
            if (sql.includes('FROM root_workflows')) return { root_agent_run_id: 'agent-run-root' };
            if (sql.includes('SELECT question FROM agent_runs')) return { question: '修复语法错误并复测' };
            return null;
          },
          all(...args) {
            if (sql.includes('FROM agent_runs') && sql.includes('workflow_id')) return [...rows].reverse();
            if (sql.includes('FROM agent_tool_observations')) return observations[args[1]] ?? [];
            return [];
          },
        };
      },
    },
    services: { waitService: { listForRun: () => [] } },
  });

  const result = service.getRun({ runId: run.id });
  const history = result.workflowHistory;
  assert.deepEqual(history.map((entry) => entry.agentRunId), rows.map((entry) => entry.id));
  assert.ok(history.some((entry) => entry.observations.some((item) => item.tool === 'project.file_update' && item.status === 'succeeded')));
  assert.ok(history.some((entry) => entry.observations.some((item) => item.tool === 'project.command' && item.status === 'succeeded')));
  assert.ok(JSON.stringify(history).length <= 18000);
});
