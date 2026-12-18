import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { WorkPlanRuntime } from '../src/core/work-plan-runtime.js';
import { closeProject, openProject } from '../src/core/db.js';

test('AgentRuntime executes a provider-free Experience WorkPlan before model exploration', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-'));
  const project = openProject(root);
  const usage = [];
  const learning = [];
  try {
    const experience = {
      id: 'exp-verified-report',
      currentVersion: 2,
      projectId: project.projectId,
      status: 'verified',
      strategy: { steps: [{
        id: 'inspect',
        objective: 'Inspect the report',
        operations: ['Read the report and check its required fields'],
        expectedOutputs: ['A verified report inventory'],
        verification: ['The inventory contains source evidence'],
      }] },
    };
    const experienceWorkPlanEngine = new ExperienceWorkPlanEngine({
      experienceService: { searchExperiences: () => [experience] },
      evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0.01 }),
    });
    const workPlanRuntime = new WorkPlanRuntime({
      authorizePlan: async () => ({ allowed: true }),
      executeStep: async ({ step, taskContext }) => ({
        result: { objective: step.objective, path: taskContext.path },
      }),
      verifyStep: async ({ operation }) => ({
        verified: true,
        evidence: ['report-inventory:sha256:abc123'],
      }),
    });
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: {},
      experienceService: {
        recordUsage: (event) => usage.push(event),
      },
      experienceWorkPlanEngine,
      workPlanRuntime,
      episodeRecorder: {
        recordFromRun: ({ agentRunId }) => ({ id: `episode:${agentRunId}` }),
      },
      experienceLearningScheduler: (event) => learning.push(event),
    });
    const result = await agent.run({
      question: 'Inspect the project report',
      provider: null,
      useTools: true,
      workPlanTaskContext: { path: 'reports/summary.md' },
    });
    const stored = project.db.prepare(
      'SELECT status, outcome, answer, used FROM agent_runs WHERE id = ?',
    ).get(result.agentRunId);
    assert.equal(result.agentStatus, 'done');
    assert.equal(result.outcome, 'success');
    assert.equal(result.workPlanExecution.status, 'succeeded');
    assert.equal(result.used.modelCalls, 0);
    assert.equal(result.used.toolCalls, 0);
    assert.equal(stored.status, 'done');
    assert.equal(stored.outcome, 'success');
    assert.match(stored.answer, /经验驱动执行计划已完成/);
    assert.ok(usage.some((event) => event.stage === 'retrieved'));
    assert.ok(usage.some((event) => event.stage === 'executed'));
    assert.ok(usage.some((event) => event.stage === 'outcome'));
    assert.equal(learning.length, 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime supplies an adaptable Experience to the model when deterministic reuse is rejected', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-fallback-'));
  const project = openProject(root);
  let prepared = 0;
  let capturedMessages = [];
  try {
    const experience = {
      id: 'exp-adaptable-report',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 1,
      strategy: { steps: [{ id: 'inspect', objective: 'Inspect report', action: 'Read report' }] },
    };
    const experienceService = {
      searchExperiences: () => [experience],
      prepareForTask: async () => {
        prepared += 1;
        return {
          modelText: 'ADAPTABLE EXPERIENCE CONTEXT: compare differences; do not copy blindly.',
          items: [{ id: experience.id, title: 'Report diagnosis' }],
          experienceIds: [experience.id],
        };
      },
      recordUsage: () => {},
    };
    const experienceWorkPlanEngine = new ExperienceWorkPlanEngine({
      experienceService,
      evaluateApplicability: () => ({
        decision: 'adaptable',
        score: 0.82,
        risk: 0.15,
        differences: ['task wording changed'],
      }),
    });
    const workPlanRuntime = new WorkPlanRuntime({
      authorizePlan: async () => ({ allowed: true }),
      executeStep: async () => ({ result: 'must not execute' }),
      verifyStep: async () => ({ verified: true, evidence: ['must-not-run'] }),
    });
    const provider = {
      name: 'test-provider',
      generateToolTurn: async (request) => {
        capturedMessages = request.messages;
        return {
          text: 'I will inspect the current task independently.',
          toolCalls: [],
          stopReason: 'end',
          usage: { inputTokens: 10, outputTokens: 8 },
        };
      },
    };
    const toolRuntime = {
      allowWrite: false,
      allowedTools: new Set(),
      registry: { list: () => [] },
      createContext: () => ({ projectId: project.projectId }),
      execute: async () => ({ status: 'succeeded', callId: 'unexpected' }),
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      experienceService,
      experienceWorkPlanEngine,
      workPlanRuntime,
    });
    const result = await agent.run({
      question: 'Please diagnose a differently worded report discrepancy.',
      provider,
      useTools: true,
    });

    assert.equal(prepared, 1);
    assert.equal(result.workPlanPlanning.mode, 'full_exploration');
    assert.equal(result.workPlanPlanning.decisions[0].reason, 'adaptation_requires_model_review');
    assert.ok(capturedMessages.some((message) => (
      message.role === 'user'
      && String(message.content).includes('ADAPTABLE EXPERIENCE CONTEXT')
    )));
    assert.equal(result.used.modelCalls, undefined);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
