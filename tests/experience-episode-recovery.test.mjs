import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
import { startServer } from '../src/server.js';

import { recoverPendingExperienceEpisodes } from '../src/core/experience-episode-recovery.js';

function episode(id, workflow = {}) {
  return {
    id,
    agentRunId: `run-${id}`,
    task: 'recover task',
    workflow,
    snapshot: { run: { question: 'recover task', workflow } },
  };
}

function recoveryFixture(capturePendingEpisodes, {
  workflow = null,
  settlement = { id: 'settlement-1', learningReady: true },
  latestSettlement = { id: 'previous-settlement', outcome: 'success', readiness: { requireAcceptance: true }, package: { metadata: { requiredEvidence: ['tool_call'] } } },
  runOutcome = 'success',
  activeRun = false,
} = {}) {
  const scheduled = [];
  const settled = [];
  const project = {
    projectId: 'project-1',
    db: {
      prepare(sql) {
        return {
          get() { return { status: 'done', outcome: runOutcome }; },
          all() {
            if (sql.includes('agent_tool_runs')) return [];
            return activeRun ? [{ status: 'running' }] : [{ status: 'done' }];
          },
        };
      },
    },
  };
  const rootWorkflowService = {
    get() { return workflow ? { status: 'settled', ...workflow } : null; },
    latestSettlement() { return latestSettlement; },
    settle(args) {
      settled.push(args);
      return settlement;
    },
  };
  const result = recoverPendingExperienceEpisodes({
    project,
    episodeRecorder: { capturePendingEpisodes },
    rootWorkflowService,
    schedule(request) {
      scheduled.push(request);
      return { status: 'queued' };
    },
  });
  return { result, scheduled, settled };
}

test('episode recovery drains a full batch before scheduling and includes the next page', () => {
  let page = 0;
  const batches = [
    Array.from({ length: 50 }, (_, index) => ({ captured: true, episode: episode(`a-${index}`) })),
    [{ captured: true, episode: episode('b-1') }],
    [],
  ];
  const fixture = recoveryFixture(() => {
    const results = batches[page++] ?? [];
    return { attempted: results.length, results };
  });

  assert.equal(fixture.result.status, 'completed');
  assert.equal(fixture.result.attempted, 51);
  assert.equal(fixture.result.captured, 51);
  assert.equal(fixture.scheduled.length, 51);
  assert.equal(page, 2);
});

test('episode recovery does not settle or schedule when any Episode capture fails', () => {
  const fixture = recoveryFixture(() => ({
    attempted: 2,
    results: [
      { captured: true, episode: episode('captured') },
      { captured: false, agentRunId: 'run-failed', error: { code: 'CAPTURE_FAILED' } },
    ],
  }));

  assert.equal(fixture.result.status, 'partial');
  assert.equal(fixture.result.failed, 1);
  assert.equal(fixture.scheduled.length, 0);
  assert.equal(fixture.settled.length, 0);
});

test('child stage Episodes settle and schedule only through their root workflow', () => {
  const workflow = {
    id: 'workflow-root',
    rootAgentRunId: 'root-run',
    metadata: { requireAcceptance: true },
  };
  const fixture = recoveryFixture(() => ({
    attempted: 2,
    results: [
      { captured: true, episode: episode('root', { workflowId: 'workflow-root', learningEligible: true }) },
      { captured: true, episode: episode('child', { workflowId: 'workflow-root', parentRunId: 'root-run', learningEligible: false }) },
    ],
  }), { workflow });

  assert.equal(fixture.result.status, 'completed');
  assert.equal(fixture.settled.length, 1);
  assert.equal(fixture.settled[0].outcome, 'success');
  assert.equal(fixture.settled[0].metadata.requireAcceptance, true);
  assert.equal(fixture.settled[0].requireAcceptance, true);
  assert.deepEqual(fixture.settled[0].metadata.requiredEvidence, ['tool_call']);
  assert.equal(fixture.scheduled.length, 1);
  assert.equal(fixture.scheduled[0].settlementId, 'settlement-1');
  assert.equal(fixture.scheduled[0].episodeId, undefined);
});

