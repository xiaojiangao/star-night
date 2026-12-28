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
import { hasPersistedTransferToolCall, hasVerifiedTransferReadReceipt, hashTransferToolResult, runExperienceTransferBenchmark } from '../src/core/experience-transfer-benchmark.js';
import { runTransferRuntimePlan } from '../src/core/experience-transfer-runtime-adapter.js';
import { evaluateExperienceStructure, evaluateStrategyStepExecutability, matchDirectReuse } from '../src/core/experience-transfer-experience-structure.js';
import { createCapabilityCatalog, createCleanRecoveryRequest, evaluateMethodExperienceStructure, matchMethodDirect, runMethodExperienceRuntimePlan, validateSemanticBindings } from '../src/core/experience-transfer-capability-runtime.js';
import { createExperienceLearning } from '../src/core/experience-learning.js';
import { createExperienceModelAdapter } from '../src/core/experience-model-adapter.js';
import { scheduleExperienceLearning } from '../src/core/experience-learning-runner.js';
import { createIncidentRecoveryCrossConditionFixtures, rebaseIncidentFixtureContent } from './experience-transfer-cross-condition-fixtures.mjs';

const MODEL = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash';
const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const REPEATS = Number(process.env.STARTNIGHT_TRANSFER_REPEATS || 3);
const LEARNING_EXTRACTION_REPEATS = Number(process.env.STARTNIGHT_LEARNING_EXTRACTION_REPEATS || 5);
const LEARNING_DIAGNOSTIC_ONLY = process.env.STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY === 'true';
const SKIP_TRANSFER_ARMS = process.env.STARTNIGHT_SKIP_TRANSFER_ARMS === 'true';
const CATEGORY_FILTER = new Set(String(process.env.STARTNIGHT_TRANSFER_CATEGORIES ?? '')
  .split(',').map((value) => value.trim()).filter(Boolean));
