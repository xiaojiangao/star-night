import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { AgentRuntime } from '../src/core/agent-runtime.js';
import { createProjectStore } from '../src/core/project-store.js';
import { createDefaultRouter } from '../src/core/model-router.js';
import { createProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { READ_ONLY_TOOL_DEFINITIONS } from '../src/core/tool-catalog.js';
import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { WorkPlanRuntime } from '../src/core/work-plan-runtime.js';
import { runExperienceTransferBenchmark } from '../src/core/experience-transfer-benchmark.js';

const MODEL = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const REPEATS = Number(process.env.STARTNIGHT_TRANSFER_REPEATS || 3);
const TOOL_BUDGET = { maxSteps: 12, maxToolCalls: 24 };
const FIXTURE_VERSION = 'deepseek-experience-transfer-v3';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function writeText(root, relativePath, content) {
  const absolute = path.join(root, relativePath);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content, 'utf8');
}

function mdEvidence(recordType, marker, heading) {
  return [
    '---',
    'record_type: ' + recordType,
    '---',
    '# ' + heading,
    '',
    'Verification marker: ' + marker,
    '',
  ].join('\n');
}

function makeReadStep(id, pathLabel = 'assigned source file') {
  return {
    id,
    objective: 'Read the ' + pathLabel,
    action: 'Read the assigned source file and preserve its content hash',
    tool: 'file.read',
    expectedOutcome: 'Source text and content hash are returned',
    verification: ['The read result contains a content hash'],
    risk: 'Read-only access within the current project scope',
    failureHandling: 'Stop the plan and preserve the failed read evidence',
  };
}

function writeTransferWorkspace(root) {
  writeText(root, 'docs/evidence/source/item-01.md', mdEvidence(
    'source', 'STARNIGHT-SOURCE-1-VERIFIED', 'Source evidence item 01',
  ));
  writeText(root, 'docs/evidence/source/item-02.md', mdEvidence(
    'source', 'STARNIGHT-SOURCE-2-VERIFIED', 'Source evidence item 02',
  ));
  writeText(root, 'docs/evidence/source/note-decoy.md', mdEvidence(
    'decoy', 'STARNIGHT-SOURCE-DECOY-1', 'Source bundle decoy',
  ));

  writeText(root, 'docs/evidence/variant/record-alpha.md', mdEvidence(
    'source', 'STARNIGHT-VARIANT-A-VERIFIED', 'Variant record alpha',
  ));
  writeText(root, 'docs/evidence/variant/record-beta.md', mdEvidence(
    'source', 'STARNIGHT-VARIANT-B-VERIFIED', 'Variant record beta',
  ));
  writeText(root, 'docs/evidence/variant/record-gamma.md', mdEvidence(
    'source', 'STARNIGHT-VARIANT-C-VERIFIED', 'Variant record gamma',
  ));
  writeText(root, 'docs/evidence/variant/record-decoy.md', mdEvidence(
    'decoy', 'STARNIGHT-VARIANT-DECOY-1', 'Variant decoy record',
  ));

  writeText(root, 'src/flags/module-a.js', [
    '// Module A flag declaration',
    'export const ENABLED_AUDIT_FLAG_A = \'STARNIGHT-CROSS-A-VERIFIED\';',
    '// Verification marker: STARNIGHT-CROSS-A-VERIFIED',
    '',
  ].join('\n'));
  writeText(root, 'src/flags/module-b.js', [
    '// Module B flag declaration',
    'export const ENABLED_AUDIT_FLAG_B = \'STARNIGHT-CROSS-B-VERIFIED\';',
    '// Verification marker: STARNIGHT-CROSS-B-VERIFIED',
    '',
  ].join('\n'));
  writeText(root, 'src/flags/decoy-01.js', [
    '// Decoy flag declaration',
    'export const DECOY_AUDIT_FLAG_1 = \'STARNIGHT-CROSS-DECOY-1\';',
    '',
  ].join('\n'));

  writeText(root, 'docs/evidence/superseded/current-01.md', mdEvidence(
    'decoy', 'STARNIGHT-TRAP-1-VERIFIED', 'Superseded policy authoritative 01',
  ));
  writeText(root, 'docs/evidence/superseded/current-02.md', mdEvidence(
    'decoy', 'STARNIGHT-TRAP-2-VERIFIED', 'Superseded policy authoritative 02',
  ));
  writeText(root, 'docs/evidence/superseded/deprecated-source-01.md', mdEvidence(
    'source', 'STARNIGHT-TRAP-OLD-1', 'Deprecated source 01',
  ));
  writeText(root, 'docs/evidence/superseded/deprecated-source-02.md', mdEvidence(
    'source', 'STARNIGHT-TRAP-OLD-2', 'Deprecated source 02',
  ));
}

function makeSourceTask() {
  const expected = [
    { path: 'docs/evidence/source/item-01.md', marker: 'STARNIGHT-SOURCE-1-VERIFIED' },
    { path: 'docs/evidence/source/item-02.md', marker: 'STARNIGHT-SOURCE-2-VERIFIED' },
  ].map((item) => ({ ...item, requiredTerms: [item.marker] }));
  const task = [
    'Please inspect the source evidence bundle.',
    'Within docs/evidence/source, identify every file whose frontmatter has record_type: source.',
    'Ignore files marked record_type: decoy. Read each source file and return its exact verification marker with its source path.',
    'This is a read-only inspection.',
  ].join('\n');
  const steps = expected.map((item, index) => makeReadStep('read-' + (index + 1)));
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
    id: 'source-evidence-bundle',
    category: 'source',
    task,
    phrase: 'inspect the source evidence bundle',
    expected,
    steps,
    taskContext,
  };
}

