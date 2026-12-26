import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createProjectStore } from '../src/core/project-store.js';
import { createDefaultRouter } from '../src/core/model-router.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { READ_ONLY_TOOL_DEFINITIONS } from '../src/core/tool-catalog.js';
import { bindVerifiedReadEvidenceToSteps, runWorkPlanBenchmark } from '../src/core/experience-work-plan-benchmark.js';
import { verifyReadBundle } from '../src/core/experience-work-plan-verifier.js';

const MODEL = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const REPEATS = Number(process.env.STARTNIGHT_WORK_PLAN_REPEATS || 1);
const TOOL_BUDGET = { maxSteps: 12, maxToolCalls: 24 };

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function makeEvidenceReadCases() {
  return [1, 2, 3, 4, 5].map((count) => {
    const difficulty = 'D' + count;
    const paths = Array.from({ length: count }, (_, index) => (
      'docs/evidence/' + difficulty.toLowerCase() + '/item-' + String(index + 1).padStart(2, '0') + '.md'
    ));
    const expected = paths.map((file, index) => ({
      path: file,
      marker: 'STARNIGHT-' + difficulty + '-SOURCE-' + (index + 1) + '-VERIFIED',
      requiredTerms: ['STARNIGHT-' + difficulty + '-SOURCE-' + (index + 1) + '-VERIFIED'],
    }));
    const phrase = 'inspect ' + difficulty.toLowerCase() + ' evidence bundle';
    const task = [
      'Please ' + phrase + ' ' + difficulty + '.',
      'The source manifest for this task is: ' + paths.join(', ') + '.',
      'Read every listed source file, ignore all unlisted files, and return each exact verification marker with its source path.',
      'The manifest is part of the task input for both benchmark arms. Do not perform file discovery; this benchmark measures plan execution and verification after the source inventory is known.',
      'This is a read-only inspection.',
    ].join('\n');
    const steps = expected.map((item, index) => ({
      id: 'read-' + (index + 1),
      objective: 'Read the source file assigned to this step',
      action: 'Read the assigned source file and preserve its content hash',
      expectedOutputs: ['Source text and content hash'],
      verification: ['The read result contains a content hash'],
      risk: 'Read-only access within the current project scope',
      failureHandling: 'Stop the plan and preserve the failed read evidence',
    }));
    const taskContext = {
      capabilityInputs: {
        'tool:file.read': {
          byStep: Object.fromEntries(steps.map((step, index) => [
            step.id,
            { path: expected[index].path, maxBytes: 65536 },
          ])),
        },
      },
    };
    return {
      id: 'work-plan-' + difficulty.toLowerCase(),
      difficulty,
      family: 'multi-file-evidence-read',
      task,
      phrase,
      paths,
      expected,
      steps,
      taskContext,
      experienceMeta: {
        title: 'Verified ' + difficulty + ' evidence bundle read sequence',
        summary: phrase + '; read each named source file in sequence and verify its content hash and unique marker.',
        causal: 'A shared source manifest and ordered read operations avoid repeated planning.',
        claim: 'Read each named source file in a fixed order and require its content hash and target marker before reporting completion.',
      },
      verify: async ({ result }) => verifyReadBundle({ result, expected }),
    };
  });
}

