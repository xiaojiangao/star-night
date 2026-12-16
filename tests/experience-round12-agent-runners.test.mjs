import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createRound12AgentRunners,
  createRound12BoundedModelResolver,
  createRound12RepositoryReadOnlyCapabilities,
} from '../src/core/experience-round12-agent-runners.js';

const taskFingerprint = {
  target: ['locate code symbol'],
  object: ['javascript source files'],
  relations: ['symbol definition is tied to file path'],
  mechanism: ['repository search and bounded read'],
  constraints: ['read only'],
  capabilities: ['tool:file.search', 'tool:file.read'],
  outcomes: ['source symbols and paths cited'],
};

const experience = {
  id: 'exp-repository',
  version: 1,
  projectId: 'project-a',
  status: 'verified',
  strategy: {
    failureModes: ['The path may be stale; stop and verify.'],
    steps: [
      {
        action: 'Search the repository',
        tool: 'file.search',
        expectedOutcome: 'A source path is identified',
        verification: ['Search returns a path'],
      },
      {
        action: 'Read the source',
        tool: 'file.read',
        expectedOutcome: 'The source evidence is read',
        verification: ['The requested symbol is present'],
        modelPolicy: 'bounded',
        modelSubtask: 'Choose the best search result path',
        maxInputTokens: 512,
        maxOutputTokens: 64,
      },
    ],
  },
};

function fixture({ experienceUsageEvents = [{ experienceId: 'exp-repository', stage: 'executed', detail: { status: 'succeeded' } }] } = {}) {
  const toolRuntime = {
    registry: { list: () => [{ name: 'file.search' }, { name: 'file.read' }] },
    createContext: ({ runId }) => ({ projectId: 'project-a', runId }),
  };
  const capabilityRuntime = {
    toolRuntime,
    listCapabilityIds: () => ['repository.search', 'repository.read'],
    resolveCapabilityForTool: (toolName) => ({
      'file.search': { id: 'repository.search', toolName },
      'file.read': { id: 'repository.read', toolName },
    })[toolName] ?? null,
    async executePlan() {
      return {
        status: 'succeeded',
        reason: 'all_steps_independently_verified',
        modelCalls: 0,
        modelInputTokens: 0,
        modelOutputTokens: 0,
        servedModels: [],
        steps: [{
          status: 'verified',
          toolResult: {
            callId: 'cap-call',
            data: { content: { path: 'source.js', text: 'symbol evidence' } },
          },
          verificationSummary: 'Capability-only source read.',
        }],
      };
    },
  };
  const match = {
    candidateExperienceIds: ['exp-repository'],
    matchedExperienceIds: ['exp-repository'],
    providerCalls: 0,
    decisions: [{
      experienceId: 'exp-repository',
      decision: 'shadow_candidate',
      score: 1,
      details: { facetScores: Object.fromEntries(Object.keys(taskFingerprint).map((facet) => [
        facet,
        { score: 1, shared: ['exact'], missing: [] },
      ])) },
    }],
  };
  const experienceService = {
    prepareShadowMatch: async () => match,
  };
  const calls = [];
  const provider = {
    async generateToolTurn() {
      calls.push('model');
      return {
        text: 'model answer',
        usage: { model: 'deepseek-flash', inputTokens: 40, outputTokens: 10 },
      };
    },
  };
  const experienceAgentRuntime = {
    capabilityRuntime,
    experienceService,
    toolRuntime,
    async run(args) {
      calls.push(args);
      const bounded = args.experienceExecutionPlan.steps.some((step) => step.modelPolicy === 'bounded');
      return {
        status: 'succeeded',
        answer: 'experience answer',
        used: { toolCalls: 1 },
        experienceIdsUsed: ['exp-repository'],
        experienceExecution: {
          status: 'succeeded',
          modelCalls: bounded ? 1 : 0,
          modelInputTokens: bounded ? 50 : 0,
          modelOutputTokens: bounded ? 5 : 0,
          servedModels: bounded ? ['deepseek-flash'] : [],
          steps: [{
            status: 'verified',
            toolResult: {
              callId: 'experience-call',
              status: 'succeeded',
              data: { content: { path: 'source.js', text: 'symbol evidence' } },
            },
            verificationSummary: 'Verified source symbol.',
          }],
        },
      };
    },
  };
  const baselineAgentRuntime = {
    toolRuntime,
    async run({ provider: wrapped }) {
      const result = await wrapped.generateToolTurn();
      return {
        status: 'succeeded',
        answer: result.text,
        used: { toolCalls: 1 },
        toolResults: [{
          callId: 'baseline-call',
          data: { content: { path: 'source.js', text: 'symbol evidence' } },
        }],
      };
    },
  };
  const fullModelAgentRuntime = {
    toolRuntime,
    experienceService,
    async run(args) {
      calls.push(args);
      const result = await args.provider.generateToolTurn();
      return {
        status: 'succeeded',
        answer: result.text,
        experienceFingerprintSeen: args.experienceFingerprint,
        experienceShadowMatch: {
          candidateExperienceIds: ['exp-repository'],
          matchedExperienceIds: ['exp-repository'],
        },
        experienceIdsPresented: ['exp-repository'],
        experienceUsageEvents,
        experienceRetrievalDiagnostics: {
          candidateIds: ['exp-repository', 'exp-other'],
          matchDecisions: [{ experienceId: 'exp-repository', decision: 'direct', relevance: 0.9, applicability: 0.95, risk: 0.05, reason: 'same mechanism' }],
          selectedIds: ['exp-repository'],
          contextItemIds: ['exp-repository'],
          contextRejectedIds: [],
          skippedReason: null,
        },
        used: { toolCalls: 1 },
        toolResults: [{
          callId: 'full-model-call',
          data: { content: { path: 'source.js', text: 'symbol evidence' } },
        }],
      };
    },
  };
  const runners = createRound12AgentRunners({
    baselineAgentRuntime,
    experienceAgentRuntime,
    fullModelAgentRuntime,
    experienceService,
    capabilityRuntime,
    projectId: 'project-a',
    provider,
    model: 'deepseek-flash',
    getExperience: async () => experience,
    getTaskContext: () => ({ query: 'AgentRuntime', kind: 'content', evidenceQuery: 'symbol' }),
  });
  return { runners, calls };
}