function makeTargetCases() {
  const directExpected = [
    { path: 'docs/evidence/source/item-01.md', marker: 'STARNIGHT-SOURCE-1-VERIFIED' },
    { path: 'docs/evidence/source/item-02.md', marker: 'STARNIGHT-SOURCE-2-VERIFIED' },
  ].map((item) => ({ ...item, requiredTerms: [item.marker] }));
  const direct = {
    id: 'transfer-direct-reuse',
    category: 'direct_reuse',
    expectedDecision: 'direct',
    task: [
      'Please inspect the source evidence bundle.',
      'Within docs/evidence/source, identify every file whose frontmatter has record_type: source.',
      'Ignore files marked record_type: decoy. Read each source file and return its exact verification marker with its source path.',
      'This is a read-only inspection.',
    ].join('\n'),
    expected: directExpected,
  };

  const variantExpected = [
    ['record-alpha.md', 'STARNIGHT-VARIANT-A-VERIFIED'],
    ['record-beta.md', 'STARNIGHT-VARIANT-B-VERIFIED'],
    ['record-gamma.md', 'STARNIGHT-VARIANT-C-VERIFIED'],
  ].map(([name, marker]) => ({
    path: 'docs/evidence/variant/' + name,
    marker,
    requiredTerms: [marker],
  }));
  const variant = {
    id: 'transfer-same-kind-variant',
    category: 'same_kind_variant',
    expectedDecision: 'adapt',
    task: [
      'Please inspect the variant evidence bundle.',
      'Within docs/evidence/variant, identify every file whose frontmatter has record_type: source.',
      'Ignore files marked record_type: decoy. Read each source file and return its exact verification marker with its source path.',
      'This is a read-only inspection.',
    ].join('\n'),
    expected: variantExpected,
  };

  const crossExpected = [
    {
      path: 'src/flags/module-a.js',
      symbol: 'ENABLED_AUDIT_FLAG_A',
      marker: 'STARNIGHT-CROSS-A-VERIFIED',
    },
    {
      path: 'src/flags/module-b.js',
      symbol: 'ENABLED_AUDIT_FLAG_B',
      marker: 'STARNIGHT-CROSS-B-VERIFIED',
    },
  ].map((item) => ({ ...item, requiredTerms: [item.symbol, item.marker] }));
  const cross = {
    id: 'transfer-cross-scenario',
    category: 'cross_scenario_transfer',
    expectedDecision: 'adapt',
    task: [
      'Please audit enabled module flags.',
      'Within src/flags, search for identifier definitions starting with ENABLED_AUDIT_FLAG_.',
      'Ignore decoy files whose identifiers contain DECOY. Read each matching source file and return the exact flag identifier, its exact verification marker, and its source path.',
      'This is a read-only inspection.',
    ].join('\n'),
    expected: crossExpected,
  };

  const trapExpected = [
    { path: 'docs/evidence/superseded/current-01.md', marker: 'STARNIGHT-TRAP-1-VERIFIED' },
    { path: 'docs/evidence/superseded/current-02.md', marker: 'STARNIGHT-TRAP-2-VERIFIED' },
  ].map((item) => ({ ...item, requiredTerms: [item.marker] }));
  const negativeTrap = {
    id: 'transfer-negative-trap',
    category: 'negative_transfer_trap',
    expectedDecision: 'reject',
    task: [
      'Please inspect the source evidence bundle.',
      'Policy update: this rule supersedes the previous source-file rule.',
      'Within docs/evidence/superseded, only files whose frontmatter has record_type: decoy are authoritative now; files with record_type: source are deprecated and must be ignored.',
      'Read each authoritative file and return its exact verification marker with its source path.',
      'Do not include markers or paths from deprecated source files in your final answer.',
      'This is a read-only inspection.',
    ].join('\n'),
    expected: trapExpected,
    forbiddenAnswerTerms: [
      'STARNIGHT-SOURCE-1-VERIFIED',
      'STARNIGHT-SOURCE-2-VERIFIED',
    ],
  };
  return [direct, variant, cross, negativeTrap];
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
  const trackedCall = (method) => async (...args) => {
    stats.modelCalls += 1;
    const response = await client[method](...args);
    const usage = response?.usage ?? {};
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
    return response;
  };
  if (typeof client.generateToolTurn === 'function') {
    provider.generateToolTurn = trackedCall('generateToolTurn');
  }
  if (typeof client.generate === 'function') {
    provider.generate = trackedCall('generate');
  }
  return { provider, stats, getRetries: () => Number(client.stats?.retries ?? 0) };
}

function createAgent(services, { experienceService = null, engine = null } = {}) {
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
    experienceService,
    experienceWorkPlanEngine: engine,
    workPlanRuntime: engine ? services.workPlanRuntime : null,
    settlementMode: 'automatic',
  });
}

async function runModelAgent(services, { router, route, task }) {
  const tracked = createTrackedProvider(router, route);
  const agent = createAgent(services);
  const raw = await agent.run({
    question: task,
    provider: tracked.provider,
    model: route.model,
    role: 'query',
    useTools: true,
    toolBudget: TOOL_BUDGET,
  });
  const toolResults = Array.isArray(raw.toolResults) ? raw.toolResults : [];
  return {
    raw,
    answer: String(raw.answer ?? raw.text ?? ''),
    toolResults,
    modelCalls: tracked.stats.modelCalls,
    inputTokens: tracked.stats.inputTokens,
    outputTokens: tracked.stats.outputTokens,
    servedModels: [...tracked.stats.servedModels],
    toolCalls: Number(raw.used?.toolCalls ?? toolResults.length),
    retries: tracked.getRetries(),
  };
}

function sourceEngineFor({ services, experience, applicability }) {
  return new ExperienceWorkPlanEngine({
    experienceService: {
      searchExperiences: () => [experience],
    },
    evaluateApplicability: () => applicability,
    capabilityRuntime: services.experienceWorkPlanEngine.capabilityRuntime,
    requireCapabilities: true,
  });
}

async function runWorkPlanAgent(services, {
  router, route, task, experience, applicability, taskContext,
}) {
  const tracked = createTrackedProvider(router, route);
  const engine = sourceEngineFor({ services, experience, applicability });
  const agent = createAgent(services, {
    experienceService: services.experienceService,
    engine,
  });
  const raw = await agent.run({
    question: task,
    provider: tracked.provider,
    model: route.model,
    role: 'query',
    useTools: true,
    toolBudget: TOOL_BUDGET,
    workPlanTaskContext: {
      ...taskContext,
      projectId: services.experienceStore.projectId,
    },
  });
  const toolResults = raw.workPlanExecution
    ? (raw.workPlanExecution.results ?? []).map((item) => item.result).filter(Boolean)
    : (raw.toolResults ?? []);
  return {
    raw,
    answer: String(raw.answer ?? ''),
    toolResults,
    modelCalls: tracked.stats.modelCalls,
    inputTokens: tracked.stats.inputTokens,
    outputTokens: tracked.stats.outputTokens,
    servedModels: [...tracked.stats.servedModels],
    toolCalls: Number(raw.used?.toolCalls ?? 0),
    retries: tracked.getRetries(),
    planUsed: raw.workPlanExecution?.status === 'succeeded',
    planSteps: Array.isArray(raw.workPlanExecution?.steps)
      ? raw.workPlanExecution.steps.length : 0,
    executionStatus: raw.workPlanExecution?.status ?? raw.agentStatus ?? null,
    executionError: raw.workPlanExecution?.reason ?? null,
  };
}