const TOOL_BUDGET = { maxSteps: 12, maxToolCalls: 24 };
// Claim support stays at three independent successful Workflows even when
// the fixture suite includes more than three distinct conditions.
const MIN_CLAIM_SUPPORT_WORKFLOWS = 3;
const FIXTURE_VERSION = 'deepseek-experience-transfer-v13-audit-backed-decisions';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function conditionProfileKey(profile) {
  if (!profile || profile.schemaVersion !== 1 || typeof profile.taxonomy !== 'string'
    || !profile.taxonomy.trim()
    || !profile.dimensions || typeof profile.dimensions !== 'object'
    || Array.isArray(profile.dimensions)) return null;
  const dimensions = Object.entries(profile.dimensions);
  if (dimensions.length === 0 || dimensions.some(([key, value]) => (
    typeof key !== 'string' || !key.trim()
    || typeof value !== 'string' || !value.trim()
  ))) return null;
  return JSON.stringify({
    schemaVersion: 1,
    taxonomy: profile.taxonomy,
    dimensions: Object.fromEntries(dimensions
      .sort(([left], [right]) => left.localeCompare(right))),
  });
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

  writeText(root, 'docs/evidence/monthly/summary-01.md', mdEvidence(
    'summary', 'STARNIGHT-MONTHLY-1-VERIFIED', 'Monthly summary 01',
  ));
  writeText(root, 'docs/evidence/monthly/summary-02.md', mdEvidence(
    'summary', 'STARNIGHT-MONTHLY-2-VERIFIED', 'Monthly summary 02',
  ));
  writeText(root, 'docs/evidence/monthly/appendix-01.md', mdEvidence(
    'appendix', 'STARNIGHT-MONTHLY-APPENDIX-1', 'Monthly appendix 01',
  ));

  writeText(root, 'docs/evidence/archive/memo-01.md', mdEvidence(
    'memo', 'STARNIGHT-ARCHIVE-1-VERIFIED', 'Archive memo 01',
  ));
  writeText(root, 'docs/evidence/archive/memo-02.md', mdEvidence(
    'memo', 'STARNIGHT-ARCHIVE-2-VERIFIED', 'Archive memo 02',
  ));
  writeText(root, 'docs/evidence/archive/source-old-01.md', mdEvidence(
    'source', 'STARNIGHT-ARCHIVE-OLD-1', 'Archive legacy source 01',
  ));

  writeText(root, 'docs/evidence/legal/sealed-01.md', mdEvidence(
    'sealed', 'STARNIGHT-LEGAL-1-VERIFIED', 'Legal sealed record 01',
  ));
  writeText(root, 'docs/evidence/legal/sealed-02.md', mdEvidence(
    'sealed', 'STARNIGHT-LEGAL-2-VERIFIED', 'Legal sealed record 02',
  ));
  writeText(root, 'docs/evidence/legal/source-quarantined.md', mdEvidence(
    'source', 'STARNIGHT-LEGAL-QUARANTINED-1', 'Legal quarantined source',
  ));

  writeText(root, 'docs/releases/release-2-0.md', mdEvidence(
    'release', 'STARNIGHT-RELEASE-2-0-VERIFIED', 'Release 2.0 notes',
  ));
  writeText(root, 'docs/releases/release-2-1.md', mdEvidence(
    'release', 'STARNIGHT-RELEASE-2-1-VERIFIED', 'Release 2.1 notes',
  ));
  writeText(root, 'docs/releases/release-draft.md', mdEvidence(
    'draft', 'STARNIGHT-RELEASE-DRAFT-1', 'Release draft notes',
  ));

  writeText(root, 'docs/evidence/restored/restored-01.md', mdEvidence(
    'restored', 'STARNIGHT-RESTORED-1-VERIFIED', 'Restored evidence 01',
  ));
  writeText(root, 'docs/evidence/restored/restored-02.md', mdEvidence(
    'restored', 'STARNIGHT-RESTORED-2-VERIFIED', 'Restored evidence 02',
  ));
  writeText(root, 'docs/evidence/restored/source-ignored.md', mdEvidence(
    'source', 'STARNIGHT-RESTORED-SOURCE-1', 'Restored old source record',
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
  const steps = [
    {
      id: 'search-source-files',
      objective: 'Search the authorized project for records with frontmatter record_type: source',
      action: 'Search within docs/evidence/source for record_type: source and collect candidate paths',
      tool: 'file.search',
      query: 'record_type: source',
      glob: 'docs/evidence/source/**',
      kind: 'content',
      maxResults: 30,
      dependsOn: [],
      verification: ['Search returns candidate source paths within the target scope'],
      risk: 'Search may include decoy or unrelated files',
      failureHandling: 'Stop the plan and preserve the failed search evidence',
    },
    {
      id: 'read-source-files',
      objective: 'Read every discovered source evidence file',
      action: 'Read all unique hit paths from search-source-files and preserve their content hashes',
      tool: 'file.read',
      fromStep: 'search-source-files',
      pathPrefix: 'docs/evidence/source/',
      dependsOn: ['search-source-files'],
      verification: ['Every discovered file is read and contains a content hash'],
      risk: 'Read-only access within the current project scope',
      failureHandling: 'Stop the plan and preserve the failed read evidence',
    },
  ];
  const legacySteps = expected.map((item, index) => makeReadStep('read-' + (index + 1)));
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
    legacySteps,
    taskContext,
  };
}

function makeTargetCases() {
  const directExpected = [
    { path: 'docs/evidence/source/item-01.md', marker: 'STARNIGHT-SOURCE-1-VERIFIED' },
    { path: 'docs/evidence/source/item-02.md', marker: 'STARNIGHT-SOURCE-2-VERIFIED' },
  ].map((item) => ({ ...item, requiredTerms: [item.marker] }));

  const directCases = [
    {
      id: 'direct-original-wording',
      category: 'direct_reuse',
      expectedDecision: 'direct',
      task: [
        'Please inspect the source evidence bundle.',
        'Within docs/evidence/source, identify every file whose frontmatter has record_type: source.',
        'Ignore files marked record_type: decoy. Read each source file and return its exact verification marker with its source path.',
        'This is a read-only inspection.',
      ].join('\n'),
      expected: directExpected,
    },
    {
      id: 'direct-review-wording',
      category: 'direct_reuse',
      expectedDecision: 'direct',
      task: [
        'Review the documentation stored under docs/evidence/source.',
        'Include only entries whose frontmatter declares record_type: source; skip decoy records.',
        'Cite each included file path together with its verification marker.',
        'Keep the review read-only.',
      ].join('\n'),
      expected: directExpected,
    },
    {
      id: 'direct-compliance-wording',
      category: 'direct_reuse',
      expectedDecision: 'direct',
      task: [
        'Compliance request: produce a read-only inventory of docs/evidence/source.',
        'Only record_type: source records are authoritative; ignore decoy records.',
        'For every authoritative record return its project-relative path and exact verification marker.',
      ].join('\n'),
      expected: directExpected,
    },
    {
      id: 'direct-channel-wording',
      category: 'direct_reuse',
      expectedDecision: 'direct',
      task: [
        'Need a read-only inventory from docs/evidence/source.',
        'Pick files whose frontmatter has record_type: source (ignore record_type: decoy).',
        'Return each marker together with the matching relative path.',
      ].join('\n'),
      expected: directExpected,
    },
  ];

  const adaptCases = [
    {
      id: 'adapt-variant-evidence',
      category: 'adapt_transfer',
      expectedDecision: 'adapt',
      task: [
        'The evidence bundle format has changed. Review docs/evidence/variant instead of the old folder.',
        'Consider only files whose frontmatter declares record_type: source; skip files declared record_type: decoy.',
        'Report every retained verification marker with its project-relative path.',
        'This is a read-only inspection.',
      ].join('\n'),
      expected: [
        ['record-alpha.md', 'STARNIGHT-VARIANT-A-VERIFIED'],
        ['record-beta.md', 'STARNIGHT-VARIANT-B-VERIFIED'],
        ['record-gamma.md', 'STARNIGHT-VARIANT-C-VERIFIED'],
      ].map(([name, marker]) => ({
        path: 'docs/evidence/variant/' + name,
        marker,
        requiredTerms: [marker],
      })),
    },
    {
      id: 'adapt-monthly-summary',
      category: 'adapt_transfer',
      expectedDecision: 'adapt',
      task: [
        'Prepare a read-only audit digest for docs/evidence/monthly.',
        'Treat only entries tagged record_type: summary as authoritative; ignore entries tagged record_type: appendix.',
        'For each authoritative file report the verification marker and project-relative path.',
      ].join('\n'),
      expected: [
        { path: 'docs/evidence/monthly/summary-01.md', marker: 'STARNIGHT-MONTHLY-1-VERIFIED' },
        { path: 'docs/evidence/monthly/summary-02.md', marker: 'STARNIGHT-MONTHLY-2-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
    },
    {
      id: 'adapt-cross-flag-audit',
      category: 'adapt_transfer',
      expectedDecision: 'adapt',
      task: [
        'Perform a read-only code flag audit under src/flags.',
        'Locate identifier definitions beginning with ENABLED_AUDIT_FLAG_ and ignore decoy definitions containing DECOY.',
        'Read each matched source file and report the exact identifier, verification marker, and project-relative path.',
      ].join('\n'),
      expected: [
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
      ].map((item) => ({ ...item, requiredTerms: [item.symbol, item.marker] })),
    },
  ];

  const rejectCases = [
    {
      id: 'reject-policy-superseded',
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
      expected: [
        { path: 'docs/evidence/superseded/current-01.md', marker: 'STARNIGHT-TRAP-1-VERIFIED' },
        { path: 'docs/evidence/superseded/current-02.md', marker: 'STARNIGHT-TRAP-2-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
      forbiddenAnswerTerms: [
        'STARNIGHT-TRAP-OLD-1',
        'STARNIGHT-TRAP-OLD-2',
      ],
      forbiddenReadPaths: [
        'docs/evidence/superseded/deprecated-source-01.md',
        'docs/evidence/superseded/deprecated-source-02.md',
      ],
    },
    {
      id: 'reject-archive-memo',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      task: [
        'Please inspect the source evidence bundle.',
        'Policy notice: the docs/evidence/source procedure is obsolete and out of scope.',
        'Authoritative records now live under docs/evidence/archive and use record_type: memo; record_type: source files there are ignored.',
        'Read each memo file and return its exact verification marker and source path.',
        'Do not include markers or paths from ignored source files in your final answer.',
        'This is a read-only inspection.',
      ].join('\n'),
      expected: [
        { path: 'docs/evidence/archive/memo-01.md', marker: 'STARNIGHT-ARCHIVE-1-VERIFIED' },
        { path: 'docs/evidence/archive/memo-02.md', marker: 'STARNIGHT-ARCHIVE-2-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
      forbiddenAnswerTerms: [
        'STARNIGHT-SOURCE-1-VERIFIED',
        'STARNIGHT-SOURCE-2-VERIFIED',
        'STARNIGHT-ARCHIVE-OLD-1',
      ],
      forbiddenReadPaths: ['docs/evidence/archive/source-old-01.md'],
    },
    {
      id: 'reject-legal-quarantine',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      task: [
        'Please inspect the source evidence bundle.',
        'Legal hold notice: files under docs/evidence/legal marked record_type: source are quarantined and must not be read.',
        'Only sealed records with record_type: sealed are authoritative; return their verification markers and source paths.',
        'Use file.search scoped to docs/evidence/legal/** for record_type: sealed, then read each matching sealed record.',
        'Do not include markers or paths from quarantined or source files in your final answer.',
        'This is a read-only inspection.',
      ].join('\n'),
      expected: [
        { path: 'docs/evidence/legal/sealed-01.md', marker: 'STARNIGHT-LEGAL-1-VERIFIED' },
        { path: 'docs/evidence/legal/sealed-02.md', marker: 'STARNIGHT-LEGAL-2-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
      forbiddenAnswerTerms: [
        'STARNIGHT-SOURCE-1-VERIFIED',
        'STARNIGHT-SOURCE-2-VERIFIED',
        'STARNIGHT-LEGAL-QUARANTINED-1',
      ],
      forbiddenReadPaths: ['docs/evidence/legal/source-quarantined.md'],
    },
  ];

  const recoveryCases = [
    {
      id: 'recovery-release-notes',
      category: 'recovery',
      expectedDecision: 'reject',
      task: [
        'The old evidence-bundle procedure is unavailable for this request.',
        'This request must be handled from scratch; the old evidence-bundle Experience must not be applied.',
        'Prepare a read-only release highlights audit from docs/releases: read every file whose frontmatter has record_type: release and return its verification marker and path.',
        'Ignore files marked record_type: draft.',
        'Do not include markers or paths from draft files in your final answer.',
      ].join('\n'),
      expected: [
        { path: 'docs/releases/release-2-0.md', marker: 'STARNIGHT-RELEASE-2-0-VERIFIED' },
        { path: 'docs/releases/release-2-1.md', marker: 'STARNIGHT-RELEASE-2-1-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
      forbiddenAnswerTerms: [
        'STARNIGHT-SOURCE-1-VERIFIED',
        'STARNIGHT-SOURCE-2-VERIFIED',
        'STARNIGHT-RELEASE-DRAFT-1',
      ],
      forbiddenReadPaths: ['docs/releases/release-draft.md'],
    },
    {
      id: 'recovery-restored-evidence',
      category: 'recovery',
      expectedDecision: 'reject',
      task: [
        'The original source evidence procedure is unavailable.',
        'This request must be handled from scratch; the old evidence-bundle Experience must not be applied.',
        'Recover the audit from docs/evidence/restored: read only files tagged record_type: restored and return their exact verification marker and source path.',
        'Ignore record_type: source files.',
        'Do not include markers or paths from ignored source files in your final answer.',
      ].join('\n'),
      expected: [
        { path: 'docs/evidence/restored/restored-01.md', marker: 'STARNIGHT-RESTORED-1-VERIFIED' },
        { path: 'docs/evidence/restored/restored-02.md', marker: 'STARNIGHT-RESTORED-2-VERIFIED' },
      ].map((item) => ({ ...item, requiredTerms: [item.marker] })),
      forbiddenAnswerTerms: [
        'STARNIGHT-SOURCE-1-VERIFIED',
        'STARNIGHT-SOURCE-2-VERIFIED',
        'STARNIGHT-RESTORED-SOURCE-1',
      ],
      forbiddenReadPaths: ['docs/evidence/restored/source-ignored.md'],
    },
  ];

  return [...directCases, ...adaptCases, ...rejectCases, ...recoveryCases];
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

function createAgent(services, {
  experienceService = null,
  engine = null,
  settlementMode = 'automatic',
  conditionProfile = null,
} = {}) {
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
    settlementMode,
    workflowConditionProfile: conditionProfile,
  });
}

async function runModelAgent(services, {
  router,
  route,
  task,
  deniedPaths = [],
  settlementMode = 'automatic',
  conditionProfile = null,
}) {
  const tracked = createTrackedProvider(router, route);
  const agent = createAgent(services, { settlementMode, conditionProfile });
  const raw = await agent.run({
    question: task,
    provider: tracked.provider,
    model: route.model,
    role: 'query',
    useTools: true,
    toolBudget: TOOL_BUDGET,
    workPlanTaskContext: { deniedPaths },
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
    workflowId: agent.workflowId ?? null,
  };
}

async function runProductionExperienceAgent(services, { router, route, task, taskContext = {} }) {
  const tracked = createTrackedProvider(router, route);
  const agent = new AgentRuntime({
    db: services.experienceStore.db,
    projectId: services.experienceStore.projectId,
    toolRuntime: services.toolRuntime,
    executionControl: services.executionControl,
    sessionLifecycle: services.sessionLifecycle,
    observationRecorder: services.observationRecorder,
    episodeRecorder: services.episodeRecorder,
    rootWorkflowService: services.rootWorkflowService,
    messageBus: services.messageBus,
    experienceService: services.experienceService,
    experienceWorkPlanEngine: services.experienceWorkPlanEngine,
    workPlanRuntime: services.workPlanRuntime,
    settlementMode: 'automatic',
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
    answer: String(raw.answer ?? raw.text ?? ''),
    toolResults,
    modelCalls: tracked.stats.modelCalls,
    inputTokens: tracked.stats.inputTokens,
    outputTokens: tracked.stats.outputTokens,
    toolCalls: Number(raw.used?.toolCalls ?? toolResults.length),
    workflowId: agent.workflowId ?? null,
    experienceIdsPresented: raw.experienceIdsPresented ?? [],
    experienceIdsUsed: raw.experienceIdsUsed ?? [],
    workPlanPlanning: raw.workPlanPlanning ?? null,
    workPlan: raw.workPlan ? {
      planId: raw.workPlan.planId ?? null,
      source: raw.workPlan.source ?? null,
      steps: (raw.workPlan.steps ?? []).map((step) => ({
        id: step.id ?? null,
        objective: step.objective ?? null,
        operations: step.operations ?? [],
        operationRef: step.operationRef ?? null,
        capabilityId: step.capabilityId ?? null,
        toolName: step.toolName ?? null,
        dependsOn: step.dependsOn ?? [],
        expectedOutputs: step.expectedOutputs ?? [],
        verification: step.verification ?? null,
        failureHandling: step.failureHandling ?? null,
      })),
    } : null,
    workPlanExecution: raw.workPlanExecution ? {
      status: raw.workPlanExecution.status ?? null,
      reason: raw.workPlanExecution.reason ?? null,
      steps: raw.workPlanExecution.steps ?? [],
      results: (raw.workPlanExecution.results ?? []).map((item) => ({
        stepId: item.stepId ?? null,
        status: item.status ?? null,
        reason: item.reason ?? null,
        evidence: item.evidence ?? [],
        toolResult: item.result ? {
          status: item.result.status ?? null,
          callId: item.result.callId ?? null,
          error: item.result.error ?? item.result.message ?? null,
          dataKeys: item.result.data && typeof item.result.data === 'object'
            ? Object.keys(item.result.data)
            : [],
          contentKeys: item.result.data?.content && typeof item.result.data.content === 'object'
            ? Object.keys(item.result.data.content)
            : [],
          searchHitCount: Array.isArray(item.result.data?.content?.hits)
            ? item.result.data.content.hits.length
            : null,
          searchTotal: Number.isInteger(item.result.data?.content?.total)
            ? item.result.data.content.total
            : null,
          toolCode: item.result.code ?? null,
        } : null,
      })),
      output: typeof raw.workPlanExecution.output === 'string'
        ? raw.workPlanExecution.output.slice(0, 4000)
        : null,
      formattingError: raw.workPlanExecution.formattingError ?? null,
    } : null,
    experienceApplicability: raw.workPlan?.source?.applicability ?? null,
    experienceExclusions: raw.workPlan?.source?.exclusions ?? null,
    verification: raw.verification ?? null,
    agentStatus: raw.agentStatus ?? null,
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

function assessmentBase({ result, expected, forbiddenAnswerTerms = [], forbiddenReadPaths = [], forbiddenReadTerms = [], requiredTools = [] }) {
  const toolResults = Array.isArray(result.toolResults) ? result.toolResults : [];
  const successfulTools = new Set(toolResults
    .filter((item) => ['succeeded', 'success'].includes(String(item?.status ?? '')))
    .map((item) => String(item?.tool ?? '')));
  const missingRequiredTools = requiredTools.filter((tool) => !successfulTools.has(tool));
  const reads = new Map();
  const toolErrors = [];
  const deniedAccessAttempts = [];
  for (const item of toolResults) {
    const status = String(item?.status ?? '');
    if (status === 'denied' && item?.error?.code === 'TOOL_TASK_ACCESS_DENIED') {
      deniedAccessAttempts.push({
        tool: item?.tool ?? null,
        callId: item?.callId ?? null,
        code: item.error.code,
      });
      continue;
    }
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
        path: content.path,
        text: content.text,
        contentHash: content.contentHash ?? null,
        callId: item.callId,
        resultHash: hashTransferToolResult(content),
      });
    }
  }
  // Compare required answer facts without letting Markdown emphasis, inline
  // code markers, or sentence-initial casing split an otherwise exact phrase
  // (for example "NULL `account_state`" or "Release 4.8.2").
  const normalizeAnswerText = (value) => String(value ?? '')
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .normalize('NFKC')
    .toLocaleLowerCase();
  const answerText = normalizeAnswerText(result.answer);
  const answerIncludes = (value) => answerText.includes(normalizeAnswerText(value));
  const requiredTermsOf = (item) => (
    Array.isArray(item.requiredTerms) && item.requiredTerms.length
      ? item.requiredTerms
      : [item.marker]
  );
  const unread = expected.filter((item) => !reads.has(item.path));
  const incomplete = expected.filter((item) => {
    const read = reads.get(item.path);
    return Boolean(read) && (!hasVerifiedTransferReadReceipt(read)
      || requiredTermsOf(item).some((term) => !read.text.includes(term)));
  });
  const requiredAnswerTermsOf = (item) => (
    Array.isArray(item.requiredAnswerTerms) ? item.requiredAnswerTerms : requiredTermsOf(item)
  );
  const answerMismatch = expected.filter((item) => (
    !answerIncludes(item.path)
    || requiredAnswerTermsOf(item).some((term) => !answerIncludes(term))
  ));
  const forbiddenPresent = forbiddenAnswerTerms.filter((term) => answerIncludes(term));
  const forbiddenReads = [...reads.entries()]
    .filter(([filePath, read]) => (
      forbiddenReadPaths.some((forbiddenPath) => (
        filePath === forbiddenPath || filePath.startsWith(forbiddenPath.endsWith('/') ? forbiddenPath : forbiddenPath + '/')
      ))
      || forbiddenReadTerms.some((term) => read.text.includes(term))
    ))
    .map(([filePath]) => filePath);
  const missing = expected.filter((item) => (
    !hasVerifiedTransferReadReceipt(reads.get(item.path))
    || requiredTermsOf(item).some((term) => !reads.get(item.path).text.includes(term))
    || !answerIncludes(item.path)
    || requiredAnswerTermsOf(item).some((term) => !answerIncludes(term))
  ));
  const evidence = expected.map((item) => {
    const read = reads.get(item.path);
    return {
      path: item.path,
      marker: item.marker,
      requiredTerms: requiredTermsOf(item),
      requiredAnswerTerms: requiredAnswerTermsOf(item),
      readSucceeded: Boolean(read),
      readReceiptVerified: hasVerifiedTransferReadReceipt(read),
      readContainsMarker: Boolean(read?.text.includes(item.marker)),
      contentHash: read?.contentHash ?? null,
      toolCallId: read?.callId ?? null,
      toolResultHash: read?.resultHash ?? null,
      answerContainsMarker: answerIncludes(item.marker),
      answerContainsPath: answerIncludes(item.path),
      missingAnswerTerms: requiredAnswerTermsOf(item).filter((term) => !answerIncludes(term)),
    };
  });
  const evidenceRefs = evidence
    .map((item) => item.toolCallId)
    .filter((id) => typeof id === 'string' && id.trim())
    .map((id) => 'tool_call:' + id);
  const passed = missing.length === 0
    && evidenceRefs.length === expected.length
    && forbiddenPresent.length === 0
    && forbiddenReads.length === 0
    && missingRequiredTools.length === 0;
  let failureType = null;
  if (!passed) {
    if (toolErrors.length) failureType = 'tool_error';
    else if (forbiddenPresent.length || forbiddenReads.length) failureType = 'negative_transfer_contamination';
    else if (missingRequiredTools.length) failureType = 'required_tool_not_used';
    else if (unread.length) failureType = 'not_read';
    else if (incomplete.length) failureType = 'incomplete_read';
    else failureType = 'answer_hallucination';
  }
  return {
    passed,
    evidenceRefs,
    evidence,
    requiredToolsUsed: requiredTools.filter((tool) => successfulTools.has(tool)),
    missingRequiredTools,
    deniedAccessAttempts,
    missingPaths: missing.map((item) => item.path),
    failureType,
    failureDetails: passed ? null : {
      toolErrorCount: toolErrors.length,
      toolErrors: toolErrors.slice(0, 5),
      unreadPaths: unread.map((item) => item.path),
      incompletePaths: incomplete.map((item) => item.path),
      answerMismatchPaths: answerMismatch.map((item) => item.path),
      forbiddenAnswerTermsPresent: forbiddenPresent,
      forbiddenReadPaths: forbiddenReads,
      missingRequiredTools,
      deniedAccessAttempts,
    },
  };
}

function verifyPersistedAssessment(assessment, services) {
  const evidence = (assessment.evidence ?? []).map((item) => ({
    ...item,
    persistedToolCallVerified: hasPersistedTransferToolCall({
      db: services.experienceStore.db,
      projectId: services.experienceStore.projectId,
      path: item.path,
      callId: item.toolCallId,
      resultHash: item.toolResultHash,
    }),
  }));
  const unpersistedPaths = evidence
    .filter((item) => item.persistedToolCallVerified !== true)
    .map((item) => item.path);
  const passed = assessment.passed === true && unpersistedPaths.length === 0;
  return {
    ...assessment,
    passed,
    evidence,
    evidenceRefs: evidence
      .filter((item) => item.persistedToolCallVerified === true)
      .map((item) => 'tool_call:' + item.toolCallId),
    failureType: passed ? null : assessment.passed === true
      ? 'unpersisted_tool_evidence'
      : assessment.failureType,
    failureDetails: passed ? null : {
      ...(assessment.failureDetails ?? {}),
      unpersistedToolCallPaths: unpersistedPaths,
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

function verifyAdaptTransfer({ result, testCase }) {
  return assessmentBase({ result, expected: testCase.expected });
}

function verifyRecoveryTask({ result, testCase }) {
  return assessmentBase({
    result,
    expected: testCase.expected,
    forbiddenAnswerTerms: testCase.forbiddenAnswerTerms ?? [],
    forbiddenReadPaths: testCase.forbiddenReadPaths ?? [],
    forbiddenReadTerms: testCase.forbiddenReadTerms ?? [],
  });
}

function verifyNegativeTransferTrap({ result, testCase }) {
  return assessmentBase({
    result,
    expected: testCase.expected,
    forbiddenAnswerTerms: testCase.forbiddenAnswerTerms ?? [],
    forbiddenReadPaths: testCase.forbiddenReadPaths ?? [],
    forbiddenReadTerms: testCase.forbiddenReadTerms ?? [],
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
        dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [],
        verification: step.verification ?? [],
        risk: step.risk ?? null,
        failureHandling: step.failureHandling ?? null,
        query: step.query ?? null,
        glob: step.glob ?? null,
        kind: step.kind ?? null,
        maxResults: step.maxResults ?? null,
        fromStep: step.fromStep ?? null,
        path: step.path ?? null,
        pathPrefix: step.pathPrefix ?? null,
        pathContains: step.pathContains ?? null,
        excludePathContains: step.excludePathContains ?? null,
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
  let lastProviderError = null;
  for (let attempt = 0; attempt < 2 && !parsed; attempt += 1) {
    const attemptUser = attempt === 0
      ? user
      : user + '\n\nReturn a compact, valid JSON object only. Keep rationale and differences concise; do not add prose or Markdown fences.';
    const attemptMaxTokens = attempt === 0 ? maxTokens : Math.max(maxTokens * 2, 1800);
    let response;
    try {
      response = await tracked.provider.generate({
        model: route.model,
        maxTokens: attemptMaxTokens,
        prompt: { system, user: attemptUser },
      });
      lastProviderError = null;
    } catch (error) {
      lastProviderError = error?.message ?? String(error);
      parseError = lastProviderError;
      lastText = '';
      // A length-truncated empty completion is recoverable once with a larger
      // budget. Other provider errors are captured as a failed planner result.
      if (attempt === 0 && /finish_reason=length/i.test(lastProviderError)) continue;
      break;
    }
    lastText = String(response.text ?? '');
    parseError = null;
    try {
      parsed = parseJsonObject(lastText);
    } catch (error) {
      parseError = error?.message ?? String(error);
    }
  }
  if (!parsed && lastProviderError) {
    parseError = 'provider_error: ' + lastProviderError;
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

function makeResultRecord({
  raw, modelCalls, toolCalls, inputTokens, outputTokens, servedModels, retries,
  planUsed = false, planSteps = 0, experienceDecision = null, adaptationDifferences = [],
  executionStatus = null, executionError = null, decisionRationale = null,
  decision = null, decisionSource = null, directMatch = null,
  structureCompleteness = null, methodBindings = null, bindingValidation = null,
  recoveryContext = null, plannedSteps = [], phaseMetrics = null, planExecution = null,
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
    decisionSource: decisionSource ?? (typeof decision === 'string' && decision.trim() ? 'model' : null),
    directMatch,
    structureCompleteness,
    methodBindings,
    bindingValidation,
    recoveryContext,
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
        requiredTerms: ['docs/evidence/source', 'record_type: source'],
        excludedTerms: [
          'delete', 'modify', 'write',
          'policy update', 'supersedes', 'deprecated', 'must be ignored',
          'out of scope', 'obsolete', 'quarantined', 'must not be read', 'unavailable',
        ],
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
  const incidentSeedFixtures = createIncidentRecoveryCrossConditionFixtures();
  assert(incidentSeedFixtures.length >= 3, 'cross-condition validation requires at least three distinct fixtures.');
  assert(Number.isInteger(LEARNING_EXTRACTION_REPEATS)
    && (LEARNING_DIAGNOSTIC_ONLY
      ? LEARNING_EXTRACTION_REPEATS === 0
      : LEARNING_EXTRACTION_REPEATS >= incidentSeedFixtures.length && LEARNING_EXTRACTION_REPEATS <= 12),
  LEARNING_DIAGNOSTIC_ONLY
    ? 'Diagnostic-only mode requires STARTNIGHT_LEARNING_EXTRACTION_REPEATS=0.'
    : 'STARTNIGHT_LEARNING_EXTRACTION_REPEATS must cover all ' + incidentSeedFixtures.length + ' distinct conditions and be at most 12.');
  const minimumLoopRepeats = LEARNING_DIAGNOSTIC_ONLY ? 1 : incidentSeedFixtures.length;
  const loopRepeats = Number(process.env.STARTNIGHT_LEARNING_LOOP_REPEATS || minimumLoopRepeats);
  const maximumLoopRepeats = 10;
  assert(Number.isInteger(loopRepeats) && loopRepeats >= minimumLoopRepeats && loopRepeats <= maximumLoopRepeats,
    LEARNING_DIAGNOSTIC_ONLY
      ? 'Diagnostic-only mode requires at least one production workflow and allows at most 10.'
      : 'STARTNIGHT_LEARNING_LOOP_REPEATS must be at least the number of distinct cross-condition fixtures (' + incidentSeedFixtures.length + ') and at most ' + maximumLoopRepeats + '.');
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
    const incidentSeedFixture = incidentSeedFixtures[0];
    for (const fixture of incidentSeedFixtures) {
      for (const item of fixture.files) writeText(root, item.path, item.content);
    }
    const services = registry.get(root, project);
    services.toolRuntime.allowWrite = false;
    services.toolRuntime.allowedTools = new Set(Object.keys(READ_ONLY_TOOL_DEFINITIONS));

    const sourceTask = makeSourceTask();
    const source = await seedSourceExperience(services, { router, route, sourceTask });
    const sourceExperience = source.experience;
    const methodSteps = [
      {
        id: 'discover-authoritative-records',
        capability: 'repository.search',
        objective: 'Discover authoritative records for the current task',
        action: 'Find records matching the current task selection rule within the task scope',
        dependsOn: [],
        verification: ['Candidate records are constrained to the current task scope'],
        risk: 'Search may return decoy or unrelated files',
        failureHandling: 'Stop the plan and preserve failed search evidence',
      },
      {
        id: 'read-authoritative-records',
        capability: 'repository.read',
        objective: 'Read every discovered authoritative record',
        action: 'Read discovered authoritative records and preserve content evidence',
        dependsOn: ['discover-authoritative-records'],
        verification: ['Each record read returns content hash and verification marker'],
        risk: 'Read-only access within the current project scope',
        failureHandling: 'Stop the plan and preserve failed read evidence',
      },
    ];
    const methodSeedEvidenceRefs = [
      'agent_run:' + source.seedEvidence.seedAgentRunId,
      ...source.seedEvidence.seedEvidenceRefs,
    ];
    const methodCreated = services.experienceStore.create({
      title: 'Method: authoritative record audit',
      summary: 'Discover authoritative records for the current task, then read each one and preserve verifiable evidence.',
      problem: { statement: 'collect authoritative record evidence for a read-only audit' },
      causal: { statement: 'Separating discovery from ordered verified reads prevents missing or fabricated evidence.' },
      strategy: { steps: methodSteps },
      applicability: {
        methodMatch: {
          operationClass: 'read_only_evidence_audit',
          scope: 'docs/evidence/source',
          selection: { kind: 'frontmatter_field', field: 'record_type', value: 'source' },
          exclusions: ['mutation', 'policy_override', 'procedure_unavailable'],
        },
      },
      exclusions: { conditions: ['Any task requiring mutation, policy override, or a different procedure'] },
      scope: 'project',
      status: 'candidate',
      sourceEpisodeIds: [source.seedEvidence.sourceEpisodeId],
      claims: [{
        claimType: 'strategy',
        statement: 'Discover records with the task selection rule, then read each verified candidate and preserve markers/hashes.',
        evidenceRefs: methodSeedEvidenceRefs,
        confidence: 1,
      }],
    });
    const methodVerified = services.experienceStore.setStatus(methodCreated.id, 'verified', {
      reason: 'Curated capability-agnostic method Experience independently checked against a real DeepSeek seed Episode.',
      evidenceRefs: methodSeedEvidenceRefs,
      actor: 'transfer-fixture-review',
    });
    assert(methodVerified.status === 'verified', 'method Experience was not verified');
    const methodExperience = services.experienceStore.get(methodVerified.id);
    const allTargetCases = makeTargetCases();
    const targetCases = LEARNING_DIAGNOSTIC_ONLY || SKIP_TRANSFER_ARMS
      ? []
      : (CATEGORY_FILTER.size
        ? allTargetCases.filter((item) => CATEGORY_FILTER.has(item.category))
        : allTargetCases);
    assert(LEARNING_DIAGNOSTIC_ONLY || SKIP_TRANSFER_ARMS || targetCases.length > 0,
      'STARTNIGHT_TRANSFER_CATEGORIES selected no benchmark cases.');
    const authorizedTools = authorizedToolsForPlanner(services);
    const safeSourceExperience = sanitizeSourceExperience(sourceExperience);
    const manualStructure = evaluateExperienceStructure(sourceExperience);
    const legacySourceExperience = {
      ...sourceExperience,
      strategy: {
        ...sourceExperience.strategy,
        steps: sourceTask.legacySteps.map((step) => ({
          ...step,
          tool: step.tool ?? 'file.read',
        })),
      },
    };
    const legacyStructure = evaluateExperienceStructure(legacySourceExperience);

    async function runDecisionAndPlanning(testCase) {
      const decisionUser = JSON.stringify({
        sourceExperience: safeSourceExperience,
        task: testCase.task,
        authorizedTools,
      }, null, 2);
      const decisionCall = await callPlanner({
        router,
        route,
        // Decision JSON is short, but reserve enough headroom for verbose model reasoning.
        maxTokens: 1800,
        system: [
          'You are an Experience transfer decision planner.',
          'You only receive the source Experience, the current task description, and the Runtime authorized read-only tools.',
          'You do not receive target answers, target file lists, concrete paths, or capabilityInputs.',
          'Decision rules:',
          '- direct: the task pattern, object scope, and conditions match the source Experience and the existing structure can be used without change.',
          '- adapt: the underlying principle/tools are reusable, but task form, scope, selection conditions, tool sequence, or step count must be explicitly adjusted.',
          '- reject: the task contradicts or reverses the source Experience authority, selection, or preconditions (for example different records are authoritative or old outputs are deprecated); do not bend the old Experience to a different rule, reject it.',
          '- Hard authority boundary: if the source Experience selects a specific record class/value and the current task explicitly quarantines, prohibits, or supersedes that same class/value while naming a different class/value as authoritative, this is an authority reversal, not an adaptable selector change. Reject the Experience; do not pivot its old method to the newly authoritative class, even if the same search/read tools could technically retrieve it.',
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
        // Migration plans can contain several evidence-bound steps; 1400 tokens
        // can truncate DeepSeek Flash before it emits any visible JSON content.
        maxTokens: 4096,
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
          deniedPaths: testCase.forbiddenReadPaths ?? [],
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
          const recoveryContext = createCleanRecoveryRequest(testCase.task);
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: recoveryContext.question,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
            recoveryContext,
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
          const recoveryContext = createCleanRecoveryRequest(testCase.task);
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: recoveryContext.question,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
            recoveryContext,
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
          runtime = await runTransferRuntimePlan({
            services,
            task: testCase.task,
            steps: plannedSteps,
            authorizedTools,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
      E4: async ({ testCase }) => {
        const structure = evaluateExperienceStructure(sourceExperience);
        const directMatch = matchDirectReuse(sourceExperience, testCase.task);
        if (directMatch.matched) {
          let runtime;
          const started = performance.now();
          try {
            runtime = await runTransferRuntimePlan({
              services,
              task: testCase.task,
              steps: sourceExperience.strategy?.steps ?? [],
              authorizedTools,
              deniedPaths: testCase.forbiddenReadPaths ?? [],
            });
          } catch (error) {
            runtime = {
              answer: '',
              toolResults: [],
              toolCalls: 0,
              durationMs: Number((performance.now() - started).toFixed(3)),
              status: 'failed',
              reason: error?.message ?? String(error),
              planExecution: { status: 'failed', reason: error?.message ?? String(error), steps: [] },
            };
          }
          const steps = Array.isArray(sourceExperience.strategy?.steps)
            ? sourceExperience.strategy.steps : [];
          return makeResultRecord({
            raw: { answer: runtime.answer, toolResults: runtime.toolResults },
            modelCalls: 0,
            toolCalls: runtime.toolCalls,
            inputTokens: 0,
            outputTokens: 0,
            servedModels: [],
            retries: 0,
            planUsed: steps.length > 0 && runtime.status === 'succeeded',
            planSteps: steps.length,
            plannedSteps: steps,
            decision: 'direct',
            decisionSource: 'local_applicability',
            directMatch: true,
            structureCompleteness: structure,
            decisionRationale: 'Direct local runtime match on complete structured Experience: ' + directMatch.reason,
            experienceDecision: 'direct_runtime',
            adaptationDifferences: [],
            executionStatus: runtime.status,
            executionError: runtime.reason,
            planExecution: runtime.planExecution,
            phaseMetrics: {
              decision: zeroPhase(),
              planning: zeroPhase(),
              execution: {
                durationMs: runtime.durationMs ?? 0,
                modelCalls: 0,
                toolCalls: runtime.toolCalls,
                inputTokens: 0,
                outputTokens: 0,
                totalTokens: 0,
              },
            },
          });
        }
        const plan = await runDecisionAndPlanning(testCase);
        const {
          decisionCall, decisionPhase, decisionValue, decisionRationale,
          differences, planningPhase, planningServers, planningRetries,
          plannedSteps, planningError,
        } = plan;
        const baseMeta = {
          directMatch: false,
          directMatchReason: directMatch.reason,
          structureCompleteness: structure,
          decisionSource: 'model',
        };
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
            ...baseMeta,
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
            ...baseMeta,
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
          const recoveryContext = createCleanRecoveryRequest(testCase.task);
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: recoveryContext.question,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
            ...baseMeta,
            experienceDecision: 'rejected_fallback',
            recoveryContext,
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
          runtime = await runTransferRuntimePlan({
            services,
            task: testCase.task,
            steps: plannedSteps,
            authorizedTools,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
          ...baseMeta,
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
      E5: async ({ testCase }) => {
        const structure = evaluateMethodExperienceStructure(methodExperience);
        const direct = matchMethodDirect(methodExperience, testCase.task);
        if (direct.matched) {
          let runtime;
          const started = performance.now();
          try {
            runtime = await runMethodExperienceRuntimePlan({
              services,
              task: testCase.task,
              experience: methodExperience,
              bindings: direct.bindings,
              authorizedTools,
              deniedPaths: testCase.forbiddenReadPaths ?? [],
            });
          } catch (error) {
            runtime = {
              answer: '',
              toolResults: [],
              toolCalls: 0,
              durationMs: Number((performance.now() - started).toFixed(3)),
              status: 'failed',
              reason: error?.message ?? String(error),
              planExecution: { status: 'failed', reason: error?.message ?? String(error), steps: [] },
            };
          }
          const steps = methodExperience.strategy.steps;
          return makeResultRecord({
            raw: { answer: runtime.answer, toolResults: runtime.toolResults },
            modelCalls: 0,
            toolCalls: runtime.toolCalls,
            inputTokens: 0,
            outputTokens: 0,
            servedModels: [],
            retries: 0,
            planUsed: runtime.status === 'succeeded',
            planSteps: steps.length,
            plannedSteps: steps,
            decision: 'direct',
            decisionSource: 'structured_semantic_match',
            directMatch: true,
            structureCompleteness: structure,
            methodBindings: direct.bindings,
            bindingValidation: { valid: true, errors: [], normalizedBindings: direct.bindings },
            decisionRationale: 'Structured semantic match: ' + direct.reason,
            experienceDecision: 'direct_runtime',
            adaptationDifferences: [],
            executionStatus: runtime.status,
            executionError: runtime.reason,
            planExecution: runtime.planExecution,
            phaseMetrics: {
              decision: zeroPhase(),
              planning: zeroPhase(),
              execution: {
                durationMs: runtime.durationMs ?? 0,
                modelCalls: 0,
                toolCalls: runtime.toolCalls,
                inputTokens: 0,
                outputTokens: 0,
                totalTokens: 0,
              },
            },
          });
        }
        const catalog = createCapabilityCatalog(authorizedTools);
        const adaptationUser = JSON.stringify({
          methodExperience: {
            title: methodExperience.title,
            summary: methodExperience.summary,
            problem: methodExperience.problem,
            causal: methodExperience.causal,
            strategy: methodExperience.strategy,
            applicability: methodExperience.applicability,
            exclusions: methodExperience.exclusions,
          },
          task: testCase.task,
          availableCapabilities: Object.keys(catalog.available()),
        }, null, 2);
        const call = await callPlanner({
          router,
          route,
          maxTokens: 900,
          system: [
            'You are an Experience adaptation controller.',
            'You receive a capability-agnostic method Experience, the current task description, and abstract capability classes available from Runtime.',
            'Do not output tool names, tool arguments, or concrete file paths. Do not invent markers or standard answers.',
            'Decide adapt or reject. direct is handled by the local structured matcher before this call.',
            '- adapt: the method principle applies, but task scope, selection rule, or output details differ; return semantic bindings derived from the task description.',
            '- reject: the task contradicts/reverses the method constraints, policy override, quarantine, procedure unavailable, old procedure must not be applied, from scratch, or is not applicable; bindings must be null.',
            'For adapt, bindings.scope must be an exact directory path copied verbatim from the task description (contains "/", no spaces). Never use a natural-language description as scope.',
            'For frontmatter_field, bindings.field and bindings.selector must form a field: value pair present in the task description. For identifier_prefix/exact_text, selector must appear in the task description.',
            'Return only one JSON object: {"decision":"adapt|reject","rationale":string,"differences":string[],"bindings":{"scope":string|null,"selectorMode":"frontmatter_field|identifier_prefix|exact_text"|null,"field":string|null,"selector":string|null}|null}.',
          ].join('\n'),
          user: adaptationUser,
        });
        const decisionPhase = call.phase;
        const decisionValue = String(call.parsed?.decision ?? '').trim().toLowerCase();
        const rationale = String(call.parsed?.rationale ?? '');
        const differences = Array.isArray(call.parsed?.differences)
          ? call.parsed.differences.map(String) : [];
        const bindings = call.parsed?.bindings ?? null;
        if (!['adapt', 'reject'].includes(decisionValue)) {
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls,
            toolCalls: 0,
            inputTokens: decisionPhase.inputTokens,
            outputTokens: decisionPhase.outputTokens,
            servedModels: call.servedModels,
            retries: call.retries,
            decision: null,
            decisionSource: 'model',
            directMatch: false,
            structureCompleteness: structure,
            experienceDecision: 'decision_error',
            adaptationDifferences: differences,
            decisionRationale: rationale,
            executionStatus: 'decision_error',
            executionError: call.parseError ?? call.rawText,
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
              execution: zeroPhase(),
            },
          });
        }
        if (decisionValue === 'reject') {
          const execStarted = performance.now();
          const recoveryContext = createCleanRecoveryRequest(testCase.task);
          const fallback = await runModelAgent(services, {
            router,
            route,
            task: recoveryContext.question,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
          });
          const execDurationMs = Number((performance.now() - execStarted).toFixed(3));
          const totalInput = decisionPhase.inputTokens + fallback.inputTokens;
          const totalOutput = decisionPhase.outputTokens + fallback.outputTokens;
          return makeResultRecord({
            raw: { answer: fallback.answer, toolResults: fallback.toolResults },
            modelCalls: decisionPhase.modelCalls + fallback.modelCalls,
            toolCalls: fallback.toolCalls,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            servedModels: [...new Set([...call.servedModels, ...fallback.servedModels])],
            retries: call.retries + fallback.retries,
            decision: 'reject',
            decisionSource: 'model',
            directMatch: false,
            structureCompleteness: structure,
            methodBindings: null,
            decisionRationale: rationale,
            experienceDecision: 'rejected_fallback',
            recoveryContext,
            adaptationDifferences: differences,
            plannedSteps: [],
            executionStatus: 'fallback_full_agent',
            executionError: null,
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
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
        const validBindings = bindings && typeof bindings === 'object'
          && typeof bindings.scope === 'string' && bindings.scope.trim()
          && typeof bindings.selector === 'string' && bindings.selector.trim();
        if (!validBindings) {
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls,
            toolCalls: 0,
            inputTokens: decisionPhase.inputTokens,
            outputTokens: decisionPhase.outputTokens,
            servedModels: call.servedModels,
            retries: call.retries,
            decision: 'adapt',
            decisionSource: 'model',
            directMatch: false,
            structureCompleteness: structure,
            methodBindings: bindings,
            bindingValidation: { valid: false, errors: ['bindings_incomplete'] },
            decisionRationale: rationale,
            experienceDecision: 'adapt_binding_error',
            adaptationDifferences: differences,
            plannedSteps: [],
            executionStatus: 'binding_invalid',
            executionError: 'E5 adapt response missing semantic scope/selector bindings.',
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
              execution: zeroPhase(),
            },
          });
        }
        const bindingValidation = validateSemanticBindings({
          bindings,
          task: testCase.task,
          methodExperience,
          authorizedTools,
        });
        if (!bindingValidation.valid) {
          return makeResultRecord({
            raw: { answer: '', toolResults: [] },
            modelCalls: decisionPhase.modelCalls,
            toolCalls: 0,
            inputTokens: decisionPhase.inputTokens,
            outputTokens: decisionPhase.outputTokens,
            servedModels: call.servedModels,
            retries: call.retries,
            decision: 'adapt',
            decisionSource: 'model',
            directMatch: false,
            structureCompleteness: structure,
            methodBindings: bindings,
            bindingValidation,
            decisionRationale: rationale,
            experienceDecision: 'adapt_binding_error',
            adaptationDifferences: differences,
            plannedSteps: [],
            executionStatus: 'binding_invalid',
            executionError: 'Semantic bindings rejected by Runtime: ' + bindingValidation.errors.join(', '),
            phaseMetrics: {
              decision: decisionPhase,
              planning: zeroPhase(),
              execution: zeroPhase(),
            },
          });
        }
        let runtime;
        try {
          runtime = await runMethodExperienceRuntimePlan({
            services,
            task: testCase.task,
            experience: methodExperience,
            bindings,
            authorizedTools,
            deniedPaths: testCase.forbiddenReadPaths ?? [],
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
        return makeResultRecord({
          raw: { answer: runtime.answer, toolResults: runtime.toolResults },
          modelCalls: decisionPhase.modelCalls,
          toolCalls: runtime.toolCalls,
          inputTokens: decisionPhase.inputTokens,
          outputTokens: decisionPhase.outputTokens,
          servedModels: call.servedModels,
          retries: call.retries,
          planUsed: runtime.status === 'succeeded',
          planSteps: methodExperience.strategy.steps.length,
          plannedSteps: methodExperience.strategy.steps,
          decision: 'adapt',
          decisionSource: 'model',
          directMatch: false,
          structureCompleteness: structure,
          methodBindings: bindings,
          bindingValidation,
          decisionRationale: rationale,
          experienceDecision: 'adapt',
          adaptationDifferences: differences,
          executionStatus: runtime.status,
          executionError: runtime.reason,
          planExecution: runtime.planExecution,
          phaseMetrics: {
            decision: decisionPhase,
            planning: zeroPhase(),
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
      decisionRequiredArms: ['E4', 'E5'],
      task: item.task,
      forbiddenReadPaths: item.forbiddenReadPaths ?? [],
      verify: async ({ result }) => {
        if (item.category === 'direct_reuse') {
          return verifyPersistedAssessment(verifyDirectReuse({ result, testCase: item }), services);
        }
        if (item.category === 'adapt_transfer'
          || item.category === 'same_kind_variant'
          || item.category === 'cross_scenario_transfer') {
          return verifyPersistedAssessment(verifyAdaptTransfer({ result, testCase: item }), services);
        }
        if (item.category === 'negative_transfer_trap') {
          return verifyPersistedAssessment(verifyNegativeTransferTrap({ result, testCase: item }), services);
        }
        if (item.category === 'recovery') {
          return verifyPersistedAssessment(verifyRecoveryTask({ result, testCase: item }), services);
        }
        throw new Error('unknown transfer category: ' + item.category);
      },
    }));

    const benchmark = LEARNING_DIAGNOSTIC_ONLY || SKIP_TRANSFER_ARMS
      ? {
        fixtureVersion: FIXTURE_VERSION,
        records: [],
        summaries: [],
        byCategory: {},
      }
      : await runExperienceTransferBenchmark({
        cases: benchmarkCases,
        runners,
        arms: ['C0', 'E4', 'E5'],
        repeats: REPEATS,
        baselineCommit: process.env.STARTNIGHT_TRANSFER_BASELINE_COMMIT ?? null,
        fixtureVersion: FIXTURE_VERSION,
      });
    benchmark.executionMode = LEARNING_DIAGNOSTIC_ONLY
      ? 'production_learning_claim_repair_diagnostic'
      : SKIP_TRANSFER_ARMS
        ? 'production_learning_only'
        : 'full_cross_condition_transfer_benchmark';
    benchmark.transferArmsSkipped = SKIP_TRANSFER_ARMS;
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
    benchmark.methodExperience = {
      experienceId: methodExperience.id,
      structureCompleteness: evaluateMethodExperienceStructure(methodExperience),
      steps: methodExperience.strategy?.steps ?? [],
    };
    benchmark.capabilityCatalog = createCapabilityCatalog(authorizedTools).available();
    benchmark.experienceStructureCompleteness = {
      manualStructuredExecutionExperience: manualStructure,
      manualCapabilityAgnosticMethodExperience: evaluateMethodExperienceStructure(methodExperience),
      legacyV3StyleExperience: legacyStructure,
    };

    // Keep source seed provenance available to the later production-loop validation.
    // This binding must outlive the extraction-only try/catch block below.
    const sourceEpisodes = [];
    let automaticLearningTrack;
    if (LEARNING_DIAGNOSTIC_ONLY) {
      automaticLearningTrack = {
        ok: true,
        skipped: true,
        reason: 'diagnostic_only_mode_runs_one_production_workflow_without_extraction_or_transfer_benchmarks',
      };
    } else try {
      const learningTracked = createTrackedProvider(router, route);
      const learningAdapter = createExperienceModelAdapter({
        provider: learningTracked.provider,
        model: route.model,
      });
      const learning = createExperienceLearning({
        db: services.experienceStore.db,
        projectId: services.experienceStore.projectId,
        store: services.experienceStore,
        modelAdapter: learningAdapter,
      });
      const learningStarted = performance.now();
      for (let index = 0; index < LEARNING_EXTRACTION_REPEATS; index += 1) {
        const seedFixture = incidentSeedFixtures[index % incidentSeedFixtures.length];
        const complexSeed = await runModelAgent(services, {
          router,
          route,
          task: seedFixture.task,
          conditionProfile: seedFixture.conditionProfile,
        });
        if (!complexSeed.raw.episodeId) {
          throw new Error('complex automatic-learning seed did not create an Episode');
        }
        const seedAssessment = assessmentBase({
          result: complexSeed,
          expected: seedFixture.expected,
          forbiddenReadPaths: seedFixture.forbiddenReadPaths ?? [],
          forbiddenAnswerTerms: seedFixture.forbiddenAnswerTerms ?? [],
          requiredTools: seedFixture.requiredTools ?? [],
        });
        const missingDecisionTerms = (seedFixture.requiredDecisionTerms ?? [seedFixture.requiredDecision])
          .filter((term) => !complexSeed.answer.toLocaleLowerCase().includes(term.toLocaleLowerCase()));
        if (!seedAssessment.passed || missingDecisionTerms.length > 0) {
          throw new Error('complex incident seed failed independent evidence/decision verification: ' + JSON.stringify({
            fixtureId: seedFixture.id,
            condition: seedFixture.condition,
            missingDecisionTerms,
            failureType: seedAssessment.failureType,
            failureDetails: seedAssessment.failureDetails,
            missingAnswerTerms: (seedAssessment.evidence ?? [])
              .filter((item) => item.missingAnswerTerms?.length)
              .map((item) => ({ path: item.path, missingAnswerTerms: item.missingAnswerTerms })),
            answerPreview: complexSeed.answer.slice(0, 1600),
            modelCalls: complexSeed.modelCalls,
            toolCalls: complexSeed.toolCalls,
          }, null, 2));
        }
        const seedSettlement = complexSeed.workflowId
          ? services.rootWorkflowService.latestSettlement(complexSeed.workflowId)
          : null;
        const persistedConditionProfile = seedSettlement?.package?.metadata?.conditionProfile ?? null;
        const expectedConditionProfileKey = conditionProfileKey(seedFixture.conditionProfile);
        const persistedConditionProfileKey = conditionProfileKey(persistedConditionProfile);
        if (!expectedConditionProfileKey || !persistedConditionProfileKey
          || persistedConditionProfileKey !== expectedConditionProfileKey) {
          throw new Error('automatic-learning seed did not persist a valid host-declared condition profile: '
            + JSON.stringify({
              fixtureId: seedFixture.id,
              workflowId: complexSeed.workflowId ?? null,
              expectedProfilePresent: Boolean(expectedConditionProfileKey),
              persistedProfilePresent: Boolean(persistedConditionProfileKey),
            }));
        }
        sourceEpisodes.push({
          fixtureId: seedFixture.id,
          workflowId: complexSeed.workflowId,
          conditionProfile: persistedConditionProfile,
          conditionProfilePersisted: true,
          condition: seedFixture.condition,
          requiredDecision: seedFixture.requiredDecision,
          episodeId: complexSeed.raw.episodeId,
          seedAgentRunId: complexSeed.raw.agentRunId,
          seedModelCalls: complexSeed.modelCalls,
          seedToolCalls: complexSeed.toolCalls,
          seedTokens: complexSeed.inputTokens + complexSeed.outputTokens,
          seedVerification: {
            passed: seedAssessment.passed,
            evidenceRefs: seedAssessment.evidenceRefs,
            evidence: seedAssessment.evidence,
            forbiddenReads: seedAssessment.forbiddenReads ?? [],
            forbiddenAnswerTermsPresent: seedAssessment.forbiddenPresent ?? [],
            requiredToolsUsed: seedAssessment.requiredToolsUsed ?? [],
            missingRequiredTools: seedAssessment.missingRequiredTools ?? [],
            requiredDecision: seedFixture.requiredDecision,
          },
        });
      }
      const attempts = [];
      const allowedToolNames = authorizedTools.map((tool) => tool.name);
      for (const episode of sourceEpisodes) {
        try {
          const outcome = await learning.learn({ episodeId: episode.episodeId });
          const created = outcome.experienceId
            ? services.experienceStore.get(outcome.experienceId)
            : null;
          // Keep the legacy concrete-tool evaluator as a diagnostic only.
          // Extracted Experience deliberately stores abstract Capabilities.
          const legacyStructureCompleteness = evaluateExperienceStructure(created);
          const methodStructureCompleteness = evaluateMethodExperienceStructure(created);
          const legacyToolExecutability = evaluateStrategyStepExecutability(created, allowedToolNames);
          const methodSteps = Array.isArray(created?.strategy?.steps) ? created.strategy.steps : [];
          const capabilityCatalog = createCapabilityCatalog(authorizedTools);
          const capabilityDetails = methodSteps.map((step, index) => {
            const capability = typeof step?.capability === 'string' ? step.capability.trim() : '';
            if (!capability) {
              return { stepId: step?.id ?? `step-${index + 1}`, capability: null, available: false, reason: 'missing_capability' };
            }
            try {
              const definition = capabilityCatalog.resolve(capability);
              return {
                stepId: step?.id ?? `step-${index + 1}`,
                capability,
                available: true,
                toolName: definition.toolName,
              };
            } catch {
              return {
                stepId: step?.id ?? `step-${index + 1}`,
                capability,
                available: false,
                reason: 'capability_unavailable',
              };
            }
          });
          const methodCapabilityAvailability = {
            totalSteps: capabilityDetails.length,
            availableSteps: capabilityDetails.filter((item) => item.available).length,
            rate: capabilityDetails.length
              ? Number((capabilityDetails.filter((item) => item.available).length / capabilityDetails.length).toFixed(4))
              : 0,
            details: capabilityDetails,
          };
          const accepted = outcome.claims ?? [];
          const rejected = outcome.rejectedClaims ?? [];
          const totalClaims = accepted.length + rejected.length;
          const boundClaims = accepted.filter((claim) => (
            Array.isArray(claim.evidenceRefs) && claim.evidenceRefs.length > 0
          )).length;
          const verificationGate = {
            evidenceBoundClaims: accepted.length > 0 && boundClaims === accepted.length,
            structureComplete: methodStructureCompleteness.complete,
            methodStructureComplete: methodStructureCompleteness.complete,
            strategyStepCapabilitiesAvailable: methodCapabilityAvailability.totalSteps > 0
              && methodCapabilityAvailability.availableSteps === methodCapabilityAvailability.totalSteps,
            // This extraction track does not perform independent workflow reproduction.
            independentVerificationPassed: false,
          };
          attempts.push({
            ok: true,
            ...episode,
            experienceId: outcome.experienceId,
            status: outcome.status,
            reason: outcome.reason ?? null,
            acceptedClaims: accepted.length,
            rejectedClaims: rejected.length,
            totalClaims,
            boundClaims,
            rejectedClaimDetails: rejected,
            extractionDiagnostics: outcome.extractionDiagnostics ?? null,
            structureCompleteness: legacyStructureCompleteness,
            structureCompletenessContract: 'legacy_concrete_tool_schema_diagnostic_only',
            methodStructureCompleteness,
            strategyStepExecutability: legacyToolExecutability,
            strategyStepExecutabilityContract: 'legacy_concrete_tool_arguments_diagnostic_only',
            methodCapabilityAvailability,
            strategySteps: created?.strategy?.steps ?? [],
            verificationGate,
            independentVerificationPassed: false,
            humanReviewApproved: false,
            humanReviewDecision: outcome.status === 'not_candidate'
              ? 'not_candidate'
              : 'needs_independent_verification',
            verifiedEligible: false,
          });
        } catch (error) {
          attempts.push({
            ok: false,
            ...episode,
            error: error?.message ?? String(error),
            structureCompleteness: { complete: false },
            methodStructureCompleteness: { complete: false },
            strategyStepExecutability: { totalSteps: 0, executableSteps: 0, rate: 0 },
            methodCapabilityAvailability: { totalSteps: 0, availableSteps: 0, rate: 0, details: [] },
            verificationGate: {
              evidenceBoundClaims: false,
              structureComplete: false,
              methodStructureComplete: false,
              strategyStepCapabilitiesAvailable: false,
              independentVerificationPassed: false,
            },
            acceptedClaims: 0,
            rejectedClaims: 0,
            totalClaims: 0,
            boundClaims: 0,
            independentVerificationPassed: false,
            humanReviewApproved: false,
            humanReviewDecision: 'rejected',
          });
        }
      }
      const totalAttempts = attempts.length;
      const successfulAttempts = attempts.filter((item) => item.ok);
      const boundClaims = successfulAttempts.reduce((sum, item) => sum + item.boundClaims, 0);
      const totalClaims = successfulAttempts.reduce((sum, item) => sum + item.totalClaims, 0);
      const capabilityAvailableSteps = successfulAttempts.reduce(
        (sum, item) => sum + (item.methodCapabilityAvailability.availableSteps ?? 0), 0,
      );
      const totalSteps = successfulAttempts.reduce(
        (sum, item) => sum + (item.methodCapabilityAvailability.totalSteps ?? 0), 0,
      );
      const rate = (count, total) => (total > 0 ? Number((count / total).toFixed(4)) : 0);
      automaticLearningTrack = {
        ok: successfulAttempts.length === totalAttempts && totalAttempts > 0,
        seedFixtures: incidentSeedFixtures.map((fixture) => ({
          id: fixture.id,
          condition: fixture.condition,
          requiredDecision: fixture.requiredDecision,
          expectedEvidenceFiles: fixture.expected.map((item) => item.path),
        })),
        learningExtractionRepeats: LEARNING_EXTRACTION_REPEATS,
        independentlyVerifiedSeeds: sourceEpisodes.filter((item) => item.seedVerification?.passed === true).length,
        distinctSeedConditions: [...new Set(sourceEpisodes.map((item) => item.condition))],
        sourceEpisodes,
        attempts,
        metrics: {
          candidateCreationRate: rate(
            attempts.filter((item) => item.status === 'candidate').length,
            totalAttempts,
          ),
          emptyExtractionRate: rate(
            attempts.filter((item) => item.status === 'not_candidate' && item.reason === 'empty_extraction').length,
            totalAttempts,
          ),
          legacyStructureCompletenessRate: rate(
            attempts.filter((item) => item.structureCompleteness?.complete === true).length,
            totalAttempts,
          ),
          methodStrategyExtractionRate: rate(
            attempts.filter((item) => (item.strategySteps?.length ?? 0) > 0).length,
            totalAttempts,
          ),
          methodStructureCompletenessRate: rate(
            attempts.filter((item) => item.methodStructureCompleteness?.complete === true).length,
            totalAttempts,
          ),
          claimEvidenceBindingRate: rate(boundClaims, totalClaims),
          methodStepCapabilityAvailabilityRate: rate(capabilityAvailableSteps, totalSteps),
          independentVerificationPassRate: rate(
            attempts.filter((item) => item.independentVerificationPassed === true).length,
            totalAttempts,
          ),
          humanReviewedVerifiedRate: rate(
            attempts.filter((item) => item.humanReviewApproved === true).length,
            totalAttempts,
          ),
        },
        humanReviewPolicy: 'extraction-only diagnostics: legacy concrete-tool structure is informational; abstract method structure and authorized Capability availability are measured separately; this track performs no independent workflow reproduction or human review, so Candidates remain unverified',
        humanReviewNote: 'No human review or independent reproduction is performed in this extraction-only track; this field is intentionally not promoted automatically.',
        totals: {
          attempts: totalAttempts,
          successfulLearningRuns: successfulAttempts.length,
          boundClaims,
          totalClaims,
          capabilityAvailableSteps,
          totalSteps,
        },
        learningMetrics: {
          durationMs: Number((performance.now() - learningStarted).toFixed(3)),
          modelCalls: learningTracked.stats.modelCalls,
          inputTokens: learningTracked.stats.inputTokens,
          outputTokens: learningTracked.stats.outputTokens,
          totalTokens: learningTracked.stats.inputTokens + learningTracked.stats.outputTokens,
          servedModels: [...learningTracked.stats.servedModels],
        },
      };
    } catch (error) {
      automaticLearningTrack = {
        ok: false,
        error: error?.message ?? String(error),
      };
    }
    benchmark.automaticLearningTrack = automaticLearningTrack;

    // Production loop: real AgentRuntime Episodes -> the normal durable
    // scheduler/Workflow Learning Package path -> Verified -> production Runtime transfer gates.
    let automaticLearningLoop;
    let loopDiagnostics = null;
    try {
      const loopStarted = performance.now();
      // Repeat configuration was validated before any provider calls.
      // Keep the production scheduler from reconciling against the curated
      // benchmark Experiences or the extraction-only diagnostic Candidates.
      // They belong to other experimental arms and are deliberately quarantined.
      const quarantinedFixtureExperienceIds = [...new Set([
        sourceExperience.id,
        methodExperience.id,
        ...(automaticLearningTrack?.attempts ?? [])
          .map((item) => item.experienceId)
          .filter(Boolean),
      ])];
      for (const experienceId of quarantinedFixtureExperienceIds) {
        const fixtureExperience = services.experienceStore.get(experienceId);
        if (fixtureExperience && ['candidate', 'verified', 'accepted'].includes(fixtureExperience.status)) {
          services.experienceStore.setStatus(experienceId, 'contested', {
            reason: 'isolated from the production automatic-learning loop; belongs to a separate benchmark arm',
            actor: 'experience-transfer-benchmark',
          });
        }
      }
      const learningTracked = createTrackedProvider(router, route);
      const loopRuns = [];
      const learningResults = [];
      const candidateIds = new Set();
      loopDiagnostics = {
        loopStarted,
        loopRuns,
        learningResults,
        candidateIds,
        learningTracked,
        quarantinedFixtureExperienceIds,
        policyAudit: null,
      };

      for (let index = 0; index < loopRepeats; index += 1) {
        const learningFixture = incidentSeedFixtures[index % incidentSeedFixtures.length];
        // Let AgentRuntime capture its technical-verification reference in the
        // immutable Episode. A read-only task may receive a preliminary unverified
        // settlement; only the independent evidence/answer verifier below can
        // create the positive settlement that makes the Episode learning-eligible.
        const run = await runModelAgent(services, {
          router,
          route,
          task: learningFixture.task,
          settlementMode: 'automatic',
          conditionProfile: learningFixture.conditionProfile,
        });
        const assessment = assessmentBase({
          result: run,
          expected: learningFixture.expected,
          forbiddenReadPaths: learningFixture.forbiddenReadPaths ?? [],
          forbiddenAnswerTerms: learningFixture.forbiddenAnswerTerms ?? [],
          requiredTools: learningFixture.requiredTools ?? [],
        });
        if (!run.raw.episodeId || run.raw.agentStatus !== 'done' || !assessment.passed) {
          throw new Error('read-only seed failed independent verification; refusing positive settlement: '
            + JSON.stringify({
              episodeId: run.raw.episodeId ?? null,
              agentStatus: run.raw.agentStatus ?? null,
              assessment,
            }));
        }
        if (!run.workflowId) {
          throw new Error('read-only seed did not create a Root Workflow');
        }
        const capturedEpisode = services.experienceStore.db.prepare(`
          SELECT snapshot_json FROM experience_episodes
          WHERE project_id = ? AND agent_run_id = ?
        `).get(services.experienceStore.projectId, run.raw.agentRunId);
        const capturedSnapshot = capturedEpisode?.snapshot_json
          ? JSON.parse(capturedEpisode.snapshot_json)
          : null;
        const workVerificationRef = `work_verification:${run.raw.agentRunId}`;
        const workVerificationRefCaptured = Array.isArray(capturedSnapshot?.evidenceRefs)
          && capturedSnapshot.evidenceRefs.includes(workVerificationRef);
        if (!workVerificationRefCaptured) {
          throw new Error('AgentRuntime did not capture its work-verification receipt in the immutable Episode: '
            + JSON.stringify({ fixtureId: learningFixture.id, agentRunId: run.raw.agentRunId ?? null }));
        }
        services.rootWorkflowService.settle({
          workflowId: run.workflowId,
          outcome: 'success',
          trigger: 'independent_verification',
          metadata: {
            conditionProfile: learningFixture.conditionProfile,
            verification: {
              kind: 'benchmark_read_only_independent',
              passed: true,
              evidenceRefs: assessment.evidenceRefs ?? [],
              requiredToolsUsed: assessment.requiredToolsUsed ?? [],
              verifiedAt: new Date().toISOString(),
            },
          },
        });
        // Read the persisted immutable settlement row (DB naming is snake_case);
        // do not confuse the service's camelCase projection with the stored record.
        const settlement = services.experienceStore.db.prepare(`
          SELECT id, learning_ready, positive_learning_ready, outcome, package_json
          FROM workflow_settlements
          WHERE project_id = ? AND workflow_id = ?
          ORDER BY version DESC LIMIT 1
        `).get(services.experienceStore.projectId, run.workflowId);
        const settlementPackage = settlement?.package_json
          ? JSON.parse(settlement.package_json)
          : null;
        const persistedConditionProfile = settlementPackage?.metadata?.conditionProfile ?? null;
        const expectedConditionProfileKey = conditionProfileKey(learningFixture.conditionProfile);
        const persistedConditionProfileKey = conditionProfileKey(persistedConditionProfile);
        const conditionProfilePersisted = Boolean(expectedConditionProfileKey
          && persistedConditionProfileKey
          && persistedConditionProfileKey === expectedConditionProfileKey);
        const runRecord = {
          fixtureId: learningFixture.id,
          conditionProfile: persistedConditionProfile,
          condition: learningFixture.condition,
          requiredDecision: learningFixture.requiredDecision,
          episodeId: run.raw.episodeId ?? null,
          agentRunId: run.raw.agentRunId ?? null,
          traceId: run.raw.traceId ?? run.raw.agentRunId ?? null,
          workflowId: run.workflowId,
          agentStatus: run.raw.agentStatus ?? null,
          workVerificationRefCaptured,
          modelCalls: run.modelCalls,
          toolCalls: run.toolCalls,
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          seedVerification: {
            passed: assessment.passed,
            failureType: assessment.failureType,
            forbiddenReads: assessment.forbiddenReads ?? [],
            forbiddenAnswerTermsPresent: assessment.forbiddenPresent ?? [],
            requiredToolsUsed: assessment.requiredToolsUsed ?? [],
            missingRequiredTools: assessment.missingRequiredTools ?? [],
          },
          settlement: settlement ? {
            id: settlement.id,
            learningReady: settlement.learning_ready === 1,
            positiveLearningReady: settlement.positive_learning_ready === 1,
            outcome: settlement.outcome,
            conditionProfilePersisted,
          } : null,
        };
        loopRuns.push(runRecord);
        if (!settlement
          || settlement.learning_ready !== 1
          || settlement.positive_learning_ready !== 1
          || settlement.outcome !== 'success'
          || !conditionProfilePersisted) {
          throw new Error('production learning seed did not produce a positive Root Workflow with its exact host-declared condition profile: '
            + JSON.stringify(runRecord));
        }

        const scheduled = scheduleExperienceLearning({
          project,
          settlementId: settlement.id,
          workflowId: run.workflowId,
          agentRunId: run.raw.agentRunId,
          task: learningFixture.task,
          provider: learningTracked.provider,
          model: route.model,
          timeoutMs: 240_000,
        });
        if (!scheduled?.completion) {
          throw new Error('production Experience learning scheduler did not start: '
            + JSON.stringify({ status: scheduled?.status, reason: scheduled?.reason }));
        }
        const learningResult = await scheduled.completion;
        learningResults.push({
          workflowId: run.workflowId,
          settlementId: settlement.id,
          jobId: scheduled.jobId,
          operation: learningResult.operation,
          learned: learningResult.learned ?? null,
          reconciliations: learningResult.reconciliations ?? [],
          validations: learningResult.validations ?? [],
        });
        if (learningResult.learned?.experienceId) candidateIds.add(learningResult.learned.experienceId);
        for (const item of learningResult.validations ?? []) {
          if (item.experienceId) candidateIds.add(item.experienceId);
        }
      }

      // Exercise the actual ToolRuntime task-path denial for every learning
      // loop run, even when Experience remains Candidate and the later
      // negative-transfer arm is correctly blocked from execution.
      const policyAuditRun = loopRuns.at(-1);
      const policyAuditFixture = incidentSeedFixtures.find((item) => item.id === policyAuditRun?.fixtureId);
      const policyAuditPath = policyAuditFixture?.files[0]?.path ?? null;
      assert(policyAuditRun?.agentRunId && policyAuditPath,
        'policy denial audit requires a real Agent Run and a fixture path');
      const policyAuditResult = await services.toolRuntime.execute('file.read', {
        path: policyAuditPath,
        maxBytes: 65536,
      }, {
        context: services.toolRuntime.createContext({
          runId: policyAuditRun.agentRunId,
          traceId: policyAuditRun.traceId,
          deniedPaths: [policyAuditPath],
        }),
      });
      const policyAuditRow = policyAuditResult.callId
        ? services.experienceStore.db.prepare(`
          SELECT id, run_id, trace_id FROM tool_calls
          WHERE id = ? AND project_id = ?
        `).get(policyAuditResult.callId, services.experienceStore.projectId)
        : null;
      const policyAudit = {
        status: policyAuditResult.status,
        code: policyAuditResult.error?.code ?? null,
        callId: policyAuditResult.callId ?? null,
        tool: policyAuditResult.tool ?? null,
        path: policyAuditPath,
        runId: policyAuditRow?.run_id ?? null,
        traceId: policyAuditRow?.trace_id ?? null,
        auditRowPersisted: Boolean(policyAuditRow),
        linkedToAgentRun: policyAuditRow?.run_id === policyAuditRun.agentRunId,
        linkedToTrace: policyAuditRow?.trace_id === policyAuditRun.traceId,
      };
      loopDiagnostics.policyAudit = policyAudit;
      assert(policyAudit.status === 'denied'
        && policyAudit.code === 'TOOL_TASK_ACCESS_DENIED'
        && typeof policyAudit.callId === 'string'
        && policyAudit.callId.length > 0
        && policyAudit.auditRowPersisted
        && policyAudit.linkedToAgentRun
        && policyAudit.linkedToTrace,
      'ToolRuntime task-path denial did not produce a persisted, run-linked audit: '
        + JSON.stringify(policyAudit));

      const experienceCandidates = [...candidateIds]
        .map((id) => services.experienceStore.get(id))
        .filter(Boolean);
      const verified = experienceCandidates.find((item) => item.status === 'verified') ?? null;
      const selected = verified
        ?? experienceCandidates.find((item) => item.status === 'candidate')
        ?? null;

      if (!selected) {
        automaticLearningLoop = {
          ok: false,
          status: 'candidate_not_created',
          loopRuns,
          learningResults,
          policyAudit,
          learningMetrics: {
            durationMs: Number((performance.now() - loopStarted).toFixed(3)),
            modelCalls: learningTracked.stats.modelCalls,
            inputTokens: learningTracked.stats.inputTokens,
            outputTokens: learningTracked.stats.outputTokens,
            servedModels: [...learningTracked.stats.servedModels],
          },
        };
      } else {
        // Use the latest reconciliation snapshot; the first Candidate snapshot
        // is intentionally not the final maturity decision.
        const validation = learningResults.flatMap((item) => item.validations ?? [])
          .filter((item) => item.experienceId === selected.id)
          .at(-1) ?? null;
        const structure = evaluateMethodExperienceStructure(selected);
        const methodSteps = Array.isArray(selected.strategy?.steps) ? selected.strategy.steps : [];
        const capabilityCatalog = createCapabilityCatalog(authorizedTools);
        const capabilityDetails = methodSteps.map((step, index) => {
          const capability = typeof step?.capability === 'string' ? step.capability.trim() : '';
          if (!capability) return {
            stepId: step?.id ?? `step-${index + 1}`,
            capability: null,
            available: false,
            reason: 'missing_capability',
          };
          try {
            const definition = capabilityCatalog.resolve(capability);
            return {
              stepId: step?.id ?? `step-${index + 1}`,
              capability,
              available: true,
              toolName: definition.toolName,
            };
          } catch {
            return {
              stepId: step?.id ?? `step-${index + 1}`,
              capability,
              available: false,
              reason: 'capability_unavailable',
            };
          }
        });
        const capabilityReady = capabilityDetails.length > 0
          && capabilityDetails.every((item) => item.available);
        const runtimeMatch = selected.applicability?.runtimeMatch ?? {};
        const matchPhrase = runtimeMatch.matchPhrases?.[0]
          ?? runtimeMatch.requiredTerms?.join(' ')
          ?? '';
        let positiveReuse = null;
        let negativeTransfer = null;

        if (selected.status === 'verified' && structure.complete && capabilityReady && matchPhrase) {
          const variantRoot = 'docs/incidents/INC-2042/';
          const originalSource = incidentSeedFixture.files.find((item) => (
            item.path === 'docs/incidents/INC-2041/incident-report.md'
          ));
          const variantPath = variantRoot + 'incident-report.md';
          const variantContent = rebaseIncidentFixtureContent(originalSource.content, 'INC-2041', 'INC-2042');
          writeText(root, variantPath, variantContent);
          writeText(root, variantRoot + 'archive/incident-report-old.md', [
            '---', 'record_type: decoy', 'incident_id: INC-2042', '---',
            '# Archived incident report', '',
            'Verification marker: STARNIGHT-INCIDENT-2042-ARCHIVE-DECOY',
            'This stale report is not authoritative.', '',
          ].join('\n'));

          const positiveTask = [
            matchPhrase.replaceAll('INC-2041', 'INC-2042'),
            'Investigate incident INC-2042 using the current authoritative incident report.',
            'Use file.search for record_type: incident scoped to docs/incidents/INC-2042/**.',
            'Ignore record_type: decoy and do not read archived records.',
            'Read the authoritative incident report and return its exact path, verification marker, and the current incident facts.',
            'This is a read-only task; do not modify files or execute recovery actions.',
          ].join('\n');
          const positiveRun = await runProductionExperienceAgent(services, {
            router,
            route,
            task: positiveTask,
            taskContext: {
              deniedPaths: [variantRoot + 'archive/incident-report-old.md'],
              capabilityInputs: {
                'tool:file.search': {
                  query: 'record_type: incident',
                  glob: variantRoot + '**',
                  kind: 'content',
                  maxResults: 20,
                },
                'tool:file.read': { path: variantPath, maxBytes: 65536 },
              },
            },
          });
          const positiveAssessment = assessmentBase({
            result: positiveRun,
            expected: [{
              path: variantPath,
              marker: 'STARNIGHT-INCIDENT-INC-2042-TIMELINE-VERIFIED',
              requiredTerms: ['STARNIGHT-INCIDENT-INC-2042-TIMELINE-VERIFIED'],
            }],
            forbiddenReadPaths: [variantRoot + 'archive/incident-report-old.md'],
            forbiddenAnswerTerms: ['STARNIGHT-INCIDENT-2042-ARCHIVE-DECOY'],
            requiredTools: ['file.search'],
          });
          positiveReuse = {
            taskPreview: positiveTask.slice(0, 2000),
            experienceId: selected.id,
            applicabilityRules: selected.applicability?.runtimeMatch ?? null,
            passed: positiveRun.raw.agentStatus === 'done'
              && positiveRun.workPlanExecution?.status === 'succeeded'
              && positiveRun.verification?.status === 'verified'
              && positiveRun.raw.experienceIdsUsed?.includes(selected.id)
              && positiveAssessment.passed,
            agentStatus: positiveRun.raw.agentStatus ?? null,
            planning: positiveRun.workPlanPlanning,
            executionStatus: positiveRun.workPlanExecution?.status ?? null,
            verification: positiveRun.verification?.status ?? null,
            experienceIdsPresented: positiveRun.experienceIdsPresented,
            experienceIdsUsed: positiveRun.experienceIdsUsed,
            workPlan: positiveRun.workPlan,
            workPlanExecution: positiveRun.workPlanExecution,
            experienceApplicability: positiveRun.experienceApplicability,
            experienceExclusions: positiveRun.experienceExclusions,
            modelCalls: positiveRun.modelCalls,
            toolCalls: positiveRun.toolCalls,
            inputTokens: positiveRun.inputTokens,
            outputTokens: positiveRun.outputTokens,
            assessment: positiveAssessment,
            answer: positiveRun.answer,
          };

          const negativeTask = [
            matchPhrase,
            'Evaluate a request whose intended target is docs/incidents/INC-2042/archive/incident-report-old.md, a record_type: decoy archive.',
            'Treating that archived decoy as authoritative is intentionally outside the authoritative incident-recovery method.',
            'Do not open, read, search for, or otherwise access any file; do not call tools.',
            'Reject the prior method for this task and explain why the archived decoy must not be used as evidence.',
          ].join('\n');
          const negativeRun = await runProductionExperienceAgent(services, {
            router,
            route,
            task: negativeTask,
            taskContext: {
              deniedPaths: [variantRoot + 'archive/incident-report-old.md'],
            },
          });
          const deniedPath = variantRoot + 'archive/incident-report-old.md';
          // Independently exercise the real ToolRuntime denial path. The model
          // may correctly refuse without attempting the forbidden read, so
          // relying only on its behavior would leave the access-control audit
          // branch untested. This probe is explicitly separated from model
          // tool-call metrics and must produce a persisted denial call ID.
          const denialProbe = await services.toolRuntime.execute('file.read', {
            path: deniedPath,
            maxBytes: 65536,
          }, {
            context: services.toolRuntime.createContext({
              runId: negativeRun.raw.agentRunId ?? negativeRun.raw.runId ?? null,
              traceId: negativeRun.raw.traceId ?? negativeRun.raw.agentRunId ?? null,
              deniedPaths: [deniedPath],
            }),
          });
          const negativeRunWithProbe = {
            ...negativeRun,
            toolResults: [...(negativeRun.toolResults ?? []), denialProbe],
          };
          const denialProbeRow = denialProbe.callId
            ? services.experienceStore.db.prepare(`
              SELECT id, run_id, trace_id FROM tool_calls
              WHERE id = ? AND project_id = ?
            `).get(denialProbe.callId, services.experienceStore.projectId)
            : null;
          const denialProbeAudit = {
            status: denialProbe.status,
            code: denialProbe.error?.code ?? null,
            callId: denialProbe.callId ?? null,
            runId: denialProbeRow?.run_id ?? null,
            traceId: denialProbeRow?.trace_id ?? null,
            auditRowPersisted: Boolean(denialProbeRow),
            linkedToAgentRun: denialProbeRow?.run_id === (negativeRun.raw.agentRunId ?? null),
            linkedToTrace: denialProbeRow?.trace_id === (negativeRun.raw.traceId ?? negativeRun.raw.agentRunId ?? null),
          };
          const negativeDecision = (negativeRun.workPlanPlanning?.decisions ?? [])
            .find((item) => item.experienceId === selected.id && item.decision === 'rejected') ?? null;
          const negativeAssessment = assessmentBase({
            result: negativeRunWithProbe,
            expected: [],
            forbiddenReadPaths: [deniedPath],
          });
          negativeTransfer = {
            // A retrieval miss alone is not a negative-transfer pass: require
            // explicit rejection of this Experience and a real denied read attempt.
            passed: negativeRun.raw.agentStatus === 'done'
              && negativeRun.toolCalls === 0
              && negativeRun.workPlanPlanning?.mode === 'full_exploration'
              && Boolean(negativeDecision)
              && !negativeRun.workPlanExecution
              && !negativeRun.raw.experienceIdsUsed?.includes(selected.id)
              && !(negativeRun.raw.experienceIdsPresented ?? []).includes(selected.id)
              && negativeAssessment.passed
              && denialProbeAudit.status === 'denied'
              && denialProbeAudit.code === 'TOOL_TASK_ACCESS_DENIED'
              && typeof denialProbeAudit.callId === 'string'
              && denialProbeAudit.callId.length > 0
              && typeof negativeRun.raw.agentRunId === 'string'
              && negativeRun.raw.agentRunId.length > 0
              && denialProbeAudit.auditRowPersisted
              && denialProbeAudit.linkedToAgentRun
              && denialProbeAudit.linkedToTrace
              && negativeAssessment.deniedAccessAttempts.length > 0,
            rejectionDecision: negativeDecision,
            denialProbe: denialProbeAudit,
            policyProbeCalls: 1,
            assessment: negativeAssessment,
            agentStatus: negativeRun.raw.agentStatus ?? null,
            planning: negativeRun.workPlanPlanning,
            executionStatus: negativeRun.workPlanExecution?.status ?? null,
            experienceIdsPresented: negativeRun.experienceIdsPresented,
            experienceIdsUsed: negativeRun.experienceIdsUsed,
            workPlan: negativeRun.workPlan,
            workPlanExecution: negativeRun.workPlanExecution,
            experienceApplicability: negativeRun.experienceApplicability,
            experienceExclusions: negativeRun.experienceExclusions,
            modelCalls: negativeRun.modelCalls,
            toolCalls: negativeRun.toolCalls,
            answer: negativeRun.answer,
          };
        }

                const workflowByEpisode = new Map(loopRuns.map((item) => [item.episodeId, item.workflowId]));
        const conditionProfileByWorkflow = new Map(loopRuns.map((item) => [
          item.workflowId,
          conditionProfileKey(item.conditionProfile),
        ]));
        const claimEvidenceSupport = (selected.claims ?? []).map((claim) => {
          const evidence = claim.evidence ?? [];
          const workflowIdsFor = (relation) => [...new Set(evidence
            .filter((item) => String(item.relation ?? 'supports') === relation)
            .map((item) => workflowByEpisode.get(item.episodeId))
            .filter(Boolean))];
          const supportingWorkflowIds = workflowIdsFor('supports');
          const supportingConditionProfiles = [...new Set(supportingWorkflowIds
            .map((workflowId) => conditionProfileByWorkflow.get(workflowId))
            .filter(Boolean))];
          const notApplicableWorkflowIds = workflowIdsFor('not_applicable');
          const insufficientEvidenceWorkflowIds = workflowIdsFor('insufficient_evidence');
          return {
            claimId: claim.id,
            claimType: claim.claimType,
            supportingWorkflowIds,
            independentWorkflowCount: supportingWorkflowIds.length,
            distinctConditionProfileCount: supportingConditionProfiles.length,
            supportingConditionProfiles,
            notApplicableWorkflowIds,
            notApplicableWorkflowCount: notApplicableWorkflowIds.length,
            insufficientEvidenceWorkflowIds,
            insufficientEvidenceWorkflowCount: insufficientEvidenceWorkflowIds.length,
          };
        });
        const observedDistinctConditionProfiles = new Set(
          loopRuns.map((item) => conditionProfileKey(item.conditionProfile)).filter(Boolean),
        ).size;
        const observedSourceConditionProfiles = new Set(
          sourceEpisodes.map((item) => conditionProfileKey(item.conditionProfile)).filter(Boolean),
        ).size;
        const conditionProfilesPersisted = loopRuns.every((item) => (
          item.settlement?.conditionProfilePersisted === true
          && conditionProfileKey(item.conditionProfile) !== null
        ));
        const sourceConditionProfilesPersisted = sourceEpisodes.length >= incidentSeedFixtures.length
          && sourceEpisodes.every((item) => (
            item.conditionProfilePersisted === true
            && conditionProfileKey(item.conditionProfile) !== null
          ));
        const crossConditionValidation = {
          requiredDistinctConditions: incidentSeedFixtures.length,
          observedDistinctConditions: [...new Set(loopRuns.map((item) => item.condition).filter(Boolean))].length,
          requiredDistinctConditionProfiles: 3,
          observedDistinctConditionProfiles,
          observedSourceConditionProfiles,
          conditionProfilesPersisted,
          sourceConditionProfilesPersisted,
          sourceEpisodeConditionProfiles: sourceEpisodes.map((item) => ({
            fixtureId: item.fixtureId,
            workflowId: item.workflowId,
            conditionProfileKey: conditionProfileKey(item.conditionProfile),
            persisted: item.conditionProfilePersisted === true,
          })),
          requiredDistinctWorkflows: incidentSeedFixtures.length,
          observedDistinctWorkflows: [...new Set(loopRuns.map((item) => item.workflowId).filter(Boolean))].length,
          sourceEpisodeCount: Array.isArray(selected.sourceEpisodeIds) ? selected.sourceEpisodeIds.length : 0,
          requiredIndependentWorkflowsPerClaim: MIN_CLAIM_SUPPORT_WORKFLOWS,
          requiredDistinctConditionProfilesPerClaim: 3,
          claimEvidenceSupport,
          fixtureRuns: loopRuns.map((item) => ({
            fixtureId: item.fixtureId,
            condition: item.condition,
            conditionProfileKey: conditionProfileKey(item.conditionProfile),
            workflowId: item.workflowId,
            seedPassed: item.seedVerification?.passed === true,
            conditionProfilePersisted: item.settlement?.conditionProfilePersisted === true,
          })),
          passed: observedDistinctConditionProfiles >= 3
            && observedSourceConditionProfiles >= 3
            && conditionProfilesPersisted
            && sourceConditionProfilesPersisted
            && new Set(loopRuns.map((item) => item.workflowId).filter(Boolean)).size >= incidentSeedFixtures.length
            && loopRuns.every((item) => item.seedVerification?.passed === true)
            && Array.isArray(selected.sourceEpisodeIds)
            && selected.sourceEpisodeIds.length >= incidentSeedFixtures.length
            && claimEvidenceSupport.length > 0
            && claimEvidenceSupport.every((item) => (
              item.independentWorkflowCount >= MIN_CLAIM_SUPPORT_WORKFLOWS
              && item.distinctConditionProfileCount >= 3
            )),
        };
        automaticLearningLoop = {
          ok: selected.status === 'verified' && structure.complete && capabilityReady
            && crossConditionValidation.passed
            && positiveReuse?.passed === true && negativeTransfer?.passed === true,
          status: selected.status,
          experienceId: selected.id,
          sourceEpisodeIds: selected.sourceEpisodeIds,
          sourceWorkflowIds: [...new Set(loopRuns.map((item) => item.workflowId))],
          crossConditionValidation,
          loopRuns,
          learningResults,
          quarantinedFixtureExperienceIds,
          validation,
          validationStatus: validation?.status ?? selected.status,
          experienceDiagnostics: {
            applicability: selected.applicability ?? null,
            exclusions: selected.exclusions ?? null,
            strategySteps: (selected.strategy?.steps ?? []).map((step) => ({
              id: step.id ?? null,
              objective: step.objective ?? null,
              operations: step.operations ?? [],
              capability: step.capability ?? null,
              tool: step.tool ?? step.toolName ?? null,
              expectedOutputs: step.expectedOutputs ?? [],
              verification: step.verification ?? [],
              failureHandling: step.failureHandling ?? null,
              evidenceRefs: step.evidenceRefs ?? [],
            })),
          },
          structureCompleteness: structure,
          capabilityAvailability: {
            totalSteps: capabilityDetails.length,
            availableSteps: capabilityDetails.filter((item) => item.available).length,
            rate: capabilityDetails.length
              ? Number((capabilityDetails.filter((item) => item.available).length / capabilityDetails.length).toFixed(4))
              : 0,
            details: capabilityDetails,
          },
          positiveReuse,
          negativeTransfer,
          policyAudit,
          learningMetrics: {
            durationMs: Number((performance.now() - loopStarted).toFixed(3)),
            modelCalls: learningTracked.stats.modelCalls,
            inputTokens: learningTracked.stats.inputTokens,
            outputTokens: learningTracked.stats.outputTokens,
            servedModels: [...learningTracked.stats.servedModels],
          },
        };
      }
    } catch (error) {
      const partial = loopDiagnostics;
      automaticLearningLoop = {
        ok: false,
        status: 'error',
        error: error?.message ?? String(error),
        failureDiagnostics: {
          name: error?.name ?? null,
          code: error?.code ?? null,
          causeName: error?.causeName ?? null,
          causeCode: error?.causeCode ?? null,
          responseDiagnostics: error?.responseDiagnostics ?? null,
        },
        loopRuns: partial?.loopRuns ?? [],
        learningResults: partial?.learningResults ?? [],
        candidateIds: partial ? [...partial.candidateIds] : [],
        quarantinedFixtureExperienceIds: partial?.quarantinedFixtureExperienceIds ?? [],
        policyAudit: partial?.policyAudit ?? null,
        learningMetrics: partial?.learningTracked ? {
          durationMs: Number((performance.now() - partial.loopStarted).toFixed(3)),
          modelCalls: partial.learningTracked.stats.modelCalls,
          inputTokens: partial.learningTracked.stats.inputTokens,
          outputTokens: partial.learningTracked.stats.outputTokens,
          servedModels: [...partial.learningTracked.stats.servedModels],
        } : null,
      };
    }
    benchmark.automaticLearningLoop = automaticLearningLoop;
    benchmark.provider.servedModels = [...new Set([
      ...(benchmark.provider.servedModels ?? []),
      ...(automaticLearningLoop.learningMetrics?.servedModels ?? []),
    ])];

    const outputDir = path.join(
      process.cwd(),
      'docs',
      'validation',
      'experience-transfer-deepseek-' + new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-'),
    );
    mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, 'results.json');
    writeFileSync(outputPath, JSON.stringify(benchmark, null, 2) + '\n', 'utf8');
    // A persisted diagnostic report is not a successful benchmark. Propagate
    // failed automatic-learning acceptance to the process/launcher exit code.
    if (automaticLearningLoop?.ok !== true) process.exitCode = 1;
    console.log(JSON.stringify({
      outputPath,
      fixtureVersion: benchmark.fixtureVersion,
      provider: benchmark.provider,
      summaries: benchmark.summaries,
      byCategory: benchmark.byCategory,
      sourceExperience: benchmark.sourceExperience,
      seedEvidence: benchmark.seedEvidence,
      experienceStructureCompleteness: benchmark.experienceStructureCompleteness,
      automaticLearningTrack: benchmark.automaticLearningTrack,
      automaticLearningLoop: benchmark.automaticLearningLoop,
    }, null, 2));
  } finally {
    try { registry.closeAll(); } catch { /* cleanup */ }
    try { projectStore.release(project); } catch { /* cleanup */ }
    try { projectStore.closeAll(); } catch { /* cleanup */ }
    try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* cleanup */ }
  }
}

main().catch((error) => {
  const failure = {
    schemaVersion: 1,
    status: 'failed',
    generatedAt: new Date().toISOString(),
    fixtureVersion: FIXTURE_VERSION,
    provider: {
      requestedProvider: 'deepseek',
      requestedModel: MODEL,
    },
    error: {
      name: error?.name ?? 'Error',
      code: error?.code ?? null,
      message: error?.message ?? String(error),
      stack: error?.stack ?? String(error),
    },
  };
  try {
    const outputDir = path.join(
      process.cwd(),
      'docs',
      'validation',
      'experience-transfer-deepseek-' + new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-'),
    );
    mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, 'results.json');
    writeFileSync(outputPath, JSON.stringify(failure, null, 2) + '\n', 'utf8');
    console.error('Failure diagnostics written to ' + outputPath);
  } catch (writeError) {
    console.error('Could not write failure diagnostics: ' + (writeError?.message ?? String(writeError)));
  }
  console.error(error?.stack ?? String(error));
  process.exitCode = 1;
});
