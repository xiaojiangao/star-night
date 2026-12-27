import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createExperienceStore } from '../src/core/experience-store.js';
import { createExperienceLearning } from '../src/core/experience-learning.js';
import { createExperienceService } from '../src/core/experience-service.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';
import { createEpisodeRecorder } from '../src/core/experience-episode.js';
import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { createRootWorkflowService } from '../src/core/root-workflow-service.js';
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
      }, {
        id: 'cross-check',
        objective: 'Cross-check the report inventory',
        operations: ['Compare the inventory against the report source'],
        expectedOutputs: ['A cross-checked report inventory'],
        verification: ['The cross-check has source evidence'],
        dependsOn: ['inspect'],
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
    assert.deepEqual(result.experienceIdsPresented, ['exp-verified-report']);
    assert.deepEqual(result.experienceIdsUsed, ['exp-verified-report']);
    assert.equal(result.workPlanExecution.status, 'succeeded');
    assert.equal(result.used.modelCalls, 0);
    assert.equal(result.used.toolCalls, 0);
    assert.equal(stored.status, 'done');
    assert.equal(stored.outcome, 'success');
    assert.match(stored.answer, /经验驱动执行计划已完成/);
    assert.ok(usage.some((event) => event.stage === 'retrieved'));
    assert.ok(usage.some((event) => (
      event.stage === 'presented' && event.decision === 'runtime_work_plan_selected'
    )));
    assert.ok(usage.some((event) => (
      event.stage === 'adopted' && event.decision === 'runtime_work_plan_authorized'
    )));
    const executedUsage = usage.filter((event) => event.stage === 'executed');
    assert.equal(executedUsage.length, 2);
    assert.deepEqual(
      executedUsage.map((event) => event.detail.stepId).sort(),
      ['cross-check', 'inspect'],
    );
    assert.equal(new Set(executedUsage.map((event) => event.idempotencyKey)).size, 2);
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
    assert.equal(result.used.modelCalls, 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime excludes deterministically rejected Experiences from clean fallback context', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-deterministic-reject-'));
  const project = openProject(root);
  let retrievalOptions = null;
  try {
    const experience = {
      id: 'exp-deterministically-rejected',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 3,
      strategy: { steps: [{
        id: 'inspect',
        objective: 'Inspect the original incident source',
        operations: ['Read the original incident source'],
        expectedOutputs: ['Original incident evidence'],
        verification: ['The source evidence is present'],
      }] },
    };
    const experienceService = {
      searchExperiences: () => [experience],
      prepareForTask: async (options) => {
        retrievalOptions = options;
        return {
          modelText: 'Clean exploration context without rejected Experience content.',
          items: [],
          experienceIds: [],
          providerCalls: 0,
          modelUsage: { inputTokens: 0, outputTokens: 0 },
        };
      },
      recordUsage: () => {},
    };
    const engine = new ExperienceWorkPlanEngine({
      experienceService,
      evaluateApplicability: () => ({
        decision: 'rejected',
        score: 0,
        risk: 1,
        reason: 'excluded_task_condition',
      }),
    });
    const provider = {
      name: 'test-provider',
      generateToolTurn: async () => ({
        text: 'I handled the incompatible task from its current instructions.',
        toolCalls: [],
        stopReason: 'end',
        usage: { inputTokens: 11, outputTokens: 7 },
      }),
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: {
        allowWrite: false,
        allowedTools: new Set(),
        registry: { list: () => [] },
        createContext: () => ({ projectId: project.projectId }),
        execute: async () => ({ status: 'succeeded', callId: 'unexpected' }),
      },
      experienceService,
      experienceWorkPlanEngine: engine,
      workPlanRuntime: new WorkPlanRuntime({
        authorizePlan: async () => ({ allowed: true }),
        executeStep: async () => ({ result: 'must not execute' }),
        verifyStep: async () => ({ verified: true, evidence: ['must-not-run'] }),
      }),
      experienceLearningScheduler: () => {},
    });
    const result = await agent.run({
      question: 'Inspect the incompatible incident record from current instructions.',
      provider,
      useTools: true,
    });

    assert.equal(result.workPlanPlanning.mode, 'full_exploration');
    assert.equal(result.workPlanPlanning.decisions[0].decision, 'rejected');
    assert.deepEqual(result.workPlanPlanning.rejectedExperienceIds, [experience.id]);
    assert.deepEqual(retrievalOptions.excludeExperienceIds, [experience.id]);
    assert.equal(result.experienceIdsPresented?.includes(experience.id), false);
    assert.deepEqual(result.experienceIdsUsed ?? [], []);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime exposes structured adaptation binding diagnostics and quarantines the rejected Experience', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-binding-diagnostics-'));
  const project = openProject(root);
  let retrievalOptions = null;
  try {
    const experience = {
      id: 'exp-binding-diagnostics',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 2,
      strategy: {
        steps: [{
          id: 'locate-source',
          objective: 'Locate the current report',
          action: 'Search for the current report',
          capability: 'repository.search',
          expectedOutputs: ['The current report location'],
          verification: ['The current report is located'],
          evidenceRefs: ['tool_call:source-search'],
        }, {
          id: 'read-report',
          objective: 'Read the current report',
          action: 'Read the located report',
          capability: 'repository.read',
          dependsOn: ['locate-source'],
          expectedOutputs: ['The current report content'],
          verification: ['The current report content is available'],
          evidenceRefs: ['tool_call:source-read'],
        }],
      },
    };
    const engine = new ExperienceWorkPlanEngine({
      experienceService: { searchExperiences: () => [experience] },
      capabilityRuntime: {
        listCapabilityIds: () => ['tool:file.search', 'tool:file.read'],
        resolveCapabilityForTool: (toolName) => ({
          id: `tool:${toolName}`,
          toolName,
        }),
        resolveCapabilityForAbstractId: (abstractId) => ({
          'repository.search': { id: 'tool:file.search', toolName: 'file.search' },
          'repository.read': { id: 'tool:file.read', toolName: 'file.read' },
        })[abstractId] ?? null,
      },
      requireCapabilities: true,
      evaluateApplicability: () => ({
        decision: 'adaptable',
        score: 0.84,
        risk: 0.12,
        differences: ['The current task uses a different report source.'],
      }),
    });
    const provider = {
      name: 'test-provider',
      generate: async () => ({
        text: JSON.stringify({
          decision: 'adapt',
          experienceId: experience.id,
          reason: 'The same inspection method applies to the current report.',
          differences: ['The current report must be located and read independently.'],
          requiredChecks: [{
            type: 'file_read_current_task_input',
            stepId: 'locate-current-report',
            reason: 'Verify that the current task report was read.',
          }],
          steps: [{
            id: 'locate-current-report',
            basedOnStepIds: ['locate-source'],
            objective: 'Locate the report selected by the current task.',
            operations: ['Search for the report selected by the current task.'],
            preconditions: ['The current project scope is authorized.'],
            expectedOutputs: ['The current report location.'],
            verification: ['The current report is located.'],
            dependsOn: [],
            failureHandling: 'Stop if the current report cannot be located.',
          }, {
            id: 'read-current-report',
            basedOnStepIds: ['read-report'],
            objective: 'Read the report selected by the current task.',
            operations: ['Read the report located by the preceding step.'],
            preconditions: ['The report location is available.'],
            expectedOutputs: ['The current report content.'],
            verification: ['The current report content is available.'],
            dependsOn: ['locate-current-report'],
            failureHandling: 'Stop if the current report cannot be read.',
          }],
        }),
      }),
      generateToolTurn: async () => ({
        text: 'I will inspect the current task independently.',
        toolCalls: [],
        stopReason: 'end',
        usage: { inputTokens: 9, outputTokens: 6 },
      }),
    };
    const experienceService = {
      searchExperiences: () => [experience],
      prepareForTask: async (options) => {
        retrievalOptions = options;
        return {
          modelText: 'Clean exploration context without rejected Experience content.',
          items: [],
          experienceIds: [],
          providerCalls: 0,
          modelUsage: { inputTokens: 0, outputTokens: 0 },
        };
      },
      recordUsage: () => {},
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: {
        allowWrite: false,
        allowedTools: new Set(),
        registry: { list: () => [] },
        createContext: () => ({ projectId: project.projectId }),
        execute: async () => ({ status: 'succeeded', callId: 'unexpected' }),
      },
      experienceService,
      experienceWorkPlanEngine: engine,
      workPlanRuntime: new WorkPlanRuntime({
        authorizePlan: async () => ({ allowed: true }),
        executeStep: async () => ({ result: 'must not execute' }),
        verifyStep: async () => ({ verified: true, evidence: ['must-not-run'] }),
      }),
      experienceLearningScheduler: () => {},
    });
    const result = await agent.run({
      question: 'Please inspect the current report and verify its source.',
      provider,
      useTools: true,
    });

    assert.equal(result.workPlanPlanning.mode, 'full_exploration');
    assert.equal(result.workPlanPlanning.modelReview, true);
    assert.equal(result.workPlanPlanning.decisions[0].reason, 'WORK_PLAN_ADAPTATION_CHECK_BINDING_INVALID');
    assert.deepEqual(result.workPlanPlanning.decisions[0].diagnostics, {
      checkType: 'file_read_current_task_input',
      adaptedStepId: 'locate-current-report',
      sourceStepId: 'locate-source',
      expectedSourceTool: 'file.read',
      actualBoundTool: 'file.search',
    });
    assert.deepEqual(result.workPlanPlanning.rejectedExperienceIds, [experience.id]);
    assert.deepEqual(retrievalOptions.excludeExperienceIds, [experience.id]);
    assert.equal(result.experienceIdsPresented?.includes(experience.id), false);
    assert.deepEqual(result.experienceIdsUsed ?? [], []);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime executes a model-reviewed task-specific adaptation and persists its model usage', async () => {
  const usageEvents = [];
  const learningJobs = [];
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-adaptation-'));
  const project = openProject(root);
  const rootWorkflowService = createRootWorkflowService({
    db: project.db,
    projectId: project.projectId,
  });
  const episodeRecorder = createEpisodeRecorder({
    db: project.db,
    projectId: project.projectId,
  });
  try {
    const experience = {
      id: 'exp-adapted-report',
      currentVersion: 4,
      projectId: project.projectId,
      status: 'verified',
      strategy: {
        steps: [{
          id: 'inspect-source',
          objective: 'Inspect the original report source',
          action: 'Read the report source',
          expectedOutputs: ['Original report content'],
          verification: ['The source reference is available'],
          evidenceRefs: ['tool_call:source-inspect-1'],
        }],
      },
    };
    const engine = new ExperienceWorkPlanEngine({
      experienceService: { searchExperiences: () => [experience] },
      evaluateApplicability: () => ({
        decision: 'adaptable',
        score: 0.84,
        risk: 0.12,
        differences: ['The current report has a different structure.'],
      }),
    });
    const workPlanRuntime = new WorkPlanRuntime({
      authorizePlan: async () => ({ allowed: true }),
      checkPreconditions: async () => ({ passed: true }),
      executeStep: async ({ step }) => ({ result: { objective: step.objective } }),
      verifyStep: async ({ step }) => ({ verified: true, evidence: [`adapted-step:${step.id}`] }),
      verifyAdaptation: async ({ requiredChecks, results }) => ({
        passed: requiredChecks.some((check) => check.type === 'step_verified_with_evidence'
          && check.stepId === 'inspect-current-report')
          && results.some((item) => item.status === 'verified' && item.evidence.length > 0),
        evidence: ['adaptation-check:current-source-reference'],
      }),
    });
    const provider = {
      name: 'test-provider',
      generateToolTurn: async () => ({
        text: 'Fallback exploration was used.',
        toolCalls: [],
        stopReason: 'end',
        usage: { inputTokens: 5, outputTokens: 4 },
      }),
      generate: async () => ({
        text: JSON.stringify({
          decision: 'adapt',
          experienceId: experience.id,
          reason: 'The same source inspection mechanism applies after adapting the current task steps.',
          differences: ['The current task needs its own source inspection objective.'],
          requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'inspect-current-report', reason: 'Verify the current source reference.' }],
          steps: [{
            id: 'inspect-current-report',
            basedOnStepIds: ['inspect-source'],
            objective: 'Inspect the current task report source.',
            operations: ['Read the source selected for the current task.'],
            preconditions: ['The current project scope is authorized.'],
            expectedOutputs: ['Current report content.'],
            verification: ['The current source reference is available.'],
            dependsOn: [],
            failureHandling: 'Stop when the current source cannot be read.',
          }],
        }),
        usage: { inputTokens: 37, outputTokens: 19 },
      }),
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      workflowId: 'workflow-adaptation-feedback',
      rootWorkflowService,
      episodeRecorder,
      experienceLearningScheduler: (event) => learningJobs.push(event),
      toolRuntime: {
        allowWrite: false,
        allowedTools: new Set(),
        registry: { list: () => [] },
        createContext: () => ({ projectId: project.projectId }),
        execute: async () => ({ status: 'succeeded', callId: 'unexpected' }),
      },
      experienceService: {
        searchExperiences: () => [experience],
        recordUsage: (event) => usageEvents.push(event),
      },
      experienceWorkPlanEngine: engine,
      workPlanRuntime,
    });
    const result = await agent.run({
      question: 'Please inspect the current report using the same reconciliation method.',
      provider,
      useTools: true,
    });
    const stored = project.db.prepare(
      'SELECT status, used, outcome, technical_verification, verification FROM agent_runs WHERE id = ?',
    ).get(result.agentRunId);
    const persistedUsage = JSON.parse(stored.used);
    assert.equal(result.workPlanPlanning.mode, 'experience_plan', JSON.stringify(result.workPlanPlanning));
    assert.equal(result.workPlanPlanning.modelReview, true);
    assert.equal(result.workPlanExecution.status, 'succeeded');
    assert.equal(result.used.modelCalls, 1);
    assert.equal(result.used.inputTokens, 37);
    assert.equal(result.used.outputTokens, 19);
    assert.equal(persistedUsage.modelCalls, 1);
    assert.equal(persistedUsage.inputTokens, 37);
    assert.equal(persistedUsage.outputTokens, 19);
    assert.equal(stored.status, 'done');
    assert.equal(stored.outcome, 'success');
    const successfulTechnical = JSON.parse(stored.technical_verification);
    const successfulAdaptationCheck = successfulTechnical.checks.find(
      (check) => check.name === 'work_plan_adaptation',
    );
    assert.equal(successfulAdaptationCheck.ok, true);
    assert.ok(successfulTechnical.evidenceRefs.includes('adaptation-check:current-source-reference'));
    const retrievedUsage = usageEvents.find((event) => event.stage === 'retrieved');
    assert.equal(retrievedUsage.detail.adaptation.reviewed, true);
    assert.equal(retrievedUsage.detail.adaptation.stepMappings.length, 1);
    const successOutcomeUsage = usageEvents.find((event) => (
      event.stage === 'outcome' && event.outcome === 'success'
    ));
    assert.equal(successOutcomeUsage.detail.adaptationVerification.passed, true);

    workPlanRuntime.verifyAdaptation = async ({ requiredChecks }) => ({
      passed: false,
      evidence: [],
      failures: requiredChecks.map((check) => ({
        type: check.type,
        stepId: check.stepId,
        reason: 'The current task source did not satisfy the adaptation check.',
      })),
    });
    const failedResult = await agent.run({
      question: 'Please inspect the current report using the same reconciliation method.',
      provider,
      useTools: true,
    });
    const failedStored = project.db.prepare(
      'SELECT status, outcome, technical_verification, verification FROM agent_runs WHERE id = ?',
    ).get(failedResult.agentRunId);
    assert.equal(failedResult.agentStatus, 'failed');
    assert.equal(failedResult.workPlanExecution.reason, 'adaptation_verification_failed');
    assert.equal(failedStored.status, 'failed');
    assert.equal(failedStored.outcome, 'failed');
    const failedTechnical = JSON.parse(failedStored.technical_verification);
    const failedAdaptationCheck = failedTechnical.checks.find(
      (check) => check.name === 'work_plan_adaptation',
    );
    assert.equal(failedAdaptationCheck.ok, false);
    assert.equal(failedAdaptationCheck.reason, 'adaptation_verification_failed');
    assert.equal(failedAdaptationCheck.failures[0].type, 'step_verified_with_evidence');
    const failedOutcomeUsage = usageEvents.find((event) => (
      event.agentRunId === failedResult.agentRunId && event.stage === 'outcome'
    ));
    assert.equal(failedOutcomeUsage.outcome, 'failed');
    assert.equal(failedOutcomeUsage.detail.adaptationVerification.passed, false);
    assert.equal(failedOutcomeUsage.detail.adaptationVerification.failures.length, 1);
    const failedSettlement = rootWorkflowService.latestSettlement('workflow-adaptation-feedback');
    assert.equal(failedSettlement.outcome, 'failed');
    assert.equal(failedSettlement.learningReady, true);
    assert.equal(failedSettlement.positiveLearningReady, false);
    assert.ok(learningJobs.some((job) => job.settlementId === failedSettlement.id));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime isolates a model-rejected Experience and counts clean fallback usage', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-rejected-fallback-'));
  const project = openProject(root);
  let retrievalOptions = null;
  try {
    const experience = {
      id: 'exp-rejected-adaptation',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 2,
      strategy: { steps: [{
        id: 'inspect',
        objective: 'Inspect the original source',
        action: 'Read the original source',
        expectedOutputs: ['Source content'],
        verification: ['The source reference is present'],
        evidenceRefs: ['tool_call:source-inspect'],
      }] },
    };
    const engine = new ExperienceWorkPlanEngine({
      experienceService: { searchExperiences: () => [experience] },
      evaluateApplicability: () => ({
        decision: 'adaptable',
        score: 0.83,
        risk: 0.14,
        differences: ['The current task has a different source constraint.'],
      }),
    });
    const provider = {
      name: 'test-provider',
      generate: async () => ({
        text: JSON.stringify({
          decision: 'reject',
          experienceId: experience.id,
          reason: 'The source constraint cannot be safely transferred.',
          differences: ['The current source is outside the original method boundary.'],
          requiredChecks: ['Start from the current task instructions.'],
          steps: [],
        }),
        usage: { inputTokens: 31, outputTokens: 17 },
      }),
      generateToolTurn: async () => ({
        text: 'Clean exploration completed without the rejected Experience.',
        toolCalls: [],
        stopReason: 'end',
        usage: { inputTokens: 7, outputTokens: 5 },
      }),
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: {
        allowWrite: false,
        allowedTools: new Set(),
        registry: { list: () => [] },
        createContext: () => ({ projectId: project.projectId }),
        execute: async () => ({ status: 'succeeded', callId: 'unexpected' }),
      },
      experienceService: {
        searchExperiences: () => [experience],
        prepareForTask: async (options) => {
          retrievalOptions = options;
          return {
            modelText: '',
            items: [],
            experienceIds: [],
            providerCalls: 0,
            modelUsage: { inputTokens: 0, outputTokens: 0 },
          };
        },
        recordUsage: () => {},
      },
      experienceWorkPlanEngine: engine,
      workPlanRuntime: new WorkPlanRuntime({
        authorizePlan: async () => ({ allowed: true }),
        executeStep: async () => ({ result: 'must not execute' }),
        verifyStep: async () => ({ verified: true, evidence: ['must-not-run'] }),
      }),
      experienceLearningScheduler: () => {},
    });
    const result = await agent.run({
      question: 'Please inspect a report with a different source constraint.',
      provider,
      useTools: true,
    });
    assert.deepEqual(retrievalOptions.excludeExperienceIds, [experience.id]);
    assert.equal(result.workPlanPlanning.mode, 'full_exploration');
    assert.equal(result.workPlanPlanning.decisions[0].reason, 'model_review_rejected');
    assert.equal(result.experienceIdsPresented?.includes(experience.id), false);
    assert.deepEqual(result.experienceIdsUsed ?? [], []);
    assert.equal(result.used.modelCalls, 2);
    assert.equal(result.used.inputTokens, 38);
    assert.equal(result.used.outputTokens, 22);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('AgentRuntime records usage for a hydrated Experience version object', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-work-plan-usage-'));
  const project = openProject(root);
  try {
    const store = createExperienceStore({
      db: project.db,
      projectId: project.projectId,
    });
    const experience = store.create({
      title: 'Hydrated version usage test',
      summary: 'A real ExperienceStore record used to verify runtime telemetry.',
      status: 'verified',
      claims: [],
    });
    const at = Date.now();
    project.db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, created_at, finished_at)
      VALUES ('run-hydrated-version-usage', ?, 'query', 'running', NULL, 'test usage', NULL, ?, NULL)
    `).run(project.projectId, at);

    const hydrated = store.get(experience.id);
    assert.equal(typeof hydrated.version, 'object');
    assert.equal(hydrated.version.number, 1);
    const runtime = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      experienceService: {
        recordUsage: (input) => store.recordUsage(input),
      },
    });

    runtime._recordExperienceStage(hydrated, 'run-hydrated-version-usage', {
      stage: 'presented',
      decision: 'runtime_work_plan_selected',
    });

    const usage = project.db.prepare(`
      SELECT experience_version_id, stage, decision
      FROM experience_usages
      WHERE project_id = ? AND experience_id = ?
    `).get(project.projectId, experience.id);
    assert.ok(usage);
    assert.equal(usage.experience_version_id, hydrated.version.id);
    assert.equal(usage.stage, 'presented');
    assert.equal(usage.decision, 'runtime_work_plan_selected');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});



test('production Experience WorkPlan completes Runtime → Root Workflow → Episode → reconciliation validation', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-experience-e2e-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'report.md'),
    '# Report\nREPORT-VERIFIED\nTotal: 42\n',
  );
  const project = openProject(root);
  try {
    const store = createExperienceStore({ db: project.db, projectId: project.projectId });
    const experienceService = createExperienceService({
      db: project.db,
      projectId: project.projectId,
      store,
    });
    const rootWorkflowService = createRootWorkflowService({
      db: project.db,
      projectId: project.projectId,
    });
    const episodeRecorder = createEpisodeRecorder({
      db: project.db,
      projectId: project.projectId,
    });
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const conditionProfiles = [
      { schemaVersion: 1, taxonomy: 'report-verification', dimensions: { source_shape: 'single-source', verification_mode: 'marker-check' } },
      { schemaVersion: 1, taxonomy: 'report-verification', dimensions: { source_shape: 'multi-source', verification_mode: 'field-comparison' } },
      { schemaVersion: 1, taxonomy: 'report-verification', dimensions: { source_shape: 'cross-file', verification_mode: 'aggregate-check' } },
    ];
    const seedEpisodes = [];
    const seedCallRefs = [];
    for (let index = 0; index < conditionProfiles.length; index += 1) {
      const workflowId = `seed-workflow-${index + 1}`;
      const agentRunId = `seed-run-${index + 1}`;
      rootWorkflowService.create({
        workflowId,
        workflowType: 'agent_tool',
        metadata: { conditionProfile: conditionProfiles[index] },
      });
      project.db.prepare(`
        INSERT INTO agent_runs
          (id, project_id, root_agent, status, outcome, question, answer,
           workflow_id, created_at)
        VALUES (?, ?, 'query', 'running', NULL, ?, ?, ?, ?)
      `).run(
        agentRunId,
        project.projectId,
        'Read and verify the current report.',
        'The report source was read and verified.',
        workflowId,
        Date.now(),
      );
      const read = await toolRuntime.execute('file.read', {
        path: 'docs/report.md',
        maxBytes: 4096,
      }, {
        context: toolRuntime.createContext({ runId: agentRunId }),
      });
      assert.equal(read.status, 'succeeded');
      assert.ok(read.callId);
      seedCallRefs.push(`tool_call:${read.callId}`);
      project.db.prepare(`
        UPDATE agent_runs
        SET status = 'done', outcome = 'success', finished_at = ?
        WHERE id = ? AND project_id = ?
      `).run(Date.now(), agentRunId, project.projectId);
      const episode = episodeRecorder.recordFromRun({ agentRunId, workflowId });
      seedEpisodes.push(episode);
      const settlement = rootWorkflowService.settle({ workflowId, outcome: 'success' });
      assert.equal(settlement.positiveLearningReady, true);
    }

    const experience = store.create({
      title: 'Report source inspection and verification method',
      summary: 'Read the report source and cross-check its required markers and values.',
      status: 'verified',
      strategy: {
        objective: 'Read authoritative report content and verify the required result.',
        steps: [
          {
            id: 'read-source',
            action: 'Read the current report source',
            objective: 'Read the current report source',
            operations: ['Read the report file from the current project'],
            expectedOutputs: ['The current report content'],
            verification: ['A successful source read receipt exists'],
            failureHandling: 'Stop if the report cannot be read',
            evidenceRefs: [{
              sourceRef: seedCallRefs[0],
              episodeId: seedEpisodes[0].id,
            }],
          },
          {
            id: 'cross-check',
            action: 'Cross-check the report source values',
            objective: 'Cross-check the report source',
            operations: ['Check the report marker and required values'],
            expectedOutputs: ['A source-backed verification result'],
            verification: ['The marker and values are present in the source'],
            failureHandling: 'Do not report success when the source check fails',
            evidenceRefs: [{
              sourceRef: seedCallRefs[1],
              episodeId: seedEpisodes[1].id,
            }],
          },
        ],
      },
      claims: [{
        claimType: 'strategy',
        statement: 'Read the authoritative report source, then independently cross-check its required markers and values.',
        scope: { durability: 'reusable' },
        evidenceRefs: seedCallRefs.map((sourceRef, index) => ({
          sourceRef,
          episodeId: seedEpisodes[index].id,
        })),
      }],
      sourceEpisodeIds: seedEpisodes.map((episode) => episode.id),
    });

    const learning = createExperienceLearning({
      db: project.db,
      projectId: project.projectId,
      store,
      modelAdapter: {
        async extractCandidate() {
          throw new Error('Candidate extraction is not part of this runtime reconciliation test.');
        },
        async compareEpisode({ experience: current, episode }) {
          const evidenceRefs = episode.toolCalls
            .filter((call) => call.status === 'succeeded')
            .map((call) => `tool_call:${call.id}`);
          return {
            assessments: current.claims.map((claim) => ({
              claimId: claim.id,
              relation: 'supports',
              evidenceRefs,
            })),
          };
        },
      },
    });
    const engine = new ExperienceWorkPlanEngine({
      experienceService,
      evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0.01 }),
    });
    const workPlanRuntime = new WorkPlanRuntime({
      authorizePlan: async () => ({ allowed: true }),
      executeStep: async ({ taskContext }) => {
        const result = await toolRuntime.execute('file.read', {
          path: taskContext.path,
          maxBytes: 4096,
        }, {
          context: toolRuntime.createContext({ runId: taskContext.agentRunId }),
        });
        if (result.status !== 'succeeded' || !result.callId) {
          throw new Error('The current report source could not be read.');
        }
        return { result: { callId: result.callId, data: result.data } };
      },
      verifyStep: async ({ operation }) => ({
        verified: Boolean(operation?.result?.callId && operation.result.data),
        evidence: operation?.result?.callId
          ? [`tool_call:${operation.result.callId}`]
          : [],
      }),
    });
    const scheduled = [];
    const conditionProfile = {
      schemaVersion: 1,
      taxonomy: 'report-verification',
      dimensions: { source_shape: 'current-project-report', verification_mode: 'runtime-cross-check' },
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      experienceService,
      experienceWorkPlanEngine: engine,
      workPlanRuntime,
      episodeRecorder,
      rootWorkflowService,
      workflowConditionProfile: conditionProfile,
      experienceLearningScheduler: (event) => scheduled.push(event),
    });
    const result = await agent.run({
      question: 'Inspect the current report and verify its source values.',
      provider: null,
      useTools: true,
      workPlanTaskContext: { path: 'docs/report.md' },
    });

    assert.equal(result.agentStatus, 'done');
    assert.equal(result.outcome, 'success');
    assert.equal(result.workPlanExecution.status, 'succeeded');
    assert.deepEqual(result.experienceIdsUsed, [experience.id]);
    assert.equal(result.used.modelCalls, 0);
    assert.equal(result.used.toolCalls, 2);
    assert.equal(scheduled.length, 1);

    const settlement = rootWorkflowService.latestSettlement(agent.workflowId);
    assert.equal(settlement.positiveLearningReady, true);
    assert.deepEqual(settlement.package.metadata.conditionProfile, conditionProfile);
    assert.equal(settlement.package.episodeRefs[0].episodeId, result.episodeId);

    const episode = episodeRecorder.get(result.episodeId);
    assert.deepEqual(episode.snapshot.run.workflow.conditionProfile, conditionProfile);
    assert.equal(episode.snapshot.toolCalls.filter((call) => call.status === 'succeeded').length, 2);

    const reconciled = await learning.reconcileEpisode({
      experienceId: experience.id,
      episodeId: result.episodeId,
    });
    assert.equal(reconciled.status, 'verified');
    assert.equal(reconciled.applied.length, 1);
    const validation = learning.validateCandidate({ experienceId: experience.id });
    assert.equal(validation.status, 'verified');
    assert.equal(validation.evidenceAssessment.crossConditionValidation, 'passed');
    assert.equal(validation.evidenceAssessment.distinctConditionCount, 4);
    assert.equal(validation.claimSupportDiagnostics[0].workflowCount, 4);
    assert.equal(validation.claimSupportDiagnostics[0].distinctConditionCount, 4);
    assert.ok(validation.checks.every((check) => check.ok), JSON.stringify(validation.checks));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