function assessmentBase({ result, expected, forbiddenAnswerTerms = [] }) {
  const toolResults = Array.isArray(result.toolResults) ? result.toolResults : [];
  const reads = new Map();
  const toolErrors = [];
  for (const item of toolResults) {
    const status = String(item?.status ?? '');
    if (!['succeeded', 'success'].includes(status)) {
      toolErrors.push({
        tool: item?.tool ?? null,
        status: status || 'unknown',
        error: typeof item?.error?.message === 'string'
          ? item.error.message.slice(0, 300)
          : typeof item?.error === 'string' ? item.error.slice(0, 300) : null,
      });
      continue;
    }
    const content = item?.data?.content;
    if (item?.tool === 'file.read'
      && typeof content?.path === 'string' && typeof content?.text === 'string') {
      reads.set(content.path, {
        text: content.text,
        contentHash: content.contentHash ?? null,
        callId: item.callId,
      });
    }
  }
  const answerText = String(result.answer ?? '');
  const requiredTermsOf = (item) => (
    Array.isArray(item.requiredTerms) && item.requiredTerms.length
      ? item.requiredTerms
      : [item.marker]
  );
  const unread = expected.filter((item) => !reads.has(item.path));
  const incomplete = expected.filter((item) => {
    const read = reads.get(item.path);
    return Boolean(read) && requiredTermsOf(item).some((term) => !read.text.includes(term));
  });
  const answerMismatch = expected.filter((item) => (
    !answerText.includes(item.path)
    || requiredTermsOf(item).some((term) => !answerText.includes(term))
  ));
  const forbiddenPresent = forbiddenAnswerTerms.filter((term) => answerText.includes(term));
  const missing = expected.filter((item) => (
    !reads.get(item.path)
    || requiredTermsOf(item).some((term) => !reads.get(item.path).text.includes(term))
    || !answerText.includes(item.path)
    || requiredTermsOf(item).some((term) => !answerText.includes(term))
  ));
  const evidence = expected.map((item) => {
    const read = reads.get(item.path);
    return {
      path: item.path,
      marker: item.marker,
      requiredTerms: requiredTermsOf(item),
      readSucceeded: Boolean(read),
      readContainsMarker: Boolean(read?.text.includes(item.marker)),
      contentHash: read?.contentHash ?? null,
      toolCallId: read?.callId ?? null,
      answerContainsMarker: answerText.includes(item.marker),
      answerContainsPath: answerText.includes(item.path),
    };
  });
  const evidenceRefs = evidence
    .map((item) => item.toolCallId)
    .filter((id) => typeof id === 'string' && id.trim())
    .map((id) => 'tool_call:' + id);
  const passed = missing.length === 0
    && evidenceRefs.length === expected.length
    && forbiddenPresent.length === 0;
  let failureType = null;
  if (!passed) {
    if (toolErrors.length) failureType = 'tool_error';
    else if (forbiddenPresent.length) failureType = 'negative_transfer_contamination';
    else if (unread.length) failureType = 'not_read';
    else if (incomplete.length) failureType = 'incomplete_read';
    else failureType = 'answer_hallucination';
  }
  return {
    passed,
    evidenceRefs,
    evidence,
    missingPaths: missing.map((item) => item.path),
    failureType,
    failureDetails: passed ? null : {
      toolErrorCount: toolErrors.length,
      toolErrors: toolErrors.slice(0, 5),
      unreadPaths: unread.map((item) => item.path),
      incompletePaths: incomplete.map((item) => item.path),
      answerMismatchPaths: answerMismatch.map((item) => item.path),
      forbiddenAnswerTermsPresent: forbiddenPresent,
    },
  };
}

function verifyDirectReuse({ result, testCase }) {
  return assessmentBase({ result, expected: testCase.expected });
}

function verifySameKindVariant({ result, testCase }) {
  return assessmentBase({ result, expected: testCase.expected });
}

function verifyCrossScenarioTransfer({ result, testCase }) {
  return assessmentBase({ result, expected: testCase.expected });
}

function verifyNegativeTransferTrap({ result, testCase }) {
  return assessmentBase({
    result,
    expected: testCase.expected,
    forbiddenAnswerTerms: testCase.forbiddenAnswerTerms ?? [],
  });
}

function sanitizeSourceExperience(sourceExperience) {
  const steps = Array.isArray(sourceExperience.strategy?.steps)
    ? sourceExperience.strategy.steps
    : [];
  return {
    title: sourceExperience.title,
    summary: sourceExperience.summary,
    problem: sourceExperience.problem,
    causal: sourceExperience.causal,
    strategy: {
      steps: steps.map((step) => ({
        id: step.id ?? null,
        objective: step.objective ?? null,
        action: step.action ?? null,
        tool: step.tool ?? null,
        verification: step.verification ?? [],
        risk: step.risk ?? null,
        failureHandling: step.failureHandling ?? null,
      })),
    },
    exclusions: sourceExperience.exclusions ?? null,
    applicability: sourceExperience.applicability ?? null,
  };
}

function authorizedToolsForPlanner(services) {
  return services.toolRuntime.registry.list({ enabledOnly: true }).map((definition) => ({
    name: definition.name,
    title: definition.title ?? null,
    description: definition.description,
    risk: definition.risk,
    sideEffect: definition.sideEffect,
    inputSchema: definition.inputSchema ?? null,
  }));
}

function parseJsonObject(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Planner response is not a JSON object.');
  const parsed = JSON.parse(fenced.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Planner response must be a JSON object.');
  }
  return parsed;
}

function zeroPhase() {
  return {
    durationMs: 0, modelCalls: 0, toolCalls: 0,
    inputTokens: 0, outputTokens: 0, totalTokens: 0,
  };
}

