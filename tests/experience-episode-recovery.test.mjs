import test from 'node:test';
import assert from 'node:assert/strict';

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
    get() { return workflow; },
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
