import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createReadOnlyToolRuntime } from '../src/core/tool-runtime.js';
import { createCapabilityRuntime } from '../src/core/capability-runtime.js';

const plan = {
  schemaVersion: 1,
  planId: 'eep:exp-1:v1',
  projectId: 'project-a',
  executionAuthorized: false,
  steps: [
    {
      id: 'inspect',
      capabilityId: 'spreadsheet.read',
      toolName: 'file.read',
      dependsOn: [],
      approval: { required: false },
    },
    {
      id: 'repair',
      capabilityId: 'spreadsheet.edit',
      toolName: 'document.propose_edit',
      dependsOn: ['inspect'],
      approval: { required: true, reason: 'Approve workbook change' },
    },
  ],
};

function setup(overrides = {}) {
  const calls = [];
  const toolRuntime = {
    async execute(toolName, args, options) {
      calls.push({ toolName, args, options });
      return { status: 'succeeded', data: { changed: toolName.endsWith('edit') } };
    },
  };
  const capabilities = [
    {
      id: 'spreadsheet.read',
      toolName: 'file.read',
      bindArguments: ({ taskContext }) => ({ path: taskContext.sourcePath }),
      verify: async ({ toolResult }) => ({ ok: Boolean(toolResult.data), evidence: { read: true } }),
    },
    {
      id: 'spreadsheet.edit',
      toolName: 'document.propose_edit',
      bindArguments: ({ taskContext }) => ({ documentId: taskContext.documentId }),
      verify: async ({ toolResult }) => ({ ok: toolResult.data.changed === true, evidence: { changed: true } }),
    },
  ];
  const runtime = createCapabilityRuntime({
    toolRuntime,
    capabilities,
    authorizePlan: async () => ({ allowed: true }),
    authorizeStep: async () => ({ allowed: true, approvalGrant: { approvalId: 'approval-1' } }),
    ...overrides,
  });
  return { runtime, calls };
}

test('executes an authorized EEP through Capability bindings and ToolRuntime only', async () => {
  let modelResolverCalls = 0;
  const { runtime, calls } = setup({
    modelResolver: async () => { modelResolverCalls += 1; return { data: {}, usage: { inputTokens: 1, outputTokens: 1 } }; },
  });
  const result = await runtime.executePlan({
    plan,
    taskContext: { sourcePath: 'reports/a.xlsx', documentId: 'doc-1' },
    toolContext: { projectId: 'project-a' },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.modelCalls, 0);
  assert.equal(modelResolverCalls, 0);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, { path: 'reports/a.xlsx' });
  assert.deepEqual(calls[1].args, { documentId: 'doc-1' });
  assert.equal(calls[1].options.context.approvalGrant.approvalId, 'approval-1');
});