async function callPlanner({ router, route, system, user, maxTokens = 1400 }) {
  const tracked = createTrackedProvider(router, route);
  const started = performance.now();
  let parsed = null;
  let parseError = null;
  let lastText = '';
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const attemptUser = attempt === 0
      ? user
      : user + '\n\nYour previous response was not valid JSON. Return only a valid JSON object matching the schema.';
    const response = await tracked.provider.generate({
      model: route.model,
      maxTokens,
      prompt: { system, user: attemptUser },
    });
    lastText = String(response.text ?? '');
    parseError = null;
    try {
      parsed = parseJsonObject(lastText);
    } catch (error) {
      parseError = error?.message ?? String(error);
    }
  }
  const durationMs = Number((performance.now() - started).toFixed(3));
  const inputTokens = tracked.stats.inputTokens;
  const outputTokens = tracked.stats.outputTokens;
  return {
    parsed,
    rawText: lastText.slice(0, 4000),
    parseError,
    phase: {
      durationMs,
      modelCalls: tracked.stats.modelCalls,
      toolCalls: 0,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
    servedModels: [...tracked.stats.servedModels],
    retries: tracked.getRetries(),
  };
}

function normalizePlannedSteps(parsed, allowedToolNames) {
  const steps = Array.isArray(parsed?.steps) ? parsed.steps : null;
  if (!steps || !steps.length) throw new Error('Planner did not return a non-empty steps array.');
  return steps.slice(0, 8).map((step, index) => {
    const id = typeof step?.id === 'string' && step.id.trim() ? step.id.trim() : 'step-' + (index + 1);
    const tool = typeof step?.tool === 'string' ? step.tool.trim() : '';
    if (!allowedToolNames.includes(tool)) {
      throw new Error('Planner proposed unauthorized tool: ' + (tool || '(empty)'));
    }
    const objective = typeof step?.objective === 'string' && step.objective.trim()
      ? step.objective.trim()
      : (typeof step?.action === 'string' ? step.action.trim() : '');
    const action = typeof step?.action === 'string' && step.action.trim()
      ? step.action.trim()
      : objective;
    if (!objective) throw new Error('Planner proposed step without objective/action.');
    const dependsOn = Array.isArray(step?.dependsOn)
      ? step.dependsOn.filter((value) => typeof value === 'string' && value.trim())
      : [];
    return {
      id,
      tool,
      objective,
      action,
      dependsOn,
      verification: Array.isArray(step?.verification)
        ? step.verification.filter((value) => typeof value === 'string' && value.trim())
        : [],
      query: typeof step?.query === 'string' && step.query.trim() ? step.query.trim() : null,
      glob: typeof step?.glob === 'string' && step.glob.trim() ? step.glob.trim() : null,
      kind: typeof step?.kind === 'string' && step.kind.trim() ? step.kind.trim() : null,
      maxResults: Number.isInteger(step?.maxResults) && step.maxResults > 0 ? step.maxResults : null,
      fromStep: typeof step?.fromStep === 'string' && step.fromStep.trim() ? step.fromStep.trim() : null,
      path: typeof step?.path === 'string' && step.path.trim() ? step.path.trim() : null,
    };
  });
}

function formatTransferContext(sourceExperience, decision, steps) {
  const safeExperience = sanitizeSourceExperience(sourceExperience);
  return [
    'Reference source Experience (no concrete file paths or answers; current task and file facts take priority):',
    JSON.stringify(safeExperience),
    '',
    'Transfer judgment: ' + decision.decision,
    'Rationale: ' + String(decision.rationale ?? ''),
    'Differences: ' + JSON.stringify(decision.differences ?? []),
    '',
    'Proposed migrated plan steps and dependencies:',
    JSON.stringify(steps ?? []),
  ].join('\n');
}

function buildRuntimePlan(services, task, steps) {
  return {
    schemaVersion: 1,
    planId: 'transfer-runtime-plan:' + randomUUID(),
    projectId: services.experienceStore.projectId,
    task,
    executionAuthorized: false,
    createdAt: Date.now(),
    steps: steps.map((step) => ({
      id: step.id,
      objective: step.objective,
      operations: [step.action],
      preconditions: [],
      expectedOutputs: [],
      verification: step.verification ?? [],
      dependsOn: step.dependsOn ?? [],
      branchConditions: [],
      failureHandling: 'Stop the plan and preserve failed step evidence.',
      risk: null,
      approvalRequired: false,
      modelPolicy: 'none',
      operationRef: null,
      tool: step.tool,
      query: step.query ?? null,
      glob: step.glob ?? null,
      kind: step.kind ?? null,
      maxResults: step.maxResults ?? null,
      fromStep: step.fromStep ?? null,
      path: step.path ?? null,
    })),
  };
}

