import { buildExperienceExecutionPlan } from './experience-eep-builder.js';
import { classifyExperienceFingerprintMatch } from './experience-fingerprint.js';
import { extractRound12ToolEvidence } from './experience-round12-harness.js';
import { READ_ONLY_TOOL_NAMES } from './tool-runtime.js';

export function createRound12BoundedModelResolver({ provider, model = 'deepseek-flash' } = {}) {
  if (!provider || typeof provider.generate !== 'function') {
    throw new Error('Bounded Round12 model resolver requires a configured provider.generate().');
  }
  return async ({
    task,
    taskContext,
    completedSteps,
    maxInputTokens,
    maxOutputTokens,
    signal,
  }) => {
    const verifiedSearchStep = Object.values(completedSteps ?? {}).find((step) => (
      step?.status === 'verified'
      && (step.toolName === 'file.search' || step.capabilityId === 'round12.repository.search')
    ));
    const hits = verifiedSearchStep?.toolResult?.data?.content?.hits ?? [];
    const allowedPaths = [...new Set(hits.map((hit) => hit.path).filter(Boolean))];
    if (!allowedPaths.length) throw new Error('No verified search results are available for bounded path selection.');
    // Keep the bounded model's choice local and small: exact filename/directory
    // matches are preferred, and only a tiny shortlist with short previews is
    // sent. The model still chooses among verified paths; it cannot invent one.
    const query = String(taskContext?.query ?? '').trim().replaceAll('\\', '/');
    const queryLeaf = query.split('/').filter(Boolean).at(-1) ?? '';
    const exactFilenameMatches = /\.[a-z0-9]{1,8}$/i.test(queryLeaf)
      ? hits.filter((hit) => String(hit.path ?? '').split('/').at(-1)?.toLocaleLowerCase() === queryLeaf.toLocaleLowerCase())
      : [];
    const directoryMatches = !exactFilenameMatches.length && query
      ? hits.filter((hit) => String(hit.path ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      : [];
    const focusedHits = exactFilenameMatches.length
      ? exactFilenameMatches
      : (directoryMatches.length ? directoryMatches : hits);
    const shortlist = focusedHits.slice(0, 2);
    const request = {
      task,
      query,
      evidenceQuery: String(taskContext?.evidenceQuery ?? '').slice(0, 80),
      candidates: shortlist.map((hit) => ({
        path: hit.path,
        preview: String(hit.preview ?? '').slice(0, 96),
      })),
    };
    const serialized = JSON.stringify(request);
    // Conservative local estimate includes the fixed system prompt and tokenizer variance.
    const estimatedInputTokens = Math.ceil(serialized.length / 3) + 320;
    if (estimatedInputTokens > maxInputTokens) {
      throw Object.assign(new Error('Bounded model input estimate exceeds the EEP input-token budget.'), {
        code: 'ROUND12_BOUNDED_MODEL_INPUT_BUDGET_EXCEEDED',
      });
    }
    const response = await provider.generate({
      model,
      maxTokens: maxOutputTokens,
      signal,
      prompt: {
        system: 'Select exactly one path from candidates. Return only JSON: {"path":"<candidate path>"}. Never invent a path.',
        user: serialized,
      },
    });
    const servedModel = response?.usage?.model;
    if (servedModel !== model) {
      const error = new Error('Bounded model served a different model than requested.');
      error.code = 'ROUND12_BOUNDED_MODEL_MISMATCH';
      error.requestedModel = model;
      error.servedModel = servedModel ?? null;
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(String(response.text ?? '').trim());
    } catch (cause) {
      throw Object.assign(new Error('Bounded model returned invalid JSON path selection.'), {
        code: 'ROUND12_BOUNDED_MODEL_INVALID_JSON',
        cause,
      });
    }
    if (!allowedPaths.includes(parsed.path)) {
      throw Object.assign(new Error('Bounded model selected a path outside the verified search results.'), {
        code: 'ROUND12_BOUNDED_MODEL_PATH_OUT_OF_SCOPE',
      });
    }
    return {
      data: { path: parsed.path },
      usage: {
        model: servedModel,
        inputTokens: Number(response.usage.inputTokens),
        outputTokens: Number(response.usage.outputTokens),
      },
    };
  };
}

function telemetry() {
  return { modelCalls: 0, inputTokens: 0, outputTokens: 0, servedModels: new Set() };
}

function instrumentProvider(provider, metrics) {
  if (!provider) throw new Error('Round12 model arms require a configured provider.');
  const wrappedMethods = new Set([
    'generate', 'generateToolTurn', 'complete', 'chat', 'createMessage',
  ]);
  return new Proxy(provider, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      if (!wrappedMethods.has(String(property))) return value.bind(target);
      return async (...args) => {
        metrics.modelCalls += 1;
        const response = await value.apply(target, args);
        const usage = response?.usage ?? response?.response?.usage ?? {};
        const inputTokens = Number(usage.inputTokens ?? usage.prompt_tokens ?? 0);
        const outputTokens = Number(usage.outputTokens ?? usage.completion_tokens ?? 0);
        if (Number.isInteger(inputTokens) && inputTokens >= 0) metrics.inputTokens += inputTokens;
        if (Number.isInteger(outputTokens) && outputTokens >= 0) metrics.outputTokens += outputTokens;
        if (typeof usage.model === 'string' && usage.model.trim()) metrics.servedModels.add(usage.model);
        return response;
      };
    },
  });
}