test('episode recovery does not schedule when the rebuilt settlement is not learning-ready', () => {
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('root', { workflowId: 'workflow-root', learningEligible: true }),
    }],
  }), {
    workflow: { id: 'workflow-root', rootAgentRunId: 'root-run', metadata: {} },
    settlement: { id: 'settlement-not-ready', learningReady: false },
  });

  assert.equal(fixture.settled.length, 1);
  assert.equal(fixture.scheduled.length, 0);
});

test('child-only recovery still rebuilds its root workflow package', () => {
  const workflow = {
    id: 'workflow-root',
    rootAgentRunId: 'root-run',
    metadata: {},
  };
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('child-only', {
        workflowId: 'workflow-root',
        parentRunId: 'root-run',
        learningEligible: false,
      }),
    }],
  }), { workflow });

  assert.equal(fixture.settled.length, 1);
  assert.equal(fixture.scheduled.length, 1);
  assert.equal(fixture.scheduled[0].settlementId, 'settlement-1');
});

test('episode recovery does not settle a workflow while a run is still active', () => {
  const workflow = { id: 'workflow-root', rootAgentRunId: 'root-run', metadata: {} };
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('root', { workflowId: 'workflow-root', learningEligible: true }),
    }],
  }), { workflow, activeRun: true });

  assert.equal(fixture.settled.length, 0);
  assert.equal(fixture.scheduled.length, 0);
});

test('automatic AgentRuntime recovery creates the missing first settlement', () => {
  const workflow = {
    id: 'workflow-auto',
    workflowType: 'agent',
    rootAgentRunId: 'root-run',
    finalOutcome: null,
    status: 'open',
    metadata: {},
  };
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('root-auto', {
        workflowId: 'workflow-auto',
        learningEligible: true,
      }),
    }],
  }), { workflow, latestSettlement: null });

  assert.equal(fixture.settled.length, 1);
  assert.equal(fixture.settled[0].outcome, 'success');
  assert.equal(fixture.scheduled.length, 1);
  assert.equal(fixture.scheduled[0].settlementId, 'settlement-1');
});

test('AgentTool recovery does not invent a missing host settlement policy', () => {
  const workflow = {
    id: 'workflow-tool',
    workflowType: 'agent_tool',
    status: 'open',
    rootAgentToolRunId: 'tool-root',
    metadata: {},
  };
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('tool-child', {
        workflowId: 'workflow-tool',
        learningEligible: true,
      }),
    }],
  }), { workflow, latestSettlement: null });

  assert.equal(fixture.settled.length, 0);
  assert.equal(fixture.scheduled.length, 0);
});