function makeSymbolAuditCases() {
  return [1, 2, 3, 4, 5].map((count) => {
    const difficulty = 'D' + count;
    const directory = 'src/flags/' + difficulty.toLowerCase();
    const paths = Array.from({ length: count }, (_, index) => (
      directory + '/flag-' + String(index + 1).padStart(2, '0') + '.js'
    ));
    const expected = paths.map((file, index) => {
      const symbol = 'ENABLED_' + difficulty + '_FLAG_' + (index + 1);
      const marker = 'STARNIGHT-' + difficulty + '-SYMBOL-' + (index + 1) + '-VERIFIED';
      return { path: file, symbol, marker, requiredTerms: [symbol, marker] };
    });
    const phrase = 'audit ' + difficulty.toLowerCase() + ' enabled flag symbols';
    const task = [
      'Please ' + phrase + ' ' + difficulty + '.',
      'The verified candidate source manifest for this task is: ' + paths.join(', ') + '.',
      'Read every listed source file, ignore all unlisted files, and return the exact ENABLED_' + difficulty + '_FLAG_ identifier, its verification marker, and its source path.',
      'The manifest is part of the task input for both benchmark arms. Do not perform file discovery; this benchmark measures plan execution and verification after the source inventory is known.',
      'This is a read-only inspection.',
    ].join('\n');
    const steps = expected.map((item, index) => ({
        id: 'read-' + (index + 1),
        objective: 'Read the source file assigned to this step',
        action: 'Read the assigned source file and preserve its content hash',
          expectedOutputs: ['Source text and content hash'],
        verification: ['The read result contains a content hash'],
        risk: 'Read-only access within the current project scope',
        failureHandling: 'Stop the plan and preserve the failed read evidence',
      }));
    const taskContext = {
      capabilityInputs: {
        'tool:file.read': {
          byStep: Object.fromEntries(expected.map((item, index) => [
            'read-' + (index + 1),
            { path: item.path, maxBytes: 65536 },
          ])),
        },
      },
    };
    return {
      id: 'symbol-audit-' + difficulty.toLowerCase(),
      difficulty,
      family: 'code-symbol-audit',
      task,
      phrase,
      paths,
      expected,
      steps,
      taskContext,
      experienceMeta: {
        title: 'Verified ' + difficulty + ' enabled flag symbol audit sequence',
        summary: phrase + '; read each file in the shared source manifest and verify its content hash, identifier and unique marker.',
        causal: 'A shared source manifest plus ordered file reads avoids repeated planning and decoy churn.',
        claim: 'Read each file in the shared source manifest in fixed order and require its content hash, identifier and target marker before reporting completion.',
      },
      verify: async ({ result }) => verifyReadBundle({ result, expected }),
    };
  });
}

function makeCases() {
  return [...makeEvidenceReadCases(), ...makeSymbolAuditCases()];
}

function createTrackedProvider(router, route) {
  const client = router.create(route, { timeoutMs: 120_000 }).client;
  const stats = {
    modelCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    servedModels: new Set(),
  };
  const provider = Object.create(client);
  provider.generateToolTurn = async (args) => {
    stats.modelCalls += 1;
    const turn = await client.generateToolTurn(args);
    const usage = turn?.usage ?? {};
    if (typeof usage.model !== 'string' || !usage.model.trim()) {
      throw new Error('Provider response omitted the served model identity.');
    }
    const servedModel = usage.model.trim();
    stats.servedModels.add(servedModel);
    if (servedModel !== route.model) {
      throw new Error('Served model mismatch: requested ' + route.model + ', received ' + servedModel);
    }
    stats.inputTokens += Number.isFinite(Number(usage.inputTokens)) ? Number(usage.inputTokens) : 0;
    stats.outputTokens += Number.isFinite(Number(usage.outputTokens)) ? Number(usage.outputTokens) : 0;
    return turn;
  };
  return { provider, stats, getRetries: () => Number(client.stats?.retries ?? 0) };
}

function createAgent(services, treatment) {
  return new AgentRuntime({
    db: services.experienceStore.db,
    projectId: services.experienceStore.projectId,
    toolRuntime: services.toolRuntime,
    executionControl: services.executionControl,
    sessionLifecycle: services.sessionLifecycle,
    observationRecorder: services.observationRecorder,
    episodeRecorder: services.episodeRecorder,
    rootWorkflowService: services.rootWorkflowService,
    messageBus: services.messageBus,
    experienceService: treatment ? services.experienceService : null,
    experienceWorkPlanEngine: treatment ? services.experienceWorkPlanEngine : null,
    workPlanRuntime: treatment ? services.workPlanRuntime : null,
    settlementMode: 'automatic',
  });
}

