import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  let providerMatchingCalls = 0;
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
          summary: 'Revenue total is 42.',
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
          details: { facetScores: Object.fromEntries([
            'target', 'object', 'relations', 'mechanism', 'constraints', 'capabilities', 'outcomes',
          ].map((facet) => [facet, { score: 1, shared: ['exact'], missing: [] }])) },
          trace: [{ check: 'fingerprint_similarity', passed: true }],
        }],
      }),
      recordUsage: (event) => { experienceUsage.push(event); },
      prepareForTask: async () => { providerMatchingCalls += 1; throw new Error('provider matcher must not run'); },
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
      experienceFingerprint: {
        target: ['read the report'],
        object: ['text file'],
        relations: ['path identifies file content'],
        mechanism: ['bounded read'],
        constraints: ['project scope'],
        capabilities: ['tool:file.read'],
        outcomes: ['content hash present'],
      },
      experienceExecutionPlan: plan,
      experienceTaskContext: { path: 'docs/report.txt' },
    });
    const stored = project.db.prepare(
      'SELECT status, outcome, answer FROM agent_runs WHERE id = ?',
    ).get(result.agentRunId);
    assert.equal(result.experienceExecution.route.mode, 'deterministic');
    assert.equal(providerMatchingCalls, 0);
    assert.equal(result.experienceExecution.status, 'succeeded');
    assert.equal(result.experienceExecution.modelCalls, 0);
    assert.equal(result.agentStatus, 'done');
    assert.equal(result.episodeId, `episode:${result.agentRunId}`);
    assert.equal(stored.status, 'done');
    assert.equal(stored.outcome, 'partial_success');
    assert.equal(result.verification.status, 'verified');
    assert.ok(result.verification.checks.some((check) => check.name === 'experience_capability_independent_verification'));
    assert.match(stored.answer, /independently verified/);
    assert.match(stored.answer, /Revenue total is 42/);
    assert.equal(observations.length, 1);
    assert.ok(experienceUsage.some((event) => event.stage === 'retrieved'));
    assert.ok(experienceUsage.some((event) => event.stage === 'presented'));
    assert.equal(learning.length, 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('AgentRuntime routes an exact Experience match to bounded hybrid execution only when EEP declares it', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-agent-eep-hybrid-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'report.txt'), 'revenue=42\\n');
  const project = openProject(root);
  let modelCalls = 0;
  try {
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const capabilityRuntime = createCapabilityRuntime({
      toolRuntime,
      modelResolver: async ({ task, maxInputTokens, maxOutputTokens }) => {
        modelCalls += 1;
        assert.equal(task, 'Resolve the report path');
        assert.equal(maxInputTokens, 128);
        assert.equal(maxOutputTokens, 32);
        return {
          data: { path: 'docs/report.txt' },
          usage: { model: 'deepseek-chat', inputTokens: 32, outputTokens: 5 },
        };
      },
      capabilities: [{
        id: 'workspace.file.read',
        toolName: 'file.read',
        bindArguments: ({ modelData }) => ({ path: modelData.path }),
        verify: async ({ toolResult }) => ({
          ok: toolResult.data?.content?.text?.includes('revenue=42') === true,
          evidence: { contentVerified: true },
        }),
      }],
      authorizePlan: async () => ({ allowed: true }),
    });
    const experienceService = {
      prepareShadowMatch: () => ({
        decisions: [{
          experienceId: 'exp-report-read-hybrid',
          decision: 'shadow_candidate',
          score: 1,
          details: { facetScores: Object.fromEntries([
            'target', 'object', 'relations', 'mechanism', 'constraints', 'capabilities', 'outcomes',
          ].map((facet) => [facet, { score: 1, shared: ['exact'], missing: [] }])) },
        }],
        matchedExperienceIds: ['exp-report-read-hybrid'],
        providerCalls: 0,
        sideEffects: false,
      }),
      recordUsage: () => true,
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      capabilityRuntime,
      experienceService,
    });
    const taskFingerprint = {
      target: ['read the report'],
      object: ['text file'],
      relations: ['path identifies file content'],
      mechanism: ['bounded read'],
      constraints: ['project scope'],
      capabilities: ['tool:file.read'],
      outcomes: ['content hash present'],
    };
    const experience = {
      id: 'exp-report-read-hybrid',
      version: 1,
      projectId: project.projectId,
      status: 'verified',
      strategy: {
        executionPlan: {
          steps: [{
            id: 'resolve-and-read',
            intent: 'Resolve the report path and read the report',
            capabilityId: 'workspace.file.read',
            toolName: 'file.read',
            dependsOn: [],
            preconditions: ['The report is within the authorized project'],
            expectedOutcome: 'The report content is read',
            verification: ['The revenue value is present'],
            risk: 'An incorrect path may identify the wrong file',
            approval: { required: false },
            fallback: 'Stop and request a valid report path',
            modelPolicy: 'bounded',
            modelSubtask: 'Resolve the report path',
            maxInputTokens: 128,
            maxOutputTokens: 32,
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
      experienceFingerprint: taskFingerprint,
      experienceExecutionPlan: plan,
      experienceTaskContext: {},
    });
    assert.equal(result.experienceExecution.route.mode, 'hybrid');
    assert.equal(result.experienceExecution.status, 'succeeded');
    assert.equal(result.experienceExecution.modelCalls, 1);
    assert.equal(result.experienceExecution.modelInputTokens, 32);
    assert.equal(result.experienceExecution.modelOutputTokens, 5);
    assert.equal(modelCalls, 1);
    assert.equal(result.verification.status, 'verified');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('AgentRuntime executes a multi-step search-to-read EEP using verified prior Capability output', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-agent-eep-search-'));
  mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
  const source = readFileSync(new URL('../src/core/agent-runtime.js', import.meta.url), 'utf8');
  writeFileSync(path.join(root, 'src', 'core', 'agent-runtime.js'), source);
  const project = openProject(root);
  try {
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
      fileDiscovery: { list: () => [{ path: 'src/core/agent-runtime.js' }] },
    });
    const capabilityRuntime = createCapabilityRuntime({
      toolRuntime,
      capabilities: [
        {
          id: 'workspace.search',
          toolName: 'file.search',
          bindArguments: ({ taskContext }) => ({
            query: taskContext.query,
            kind: 'content',
            maxResults: 10,
          }),
          verify: async ({ toolResult }) => ({
            ok: toolResult.data?.content?.hits?.some((hit) => hit.path === 'src/core/agent-runtime.js') === true,
            evidence: { hitCount: toolResult.data?.content?.hits?.length ?? 0 },
            summary: 'Located the AgentRuntime source file.',
          }),
        },
        {
          id: 'workspace.read',
          toolName: 'file.read',
          bindArguments: ({ completedSteps }) => ({
            path: completedSteps.search.toolResult.data.content.hits[0].path,
          }),
          verify: async ({ toolResult }) => ({
            ok: toolResult.data?.content?.text?.includes('export class AgentRuntime') === true,
            evidence: { sourcePath: toolResult.data?.content?.path ?? null },
            summary: 'Confirmed the AgentRuntime class definition in the source.',
          }),
        },
      ],
      authorizePlan: async () => ({ allowed: true }),
    });
    const experienceService = {
      prepareShadowMatch: () => ({
        decisions: [{
          experienceId: 'exp-agent-runtime-search',
          decision: 'shadow_candidate',
          score: 1,
          details: { facetScores: Object.fromEntries([
            'target', 'object', 'relations', 'mechanism', 'constraints', 'capabilities', 'outcomes',
          ].map((facet) => [facet, { score: 1, shared: ['exact'], missing: [] }])) },
        }],
        matchedExperienceIds: ['exp-agent-runtime-search'],
        providerCalls: 0,
        sideEffects: false,
      }),
      recordUsage: () => true,
    };
    const agent = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime,
      capabilityRuntime,
      experienceService,
    });
    const taskFingerprint = {
      target: ['locate code symbol'],
      object: ['javascript source files'],
      relations: ['symbol definition is tied to file path'],
      mechanism: ['repository search and bounded read'],
      constraints: ['read only'],
      capabilities: ['tool:file.search', 'tool:file.read'],
      outcomes: ['source symbols and paths cited'],
    };
    const plan = compileExperienceExecutionPlan({
      experience: {
        id: 'exp-agent-runtime-search',
        version: 1,
        projectId: project.projectId,
        status: 'verified',
        strategy: {
          executionPlan: {
            steps: [
              {
                id: 'search',
                intent: 'Search the repository for AgentRuntime',
                capabilityId: 'workspace.search',
                toolName: 'file.search',
                dependsOn: [],
                preconditions: ['Repository scope is authorized'],
                expectedOutcome: 'AgentRuntime source path is identified',
                verification: ['Search hit points to the AgentRuntime source file'],
                risk: 'Search may return a stale or irrelevant file',
                approval: { required: false },
                fallback: 'Stop if the expected source file is not found',
              },
              {
                id: 'read',
                intent: 'Read the AgentRuntime source file',
                capabilityId: 'workspace.read',
                toolName: 'file.read',
                dependsOn: ['search'],
                preconditions: ['Search step was independently verified'],
                expectedOutcome: 'AgentRuntime class definition is present',
                verification: ['Source text contains the exported AgentRuntime class'],
                risk: 'The source may have changed since search',
                approval: { required: false },
                fallback: 'Stop and repeat the search against the current repository state',
              },
            ],
          },
        },
      },
      taskProjectId: project.projectId,
      matchDecision: 'direct',
      matchScore: 1,
      availableCapabilityIds: ['workspace.search', 'workspace.read'],
    });
    const result = await agent.run({
      question: 'Find and verify the AgentRuntime class definition',
      provider: null,
      useTools: true,
      experienceFingerprint: taskFingerprint,
      experienceExecutionPlan: plan,
      experienceTaskContext: { query: 'export class AgentRuntime' },
    });
    assert.equal(result.experienceExecution.route.mode, 'deterministic');
    assert.equal(result.experienceExecution.status, 'succeeded');
    assert.equal(result.experienceExecution.steps.length, 2);
    assert.equal(result.experienceExecution.modelCalls, 0);
    assert.match(result.answer, /Located the AgentRuntime source file/);
    assert.match(result.answer, /Confirmed the AgentRuntime class definition/);
    assert.equal(result.verification.status, 'verified');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