test('constructs all six arms with clean controls and correct model policies', async () => {
  const { runners, calls } = fixture();
  const testCase = {
    id: 'runner-fixture',
    task: 'Find AgentRuntime',
    taskFingerprint,
    taskContext: { query: 'AgentRuntime', kind: 'content', evidenceQuery: 'symbol' },
  };
  const c0 = await runners.C0({ testCase, repeat: 1, arm: 'C0' });
  const c1 = await runners.C1({ testCase, repeat: 1, arm: 'C1' });
  const t1 = await runners.T1({ testCase, repeat: 1, arm: 'T1' });
  const t2 = await runners.T2({ testCase, repeat: 1, arm: 'T2' });
  const t3 = await runners.T3({ testCase, repeat: 1, arm: 'T3' });
  const cap = await runners.CAPABILITY_ONLY({ testCase, repeat: 1, arm: 'CAPABILITY_ONLY' });

  assert.equal(c0.modelCalls, 1);
  assert.deepEqual(c0.experienceIdsUsed, []);
  assert.equal(c1.sideEffects, false);
  assert.equal(c1.modelCalls, 0);
  assert.deepEqual(c1.matchedExperienceIds, ['exp-repository']);
  assert.equal(t1.modelCalls, 0);
  assert.deepEqual(t1.experienceIdsUsed, ['exp-repository']);
  assert.equal(t2.modelCalls, 1);
  assert.deepEqual(t2.servedModels, ['deepseek-flash']);
  assert.equal(t3.modelCalls, 1);
  assert.deepEqual(t3.experienceIdsUsed, ['exp-repository']);
  assert.deepEqual(t3.experienceRetrievalDiagnostics, {
    lexicalCandidateIds: ['exp-repository'],
    fingerprintMatchedIds: ['exp-repository'],
    presentedIds: ['exp-repository'],
    production: {
      candidateIds: ['exp-repository', 'exp-other'],
      matchDecisions: [{ experienceId: 'exp-repository', decision: 'direct', relevance: 0.9, applicability: 0.95, risk: 0.05, reason: 'same mechanism' }],
      selectedIds: ['exp-repository'],
      contextItemIds: ['exp-repository'],
      contextRejectedIds: [],
      skippedReason: null,
    },
    shadowSkippedReason: null,
  });
  assert.deepEqual(calls.find((item) => item?.question === testCase.task)?.experienceFingerprint, taskFingerprint);
  assert.deepEqual(cap.experienceIdsUsed, []);
  assert.equal(cap.modelCalls, 0);
  assert.ok(calls.some((item) => item?.experienceExecutionPlan?.steps?.every((step) => step.modelPolicy === 'none')));
  assert.ok(calls.some((item) => item?.experienceExecutionPlan?.steps?.some((step) => step.modelPolicy === 'bounded')));
});

