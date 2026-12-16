import { AgentRuntime } from './agent-runtime.js';
import { createCapabilityRuntime } from './capability-runtime.js';
import { createRound12AgentRunners, createRound12BoundedModelResolver, createRound12RepositoryReadOnlyCapabilities } from './experience-round12-agent-runners.js';
import { runRound12Harness } from './experience-round12-harness.js';
import { createReadOnlyToolRuntime, READ_ONLY_TOOL_NAMES } from './tool-runtime.js';

function assertPreflightReceipt(receipt, model) {
  if (!receipt
    || receipt.provider !== 'deepseek'
    || receipt.requestedModel !== model
    || receipt.servedModel !== model
    || receipt.fallbackDisabled !== true
    || receipt.responseMatchesProbe !== true
    || !Number.isInteger(receipt.inputTokens)
    || !Number.isInteger(receipt.outputTokens)) {
    const error = new Error('Round12 evaluation requires a successful exact-model DeepSeek preflight receipt for this model.');
    error.code = 'ROUND12_PROVIDER_PREFLIGHT_REQUIRED';
    throw error;
  }
}

/**
 * Assemble the controlled read-only Round12 evaluation from existing project
 * services. The caller must pass the same no-fallback provider client that was
 * used for the preflight and a project-scoped ExperienceService seeded with
 * the curated repository task-pack Experiences.
 */
export function createRound12RepositoryEvaluation({
  db,
  projectId,
  root,
  fileDiscovery,
  experienceService,
  cases,
  provider,
  model = 'deepseek-flash',
  preflightReceipt,
  episodeRecorder = null,
  experienceLearningScheduler = null,
  now = Date.now,
} = {}) {
  assertPreflightReceipt(preflightReceipt, model);
  if (!db || !projectId || !root || typeof fileDiscovery?.list !== 'function') {
    throw new Error('Round12 evaluation requires db, projectId, root and an authorized FileDiscovery service.');
  }
  if (!experienceService || experienceService.projectId !== projectId) {
    throw new Error('Round12 evaluation requires a same-project ExperienceService.');
  }
  if (!Array.isArray(cases) || !cases.length) {
    throw new Error('Round12 evaluation requires a non-empty labelled task pack.');
  }
  if (!provider || typeof provider.generate !== 'function') {
    throw new Error('Round12 evaluation requires the preflighted DeepSeek provider client.');
  }

  const { runtime: toolRuntime, registry } = createReadOnlyToolRuntime({
    db,
    projectId,
    root,
    fileDiscovery,
  });
  const registeredToolNames = registry.list({ enabledOnly: true }).map((item) => item.name);
  if (!registeredToolNames.length
    || registeredToolNames.some((name) => !READ_ONLY_TOOL_NAMES.includes(name))) {
    throw new Error('Round12 evaluation refused a ToolRuntime that is not strictly read-only.');
  }

  const capabilityRuntime = createCapabilityRuntime({
    toolRuntime,
    capabilities: createRound12RepositoryReadOnlyCapabilities(),
    modelResolver: createRound12BoundedModelResolver({ provider, model }),
    authorizePlan: async ({ plan }) => ({
      allowed: plan.projectId === projectId
        && plan.steps.every((step) => ['file.search', 'file.read'].includes(step.toolName)),
      reason: 'Round12 read-only repository evaluation policy',
    }),
    authorizeStep: async ({ step }) => ({
      allowed: ['file.search', 'file.read'].includes(step.toolName) && step.approval?.required !== true,
      reason: 'Only read-only repository tools are allowed in the initial Round12 experiment',
    }),
    now,
  });

  const common = {
    db,
    projectId,
    toolRuntime,
    episodeRecorder,
    experienceLearningScheduler,
    now,
  };
  const baselineAgentRuntime = new AgentRuntime(common);
  const experienceAgentRuntime = new AgentRuntime({
    ...common,
    capabilityRuntime,
    experienceService,
  });
  const fullModelAgentRuntime = new AgentRuntime({
    ...common,
    experienceService,
  });
  const runners = createRound12AgentRunners({
    baselineAgentRuntime,
    experienceAgentRuntime,
    fullModelAgentRuntime,
    experienceService,
    capabilityRuntime,
    projectId,
    provider,
    model,
  });

  return {
    projectId,
    model,
    taskPackVersion: cases[0]?.family ?? 'unknown',
    cases,
    experienceService,
    toolNames: registeredToolNames,
    capabilityRuntime,
    toolRuntime,
    runners,
    run: ({ repeats = 3, baselineCommit = null, fixtureVersion = 'star-night-repository-v1', runId = null } = {}) => runRound12Harness({
      cases,
      runners,
      repeats,
      baselineCommit,
      fixtureVersion,
      runId,
      expectedModel: model,
      now,
    }),
  };
}