test('server startup captures a missing Episode and durably queues learning without a provider', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-episode-startup-recovery-'));
  let app = null;
  const seed = openProject(root);
  try {
    const at = Date.now();
    const workflows = createRootWorkflowService({
      db: seed.db,
      projectId: seed.projectId,
    });
    workflows.create({
      workflowId: 'workflow-startup-recovery',
      workflowType: 'agent',
      rootAgentRunId: 'run-startup-recovery',
    });
    seed.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer,
         workflow_id, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'success', ?, ?, ?, ?, ?)
    `).run(
      'run-startup-recovery',
      seed.projectId,
      '恢复启动时遗漏的 Episode',
      '已完成',
      'workflow-startup-recovery',
      at,
      at + 1,
    );
  } finally {
    closeProject(seed);
  }

  try {
    app = await startServer({ root, port: 0, watch: false });
    await app.shutdown();
    const recovered = openProject(root);
    try {
      const episodeCount = recovered.db.prepare(
        'SELECT COUNT(*) AS count FROM experience_episodes WHERE project_id = ?',
      ).get(recovered.projectId).count;
      const settlement = recovered.db.prepare(
        'SELECT learning_ready, positive_learning_ready FROM workflow_settlements WHERE project_id = ? AND workflow_id = ? ORDER BY version DESC LIMIT 1',
      ).get(recovered.projectId, 'workflow-startup-recovery');
      const learningJob = recovered.db.prepare(
        "SELECT status, payload FROM jobs WHERE project_id = ? AND kind = 'experience.learn' ORDER BY created_at DESC LIMIT 1",
      ).get(recovered.projectId);
      const learningJobCount = recovered.db.prepare(
        "SELECT COUNT(*) AS count FROM jobs WHERE project_id = ? AND kind = 'experience.learn'",
      ).get(recovered.projectId).count;

      assert.equal(episodeCount, 1);
      assert.equal(settlement.learning_ready, 1);
      assert.equal(settlement.positive_learning_ready, 1);
      assert.equal(learningJob.status, 'queued');
      assert.equal(JSON.parse(learningJob.payload).settlementId != null, true);
    } finally {
      closeProject(recovered);
    }
  } finally {
    if (app) await app.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('opening a non-default project recovers missing Episodes before any Agent task', async () => {
  const serverRoot = mkdtempSync(path.join(os.tmpdir(), 'starnight-server-default-'));
  const projectRoot = mkdtempSync(path.join(os.tmpdir(), 'starnight-server-secondary-'));
  let app = null;
  const seed = openProject(projectRoot);
  try {
    const at = Date.now();
    const workflows = createRootWorkflowService({
      db: seed.db,
      projectId: seed.projectId,
    });
    workflows.create({
      workflowId: 'workflow-secondary-recovery',
      workflowType: 'agent',
      rootAgentRunId: 'run-secondary-recovery',
    });
    seed.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer,
         workflow_id, created_at, finished_at)
      VALUES (?, ?, 'query', 'done', 'success', ?, ?, ?, ?, ?)
    `).run(
      'run-secondary-recovery',
      seed.projectId,
      '恢复非默认项目遗漏的 Episode',
      '已完成',
      'workflow-secondary-recovery',
      at,
      at + 1,
    );
  } finally {
    closeProject(seed);
  }

  try {
    app = await startServer({ root: serverRoot, port: 0, watch: false });
    const response = await fetch(
      `http://127.0.0.1:${app.port}/api/status?root=${encodeURIComponent(projectRoot)}`,
    );
    assert.equal(response.status, 200);
    const repeatedResponse = await fetch(
      `http://127.0.0.1:${app.port}/api/status?root=${encodeURIComponent(projectRoot)}`,
    );
    assert.equal(repeatedResponse.status, 200);
    const recovered = openProject(projectRoot);
    try {
      const episodeCount = recovered.db.prepare(
        'SELECT COUNT(*) AS count FROM experience_episodes WHERE project_id = ?',
      ).get(recovered.projectId).count;
      const settlement = recovered.db.prepare(
        'SELECT learning_ready FROM workflow_settlements WHERE project_id = ? AND workflow_id = ? ORDER BY version DESC LIMIT 1',
      ).get(recovered.projectId, 'workflow-secondary-recovery');
      const learningJob = recovered.db.prepare(
        "SELECT status, payload FROM jobs WHERE project_id = ? AND kind = 'experience.learn' ORDER BY created_at DESC LIMIT 1",
      ).get(recovered.projectId);
      const learningJobCount = recovered.db.prepare(
        "SELECT COUNT(*) AS count FROM jobs WHERE project_id = ? AND kind = 'experience.learn'",
      ).get(recovered.projectId).count;

      assert.equal(episodeCount, 1);
      assert.equal(settlement.learning_ready, 1);
      assert.equal(learningJob.status, 'queued');
      assert.equal(learningJobCount, 1);
      assert.ok(JSON.parse(learningJob.payload).settlementId);
    } finally {
      closeProject(recovered);
    }
  } finally {
    if (app) await app.shutdown();
    rmSync(serverRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(projectRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('episode recovery does not reuse an old settlement after a workflow was reopened', () => {
  const workflow = {
    id: 'workflow-reopened',
    workflowType: 'agent_tool',
    status: 'open',
    rootAgentToolRunId: 'tool-root',
    metadata: {},
  };
  const fixture = recoveryFixture(() => ({
    attempted: 1,
    results: [{
      captured: true,
      episode: episode('late-child', {
        workflowId: 'workflow-reopened',
        learningEligible: false,
        parentRunId: 'tool-root',
      }),
    }],
  }), { workflow });

  assert.equal(fixture.settled.length, 0);
  assert.equal(fixture.scheduled.length, 0);
});