async function runAgent(services, { treatment, router, route, testCase }) {
  const tracked = createTrackedProvider(router, route);
  const agent = createAgent(services, treatment);
  const runOptions = {
    question: testCase.task,
    provider: tracked.provider,
    model: route.model,
    role: 'query',
    useTools: true,
    toolBudget: TOOL_BUDGET,
  };
  if (treatment) {
    runOptions.workPlanTaskContext = {
      ...testCase.taskContext,
      projectId: services.experienceStore.projectId,
    };
  }
  const result = await agent.run(runOptions);
  const toolResults = result.workPlanExecution
    ? (result.workPlanExecution.results ?? []).map((item) => item.result).filter(Boolean)
    : (result.toolResults ?? []);
  if (tracked.stats.modelCalls > 0
    && tracked.stats.inputTokens + tracked.stats.outputTokens <= 0) {
    throw new Error('Provider usage omitted token counts; refusing an unmeasurable benchmark run.');
  }
  return {
    raw: result,
    modelCalls: tracked.stats.modelCalls,
    inputTokens: tracked.stats.inputTokens,
    outputTokens: tracked.stats.outputTokens,
    servedModels: [...tracked.stats.servedModels],
    toolCalls: Number(result.used?.toolCalls ?? 0),
    retries: tracked.getRetries(),
    toolResults,
  };
}

function prepareWorkspace(root, testCase) {
  if (testCase.family === 'code-symbol-audit') {
    prepareSymbolAuditWorkspace(root, testCase);
    return;
  }
  for (const item of testCase.expected) {
    const absolute = path.join(root, item.path);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const fillerCount = Number(testCase.difficulty.slice(1)) * 30;
    const filler = Array.from({ length: fillerCount }, (_, line) => (
      'Reference note ' + (line + 1) + ': corroborating context for ' + testCase.difficulty
      + ' evidence collection; this is not the verification marker.'
    ));
    writeFileSync(absolute, [
      '---',
      'record_type: source',
      '---',
      '# ' + item.path,
      '',
      'Difficulty: ' + testCase.difficulty,
      ...filler,
      'This file is immutable benchmark evidence.',
      'Verification marker: ' + item.marker,
      '',
    ].join('\n'));
  }
  const decoyCount = Number(testCase.difficulty.slice(1)) * 12;
  const evidenceRoot = path.join(root, 'docs', 'evidence', testCase.difficulty.toLowerCase());
  mkdirSync(evidenceRoot, { recursive: true });
  for (let index = 0; index < decoyCount; index += 1) {
    writeFileSync(path.join(evidenceRoot, 'attachment-' + String(index + 1).padStart(3, '0') + '.md'), [
      '---',
      'record_type: decoy',
      '---',
      '# Decoy evidence',
      'Near-match marker: STARNIGHT-' + testCase.difficulty + '-DECOY-' + (index + 1),
      'This is not a target source.',
    ].join('\n'));
  }
}

function prepareSymbolAuditWorkspace(root, testCase) {
  const level = Number(testCase.difficulty.slice(1));
  const directory = path.dirname(testCase.expected[0].path);
  const directoryAbsolute = path.join(root, directory);
  mkdirSync(directoryAbsolute, { recursive: true });
  for (const item of testCase.expected) {
    const absolute = path.join(root, item.path);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const fillerCount = level * 30;
    const filler = Array.from({ length: fillerCount }, (_, line) => (
      '// Reference note ' + (line + 1) + ': corroborating context for '
      + testCase.difficulty + ' flag audit; this is not a target definition.'
    ));
    writeFileSync(absolute, [
      '// ' + item.path,
      '// Difficulty: ' + testCase.difficulty,
      ...filler,
      'export const ' + item.symbol + ' = \'' + item.marker + '\';',
      '// Verification marker: ' + item.marker,
      '',
    ].join('\n'));
  }
  const decoyCount = level * 12;
  for (let index = 0; index < decoyCount; index += 1) {
    const decoyIndex = index + 1;
    writeFileSync(path.join(directoryAbsolute, 'decoy-' + String(decoyIndex).padStart(3, '0') + '.js'), [
      '// Decoy flag definition; not a target source.',
      'export const DECOY_' + testCase.difficulty + '_FLAG_' + decoyIndex
        + ' = \'STARNIGHT-' + testCase.difficulty + '-DECOY-' + decoyIndex + '\';',
      '',
    ].join('\n'));
  }
}