function normalizedAgentResult(result, metrics, experienceIdsUsed = []) {
  const used = result?.used ?? {};
  const failedToolResults = (Array.isArray(result?.toolResults) ? result.toolResults : [])
    .filter((item) => item?.status !== 'succeeded')
    .map((item) => ({
      tool: item?.tool ?? null,
      status: item?.status ?? null,
      error: item?.error ? {
        code: item.error.code ?? null,
        message: item.error.message ?? null,
      } : null,
      summary: item?.summary ?? null,
    }));
  return {
    status: result?.status ?? 'failed',
    text: result?.answer ?? result?.text ?? '',
    diagnostics: {
      agentStatus: result?.status ?? null,
      terminationReason: result?.terminationReason ?? result?.reason ?? null,
      steps: result?.steps ?? null,
      toolFailures: Number(used.toolFailures ?? result?.toolFailures ?? 0),
      error: result?.error ? {
        code: result.error.code ?? null,
        message: result.error.message ?? null,
      } : null,
      failedToolResults,
    },
    toolEvidence: extractRound12ToolEvidence(result),
    modelCalls: metrics.modelCalls,
    toolCalls: Number(used.toolCalls ?? result?.toolResults?.length ?? 0),
    usage: {
      inputTokens: metrics.inputTokens,
      outputTokens: metrics.outputTokens,
      totalTokens: metrics.inputTokens + metrics.outputTokens,
    },
    servedModels: [...metrics.servedModels],
    experienceIdsUsed,
    terminationReason: result?.reason ?? result?.terminationReason ?? result?.status ?? 'unknown',
  };
}

function noExactMatchResult(reason = 'no_exact_local_match') {
  return {
    status: 'not_executed',
    text: 'No exact local Experience match; the Experience-led arm did not execute.',
    toolEvidence: [],
    modelCalls: 0,
    toolCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    servedModels: [],
    experienceIdsUsed: [],
    terminationReason: reason,
  };
}

function capabilityOnlyPlan({ projectId, capabilityRuntime }) {
  const search = capabilityRuntime.resolveCapabilityForTool('file.search');
  const read = capabilityRuntime.resolveCapabilityForTool('file.read');
  if (!search || !read) {
    const error = new Error('Capability-only arm requires file.search and file.read Capabilities.');
    error.code = 'ROUND12_READONLY_CAPABILITY_MISSING';
    throw error;
  }
  return {
    schemaVersion: 1,
    planId: 'round12:capability-only',
    projectId,
    executionAuthorized: false,
    steps: [
      {
        id: 'search',
        intent: 'Search the authorized repository for the requested source file',
        capabilityId: search.id,
        toolName: 'file.search',
        dependsOn: [],
        preconditions: ['The repository project scope is authorized'],
        expectedOutcome: 'The relevant source file path is identified',
        verification: ['Search returns at least one source path'],
        risk: 'Search may return an irrelevant path',
        approval: { required: false },
        fallback: 'Stop if no source path is found',
        modelPolicy: 'none',
      },
      {
        id: 'read',
        intent: 'Read the selected source file and verify the requested evidence',
        capabilityId: read.id,
        toolName: 'file.read',
        dependsOn: ['search'],
        preconditions: ['The search step was independently verified'],
        expectedOutcome: 'The requested source evidence is read',
        verification: ['The source file contains the requested evidence term'],
        risk: 'The source may change after search',
        approval: { required: false },
        fallback: 'Stop and repeat the search against the current project state',
        modelPolicy: 'none',
      },
    ],
  };
}

