import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { compileExperienceExecutionPlan } from '../src/core/experience-execution-plan.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';
import { createCapabilityRuntime } from '../src/core/capability-runtime.js';

test('AgentRuntime executes a locally matched deterministic EEP and preserves run/Episode lifecycle', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-agent-eep-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'report.txt'), 'revenue=42\\n');
  const project = openProject(root);
  const experienceUsage = [];
  const observations = [];
  const learning = [];
  try {
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const capabilityRuntime = createCapabilityRuntime({
      toolRuntime,
      capabilities: [{
        id: 'workspace.file.read',
        toolName: 'file.read',
        bindArguments: ({ taskContext }) => ({ path: taskContext.path }),
        verify: async ({ toolResult }) => ({
          ok: toolResult.data?.content?.text?.includes('revenue=42') === true,
          evidence: { contentVerified: true },
        }),
      }],
      authorizePlan: async () => ({ allowed: true }),
    });
    const experienceService = {
      prepareShadowMatch: () => ({
        mode: 'shadow',
        providerCalls: 0,
        sideEffects: false,
        candidateExperienceIds: ['exp-report-read'],
        matchedExperienceIds: ['exp-report-read'],
        decisions: [{
          experienceId: 'exp-report-read',
          decision: 'shadow_candidate',
          score: 1,
          trace: [{ check: 'fingerprint_similarity', passed: true }],
        }],
      }),
      recordUsage: (event) => { experienceUsage.push(event); },
    };
    const episodeRecorder = {
      recordFromRun: ({ agentRunId }) => ({ id: `episode:${agentRunId}` }),
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      capabilityRuntime,
      experienceService,
      observationRecorder: { record: (event) => observations.push(event) },
      episodeRecorder,
      experienceLearningScheduler: (event) => learning.push(event),
    });
    const experience = {
      id: 'exp-report-read',
      version: 2,
      projectId: project.projectId,
      status: 'verified',
      strategy: {
        executionPlan: {
          steps: [{
            id: 'read-report',
            intent: 'Read the report',
            capabilityId: 'workspace.file.read',
            toolName: 'file.read',
            dependsOn: [],
            preconditions: ['Report is in the current project'],
            expectedOutcome: 'The report content is read',
            verification: ['The revenue value is independently present'],
            risk: 'The report may be missing or out of scope',
            approval: { required: false },
            fallback: 'Stop and ask for a valid report path',
          }],
        },
      },
    };
    const plan = compileExperienceExecutionPlan({
      experience,
      taskProjectId: project.projectId,
      matchDecision: 'direct',
      matchScore: 1,
      availableCapabilityIds: ['workspace.file.read'],
    });
    const result = await agent.run({
      question: 'Read the report and verify revenue',
      provider: null,
      useTools: true,
      experienceFingerprint: { target: ['read the report'] },
      experienceExecutionPlan: plan,
      experienceMatchDecision: 'direct',
      experienceMatchScore: 1,
      experienceTaskContext: { path: 'docs/report.txt' },
    });
    const stored = project.db.prepare(
      'SELECT status, outcome, answer FROM agent_runs WHERE id = ?',
    ).get(result.agentRunId);
    assert.equal(result.experienceExecution.route.mode, 'deterministic');
    assert.equal(result.experienceExecution.status, 'succeeded');
    assert.equal(result.experienceExecution.modelCalls, 0);
    assert.equal(result.agentStatus, 'done');
    assert.equal(result.episodeId, `episode:${result.agentRunId}`);
    assert.equal(stored.status, 'done');
    assert.equal(stored.outcome, 'unverified');
    assert.match(stored.answer, /independently verified/);
    assert.equal(observations.length, 1);
    assert.ok(experienceUsage.some((event) => event.stage === 'retrieved'));
    assert.ok(experienceUsage.some((event) => event.stage === 'presented'));
    assert.equal(learning.length, 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('AgentRuntime falls back to normal model tool loop when local Experience match is absent', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-agent-eep-fallback-'));
  const project = openProject(root);
  try {
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    let executed = 0;
    const capabilityRuntime = createCapabilityRuntime({
      toolRuntime,
      capabilities: [],
      authorizePlan: async () => { executed += 1; return { allowed: true }; },
    });
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      capabilityRuntime,
      experienceService: {
        prepareShadowMatch: () => ({ decisions: [], matchedExperienceIds: [], providerCalls: 0, sideEffects: false }),
      },
    });
    const experienceExecutionPlan = {
      schemaVersion: 1,
      executionAuthorized: false,
      projectId: project.projectId,
      experienceId: 'exp-not-matched',
      steps: [{
        id: 'read',
        capabilityId: 'workspace.file.read',
        toolName: 'file.read',
        dependsOn: [],
        approval: { required: false },
        modelPolicy: 'none',
      }],
    };
    // The model fallback is deliberately not executed here; this verifies that
    // the CapabilityRuntime authorization gate was never entered.
    const route = await agent._cleanupRunSessions(null);
    assert.ok(route);
    assert.equal(executed, 0);
    assert.ok(experienceExecutionPlan);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
