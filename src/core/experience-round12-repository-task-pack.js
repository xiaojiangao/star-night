import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createExperienceStore } from './experience-store.js';

export const ROUND12_REPOSITORY_FIXTURE_VERSION = 'star-night-repository-v4';
export const ROUND12_REPOSITORY_PROJECT_ID = 'star-night-repository-fixture';

const fingerprints = {
  D1: {
    target: ['locate code symbol'],
    object: ['javascript source files'],
    relations: ['symbol definition is tied to file path'],
    mechanism: ['repository search and bounded read'],
    constraints: ['read only'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['source symbols and paths cited'],
  },
  D2: {
    target: ['trace local experience flow'],
    object: ['experience runtime modules'],
    relations: ['service matching feeds agent runtime'],
    mechanism: ['cross module static trace'],
    constraints: ['read only'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['complete local matching path cited'],
  },
  D3: {
    target: ['trace deterministic execution'],
    object: ['eep and capability runtime'],
    relations: ['experience selected tool maps to capability'],
    mechanism: ['structured plan compilation and runtime binding'],
    constraints: ['no tool arguments in experience'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['tool and capability boundary verified'],
  },
  D4: {
    target: ['trace approval and learning lifecycle'],
    object: ['agent run and episode state'],
    relations: ['approval wait and episode records connect'],
    mechanism: ['state transition and evidence audit'],
    constraints: ['read only'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['approval and learning lifecycle cited'],
  },
  D5: {
    target: ['evaluate round12 experiment readiness'],
    object: ['validation documents and provider routing'],
    relations: ['evaluation evidence maps to implementation'],
    mechanism: ['cross source evidence synthesis'],
    constraints: ['read only'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['readiness and model identity evidence cited'],
  },
};

const gold = [
  {
    id: 'exp-repository-symbol-location',
    difficulty: 'D1',
    title: 'Locate code symbols safely',
    summary: 'Use repository search then bounded file reads to locate code symbols and cite their exact source paths.',
  },
  {
    id: 'exp-local-experience-flow',
    difficulty: 'D2',
    title: 'Trace local Experience flow',
    summary: 'Trace local Experience matching from ExperienceService through AgentRuntime without invoking a hosted matcher.',
  },
  {
    id: 'exp-deterministic-execution',
    difficulty: 'D3',
    title: 'Trace EEP and Capability execution',
    summary: 'Follow Experience-selected Tool choice into EEP and Capability parameter binding and independent verification.',
  },
  {
    id: 'exp-approval-learning-lifecycle',
    difficulty: 'D4',
    title: 'Trace approval and learning lifecycle',
    summary: 'Inspect pending approval, run verification, Episode reconstruction and Experience learning boundaries.',
  },
  {
    id: 'exp-agent-lifecycle',
    difficulty: 'D3',
    title: 'Trace Agent Run and Episode lifecycle',
    summary: 'Trace how a settled Agent Run is reconstructed into an immutable Episode snapshot and passed to Experience learning scheduling.',
    fingerprint: {
      target: ['trace Episode reconstruction and Experience learning scheduling'],
      object: ['Agent Run and Episode state'],
      relations: ['settled run feeds Episode reconstruction and learning scheduling'],
      mechanism: ['immutable Episode snapshot and asynchronous learning job'],
      constraints: ['learning uses settled evidence and preserves project scope'],
      capabilities: ['tool:file.search', 'tool:file.read'],
      outcomes: ['Episode attribution and learning scheduling boundary cited'],
    },
  },
  {
    id: 'exp-work-verification',
    difficulty: 'D4',
    title: 'Verify work before acceptance',
    summary: 'Separate independent technical verification from user acceptance and combine them without allowing acceptance to override failed evidence.',
    fingerprint: {
      target: ['verify completed work before acceptance'],
      object: ['agent run and work evidence'],
      relations: ['technical verification precedes user acceptance', 'acceptance references verification result'],
      mechanism: ['independent evidence verification and outcome combination'],
      constraints: ['user acceptance cannot override failed technical verification'],
      capabilities: ['tool:file.search', 'tool:file.read'],
      outcomes: ['verified technical outcome and acceptance recorded'],
    },
  },
  {
    id: 'exp-round12-evaluation',
    difficulty: 'D5',
    title: 'Evaluate Round 12 evidence',
    summary: 'Compare Round 11 evaluation, Round 12 harness controls, provider served-model identity and readiness gates.',
  },
];

const taskSpecs = [
  ['d1-01-package-runtime', 'D1', 'In the repository source file package.json, identify the module type and package version.', ['package.json'], ['"type": "module"', '"version"', '"0.1.0"'], ['type', 'module', '0.1.0'], { query: 'package.json', kind: 'name', evidenceQueries: ['"type": "module"', '"version"', '"0.1.0"'] }],
  ['d1-02-fingerprint-contract', 'D1', 'Locate normalizeFingerprint in the repository source file experience-fingerprint.js and explain its role.', ['src/core/experience-fingerprint.js'], ['normalizeFingerprint', 'FACETS'], ['normalizeFingerprint'], { query: 'experience-fingerprint.js', kind: 'name', evidenceQuery: 'normalizeFingerprint' }],
  ['d1-03-execution-router', 'D1', 'Locate routeExperienceExecution in the repository source file experience-execution-router.js and identify the no-plan fallback.', ['src/core/experience-execution-router.js'], ['routeExperienceExecution', 'model_exploration'], ['routeExperienceExecution'], { query: 'experience-execution-router.js', kind: 'name', evidenceQuery: 'routeExperienceExecution' }],
  ['d2-01-shadow-service', 'D2', 'Trace provider-free shadow matching in the repository source file experience-service.js.', ['src/core/experience-service.js'], ['prepareShadowMatch', 'matchExperienceFingerprints'], ['prepareShadowMatch'], { query: 'experience-service.js', kind: 'name', evidenceQuery: 'prepareShadowMatch' }],
  ['d2-02-fingerprint-learning', 'D2', 'Trace Capability-field stripping and fingerprint derivation in the repository source file experience-learning.js.', ['src/core/experience-learning.js'], ['stripCapabilityFields', 'deriveExperienceFingerprint'], ['stripCapabilityFields'], { query: 'experience-learning.js', kind: 'name', evidenceQuery: 'stripCapabilityFields' }],
  ['d2-03-agent-shadow-hook', 'D2', 'Trace the local shadow result in the repository source file agent-runtime.js.', ['src/core/agent-runtime.js'], ['prepareShadowMatch', 'experienceShadowMatch'], ['experienceShadowMatch'], { query: 'agent-runtime.js', kind: 'name', evidenceQuery: 'experienceShadowMatch' }],
  ['d3-01-eep-compilation', 'D3', 'Explain how buildExperienceExecutionPlan maps an Experience-selected Tool to a Capability in the repository source file experience-eep-builder.js.', ['src/core/experience-eep-builder.js'], ['buildExperienceExecutionPlan', 'compileExperienceExecutionPlan'], ['buildExperienceExecutionPlan'], { query: 'experience-eep-builder.js', kind: 'name', evidenceQuery: 'buildExperienceExecutionPlan' }],
  ['d3-02-capability-binding', 'D3', 'Trace bindArguments and ToolRuntime execution in the repository source file capability-runtime.js.', ['src/core/capability-runtime.js'], ['bindArguments', 'toolRuntime.execute'], ['bindArguments'], { query: 'capability-runtime.js', kind: 'name', evidenceQuery: 'bindArguments' }],
  ['d3-03-agent-lifecycle', 'D3', 'Trace Episode reconstruction and Experience learning scheduling in the repository source file agent-runtime.js.', ['src/core/agent-runtime.js'], ['recordFromRun', '_scheduleExperienceLearning'], ['recordFromRun'], { query: 'agent-runtime.js', kind: 'name', evidenceQuery: 'recordFromRun' }],
  ['d4-01-approval-wait', 'D4', 'Trace the EEP approval-wait boundary and createPending call in the repository source file agent-runtime.js.', ['src/core/agent-runtime.js'], ['createPending', 'waiting_approval'], ['createPending'], { query: 'agent-runtime.js', kind: 'name', evidenceQuery: 'createPending' }],
  ['d4-02-work-verification', 'D4', 'Explain technical verification and user acceptance in the repository source file work-verification.js.', ['src/core/work-verification.js'], ['verifyWork', 'combineOutcome'], ['combineOutcome'], { query: 'work-verification.js', kind: 'name', evidenceQuery: 'combineOutcome' }],
  ['d4-03-learning-attribution', 'D4', 'Trace _scheduleExperienceLearning and Episode attribution in the repository source file agent-runtime.js.', ['src/core/agent-runtime.js'], ['recordFromRun', '_scheduleExperienceLearning'], ['_scheduleExperienceLearning'], { query: 'agent-runtime.js', kind: 'name', evidenceQuery: '_scheduleExperienceLearning' }],
  ['d5-01-round11-evidence', 'D5', 'Summarize the Round 11 Control and Treatment results from the repository validation file README.md.', ['docs/validation/experience-round11-real-eval-20261216/README.md'], ['Control', 'Treatment', '10/12'], ['Treatment'], { query: 'experience-round11-real-eval-20261216', kind: 'name', evidenceQuery: 'Treatment' }],
  ['d5-02-provider-identity', 'D5', 'Explain fallbackDisabled and servedModel identity in the repository source file experience-round12-provider-preflight.js.', ['src/core/experience-round12-provider-preflight.js'], ['fallbackDisabled', 'servedModel', 'resilient: false'], ['servedModel'], { query: 'experience-round12-provider-preflight.js', kind: 'name', evidenceQuery: 'servedModel' }],
  ['d5-03-readiness-gates', 'D5', 'Evaluate the current readiness decision and passed DeepSeek provider preflight gate in the repository validation file README.md.', ['docs/validation/experience-round12-readiness-audit-20261216/README.md'], ['Current decision', 'Gate E', 'deepseek-flash'], ['passed'], { query: 'experience-round12-readiness-audit-20261216', kind: 'name', evidenceQuery: 'Gate E' }],
];

function normalizeFingerprint(value) {
  return {
    schemaVersion: 1,
    ...Object.fromEntries(Object.entries(value).map(([key, values]) => [
      key,
      [...values].map((item) => item.toLocaleLowerCase()).sort(),
    ])),
  };
}

export const ROUND12_REPOSITORY_EXPERIENCES = Object.freeze(gold.map((item) => ({
  ...item,
  projectId: ROUND12_REPOSITORY_PROJECT_ID,
  status: 'verified',
  updatedAt: 1_800_000_000_000,
  fingerprint: normalizeFingerprint(item.fingerprint ?? fingerprints[item.difficulty]),
  strategy: item.strategy ?? {
    failureModes: ['A source path may be stale or a symbol may have moved; stop and verify the current repository state.'],
    steps: [
      {
        action: 'Search the authorized repository for the target source symbols',
        tool: 'file.search',
        preconditions: ['Repository scope is authorized'],
        expectedOutcome: 'Relevant source file paths are identified',
        verification: ['Every selected source path exists in the current repository'],
      },
      {
        action: 'Read the relevant source file and verify the target symbols',
        tool: 'file.read',
        preconditions: ['The selected path was returned by the verified search step'],
        expectedOutcome: 'Source evidence is available for the requested explanation',
        verification: ['Required symbols are present in the returned source evidence'],
        ...(item.difficulty === 'D3' || item.difficulty === 'D4' || item.difficulty === 'D5' ? {
          modelPolicy: 'bounded',
          modelSubtask: 'Select the single search result path that best matches the requested source evidence term.',
          maxInputTokens: 512,
          maxOutputTokens: 64,
        } : {}),
      },
    ],
  },
})));

function verifyRepositoryCase({ arm, result, testCase }) {
  if (arm === 'C1') {
    const selected = new Set(result.matchedExperienceIds ?? []);
    const truePositives = testCase.goldExperienceIds.filter((id) => selected.has(id)).length;
    const recallAtK = truePositives / testCase.goldExperienceIds.length;
    const precisionAtK = selected.size ? truePositives / selected.size : 0;
    return {
      passed: recallAtK === 1 && precisionAtK === 1,
      evidenceRefs: [`gold-label:${testCase.id}`],
      matchMetrics: { recallAtK, precisionAtK },
    };
  }
  const evidence = Array.isArray(result.toolEvidence) ? result.toolEvidence : [];
  const evidenceText = evidence.map((item) => `${item.path ?? ''}\n${item.content ?? ''}`).join('\n');
  const evidencePaths = new Set(evidence.map((item) => item.path));
  const missingPaths = testCase.fixtureRefs.filter((item) => !evidencePaths.has(item));
  const missingSymbols = testCase.expectedSymbols.filter((symbol) => !evidenceText.includes(symbol));
  const answer = String(result.text ?? result.answer ?? '').toLocaleLowerCase();
  const missingAnswerTerms = testCase.expectedAnswerTerms.filter((term) => !answer.includes(term.toLocaleLowerCase()));
  const requiresExperience = ['T1', 'T2', 'T3'].includes(arm);
  const expectedExperienceUsed = requiresExperience
    ? testCase.goldExperienceIds.every((id) => (result.experienceIdsUsed ?? []).includes(id))
    : null;
  const taskCorrect = !missingPaths.length && !missingSymbols.length && !missingAnswerTerms.length;
  const evidenceRefs = evidence.map((item) => item.evidenceRef ?? (item.callId ? `tool_call:${item.callId}` : null)).filter(Boolean);
  return {
    // Keep task correctness separate from Experience retrieval/attribution.
    // Overall pass remains strict for Experience treatment arms.
    passed: taskCorrect && (!requiresExperience || expectedExperienceUsed),
    taskCorrect,
    experienceMatch: expectedExperienceUsed,
    evidenceRefs,
    missingPaths,
    missingSymbols,
    missingAnswerTerms,
  };
}

const taskGoldOverrides = Object.freeze({
  'd3-03-agent-lifecycle': 'exp-agent-lifecycle',
  'd4-02-work-verification': 'exp-work-verification',
});

const taskFingerprintOverrides = Object.freeze({
  'd3-03-agent-lifecycle': {
    target: ['trace Episode reconstruction and Experience learning scheduling'],
    object: ['Agent Run and Episode state'],
    relations: ['settled run feeds Episode reconstruction and learning scheduling'],
    mechanism: ['immutable Episode snapshot and asynchronous learning job'],
    constraints: ['learning uses settled evidence and preserves project scope'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['Episode attribution and learning scheduling boundary cited'],
  },
  'd4-02-work-verification': {
    target: ['verify completed work before acceptance'],
    object: ['agent run and work evidence'],
    relations: ['technical verification precedes user acceptance', 'acceptance references verification result'],
    mechanism: ['independent evidence verification and outcome combination'],
    constraints: ['user acceptance cannot override failed technical verification'],
    capabilities: ['tool:file.search', 'tool:file.read'],
    outcomes: ['verified technical outcome and acceptance recorded'],
  },
});

export const ROUND12_REPOSITORY_TASK_CASES = Object.freeze(taskSpecs.map(([id, difficulty, task, fixtureRefs, expectedSymbols, expectedAnswerTerms, taskContext]) => ({
  id,
  difficulty,
  family: 'star-night-repository',
  task,
  taskContext,
  taskFingerprint: normalizeFingerprint(taskFingerprintOverrides[id] ?? fingerprints[difficulty]),
  fixtureRefs,
  expectedSymbols,
  expectedAnswerTerms,
  goldExperienceIds: [taskGoldOverrides[id] ?? gold.find((item) => item.difficulty === difficulty).id],
  maxHybridModelCalls: difficulty === 'D1' || difficulty === 'D2' ? 0 : 1,
  verify: verifyRepositoryCase,
})));

export function seedRound12RepositoryExperiences({ db, projectId, repositoryRoot = process.cwd(), now = Date.now } = {}) {
  if (!db || !projectId) throw new Error('Round12 fixture seeding requires db and projectId.');
  const episodeId = 'round12-repository-fixture-episode';
  const agentRunId = 'round12-repository-fixture-run';
  const evidenceByExperienceId = Object.fromEntries(ROUND12_REPOSITORY_EXPERIENCES.map((experience) => {
    const refs = [...new Set(ROUND12_REPOSITORY_TASK_CASES
      .filter((item) => item.goldExperienceIds.includes(experience.id))
      .flatMap((item) => item.fixtureRefs))];
    return [experience.id, refs.map((filePath) => {
      const content = readFileSync(path.resolve(repositoryRoot, filePath), 'utf8');
      const contentHash = createHash('sha256').update(content, 'utf8').digest('hex');
      return {
        sourceType: 'evidence',
        sourceRef: `evidence:repository-fixture:${filePath}:${contentHash}`,
        relation: 'supports',
        limitations: 'Pinned repository source snapshot; curated evaluation fixture, not a production-learned Episode.',
      };
    })];
  }));
  const allEvidenceRefs = Object.values(evidenceByExperienceId).flat().map((item) => item.sourceRef);
  const snapshot = JSON.stringify({
    schemaVersion: 1,
    run: { id: agentRunId, status: 'done', outcome: 'fixture_verified' },
    events: [],
    evidenceRefs: allEvidenceRefs,
    toolCalls: [],
    observations: [],
    acceptances: [],
    experienceUsages: [],
    agentToolRuns: [],
    editTransactions: [],
    editVerifications: [],
    reviewAcceptances: [],
    saveReceipts: [],
  });
  const snapshotHash = createHash('sha256').update(snapshot, 'utf8').digest('hex');
  const at = now();
  db.prepare(`
    INSERT OR IGNORE INTO agent_runs (id, project_id, root_agent, status, created_at)
    VALUES (?, ?, 'query', 'done', ?)
  `).run(agentRunId, projectId, at);
  db.prepare(`
    INSERT OR IGNORE INTO experience_episodes
      (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
       snapshot_hash, started_at, finished_at, created_at)
    VALUES (?, ?, ?, 'done', 'fixture_verified', ?, ?, ?, ?, ?)
  `).run(episodeId, projectId, agentRunId, snapshot, snapshotHash, at, at, at);

  const store = createExperienceStore({ db, projectId, now });
  const seeded = ROUND12_REPOSITORY_EXPERIENCES.map((fixture) => {
    const evidence = evidenceByExperienceId[fixture.id];
    return store.create({
      originEpisodeId: episodeId,
      type: 'atom',
      title: fixture.title,
      summary: `${fixture.summary} This curated repository source-file procedure is read-only.`,
      problem: { goal: fixture.summary },
      fingerprint: fixture.fingerprint,
      strategy: fixture.strategy,
      applicability: fixture.fingerprint.constraints,
      exclusions: ['Any write, delete, external network or out-of-project action.'],
      qualityAssessment: {
        source: 'round12-curated-repository-fixture',
        verifiedBy: 'deterministic-source-symbol-tests',
        evidenceRefs: evidence.map((item) => item.sourceRef),
        productionLearned: false,
      },
      scope: 'project',
      status: 'verified',
      claims: [{
        claimType: 'strategy',
        statement: fixture.summary,
        evidenceRefs: evidence,
      }],
      evidence,
      sourceEpisodeIds: [episodeId],
    });
  });
  const experienceIdsById = Object.fromEntries(
    seeded.map((item, index) => [ROUND12_REPOSITORY_EXPERIENCES[index].id, item.id]),
  );
  const experienceIdsByDifficulty = Object.fromEntries(
    ROUND12_REPOSITORY_EXPERIENCES.map((fixture) => [fixture.difficulty, experienceIdsById[fixture.id]])
      .filter(([difficulty], index, all) => all.findIndex(([key]) => key === difficulty) === index),
  );
  const taskCases = ROUND12_REPOSITORY_TASK_CASES.map((item) => ({
    ...item,
    goldExperienceIds: item.goldExperienceIds.map((id) => experienceIdsById[id]),
  }));
  return { store, experiences: seeded, experienceIdsByDifficulty, experienceIdsById, taskCases, episodeId, agentRunId };
}