/**
 * Build the six Round 12 arms from the production AgentRuntime, ExperienceService,
 * CapabilityRuntime and ToolRuntime instances. All repository tasks are read-only.
 */
export function createRound12AgentRunners({
  baselineAgentRuntime,
  experienceAgentRuntime,
  fullModelAgentRuntime,
  experienceService,
  capabilityRuntime,
  projectId,
  provider,
  model,
  getExperience = async (id, task) => (
    (await experienceService.searchExperiences(task, { limit: 20 }))
      .find((item) => item.id === id) ?? null
  ),
  getTaskContext = (testCase) => testCase.taskContext ?? {},
  runIdFactory = ({ testCase, repeat, arm }) => `round12:${testCase.id}:${repeat}:${arm}`,
} = {}) {
  if (!baselineAgentRuntime || !experienceAgentRuntime || !fullModelAgentRuntime
    || !experienceService || !capabilityRuntime || !projectId || !provider) {
    throw new Error('Round12 Agent runners require baseline/full-model/Experience runtimes, services, projectId and provider.');
  }
  const toolRuntime = capabilityRuntime.toolRuntime;
  const registeredTools = toolRuntime?.registry?.list?.({ enabledOnly: true }) ?? [];
  if (!registeredTools.length || registeredTools.some((item) => !READ_ONLY_TOOL_NAMES.includes(item.name))) {
    throw new Error('Round12 repository evaluation requires a ToolRuntime restricted to READ_ONLY_TOOL_NAMES.');
  }
  if (experienceAgentRuntime.capabilityRuntime !== capabilityRuntime
    || experienceAgentRuntime.toolRuntime !== toolRuntime
    || baselineAgentRuntime.toolRuntime !== toolRuntime
    || fullModelAgentRuntime.toolRuntime !== toolRuntime) {
    throw new Error('All task arms must share the exact ToolRuntime; Experience arms must also share the supplied CapabilityRuntime.');
  }
  if (baselineAgentRuntime.experienceService
    || experienceAgentRuntime.experienceService !== experienceService
    || fullModelAgentRuntime.experienceService !== experienceService) {
    throw new Error('C0 must be Experience-free; T1/T2/T3 must use the same configured ExperienceService.');
  }

  async function runModelArm(agentRuntime, { testCase, repeat, arm }) {
    const metrics = telemetry();
    const instrumentedProvider = instrumentProvider(provider, metrics);
    try {
      const result = await agentRuntime.run({
        question: testCase.task,
        provider: instrumentedProvider,
        model,
        useTools: true,
        ...(arm === 'T3' ? { experienceFingerprint: testCase.taskFingerprint } : {}),
      });
      const usageEvents = Array.isArray(result.experienceUsageEvents) ? result.experienceUsageEvents : [];
      const successfullyExecutedExperiences = arm === 'T3'
        ? [...new Set(usageEvents
          .filter((event) => event.stage === 'executed' && event.detail?.status === 'succeeded')
          .map((event) => event.experienceId))]
        : [];
      const normalized = normalizedAgentResult(result, metrics, successfullyExecutedExperiences);
      normalized.experienceIdsPresented = Array.isArray(result.experienceIdsPresented) ? result.experienceIdsPresented : [];
      normalized.experienceIdsAdopted = [...new Set(usageEvents.filter((event) => event.stage === 'adopted').map((event) => event.experienceId))];
      normalized.experienceUsageEvents = usageEvents;
      if (arm === 'T3') {
        const shadow = result.experienceShadowMatch ?? {};
        normalized.experienceRetrievalDiagnostics = {
          lexicalCandidateIds: Array.isArray(shadow.candidateExperienceIds) ? shadow.candidateExperienceIds : [],
          fingerprintMatchedIds: Array.isArray(shadow.matchedExperienceIds) ? shadow.matchedExperienceIds : [],
          presentedIds: Array.isArray(result.experienceIdsPresented) ? result.experienceIdsPresented : [],
          production: result.experienceRetrievalDiagnostics ?? null,
          shadowSkippedReason: shadow.reason ?? null,
        };
      }
      return normalized;
    } catch (error) {
      return {
        ...noExactMatchResult(error?.code ?? 'agent_runtime_failed'),
        status: 'failed',
        text: error?.message ?? String(error),
        modelCalls: metrics.modelCalls,
        toolCalls: 0,
        usage: {
          inputTokens: metrics.inputTokens,
          outputTokens: metrics.outputTokens,
          totalTokens: metrics.inputTokens + metrics.outputTokens,
        },
        servedModels: [...metrics.servedModels],
      };
    }
  }

  async function runExperienceArm({ testCase, repeat, arm }) {
    try {
      const taskContext = getTaskContext(testCase);
      const match = await experienceService.prepareShadowMatch({
      task: testCase.task,
      taskFingerprint: testCase.taskFingerprint,
    });
      const candidate = (match.decisions ?? []).find((item) => item.decision === 'shadow_candidate');
      const applicability = candidate
        ? classifyExperienceFingerprintMatch(testCase.taskFingerprint, candidate)
        : null;
      if (!candidate || applicability?.decision !== 'direct') return noExactMatchResult();
      const storedExperience = await getExperience(candidate.experienceId, testCase.task);
      if (!storedExperience) return noExactMatchResult('matched_experience_not_found');
      const experience = arm === 'T1'
      ? {
        ...storedExperience,
        strategy: {
          ...storedExperience.strategy,
          steps: (storedExperience.strategy?.steps ?? []).map((step) => ({
            ...step,
            modelPolicy: 'none',
            modelSubtask: undefined,
            maxInputTokens: undefined,
            maxOutputTokens: undefined,
          })),
        },
      }
      : storedExperience;
      const plan = buildExperienceExecutionPlan({
      experience,
      taskProjectId: projectId,
      matchDecision: applicability.decision,
      matchScore: applicability.score,
      capabilityRuntime,
    });
      const result = await experienceAgentRuntime.run({
      question: testCase.task,
      provider: null,
      model,
      useTools: true,
      experienceFingerprint: testCase.taskFingerprint,
      experienceExecutionPlan: plan,
      experienceTaskContext: taskContext,
    });
      const execution = result.experienceExecution ?? {};
      const boundedFailure = (execution.steps ?? []).find((step) => (
        step.reason === 'bounded_model_failed'
        || step.reason === 'bounded_model_served_model_missing'
      ));
      const boundedError = boundedFailure?.error ?? null;
      return {
        ...normalizedAgentResult(result, {
          modelCalls: execution.modelCalls ?? 0,
          inputTokens: execution.modelInputTokens ?? 0,
          outputTokens: execution.modelOutputTokens ?? 0,
          servedModels: new Set(execution.servedModels ?? []),
        }, execution.status === 'succeeded' && (execution.steps ?? []).length > 0
          && execution.steps.every((step) => step.status === 'verified' && step.toolResult?.status === 'succeeded')
          ? [storedExperience.id] : []),
        experienceIdsSelected: [storedExperience.id],
        status: execution.status === 'failed' ? 'failed' : (result?.status ?? 'failed'),
        text: boundedError
          ? `Bounded model subtask failed: ${boundedError}`
          : (result?.answer ?? result?.text ?? ''),
        modelCallFailures: execution.modelCallFailures ?? 0,
        modelCallErrors: execution.modelCallErrors ?? [],
        toolCalls: result.used?.toolCalls ?? execution.steps?.filter((step) => step.toolResult).length ?? 0,
        terminationReason: execution.reason ?? result?.reason ?? result?.status ?? 'unknown',
      };
    } catch (error) {
      return {
        ...noExactMatchResult(error?.code ?? 'experience_arm_failed'),
        status: 'failed',
        text: error?.message ?? String(error),
      };
    }
  }

  async function runShadowArm({ testCase }) {
    const match = await experienceService.prepareShadowMatch({
      task: testCase.task,
      taskFingerprint: testCase.taskFingerprint,
    });
    return {
      status: 'shadow_only',
      text: '',
      matchedExperienceIds: match.matchedExperienceIds ?? [],
      candidateExperienceIds: match.candidateExperienceIds ?? [],
      experienceIdsUsed: [],
      modelCalls: match.providerCalls ?? 0,
      toolCalls: 0,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      servedModels: [],
      sideEffects: false,
      terminationReason: 'shadow_only',
    };
  }

  async function runCapabilityOnly({ testCase, repeat, arm }) {
    const taskContext = getTaskContext(testCase);
    const plan = capabilityOnlyPlan({ projectId, capabilityRuntime });
    const runId = runIdFactory({ testCase, repeat, arm });
    const execution = await capabilityRuntime.executePlan({
      plan,
      taskContext,
      toolContext: toolRuntime.createContext({ runId, traceId: runId }),
    });
    const summaries = execution.steps
      .filter((step) => step.status === 'verified')
      .map((step) => step.verificationSummary)
      .filter(Boolean);
    return {
      status: execution.status,
      text: summaries.join('\n'),
      toolEvidence: extractRound12ToolEvidence({ experienceExecution: execution }),
      modelCalls: execution.modelCalls ?? 0,
      toolCalls: execution.steps.filter((step) => step.toolResult).length,
      usage: {
        inputTokens: execution.modelInputTokens ?? 0,
        outputTokens: execution.modelOutputTokens ?? 0,
        totalTokens: (execution.modelInputTokens ?? 0) + (execution.modelOutputTokens ?? 0),
      },
      servedModels: execution.servedModels ?? [],
      experienceIdsUsed: [],
      terminationReason: execution.reason,
    };
  }

  return {
    C0: (args) => runModelArm(baselineAgentRuntime, { ...args, arm: 'C0' }),
    C1: runShadowArm,
    T1: (args) => runExperienceArm({ ...args, arm: 'T1' }),
    T2: (args) => runExperienceArm({ ...args, arm: 'T2' }),
    T3: (args) => runModelArm(fullModelAgentRuntime, { ...args, arm: 'T3' }),
    CAPABILITY_ONLY: runCapabilityOnly,
  };
}