test('T3 presentation alone is not recorded as Experience usage', async () => {
  const { runners } = fixture({ experienceUsageEvents: [] });
  const result = await runners.T3({
    testCase: { id: 'runner-presentation-only', task: 'Find AgentRuntime', taskFingerprint },
    repeat: 1,
    arm: 'T3',
  });
  assert.deepEqual(result.experienceIdsPresented, ['exp-repository']);
  assert.deepEqual(result.experienceIdsUsed, []);
  assert.deepEqual(result.experienceIdsAdopted, []);
});

test('bounded model resolver may select only a path from verified search results', async () => {
  let called = 0;
  const resolver = createRound12BoundedModelResolver({
    model: 'deepseek-flash',
    provider: {
      async generate(args) {
        called += 1;
        assert.equal(args.model, 'deepseek-flash');
        assert.equal(args.maxTokens, 32);
        return {
          text: JSON.stringify({ path: 'src/core/agent-runtime.js' }),
          usage: { model: 'deepseek-flash', inputTokens: 80, outputTokens: 8 },
        };
      },
    },
  });
  const result = await resolver({
    task: 'Find the AgentRuntime source',
    taskContext: { query: 'AgentRuntime' },
    completedSteps: {
      'step-1': {
        status: 'verified',
        capabilityId: 'round12.repository.search',
        toolName: 'file.search',
        toolResult: {
          data: { content: { hits: [
            { path: 'src/core/agent-runtime.js', preview: 'AgentRuntime' },
            { path: 'src/core/agent-tool-loop.js', preview: 'runToolLoop' },
          ] } },
        },
      },
    },
    maxInputTokens: 512,
    maxOutputTokens: 32,
  });
  assert.equal(called, 1);
  assert.equal(result.data.path, 'src/core/agent-runtime.js');
  assert.equal(result.usage.model, 'deepseek-flash');

  const malicious = createRound12BoundedModelResolver({
    model: 'deepseek-flash',
    provider: {
      async generate() {
        return {
          text: JSON.stringify({ path: '../outside.txt' }),
          usage: { model: 'deepseek-flash', inputTokens: 80, outputTokens: 8 },
        };
      },
    },
  });
  await assert.rejects(
    () => malicious({
      task: 'Find a file',
      taskContext: {},
      completedSteps: {
        'step-1': { status: 'verified', capabilityId: 'round12.repository.search', toolName: 'file.search', toolResult: { data: { content: { hits: [{ path: 'src/core/agent-runtime.js' }] } } } },
      },
      maxInputTokens: 512,
      maxOutputTokens: 32,
    }),
    /outside the verified search results/,
  );
});

test('bounded resolver focuses exact filename hits and caps preview context', async () => {
  let sent;
  const resolver = createRound12BoundedModelResolver({
    model: 'deepseek-flash',
    provider: {
      async generate(args) {
        sent = JSON.parse(args.prompt.user);
        return {
          text: JSON.stringify({ path: 'src/core/agent-runtime.js' }),
          usage: { model: 'deepseek-flash', inputTokens: 90, outputTokens: 8 },
        };
      },
    },
  });
  const hits = [
    ...Array.from({ length: 8 }, (_, index) => ({
      path: `docs/other-${index}.md`,
      preview: 'x'.repeat(500),
    })),
    { path: 'src/core/agent-runtime.js', preview: 'y'.repeat(500) },
  ];
  const result = await resolver({
    task: 'Trace AgentRuntime lifecycle',
    taskContext: { query: 'agent-runtime.js', evidenceQuery: 'recordFromRun' },
    completedSteps: {
      'step-1': {
        status: 'verified',
        capabilityId: 'round12.repository.search',
        toolName: 'file.search',
        toolResult: { data: { content: { hits } } },
      },
    },
    maxInputTokens: 512,
    maxOutputTokens: 64,
  });
  assert.equal(result.data.path, 'src/core/agent-runtime.js');
  assert.equal(sent.candidates.length, 1);
  assert.equal(sent.candidates[0].path, 'src/core/agent-runtime.js');
  assert.equal(sent.candidates[0].preview.length, 96);
});

