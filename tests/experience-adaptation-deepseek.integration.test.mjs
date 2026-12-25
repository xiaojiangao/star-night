import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createProvider } from '../src/core/provider.js';
import { AgentRuntime } from '../src/core/agent-runtime.js';
import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { evaluateProjectExperienceApplicability } from '../src/core/project-experience-work-plan.js';
import { closeProject, openProject } from '../src/core/db.js';

const enabled = process.env.STARNIGHT_RUN_LIVE_DEEPSEEK_TESTS === '1'
  && Boolean(process.env.DEEPSEEK_API_KEY);

test('live DeepSeek adapts a verified read method and verifies the current task file', {
  skip: !enabled,
  timeout: 240_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-adaptation-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'current-report.md'),
    [
      '# Current weekly report',
      '汇总: 125',
      '明细: A 50, B 75',
      '统计窗口: 2026-12-01 至 2026-12-07',
      '验证标记: STARNIGHT-ADAPTATION-READ-VERIFIED',
      '',
    ].join('\n'),
  );

  const project = openProject(root);
  const registry = createProjectExecutionServicesRegistry({
    processInstanceId: 'deepseek-live-adaptation-test',
  });
  try {
    const production = registry.get(root, project);
    const experience = {
      id: 'exp-verified-report-source-read',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 1,
      problem: '核查周报汇总数与明细不一致，并确认统计窗口。',
      causal: '先读取当前任务指定的报告来源，才能基于原始数据核验汇总、明细和统计窗口。',
      strategy: {
        steps: [{
          id: 'read-source-report',
          objective: 'Read the report source selected by the current task.',
          action: 'Read the assigned report source and preserve its content hash.',
          capability: 'repository.read',
          expectedOutputs: ['Current report text and content hash.'],
          verification: ['The returned source includes its content hash.'],
          evidenceRefs: ['tool_call:fixture-source-read'],
        }],
      },
      applicability: {
        runtimeMatch: {
          matchPhrases: ['排查周报汇总数与明细不一致'],
          excludedTerms: ['删除项目文件'],
        },
      },
    };
    assert.ok(experience.strategy.steps.every((step) => (
      !Object.hasOwn(step, 'tool') && !Object.hasOwn(step, 'toolName')
    )), 'The learned-style source Experience must contain abstract Capability IDs only.');
    const experienceService = {
      searchExperiences: () => [experience],
      store: { get: (id) => id === experience.id ? experience : null },
      recordUsage: () => {},
    };
    const experienceWorkPlanEngine = new ExperienceWorkPlanEngine({
      experienceService,
      evaluateApplicability: evaluateProjectExperienceApplicability,
      capabilityRuntime: production.capabilityRuntime,
      requireCapabilities: true,
    });
    const model = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
    const provider = createProvider({
      provider: 'deepseek',
      apiKey: process.env.DEEPSEEK_API_KEY,
      model,
      timeoutMs: 120_000,
    });
    const runtime = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: production.toolRuntime,
      experienceService,
      experienceWorkPlanEngine,
      workPlanRuntime: production.workPlanRuntime,
      executionControl: production.executionControl,
      sessionLifecycle: production.sessionLifecycle,
      episodeRecorder: production.episodeRecorder,
      observationRecorder: production.observationRecorder,
    });

    const result = await runtime.run({
      question: [
        '请核查周报汇总数与明细不一致的差异。',
        '读取 docs/current-report.md 中的汇总、明细与统计窗口，返回原文证据和校验标记。',
        '这是只读操作，不要修改文件。',
      ].join('\n'),
      provider,
      model,
      useTools: true,
      workPlanTaskContext: {
        path: 'docs/current-report.md',
        filePath: 'docs/current-report.md',
        capabilityInputs: {
          'tool:file.read': { path: 'docs/current-report.md' },
        },
      },
    });

    assert.equal(result.workPlanPlanning?.mode, 'experience_plan', JSON.stringify({
      planning: result.workPlanPlanning,
      answer: result.answer,
      verification: result.verification,
    }, null, 2));
    assert.equal(result.workPlanPlanning?.modelReview, true);
    assert.equal(result.workPlanPlanning?.decisions?.[0]?.selection, 'model_reviewed_adaptation');
    assert.equal(result.workPlan?.source?.adaptation?.reviewed, true);
    assert.equal(result.workPlan?.steps?.length, 1);
    assert.equal(result.workPlan.steps[0]?.operationRef?.toolName, 'file.read');
    const requiredChecks = result.workPlan?.source?.adaptation?.requiredChecks ?? [];
    assert.ok(requiredChecks.some((check) => (
      check.type === 'file_read_current_task_input'
      && check.stepId === result.workPlan.steps[0].id
      && check.reason
    )), JSON.stringify(requiredChecks));
    assert.equal(result.workPlanExecution?.status, 'succeeded', JSON.stringify({
      execution: result.workPlanExecution,
      planning: result.workPlanPlanning,
    }, null, 2));
    assert.equal(result.workPlanExecution?.adaptationVerification?.passed, true);
    assert.ok(result.workPlanExecution?.adaptationVerification?.evidence?.length > 0);
    assert.equal(result.agentStatus, 'done');
    assert.equal(result.verification?.status, 'verified');
    assert.ok(result.answer.includes('STARNIGHT-ADAPTATION-READ-VERIFIED'));
    assert.ok(result.answer.includes('125'));
    assert.ok(result.answer.includes('A 50'));
    assert.ok(result.answer.includes('2026-12-01'));
    assert.ok(result.used.toolCalls > 0);
    assert.ok(result.used.modelCalls > 0);
    const adaptationCheck = result.verification?.technical?.checks?.find(
      (check) => check.name === 'work_plan_adaptation',
    );
    assert.equal(adaptationCheck?.ok, true);
  } finally {
    registry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});