export function createRound12RepositoryReadOnlyCapabilities() {
  return [
    {
      id: 'round12.repository.search',
      toolName: 'file.search',
      bindArguments: ({ taskContext }) => ({
        query: taskContext.query,
        kind: taskContext.kind ?? 'content',
        maxResults: 20,
      }),
      verify: async ({ toolResult, taskContext }) => {
        const hits = toolResult?.data?.content?.hits ?? [];
        return {
          ok: hits.length > 0,
          evidence: { hitPaths: hits.map((item) => item.path) },
          summary: `Search for ${taskContext.query} returned ${hits.length} source hit(s).`,
        };
      },
    },
    {
      id: 'round12.repository.read',
      toolName: 'file.read',
      bindArguments: ({ taskContext, completedSteps, modelData }) => {
        const verifiedSearchStep = Object.values(completedSteps ?? {}).find((step) => (
          step?.status === 'verified'
          && (step.toolName === 'file.search' || step.capabilityId === 'round12.repository.search')
        ));
        const hits = verifiedSearchStep?.toolResult?.data?.content?.hits ?? [];
        const requestedPath = modelData?.path ?? hits[0]?.path;
        if (!requestedPath || !hits.some((item) => item.path === requestedPath)) {
          throw new Error('Capability refused a file path that was not returned by the verified search step.');
        }
        return { path: requestedPath };
      },
      verify: async ({ toolResult, taskContext }) => {
        const content = toolResult?.data?.content;
        const text = String(content?.text ?? '');
        const queries = (Array.isArray(taskContext.evidenceQueries)
          ? taskContext.evidenceQueries
          : [taskContext.evidenceQuery ?? taskContext.query])
          .map((value) => String(value ?? '').trim())
          .filter(Boolean);
        const lines = text.split('\n');
        const matches = queries.map((query) => ({
          query,
          lines: lines.filter((line) => line.toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0, 3),
        }));
        const missingQueries = matches.filter((item) => item.lines.length === 0).map((item) => item.query);
        const excerpts = [...new Set(matches.flatMap((item) => item.lines))].slice(0, 9).join('\n');
        const ok = Boolean(content?.path && queries.length > 0 && missingQueries.length === 0);
        return {
          ok,
          evidence: {
            path: content?.path ?? null,
            contentHash: content?.contentHash ?? null,
            verifiedQueries: matches.filter((item) => item.lines.length).map((item) => item.query),
            missingQueries,
          },
          summary: ok
            ? `Read ${content.path}; matching source evidence:\n${excerpts}`
            : `Read ${content?.path ?? 'unknown path'}, but required evidence terms were missing: ${missingQueries.join(', ')}.`,
        };
      },
    },
  ];
}