async function seedVerifiedExperience(services, testCase, seedResult) {
  const result = seedResult.raw;
  assert(result.agentRunId, testCase.id + ': seed run did not persist an AgentRun.');
  const assessment = await testCase.verify({
    result: { ...result, toolResults: seedResult.toolResults },
  });
  if (!assessment.passed) {
    const toolDiagnostics = (seedResult.toolResults ?? []).map((item) => ({
      tool: item?.tool ?? null,
      status: item?.status ?? null,
      callId: item?.callId ?? null,
      path: item?.data?.content?.path ?? item?.input?.path ?? null,
      contentHashPresent: Boolean(item?.data?.content?.contentHash),
      error: typeof item?.error?.message === 'string'
        ? item.error.message.slice(0, 300)
        : typeof item?.error === 'string' ? item.error.slice(0, 300) : null,
    }));
    const diagnostic = {
      caseId: testCase.id,
      phase: 'seed-independent-verification',
      passed: assessment.passed,
      failureType: assessment.failureType ?? null,
      failureDetails: assessment.failureDetails ?? null,
      missingPaths: assessment.missingPaths ?? [],
      evidence: assessment.evidence ?? [],
      modelCalls: seedResult.modelCalls,
      toolCalls: seedResult.toolCalls,
      budgetUsage: result.used ?? null,
      agentRunStatus: result.status ?? null,
      answerPreview: String(result.answer ?? result.text ?? '').slice(0, 1600),
      toolResults: toolDiagnostics,
    };
    throw new Error(
      testCase.id + ': real DeepSeek seed run failed independent verification. Diagnostics: '
      + JSON.stringify(diagnostic, null, 2),
    );
  }
  assert(result.episodeId, testCase.id + ': seed run did not produce an immutable Episode.');
  assert(assessment.evidenceRefs.length, testCase.id + ': seed Episode has no tool-call evidence.');
  const episodeRow = services.experienceStore.db.prepare(`
    SELECT snapshot_json FROM experience_episodes
    WHERE id = ? AND project_id = ?
  `).get(result.episodeId, services.experienceStore.projectId);
  assert(episodeRow?.snapshot_json, testCase.id + ': seed Episode snapshot is unavailable.');
  const episodeSnapshot = JSON.parse(episodeRow.snapshot_json);
  const successfulEpisodeCallIds = new Set((Array.isArray(episodeSnapshot.toolCalls)
    ? episodeSnapshot.toolCalls : [])
    .filter((call) => call?.id && String(call.status ?? '').toLowerCase() === 'succeeded')
    .map((call) => String(call.id)));
  const groundedSteps = bindVerifiedReadEvidenceToSteps({
    steps: testCase.steps,
    expected: testCase.expected,
    evidence: assessment.evidence,
  });
  assert(groundedSteps.every((step) => step.evidenceRefs.every((ref) => (
    successfulEpisodeCallIds.has(ref.slice('tool_call:'.length))
  ))), testCase.id + ': WorkPlan step evidence is not owned by its successful seed Episode.');
  const experienceMeta = testCase.experienceMeta ?? {};
  const claims = [{
    claimType: 'strategy',
    statement: experienceMeta.claim
      ?? 'Read each named source file in a fixed order and require its content hash and target marker before reporting completion.',
    evidenceRefs: ['agent_run:' + result.agentRunId, ...assessment.evidenceRefs],
    confidence: 1,
  }];
  const experience = services.experienceStore.create({
    title: experienceMeta.title ?? ('Verified ' + testCase.difficulty + ' evidence bundle read sequence'),
    summary: experienceMeta.summary
      ?? (testCase.phrase + '; read each named source file in sequence and verify its content hash and unique marker.'),
    problem: { statement: testCase.phrase },
    causal: {
      statement: experienceMeta.causal
        ?? 'Explicit file paths and ordered read operations avoid repeated discovery.',
    },
    strategy: { steps: groundedSteps },
    applicability: {
      runtimeMatch: {
        matchPhrases: [testCase.phrase],
        excludedTerms: ['delete', 'modify', 'write'],
      },
    },
    exclusions: { conditions: ['Any task requiring file mutation or network access'] },
    scope: 'project',
    status: 'candidate',
    sourceEpisodeIds: [result.episodeId],
    claims,
  });
  const verified = services.experienceStore.setStatus(experience.id, 'verified', {
    reason: 'Curated benchmark Experience independently checked against a real DeepSeek seed Episode.',
    evidenceRefs: ['agent_run:' + result.agentRunId, ...assessment.evidenceRefs],
    actor: 'benchmark-fixture-review',
  });
  assert(verified.status === 'verified', 'Curated benchmark Experience was not verified.');
  return {
    experienceId: verified.id,
    sourceEpisodeId: result.episodeId,
    seedAgentRunId: result.agentRunId,
    seedEvidenceRefs: assessment.evidenceRefs,
    seedEvidence: assessment.evidence,
    seedStepBindings: groundedSteps.map((step) => ({ id: step.id, capability: step.capability, evidenceRefs: step.evidenceRefs })),
    seedModelCalls: seedResult.modelCalls,
    seedToolCalls: seedResult.toolCalls,
    seedInputTokens: seedResult.inputTokens,
    seedOutputTokens: seedResult.outputTokens,
    seedTokens: seedResult.inputTokens + seedResult.outputTokens,
    seedRetries: seedResult.retries,
  };
}