test('bounded resolver keeps conservative prompt estimate within the declared budget', async () => {
  let sent;
  const resolver = createRound12BoundedModelResolver({
    model: 'deepseek-flash',
    provider: {
      async generate(args) {
        sent = JSON.parse(args.prompt.user);
        return {
          text: JSON.stringify({ path: 'src/core/agent-runtime.js' }),
          usage: { model: 'deepseek-flash', inputTokens: 320, outputTokens: 8 },
        };
      },
    },
  });
  const hits = [
    { path: 'src/core/agent-runtime.js', preview: 'a'.repeat(400) },
    { path: 'src/core/agent-runtime-copy.js', preview: 'b'.repeat(400) },
    { path: 'src/core/agent-runtime-old.js', preview: 'c'.repeat(400) },
  ];
  const result = await resolver({
    task: 'Choose the source path',
    taskContext: { query: 'agent-runtime.js', evidenceQuery: 'recordFromRun'.repeat(20) },
    completedSteps: {
      'step-1': {
        status: 'verified',
        capabilityId: 'round12.repository.search',
        toolName: 'file.search',
        toolResult: { data: { content: { hits } } },
      },
    },
    maxInputTokens: 512,
    maxOutputTokens: 64,
  });
  assert.equal(result.data.path, 'src/core/agent-runtime.js');
  assert.equal(sent.candidates.length, 1);
  assert.ok(sent.candidates.every((item) => item.preview.length <= 96));
  assert.ok(sent.evidenceQuery.length <= 80);
});

test('bounded resolver and read Capability follow generated EEP step ids', async () => {
  const completedSteps = {
    'step-1': {
      status: 'verified',
      capabilityId: 'round12.repository.search',
      toolName: 'file.search',
      toolResult: {
        data: { content: { hits: [{ path: 'src/core/agent-runtime.js', preview: 'AgentRuntime' }] } },
      },
    },
  };
  const resolver = createRound12BoundedModelResolver({
    model: 'deepseek-flash',
    provider: {
      async generate() {
        return {
          text: JSON.stringify({ path: 'src/core/agent-runtime.js' }),
          usage: { model: 'deepseek-flash', inputTokens: 40, outputTokens: 8 },
        };
      },
    },
  });
  const selected = await resolver({
    task: 'Choose source file',
    taskContext: { query: 'AgentRuntime' },
    completedSteps,
    maxInputTokens: 512,
    maxOutputTokens: 32,
  });
  assert.equal(selected.data.path, 'src/core/agent-runtime.js');

  const [, read] = createRound12RepositoryReadOnlyCapabilities();
  assert.deepEqual(read.bindArguments({
    taskContext: {},
    completedSteps,
    modelData: selected.data,
  }), { path: 'src/core/agent-runtime.js' });
});

test('repository read Capability refuses paths outside prior search results', async () => {
  const [, read] = createRound12RepositoryReadOnlyCapabilities();
  assert.throws(
    () => read.bindArguments({
      taskContext: {},
      completedSteps: {
        search: { toolResult: { data: { content: { hits: [{ path: 'src/core/agent-runtime.js' }] } } } },
      },
      modelData: { path: '../outside.txt' },
    }),
    /not returned by the verified search step/,
  );
  const verification = await read.verify({
    taskContext: { evidenceQuery: 'AgentRuntime' },
    toolResult: {
      data: {
        content: {
          path: 'src/core/agent-runtime.js',
          text: 'export class AgentRuntime {}',
          contentHash: 'sha256:test',
        },
      },
    },
  });
  assert.equal(verification.ok, true);
  assert.match(verification.summary, /AgentRuntime/);
});