test('plan authorization denial prevents every tool call', async () => {
  const { runtime, calls } = setup({
    authorizePlan: async () => ({ allowed: false }),
  });
  const result = await runtime.executePlan({ plan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'blocked');
  assert.equal(calls.length, 0);
});

test('step approval denial blocks before binding or tool execution', async () => {
  const { runtime, calls } = setup({
    authorizeStep: async () => ({ allowed: false }),
  });
  const result = await runtime.executePlan({
    plan,
    toolContext: { projectId: 'project-a' },
    taskContext: { sourcePath: 'a.xlsx', documentId: 'doc-1' },
  });
  assert.equal(result.status, 'waiting_approval');
  assert.equal(calls.length, 1);
  assert.equal(result.steps[0].status, 'verified');
});

test('independent verification failure stops dependent execution', async () => {
  const { runtime, calls } = setup({
    capabilities: [
      {
        id: 'spreadsheet.read',
        toolName: 'file.read',
        bindArguments: () => ({ path: 'a.xlsx' }),
        verify: async () => ({ ok: false, reason: 'read evidence incomplete' }),
      },
      {
        id: 'spreadsheet.edit',
        toolName: 'document.propose_edit',
        bindArguments: () => ({ documentId: 'doc-1' }),
        verify: async () => ({ ok: true }),
      },
    ],
  });
  const result = await runtime.executePlan({ plan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'verification_failed');
  assert.equal(calls.length, 1);
});

test('tool failure stops plan and does not claim success', async () => {
  const { runtime, calls } = setup({
    toolRuntime: {
      async execute(toolName, args) {
        calls.push({ toolName, args });
        return { status: 'failed', error: { code: 'NO_FILE' } };
      },
    },
  });
  const result = await runtime.executePlan({ plan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'failed');
  assert.equal(calls.length, 1);
});

test('dependency failure prevents dependent Capability execution', async () => {
  const { runtime, calls } = setup({
    capabilities: [
      {
        id: 'spreadsheet.read',
        toolName: 'file.read',
        bindArguments: () => ({ path: 'a.xlsx' }),
        verify: async () => ({ ok: false }),
      },
      {
        id: 'spreadsheet.edit',
        toolName: 'document.propose_edit',
        bindArguments: () => ({ documentId: 'doc-1' }),
        verify: async () => ({ ok: true }),
      },
    ],
  });
  const result = await runtime.executePlan({ plan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'failed');
  assert.equal(calls.length, 1);
});

test('missing Capability and invalid plans fail closed', async () => {
  const { runtime, calls } = setup({ capabilities: [] });
  const result = await runtime.executePlan({ plan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'capability_unavailable');
  assert.equal(calls.length, 0);
  await assert.rejects(
    () => runtime.executePlan({ plan: { ...plan, executionAuthorized: true }, toolContext: { projectId: 'project-a' } }),
    (error) => error.code === 'CAPABILITY_PLAN_INVALID',
  );
});

test('hybrid EEP makes only its declared bounded model subtask call', async () => {
  let modelCalls = 0;
  const { runtime, calls } = setup({
    modelResolver: async ({ task, maxInputTokens, maxOutputTokens }) => {
      modelCalls += 1;
      assert.equal(task, 'Resolve the ambiguous source path');
      assert.equal(maxInputTokens, 512);
      assert.equal(maxOutputTokens, 32);
      return { data: { path: 'reports/current.xlsx' }, usage: { model: 'deepseek-chat', inputTokens: 128, outputTokens: 7 } };
    },
    capabilities: [
      {
        id: 'spreadsheet.read',
        toolName: 'file.read',
        bindArguments: ({ modelData }) => ({ path: modelData.path }),
        verify: async ({ toolResult }) => ({ ok: Boolean(toolResult.data) }),
      },
      {
        id: 'spreadsheet.edit',
        toolName: 'document.propose_edit',
        bindArguments: ({ taskContext }) => ({ documentId: taskContext.documentId }),
        verify: async ({ toolResult }) => ({ ok: toolResult.data.changed === true }),
      },
    ],
  });
  const hybridPlan = {
    ...plan,
    steps: plan.steps.map((step, index) => index === 0 ? {
      ...step,
      modelPolicy: 'bounded',
      modelSubtask: 'Resolve the ambiguous source path',
      maxInputTokens: 512,
      maxOutputTokens: 32,
    } : step),
  };
  const result = await runtime.executePlan({
    plan: hybridPlan,
    taskContext: { documentId: 'doc-1' },
    toolContext: { projectId: 'project-a' },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.modelCalls, 1);
  assert.equal(result.modelInputTokens, 128);
  assert.equal(result.modelOutputTokens, 7);
  assert.deepEqual(result.servedModels, ['deepseek-chat']);
  assert.equal(modelCalls, 1);
  assert.deepEqual(calls[0].args, { path: 'reports/current.xlsx' });
});

test('hybrid EEP fails closed when bounded model output exceeds its token budget', async () => {
  const { runtime, calls } = setup({
    modelResolver: async () => ({
      data: { path: 'reports/current.xlsx' },
      usage: { model: 'deepseek-chat', inputTokens: 128, outputTokens: 33 },
    }),
  });
  const hybridPlan = {
    ...plan,
    steps: plan.steps.map((step, index) => index === 0 ? {
      ...step,
      modelPolicy: 'bounded',
      modelSubtask: 'Resolve path',
      maxInputTokens: 512,
      maxOutputTokens: 32,
    } : step),
  };
  const result = await runtime.executePlan({ plan: hybridPlan, taskContext: {}, toolContext: { projectId: 'project-a' } });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'bounded_model_token_limit_violation');
  assert.equal(result.modelCalls, 1);
  assert.equal(result.modelCallFailures, 1);
  assert.equal(result.modelInputTokens, 128);
  assert.equal(result.modelOutputTokens, 33);
  assert.equal(result.modelCallErrors[0].code, 'ROUND12_BOUNDED_MODEL_TOKEN_LIMIT_VIOLATION');
  assert.equal(result.modelCallErrors[0].outputExceeded, true);
  assert.equal(result.modelCallErrors[0].maxOutputTokens, 32);
  assert.equal(result.steps[0].error.outputTokens, 33);
  assert.equal(calls.length, 0);
});

test('CapabilityRuntime executes through the real read-only ToolRuntime and verifies its result', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-capability-runtime-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'report.txt'), 'total=42\\n');
  const project = openProject(root);
  try {
    const { runtime: toolRuntime } = createReadOnlyToolRuntime({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const runtime = createCapabilityRuntime({
      toolRuntime,
      capabilities: [{
        id: 'workspace.file.read',
        toolName: 'file.read',
        bindArguments: ({ taskContext }) => ({ path: taskContext.path }),
        verify: async ({ toolResult }) => ({
          ok: toolResult.data?.content?.text?.includes('total=42') === true,
          evidence: { independentlyRead: true },
        }),
      }],
      authorizePlan: async () => ({ allowed: true }),
    });
    const result = await runtime.executePlan({
      plan: {
        schemaVersion: 1,
        executionAuthorized: false,
        projectId: project.projectId,
        steps: [{
          id: 'read-report',
          capabilityId: 'workspace.file.read',
          toolName: 'file.read',
          dependsOn: [],
          approval: { required: false },
          modelPolicy: 'none',
        }],
      },
      taskContext: { path: 'docs/report.txt' },
      toolContext: toolRuntime.createContext({
        projectId: project.projectId,
        runId: 'round12-capability-test',
      }),
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(result.modelCalls, 0);
    assert.equal(result.steps[0].status, 'verified');
    assert.equal(result.steps[0].toolName, 'file.read');
    assert.deepEqual(result.steps[0].verificationEvidence, { independentlyRead: true });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('rejects a cross-project EEP before plan authorization or ToolRuntime calls', async () => {
  let authorized = false;
  const { runtime, calls } = setup({
    authorizePlan: async () => {
      authorized = true;
      return { allowed: true };
    },
  });
  await assert.rejects(
    () => runtime.executePlan({
      plan: { ...plan, projectId: 'project-b' },
      taskContext: {},
      toolContext: { projectId: 'project-a' },
    }),
    (error) => error.code === 'CAPABILITY_PROJECT_SCOPE_MISMATCH',
  );
  assert.equal(authorized, false);
  assert.equal(calls.length, 0);
});

test('rejects Experience-selected Tool when it does not match the Capability binding', async () => {
  const { runtime, calls } = setup();
  const mismatchPlan = {
    ...plan,
    steps: [{ ...plan.steps[0], toolName: 'file.search' }],
  };
  const result = await runtime.executePlan({
    plan: mismatchPlan,
    taskContext: { sourcePath: 'a.xlsx' },
    toolContext: { projectId: 'project-a' },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'capability_tool_mismatch');
  assert.equal(calls.length, 0);
});

test('Capability argument binding can consume verified prior-step results', async () => {
  const calls = [];
  const toolRuntime = {
    async execute(toolName, args) {
      calls.push({ toolName, args });
      if (toolName === 'file.search') {
        return {
          status: 'succeeded',
          data: { content: { hits: [{ path: 'src/core/agent-runtime.js' }] } },
        };
      }
      return {
        status: 'succeeded',
        data: { content: { text: 'export class AgentRuntime {}' } },
      };
    },
  };
  const runtime = createCapabilityRuntime({
    toolRuntime,
    capabilities: [
      {
        id: 'workspace.search',
        toolName: 'file.search',
        bindArguments: ({ taskContext }) => ({ query: taskContext.query, kind: 'name' }),
        verify: async ({ toolResult }) => ({ ok: toolResult.data.content.hits.length === 1 }),
      },
      {
        id: 'workspace.read',
        toolName: 'file.read',
        bindArguments: ({ completedSteps }) => ({
          path: completedSteps.search.toolResult.data.content.hits[0].path,
        }),
        verify: async ({ toolResult }) => ({ ok: toolResult.data.content.text.includes('AgentRuntime') }),
      },
    ],
    authorizePlan: async () => ({ allowed: true }),
  });
  const result = await runtime.executePlan({
    plan: {
      schemaVersion: 1,
      executionAuthorized: false,
      projectId: 'project-a',
      steps: [
        {
          id: 'search',
          capabilityId: 'workspace.search',
          toolName: 'file.search',
          dependsOn: [],
          approval: { required: false },
          modelPolicy: 'none',
        },
        {
          id: 'read',
          capabilityId: 'workspace.read',
          toolName: 'file.read',
          dependsOn: ['search'],
          approval: { required: false },
          modelPolicy: 'none',
        },
      ],
    },
    taskContext: { query: 'AgentRuntime' },
    toolContext: { projectId: 'project-a' },
  });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls[1].args, { path: 'src/core/agent-runtime.js' });
  assert.equal(result.steps[1].status, 'verified');
});


test('bounded model failure preserves its cause and is accounted separately from served-model identity', async () => {
  const { runtime } = setup({
    modelResolver: async () => {
      const error = new Error('Bounded model returned invalid JSON path selection.');
      error.code = 'ROUND12_BOUNDED_MODEL_INVALID_JSON';
      throw error;
    },
  });
  const hybridPlan = {
    ...plan,
    steps: plan.steps.map((step, index) => index === 0 ? {
      ...step,
      modelPolicy: 'bounded',
      modelSubtask: 'Resolve path',
      maxInputTokens: 512,
      maxOutputTokens: 32,
    } : step),
  };
  const result = await runtime.executePlan({
    plan: hybridPlan,
    taskContext: {},
    toolContext: { projectId: 'project-a' },
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'bounded_model_failed');
  assert.equal(result.modelCalls, 1);
  assert.equal(result.modelCallFailures, 1);
  assert.equal(result.modelCallErrors[0].code, 'ROUND12_BOUNDED_MODEL_INVALID_JSON');
  assert.match(result.modelCallErrors[0].message, /invalid JSON/);
  assert.deepEqual(result.servedModels, []);
});