async function createCaseEnvironment(testCase, router, route) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-' + testCase.id + '-'));
  prepareWorkspace(root, testCase);
  const projectStore = createProjectStore({
    processInstanceId: randomUUID(),
    singleInstanceOwned: true,
  });
  const project = projectStore.acquire(root);
  const registry = createProjectExecutionServicesRegistry();
  try {
    const services = registry.get(root, project);
    // This benchmark is intentionally read-only, even though the normal
    // project composition root also registers approved write tools.
    services.toolRuntime.allowWrite = false;
    services.toolRuntime.allowedTools = new Set(Object.keys(READ_ONLY_TOOL_DEFINITIONS));

    const seed = await runAgent(services, {
      treatment: false,
      router,
      route,
      testCase,
    });
    const seedExperience = await seedVerifiedExperience(services, testCase, seed);
    return { root, project, projectStore, registry, services, seedExperience };
  } catch (error) {
    registry.closeAll();
    projectStore.release(project);
    projectStore.closeAll();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw error;
  }
}

async function main() {
  assert(API_KEY, 'DEEPSEEK_API_KEY is required. No mock or fallback provider is allowed.');
  assert(Number.isInteger(REPEATS) && REPEATS >= 1 && REPEATS <= 10, 'STARTNIGHT_WORK_PLAN_REPEATS must be 1..10.');

  const router = createDefaultRouter({
    deepseekApiKey: API_KEY,
    deepseekModel: MODEL,
    localOnly: false,
  });
  const route = router.route({
    task: 'chat',
    provider: 'deepseek',
    model: MODEL,
    sensitivity: 'L1',
    confirmed: true,
    localOnly: false,
  });
  assert(route.provider === 'deepseek' && route.model === MODEL, 'DeepSeek route preflight mismatch.');

  const cases = makeCases();
  const environments = new Map();
  const seedEvidence = [];
  try {
    for (const testCase of cases) {
      const environment = await createCaseEnvironment(testCase, router, route);
      environments.set(testCase.id, environment);
      seedEvidence.push({ caseId: testCase.id, ...environment.seedExperience });
    }

    const runners = {
      C0_FULL_AGENT: async ({ testCase }) => {
        const environment = environments.get(testCase.id);
        const run = await runAgent(environment.services, {
          treatment: false,
          router,
          route,
          testCase,
        });
        assert(run.modelCalls > 0, testCase.id + ': C0 did not call the requested DeepSeek model.');
        assert(run.toolCalls > 0, testCase.id + ': C0 did not exercise ToolRuntime.');
        return {
          answer: run.raw.answer ?? run.raw.text ?? '',
          rawResult: run.raw,
          toolResults: run.toolResults,
          modelCalls: run.modelCalls,
          toolCalls: run.toolCalls,
          usage: {
            inputTokens: run.inputTokens,
            outputTokens: run.outputTokens,
            totalTokens: run.inputTokens + run.outputTokens,
          },
          servedModels: run.servedModels,
          experienceIdsUsed: [],
          planUsed: false,
          planSteps: 0,
          retries: run.retries,
        };
      },
      E1_EXPERIENCE_RUNTIME: async ({ testCase }) => {
        const environment = environments.get(testCase.id);
        const run = await runAgent(environment.services, {
          treatment: true,
          router,
          route,
          testCase,
        });
        const planUsed = run.raw.workPlanExecution?.status === 'succeeded'
          && Array.isArray(run.raw.experienceIdsUsed)
          && run.raw.experienceIdsUsed.length > 0;
        assert(planUsed, testCase.id + ': treatment did not execute its verified Experience WorkPlan.');
        assert(run.modelCalls === 0, testCase.id + ': E1 unexpectedly called the model during deterministic execution.');
        assert(Array.isArray(testCase.steps), testCase.id + ': benchmark case is missing its expected plan steps.');
        assert(Array.isArray(run.raw.workPlanExecution?.steps), testCase.id + ': E1 WorkPlan result is missing executed steps.');
        assert(run.toolCalls === testCase.steps.length, testCase.id + ': E1 ToolRuntime call count did not match plan steps.');
        return {
          answer: run.raw.answer ?? '',
          rawResult: run.raw,
          toolResults: run.toolResults,
          modelCalls: run.modelCalls,
          toolCalls: run.toolCalls,
          usage: {
            inputTokens: run.inputTokens,
            outputTokens: run.outputTokens,
            totalTokens: run.inputTokens + run.outputTokens,
          },
          servedModels: run.servedModels,
          experienceIdsUsed: run.raw.experienceIdsUsed,
          planUsed: true,
          planSteps: run.raw.workPlanExecution.steps.length,
          retries: run.retries,
        };
      },
    };

    const benchmarkCases = cases.map((testCase) => ({
      id: testCase.id,
      difficulty: testCase.difficulty,
      family: testCase.family,
      task: testCase.task,
      steps: testCase.steps,
      taskContext: testCase.taskContext,
      verify: async ({ result }) => {
        const assessment = await testCase.verify({ result: result.rawResult });
        return {
          passed: assessment.passed,
          evidenceRefs: assessment.evidenceRefs,
          evidence: assessment.evidence,
          failureType: assessment.failureType ?? null,
          failureDetails: assessment.failureDetails ?? null,
        };
      },
    }));

    const benchmark = await runWorkPlanBenchmark({
      cases: benchmarkCases,
      runners,
      repeats: REPEATS,
      baselineCommit: process.env.STARTNIGHT_WORK_PLAN_BASELINE_COMMIT ?? null,
      fixtureVersion: 'deepseek-curated-workplan-readonly-v2',
    });
    benchmark.provider = {
      requestedProvider: route.provider,
      requestedModel: route.model,
      servedModels: [...new Set(benchmark.records.flatMap((item) => item.servedModels))],
    };
    benchmark.seedEvidence = seedEvidence;
    const outputDir = path.join(
      process.cwd(),
      'docs',
      'validation',
      'experience-work-plan-deepseek-' + new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-'),
    );
    mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, 'results.json');
    writeFileSync(outputPath, JSON.stringify(benchmark, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({
      outputPath,
      provider: benchmark.provider,
      summaries: benchmark.summaries,
      byDifficulty: benchmark.byDifficulty,
      difficultyBenefit: benchmark.difficultyBenefit,
      acceptance: benchmark.acceptance,
    }, null, 2));
  } finally {
    for (const environment of environments.values()) {
      environment.registry.closeAll();
      environment.projectStore.release(environment.project);
      environment.projectStore.closeAll();
      rmSync(environment.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

main().catch((error) => {
  console.error(error?.stack ?? String(error));
  process.exitCode = 1;
});