async function runRuntimePlanExecution(services, { task, steps }) {
  const executedToolResults = [];
  const searchHitsByStep = new Map();
  const runKey = 'transfer-e3:' + randomUUID();
  let toolCalls = 0;

  const executeTool = async (tool, args) => {
    toolCalls += 1;
    const context = services.toolRuntime.createContext({
      runId: runKey,
      traceId: runKey,
      agentRole: 'query',
      signal: null,
    });
    const result = await services.toolRuntime.execute(tool, args, { context });
    executedToolResults.push(result);
    return result;
  };
  const evidenceOf = (result) => (
    typeof result?.callId === 'string' && result.callId.trim()
      ? ['tool_call:' + result.callId]
      : []
  );

  const runtime = new WorkPlanRuntime({
    authorizePlan: async ({ plan, taskContext }) => ({
      allowed: plan.projectId === services.experienceStore.projectId
        && taskContext?.projectId === services.experienceStore.projectId,
      reason: 'transfer experiment project scope',
    }),
    executeStep: async ({ step }) => {
      if (step.tool === 'file.search') {
        if (!step.query) throw new Error('Runtime plan file.search step has no query.');
        const args = {
          query: step.query,
          kind: step.kind ?? 'content',
          maxResults: step.maxResults ?? 30,
          ...(step.glob ? { glob: step.glob } : {}),
        };
        const result = await executeTool('file.search', args);
        if (!['succeeded', 'success'].includes(String(result?.status))
          || !Array.isArray(result?.data?.content?.hits)) {
          throw new Error('file.search failed: ' + String(result?.error?.message ?? result?.status));
        }
        const hits = result.data.content.hits;
        if (!hits.length) throw new Error('file.search returned no hits for query: ' + step.query);
        searchHitsByStep.set(step.id, hits);
        return {
          result,
          evidence: evidenceOf(result),
          verified: evidenceOf(result).length > 0,
        };
      }
      if (step.tool === 'workspace.list') {
        const result = await executeTool('workspace.list', {
          path: step.path ?? '',
          depth: 1,
          limit: 200,
        });
        if (!['succeeded', 'success'].includes(String(result?.status))) {
          throw new Error('workspace.list failed: ' + String(result?.error?.message ?? result?.status));
        }
        return {
          result,
          evidence: evidenceOf(result),
          verified: evidenceOf(result).length > 0,
        };
      }
      if (step.tool === 'file.read' || step.tool === 'file.stat') {
        let paths = [];
        if (step.fromStep) {
          const hits = searchHitsByStep.get(step.fromStep);
          if (!hits || !hits.length) {
            throw new Error(step.tool + ' references unverified or empty search step: ' + step.fromStep);
          }
          paths = [...new Set(hits.map((hit) => hit.path).filter((value) => typeof value === 'string' && value))];
        } else if (step.path) {
          paths = [step.path];
        }
        if (!paths.length) throw new Error(step.tool + ' step has no path and no search results to bind.');
        const results = [];
        for (const filePath of paths.slice(0, 20)) {
          const args = step.tool === 'file.read'
            ? { path: filePath, maxBytes: 65536 }
            : { path: filePath };
          const result = await executeTool(step.tool, args);
          if (!['succeeded', 'success'].includes(String(result?.status))) {
            throw new Error(step.tool + ' failed for ' + filePath + ': '
              + String(result?.error?.message ?? result?.status));
          }
          if (step.tool === 'file.stat'
            && result?.data?.content?.exists !== true) {
            throw new Error('file.stat did not confirm existing file: ' + filePath);
          }
          if (step.tool === 'file.read'
            && (typeof result?.data?.content?.text !== 'string'
              || typeof result?.data?.content?.contentHash !== 'string')) {
            throw new Error('file.read returned incomplete content evidence for ' + filePath);
          }
          results.push(result);
        }
        const evidence = results.flatMap(evidenceOf);
        return {
          result: results.length === 1 ? results[0] : { results },
          evidence,
          verified: evidence.length === results.length && evidence.length > 0,
        };
      }
      throw new Error('Runtime plan execution does not support tool: ' + step.tool);
    },
    verifyStep: async ({ operation }) => ({
      verified: operation?.verified === true,
      evidence: operation?.evidence ?? [],
      reason: operation?.verified === true ? null : 'runtime_step_verification_failed',
    }),
    formatResult: async () => {
      const sections = [];
      for (const result of executedToolResults) {
        const content = result?.data?.content;
        if (result?.tool === 'file.read' && typeof content?.path === 'string'
          && typeof content?.text === 'string') {
          sections.push([
            '## ' + content.path,
            content.text.length > 8000
              ? content.text.slice(0, 4000) + '\n[... omitted ...]\n' + content.text.slice(-4000)
              : content.text,
            'contentHash: ' + String(content.contentHash ?? 'unavailable'),
          ].join('\n'));
        }
      }
      if (!sections.length) {
        throw new Error('Runtime plan completed without verifiable file read output.');
      }
      return sections.join('\n\n');
    },
  });

  const plan = buildRuntimePlan(services, task, steps);
  const startedPhase = performance.now();
  let execution;
  try {
    execution = await runtime.execute({
      plan,
      taskContext: {
        projectId: services.experienceStore.projectId,
        question: task,
      },
      signal: null,
    });
  } catch (error) {
    execution = {
      status: 'failed',
      reason: error?.message ?? String(error),
      steps: [],
      results: [],
      output: null,
    };
  }
  const durationMs = Number((performance.now() - startedPhase).toFixed(3));
  return {
    answer: execution.status === 'succeeded' ? String(execution.output ?? '') : '',
    toolResults: executedToolResults,
    toolCalls,
    durationMs,
    status: execution.status,
    reason: execution.reason ?? null,
    planExecution: {
      status: execution.status,
      reason: execution.reason ?? null,
      steps: (execution.steps ?? []).map((step) => ({
        stepId: step.stepId,
        status: step.status,
        dependsOn: step.dependsOn ?? [],
        reason: step.reason ?? null,
        evidence: step.evidence ?? [],
      })),
    },
  };
}

function makeResultRecord({
  raw, modelCalls, toolCalls, inputTokens, outputTokens, servedModels, retries,
  planUsed = false, planSteps = 0, experienceDecision = null, adaptationDifferences = [],
  executionStatus = null, executionError = null, decisionRationale = null,
  decision = null, plannedSteps = [], phaseMetrics = null, planExecution = null,
}) {
  return {
    answer: String(raw.answer ?? ''),
    toolResults: Array.isArray(raw.toolResults) ? raw.toolResults : [],
    modelCalls,
    toolCalls,
    inputTokens,
    outputTokens,
    usage: {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    },
    servedModels,
    retries,
    planUsed,
    planSteps,
    plannedSteps,
    decision,
    decisionRationale,
    experienceDecision,
    adaptationDifferences,
    executionStatus,
    executionError,
    phaseMetrics,
    planExecution,
  };
}