test('live DeepSeek adapts a search-then-read method and preserves task-specific dependencies', {
  skip: !enabled,
  timeout: 240_000,
}, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-deepseek-multistep-adaptation-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'current-report.md'),
    [
      '# Current weekly report',
      '汇总: 125',
      '明细: A 50, B 75',
      '统计窗口: 2026-12-01 至 2026-12-07',
      '验证标记: STARNIGHT-MULTISTEP-ADAPTATION-VERIFIED',
      '',
    ].join('\n'),
  );

  const project = openProject(root);
  const registry = createProjectExecutionServicesRegistry({
    processInstanceId: 'deepseek-live-multistep-adaptation-test',
  });
  try {
    const production = registry.get(root, project);
    const experience = {
      id: 'exp-verified-search-then-read-report',
      projectId: project.projectId,
      status: 'verified',
      currentVersion: 1,
      problem: '核查周报汇总数与明细不一致，并追溯当前报告来源。',
      causal: '先定位当前任务对应的报告，再读取该报告，才能核验汇总、明细和统计窗口。',
      strategy: {
        steps: [
          {
            id: 'search-weekly-report',
            objective: 'Locate the weekly report selected by the current task.',
            action: 'Search the current project documentation for the matching weekly report.',
            capability: 'repository.search',
            expectedOutputs: ['A matching weekly report location.'],
            verification: ['Search returns a non-empty report hit.'],
            dependsOn: [],
            evidenceRefs: ['tool_call:fixture-report-search'],
          },
          {
            id: 'read-weekly-report',
            objective: 'Read the report located by the verified search.',
            action: 'Read the selected weekly report and preserve its content hash.',
            capability: 'repository.read',
            expectedOutputs: ['Current report text and content hash.'],
            verification: ['The returned report path and content hash are present.'],
            dependsOn: ['search-weekly-report'],
            evidenceRefs: ['tool_call:fixture-report-read'],
          },
        ],
      },
      applicability: {
        runtimeMatch: {
          matchPhrases: ['排查周报汇总数与明细不一致'],
          excludedTerms: ['删除项目文件'],
        },
      },
    };
    assert.ok(experience.strategy.steps.every((step) => (
      !Object.hasOwn(step, 'tool') && !Object.hasOwn(step, 'toolName')
    )), 'The learned-style source Experience must contain abstract Capability IDs only.');
    const experienceService = {
      searchExperiences: () => [experience],
      store: { get: (id) => id === experience.id ? experience : null },
      recordUsage: () => {},
    };
    const experienceWorkPlanEngine = new ExperienceWorkPlanEngine({
      experienceService,
      evaluateApplicability: evaluateProjectExperienceApplicability,
      capabilityRuntime: production.capabilityRuntime,
      requireCapabilities: true,
    });
    const model = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
    const provider = createProvider({
      provider: 'deepseek',
      apiKey: process.env.DEEPSEEK_API_KEY,
      model,
      timeoutMs: 120_000,
    });
    const runtime = new AgentRuntime({
      db: project.db,
      projectId: project.projectId,
      toolRuntime: production.toolRuntime,
      experienceService,
      experienceWorkPlanEngine,
      workPlanRuntime: production.workPlanRuntime,
      executionControl: production.executionControl,
      sessionLifecycle: production.sessionLifecycle,
      episodeRecorder: production.episodeRecorder,
      observationRecorder: production.observationRecorder,
    });

    const result = await runtime.run({
      question: [
        '请核查本周周报汇总数与明细不一致的问题。',
        '先搜索 docs 目录中本周周报，再读取匹配文件，核对汇总数、明细和统计窗口，并引用验证标记。',
        '这是只读操作，不要修改文件。',
      ].join('\n'),
      provider,
      model,
      useTools: true,
      workPlanTaskContext: {
        path: 'docs/current-report.md',
        filePath: 'docs/current-report.md',
        capabilityInputs: {
          'tool:file.search': { query: 'current-report.md', kind: 'name', glob: 'docs/*.md' },
          'tool:file.read': { path: 'docs/current-report.md' },
        },
      },
    });

    assert.equal(result.workPlanPlanning?.mode, 'experience_plan', JSON.stringify({
      planning: result.workPlanPlanning,
      answer: result.answer,
      verification: result.verification,
    }, null, 2));
    assert.equal(result.workPlanPlanning?.modelReview, true);
    assert.equal(result.workPlanPlanning?.decisions?.[0]?.selection, 'model_reviewed_adaptation');
    assert.equal(result.workPlan?.source?.adaptation?.reviewed, true);

    const mappings = result.workPlan?.source?.adaptation?.stepMappings ?? [];
    assert.ok(mappings.length >= 2, JSON.stringify(mappings));
    assert.equal(mappings.length, result.workPlan?.steps?.length);
    const searchStepIds = mappings
      .filter((mapping) => mapping.sourceStepId === 'search-weekly-report')
      .map((mapping) => mapping.adaptedStepId);
    const readStepIds = mappings
      .filter((mapping) => mapping.sourceStepId === 'read-weekly-report')
      .map((mapping) => mapping.adaptedStepId);
    assert.ok(searchStepIds.length > 0, JSON.stringify(mappings));
    assert.ok(readStepIds.length > 0, JSON.stringify(mappings));
    for (const readStepId of readStepIds) {
      const adaptedStep = result.workPlan.steps.find((step) => step.id === readStepId);
      assert.ok(adaptedStep, readStepId);
      for (const searchStepId of searchStepIds) {
        assert.ok(adaptedStep.dependsOn.includes(searchStepId), JSON.stringify({
          readStepId,
          searchStepId,
          dependsOn: adaptedStep.dependsOn,
          mappings,
        }));
      }
    }

    const requiredChecks = result.workPlan?.source?.adaptation?.requiredChecks ?? [];
    const searchCheck = requiredChecks.find((check) => check.type === 'file_search_nonempty');
    const readCheck = requiredChecks.find((check) => check.type === 'file_read_current_task_input');
    assert.ok(searchCheck?.reason, JSON.stringify(requiredChecks));
    assert.ok(searchStepIds.includes(searchCheck.stepId), JSON.stringify({ searchCheck, searchStepIds }));
    assert.ok(readCheck?.reason, JSON.stringify(requiredChecks));
    assert.ok(readStepIds.includes(readCheck.stepId), JSON.stringify({ readCheck, readStepIds }));
    for (const stepId of searchStepIds) {
      const step = result.workPlan.steps.find((item) => item.id === stepId);
      assert.equal(step?.operationRef?.toolName, 'file.search', JSON.stringify(step));
    }
    for (const stepId of readStepIds) {
      const step = result.workPlan.steps.find((item) => item.id === stepId);
      assert.equal(step?.operationRef?.toolName, 'file.read', JSON.stringify(step));
    }
    assert.equal(result.workPlanExecution?.status, 'succeeded', JSON.stringify({
      execution: result.workPlanExecution,
      planning: result.workPlanPlanning,
      mappings,
    }, null, 2));
    assert.equal(result.workPlanExecution?.adaptationVerification?.passed, true);
    assert.ok(result.workPlanExecution?.adaptationVerification?.evidence?.length > 0);
    assert.ok(result.workPlanExecution?.results?.length >= 2);
    assert.ok(result.workPlanExecution.results.every((step) => step.status === 'verified'));
    assert.equal(result.agentStatus, 'done');
    assert.equal(result.verification?.status, 'verified');
    assert.ok(result.answer.includes('STARNIGHT-MULTISTEP-ADAPTATION-VERIFIED'));
    assert.ok(result.answer.includes('125'));
    assert.ok(result.answer.includes('A 50'));
    assert.ok(result.answer.includes('2026-12-01'));
    const adaptationCheck = result.verification?.technical?.checks?.find(
      (check) => check.name === 'work_plan_adaptation',
    );
    assert.equal(adaptationCheck?.ok, true);
  } finally {
    registry.closeAll();
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