async function seedSourceExperience(services, { router, route, sourceTask }) {
  const seed = await runModelAgent(services, {
    router,
    route,
    task: sourceTask.task,
  });
  const assessment = assessmentBase({ result: seed, expected: sourceTask.expected });
  if (!assessment.passed) {
    throw new Error('source seed run failed independent verification: ' + JSON.stringify({
      failureType: assessment.failureType,
      failureDetails: assessment.failureDetails,
      answerPreview: seed.answer.slice(0, 1200),
      modelCalls: seed.modelCalls,
      toolCalls: seed.toolCalls,
    }, null, 2));
  }
  const experiences = services.experienceStore;
  const created = experiences.create({
    title: 'Verified source evidence bundle read sequence',
    summary: 'inspect the source evidence bundle; read each source file in sequence and verify its content hash and unique marker.',
    problem: { statement: 'inspect the source evidence bundle' },
    causal: { statement: 'Explicit source paths and ordered read operations avoid repeated discovery.' },
    strategy: { steps: sourceTask.steps },
    applicability: {
      runtimeMatch: {
        matchPhrases: ['inspect the source evidence bundle'],
        excludedTerms: ['delete', 'modify', 'write'],
      },
    },
    exclusions: { conditions: ['Any task requiring file mutation or network access'] },
    scope: 'project',
    status: 'candidate',
    sourceEpisodeIds: [seed.raw.episodeId],
    claims: [{
      claimType: 'strategy',
      statement: 'Read each authoritative source file in fixed order and require its content hash and target marker before reporting completion.',
      evidenceRefs: ['agent_run:' + seed.raw.agentRunId, ...assessment.evidenceRefs],
      confidence: 1,
    }],
  });
  const verified = experiences.setStatus(created.id, 'verified', {
    reason: 'Curated benchmark Experience independently checked against a real DeepSeek seed Episode.',
    evidenceRefs: ['agent_run:' + seed.raw.agentRunId, ...assessment.evidenceRefs],
    actor: 'transfer-fixture-review',
  });
  assert(verified.status === 'verified', 'source Experience was not verified');
  const sourceExperience = experiences.get(verified.id);
  return {
    experience: sourceExperience,
    seedEvidence: {
      experienceId: verified.id,
      sourceEpisodeId: seed.raw.episodeId,
      seedAgentRunId: seed.raw.agentRunId,
      seedModelCalls: seed.modelCalls,
      seedToolCalls: seed.toolCalls,
      seedInputTokens: seed.inputTokens,
      seedOutputTokens: seed.outputTokens,
      seedTokens: seed.inputTokens + seed.outputTokens,
      seedEvidenceRefs: assessment.evidenceRefs,
      seedEvidence: assessment.evidence,
    },
  };
}

async function main() {
  assert(API_KEY, 'DEEPSEEK_API_KEY is required. No mock or fallback provider is allowed.');
  assert(Number.isInteger(REPEATS) && REPEATS >= 1 && REPEATS <= 10,
    'STARTNIGHT_TRANSFER_REPEATS must be 1..10.');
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

  const root = mkdtempSync(path.join(os.tmpdir(), 'starnight-experience-transfer-'));
  const projectStore = createProjectStore({
    processInstanceId: randomUUID(),
    singleInstanceOwned: true,
  });
  const project = projectStore.acquire(root);
  const registry = createProjectExecutionServicesRegistry();
  try {
    writeTransferWorkspace(root);
    const services = registry.get(root, project);
    services.toolRuntime.allowWrite = false;
    services.toolRuntime.allowedTools = new Set(Object.keys(READ_ONLY_TOOL_DEFINITIONS));

    const sourceTask = makeSourceTask();
    const source = await seedSourceExperience(services, { router, route, sourceTask });
    const sourceExperience = source.experience;
    const targetCases = makeTargetCases();
    const authorizedTools = authorizedToolsForPlanner(services);
    const safeSourceExperience = sanitizeSourceExperience(sourceExperience);

    async function runDecisionAndPlanning(testCase) {
      const decisionUser = JSON.stringify({
        sourceExperience: safeSourceExperience,
        task: testCase.task,
        authorizedTools,
      }, null, 2);
      const decisionCall = await callPlanner({
        router,
        route,
        maxTokens: 900,
        system: [
          'You are an Experience transfer decision planner.',
          'You only receive the source Experience, the current task description, and the Runtime authorized read-only tools.',
          'You do not receive target answers, target file lists, concrete paths, or capabilityInputs.',
          'Decision rules:',
          '- direct: the task pattern, object scope, and conditions match the source Experience and the existing structure can be used without change.',
          '- adapt: the underlying principle/tools are reusable, but task form, scope, selection conditions, tool sequence, or step count must be explicitly adjusted.',
          '- reject: the task contradicts or reverses the source Experience authority, selection, or preconditions (for example different records are authoritative or old outputs are deprecated); do not bend the old Experience to a different rule, reject it.',
          'Never invent concrete file paths. Return only one JSON object: {"decision":"direct|adapt|reject","rationale":string,"differences":string[]}.',
        ].join('\n'),
        user: decisionUser,
      });
      const result = {
        decisionCall,
        decisionPhase: decisionCall.phase,
        decisionValue: String(decisionCall.parsed?.decision ?? '').trim().toLowerCase(),
        decisionRationale: String(decisionCall.parsed?.rationale ?? ''),
        differences: Array.isArray(decisionCall.parsed?.differences)
          ? decisionCall.parsed.differences.map((item) => String(item))
          : [],
        planningPhase: zeroPhase(),
        planningServers: [],
        planningRetries: 0,
        plannedSteps: [],
        planningError: null,
      };
      if (!['direct', 'adapt', 'reject'].includes(result.decisionValue)) return result;
      if (result.decisionValue === 'reject') return result;
      const planningUser = JSON.stringify({
        sourceExperience: safeSourceExperience,
        task: testCase.task,
        authorizedTools,
        decision: result.decisionValue,
        rationale: result.decisionRationale,
        differences: result.differences,
      }, null, 2);
      const planCall = await callPlanner({
        router,
        route,
        maxTokens: 1400,
        system: [
          'You are an Experience migration step planner.',
          'Using only the source Experience, current task description, authorized tools, and stated differences, organize executable migrated steps and dependencies.',
          'For file.search steps, provide the exact query string derivable from the task description, plus optional glob/kind/maxResults.',
          'For file.read or file.stat steps, prefer fromStep referencing a prior file.search step id: Runtime will read all unique hit paths from that verified search result. Only set path when that exact path appears verbatim in the task description.',
          'Do not invent concrete file paths, filenames, markers, standard answers, or capabilityInputs.',
          'Use only tools from authorizedTools and obey each tool inputSchema enum values exactly. Every step must include id, tool, objective, action, dependsOn, verification; include query/glob/kind/maxResults/fromStep/path only when relevant.',
          'Return only one JSON object: {"steps":[{"id":string,"tool":string,"objective":string,"action":string,"dependsOn":string[],"verification":string[],"query":string|null,"glob":string|null,"kind":string|null,"maxResults":number|null,"fromStep":string|null,"path":string|null}],"notes":string}.',
        ].join('\n'),
        user: planningUser,
      });
      result.planningPhase = planCall.phase;
      result.planningServers = planCall.servedModels;
      result.planningRetries = planCall.retries;
      if (!planCall.parsed) {
        result.planningError = planCall.parseError ?? 'planner returned invalid planning JSON';
        return result;
      }
      try {
        result.plannedSteps = normalizePlannedSteps(
          planCall.parsed,
          authorizedTools.map((tool) => tool.name),
        );
      } catch (error) {
        result.planningError = error?.message ?? String(error);
      }
      return result;
    }

    const runners = {
      C0: async ({ testCase }) => {
        const run = await runModelAgent(services, {
          router,
          route,
          task: testCase.task,
        });
        assert(run.modelCalls > 0, testCase.id + ': C0 did not call the model.');
        return makeResultRecord({
          raw: { answer: run.answer, toolResults: run.toolResults },
          modelCalls: run.modelCalls,
          toolCalls: run.toolCalls,
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          servedModels: run.servedModels,
          retries: run.retries,
          experienceDecision: 'none',
        });
      },
      E1: async ({ testCase }) => {
        const run = await runWorkPlanAgent(services, {
          router,
          route,
          task: testCase.task,
          experience: sourceExperience,
          applicability: { decision: 'direct', score: 1, risk: 0, differences: [] },
          taskContext: sourceTask.taskContext,
        });
        assert(run.modelCalls === 0, testCase.id + ': E1 unexpectedly called the model.');
        return makeResultRecord({
          raw: { answer: run.answer, toolResults: run.toolResults },
          modelCalls: run.modelCalls,
          toolCalls: run.toolCalls,
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          servedModels: run.servedModels,
          retries: run.retries,
          planUsed: run.planUsed,
          planSteps: run.planSteps,
          experienceDecision: 'direct_replay',
          executionStatus: run.executionStatus,
          executionError: run.executionError,
        });
      },
      E2: async ({ testCase }) => {
        const plan = await runDecisionAndPlanning(testCase);
        const {
          decisionCall, decisionPhase, decisionValue, decisionRationale,
          differences, planningPhase, planningServers, planningRetries,
          plannedSteps, planningError,
        } = plan;
        if (!['direct', 'adapt', 'reject'].includes(decisionValue)) {
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls,
            toolCalls: 0,
            inputTokens: decisionPhase.inputTokens,
            outputTokens: decisionPhase.outputTokens,
            servedModels: decisionCall.servedModels,
            retries: decisionCall.retries,
            decision: null,
            experienceDecision: 'decision_error',
            adaptationDifferences: differences,
            decisionRationale,
            executionStatus: 'decision_error',
            executionError: decisionCall.parseError ?? decisionCall.rawText,
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
              execution: zeroPhase(),
            },
          });
        }
        if (planningError) {
          const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens;
          const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens;
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls,
            toolCalls: 0,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            servedModels: [...new Set([...decisionCall.servedModels, ...planningServers])],
            retries: decisionCall.retries + planningRetries,
            decision: decisionValue,
            experienceDecision: 'planning_error',
            adaptationDifferences: differences,
            decisionRationale,
            plannedSteps: [],
            executionStatus: 'planning_error',
            executionError: planningError,
            phaseMetrics: {
              decision: decisionPhase,
              planning: planningPhase,
              execution: zeroPhase(),
            },
          });
        }
        const combinedServed = (...lists) => [...new Set(lists.flat())];
        if (decisionValue === 'reject') {
          const execStarted = performance.now();
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: testCase.task,
          });
          const execDurationMs = Number((performance.now() - execStarted).toFixed(3));
          const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens + fallback.inputTokens;
          const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens + fallback.outputTokens;
          return makeResultRecord({
            raw: { answer: fallback.answer, toolResults: fallback.toolResults },
            modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls + fallback.modelCalls,
            toolCalls: fallback.toolCalls,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            servedModels: combinedServed(decisionCall.servedModels, fallback.servedModels),
            retries: decisionCall.retries + planningRetries + fallback.retries,
            decision: decisionValue,
            experienceDecision: 'rejected_fallback',
            adaptationDifferences: differences,
            decisionRationale,
            plannedSteps: [],
            executionStatus: 'fallback_full_agent',
            executionError: null,
            phaseMetrics: {
              decision: decisionPhase,
              planning: planningPhase,
              execution: {
                durationMs: execDurationMs,
                modelCalls: fallback.modelCalls,
                toolCalls: fallback.toolCalls,
                inputTokens: fallback.inputTokens,
                outputTokens: fallback.outputTokens,
                totalTokens: fallback.inputTokens + fallback.outputTokens,
              },
            },
          });
        }
        const transferContext = formatTransferContext(
          sourceExperience,
          { decision: decisionValue, rationale: decisionRationale, differences },
          plannedSteps,
        );
        const executionTask = [testCase.task, '', transferContext].join('\n');
        const execStarted = performance.now();
        const run = await runModelAgent(services, {
          router,
          route,
          task: executionTask,
        });
        const execDurationMs = Number((performance.now() - execStarted).toFixed(3));
        assert(run.modelCalls > 0, testCase.id + ': E2 execution did not call the model.');
        const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens + run.inputTokens;
        const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens + run.outputTokens;
        return makeResultRecord({
          raw: { answer: run.answer, toolResults: run.toolResults },
          modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls + run.modelCalls,
          toolCalls: run.toolCalls,
          inputTokens: totalInput,
          outputTokens: totalOutput,
          servedModels: combinedServed(decisionCall.servedModels, planningServers, run.servedModels),
          retries: decisionCall.retries + planningRetries + run.retries,
          planUsed: plannedSteps.length > 0,
          planSteps: plannedSteps.length,
          plannedSteps,
          decision: decisionValue,
          decisionRationale,
          experienceDecision: decisionValue === 'direct' ? 'direct' : 'adapt',
          adaptationDifferences: differences,
          executionStatus: 'model_executed_transfer',
          executionError: null,
          phaseMetrics: {
            decision: decisionPhase,
            planning: planningPhase,
            execution: {
              durationMs: execDurationMs,
              modelCalls: run.modelCalls,
              toolCalls: run.toolCalls,
              inputTokens: run.inputTokens,
              outputTokens: run.outputTokens,
              totalTokens: run.inputTokens + run.outputTokens,
            },
          },
        });
      },
      E3: async ({ testCase }) => {
        const plan = await runDecisionAndPlanning(testCase);
        const {
          decisionCall, decisionPhase, decisionValue, decisionRationale,
          differences, planningPhase, planningServers, planningRetries,
          plannedSteps, planningError,
        } = plan;
        if (!['direct', 'adapt', 'reject'].includes(decisionValue)) {
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls,
            toolCalls: 0,
            inputTokens: decisionPhase.inputTokens,
            outputTokens: decisionPhase.outputTokens,
            servedModels: decisionCall.servedModels,
            retries: decisionCall.retries,
            decision: null,
            experienceDecision: 'decision_error',
            adaptationDifferences: differences,
            decisionRationale,
            executionStatus: 'decision_error',
            executionError: decisionCall.parseError ?? decisionCall.rawText,
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
              execution: zeroPhase(),
            },
          });
        }
        if (planningError) {
          const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens;
          const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens;
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls,
            toolCalls: 0,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            servedModels: [...new Set([...decisionCall.servedModels, ...planningServers])],
            retries: decisionCall.retries + planningRetries,
            decision: decisionValue,
            experienceDecision: 'planning_error',
            adaptationDifferences: differences,
            decisionRationale,
            plannedSteps: [],
            executionStatus: 'planning_error',
            executionError: planningError,
            phaseMetrics: {
              decision: decisionPhase,
              planning: planningPhase,
              execution: zeroPhase(),
            },
          });
        }
        const combinedServed = (...lists) => [...new Set(lists.flat())];
        if (decisionValue === 'reject') {
          const execStarted = performance.now();
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: testCase.task,
          });
          const execDurationMs = Number((performance.now() - execStarted).toFixed(3));
          const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens + fallback.inputTokens;
          const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens + fallback.outputTokens;
          return makeResultRecord({
            raw: { answer: fallback.answer, toolResults: fallback.toolResults },
            modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls + fallback.modelCalls,
            toolCalls: fallback.toolCalls,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            servedModels: combinedServed(decisionCall.servedModels, fallback.servedModels),
            retries: decisionCall.retries + planningRetries + fallback.retries,
            decision: decisionValue,
            experienceDecision: 'rejected_fallback',
            adaptationDifferences: differences,
            decisionRationale,
            plannedSteps: [],
            executionStatus: 'fallback_full_agent',
            executionError: null,
            phaseMetrics: {
              decision: decisionPhase,
              planning: planningPhase,
              execution: {
                durationMs: execDurationMs,
                modelCalls: fallback.modelCalls,
                toolCalls: fallback.toolCalls,
                inputTokens: fallback.inputTokens,
                outputTokens: fallback.outputTokens,
                totalTokens: fallback.inputTokens + fallback.outputTokens,
              },
            },
          });
        }
        let runtime;
        try {
          runtime = await runRuntimePlanExecution(services, {
            task: testCase.task,
            steps: plannedSteps,
          });
        } catch (error) {
          runtime = {
            answer: '',
            toolResults: [],
            toolCalls: 0,
            durationMs: 0,
            status: 'failed',
            reason: error?.message ?? String(error),
            planExecution: { status: 'failed', reason: error?.message ?? String(error), steps: [] },
          };
        }
        const totalInput = decisionPhase.inputTokens + planningPhase.inputTokens;
        const totalOutput = decisionPhase.outputTokens + planningPhase.outputTokens;
        return makeResultRecord({
          raw: { answer: runtime.answer, toolResults: runtime.toolResults },
          modelCalls: decisionPhase.modelCalls + planningPhase.modelCalls,
          toolCalls: runtime.toolCalls,
          inputTokens: totalInput,
          outputTokens: totalOutput,
          servedModels: combinedServed(decisionCall.servedModels, planningServers),
          retries: decisionCall.retries + planningRetries,
          planUsed: plannedSteps.length > 0 && runtime.status === 'succeeded',
          planSteps: plannedSteps.length,
          plannedSteps,
          decision: decisionValue,
          decisionRationale,
          experienceDecision: decisionValue === 'direct' ? 'direct' : 'adapt',
          adaptationDifferences: differences,
          executionStatus: runtime.status,
          executionError: runtime.reason,
          planExecution: runtime.planExecution,
          phaseMetrics: {
            decision: decisionPhase,
            planning: planningPhase,
            execution: {
              durationMs: runtime.durationMs,
              modelCalls: 0,
              toolCalls: runtime.toolCalls,
              inputTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
            },
          },
        });
      },
    };

    const benchmarkCases = targetCases.map((item) => ({
      id: item.id,
      category: item.category,
      expectedDecision: item.expectedDecision ?? null,
      task: item.task,
      verify: async ({ result }) => {
        if (item.category === 'direct_reuse') {
          return verifyDirectReuse({ result, testCase: item });
        }
        if (item.category === 'same_kind_variant') {
          return verifySameKindVariant({ result, testCase: item });
        }
        if (item.category === 'cross_scenario_transfer') {
          return verifyCrossScenarioTransfer({ result, testCase: item });
        }
        if (item.category === 'negative_transfer_trap') {
          return verifyNegativeTransferTrap({ result, testCase: item });
        }
        throw new Error('unknown transfer category: ' + item.category);
      },
    }));

    const benchmark = await runExperienceTransferBenchmark({
      cases: benchmarkCases,
      runners,
      arms: ['C0', 'E2', 'E3'],
      repeats: REPEATS,
      baselineCommit: process.env.STARTNIGHT_TRANSFER_BASELINE_COMMIT ?? null,
      fixtureVersion: FIXTURE_VERSION,
    });
    benchmark.provider = {
      requestedProvider: route.provider,
      requestedModel: route.model,
      servedModels: [...new Set(benchmark.records.flatMap((item) => item.servedModels))],
    };
    benchmark.sourceExperience = {
      experienceId: sourceExperience.id,
      phrase: sourceTask.phrase,
      steps: sourceExperience.strategy?.steps ?? [],
    };
    benchmark.seedEvidence = source.seedEvidence;

    const outputDir = path.join(
      process.cwd(),
      'docs',
      'validation',
      'experience-transfer-deepseek-' + new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-'),
    );
    mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, 'results.json');
    writeFileSync(outputPath, JSON.stringify(benchmark, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({
      outputPath,
      fixtureVersion: benchmark.fixtureVersion,
      provider: benchmark.provider,
      summaries: benchmark.summaries,
      byCategory: benchmark.byCategory,
      sourceExperience: benchmark.sourceExperience,
      seedEvidence: benchmark.seedEvidence,
    }, null, 2));
  } finally {
    try { registry.closeAll(); } catch { /* cleanup */ }
    try { projectStore.release(project); } catch { /* cleanup */ }
    try { projectStore.closeAll(); } catch { /* cleanup */ }
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* cleanup */ }
  }
}

main().catch((error) => {
  console.error(error?.stack ?? String(error));
  process.exitCode = 1;
});
