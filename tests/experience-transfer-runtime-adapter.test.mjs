import test from 'node:test';
import assert from 'node:assert/strict';

import {
  filterSearchHits,
  runTransferRuntimePlan,
  validateToolArguments,
} from '../src/core/experience-transfer-runtime-adapter.js';

const authorizedTools = [
  {
    name: 'file.search',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 256 },
        kind: { type: 'string', enum: ['content', 'name', 'symbol'] },
        glob: { type: 'string', maxLength: 256 },
        maxResults: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: 'workspace.list',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        depth: { type: 'integer', minimum: 1, maximum: 3 },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      },
    },
  },
  {
    name: 'file.read',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string', minLength: 1 },
        maxBytes: { type: 'integer', minimum: 1 },
      },
    },
  },
  {
    name: 'file.stat',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: { path: { type: 'string', minLength: 1 } },
    },
  },
];

function fakeRuntime(handler) {
  const calls = [];
  return {
    calls,
    createContext: () => ({}),
    execute: async (tool, args) => {
      calls.push({ tool, args });
      return handler(tool, args, calls.length);
    },
  };
}

function servicesFor(toolRuntime) {
  return {
    toolRuntime,
    experienceStore: { projectId: 'project-1' },
  };
}

const searchStep = (overrides = {}) => ({
  id: 'search',
  tool: 'file.search',
  objective: 'Search for source files',
  action: 'Search project files',
  query: 'record_type: source',
  kind: 'content',
  dependsOn: [],
  verification: ['hits returned'],
  ...overrides,
});

test('schema validation rejects illegal planner arguments before ToolRuntime execution', async () => {
  assert.throws(() => validateToolArguments({
    tool: 'file.search',
    args: { query: 'q', kind: 'file' },
    authorizedTools,
  }), /enum/);
  assert.throws(() => validateToolArguments({
    tool: 'file.read',
    args: { path: 'docs/a.md', unexpected: true },
    authorizedTools,
  }), /Unknown tool argument/);
  const toolRuntime = fakeRuntime(() => {
    throw new Error('should not execute');
  });
  const result = await runTransferRuntimePlan({
    services: servicesFor(toolRuntime),
    task: 'test',
    authorizedTools,
    steps: [searchStep({ kind: 'file' })],
  });
  assert.equal(result.status, 'failed');
  assert.match(result.planExecution.steps[0].reason, /enum/);
  assert.equal(toolRuntime.calls.length, 0);
});

test('search hits are filtered to relevant paths before dependent reads', async () => {
  const toolRuntime = fakeRuntime((tool, args, count) => {
    if (tool === 'file.search') {
      return {
        callId: 'search-1',
        tool,
        status: 'succeeded',
        data: {
          content: {
            hits: [
              { path: 'docs/evidence/variant/record-alpha.md' },
              { path: 'docs/other/unrelated.md' },
              { path: 'docs/evidence/variant/record-beta.md' },
              { path: 'docs/evidence/variant/record-alpha.md' },
            ],
          },
        },
      };
    }
    if (tool === 'file.read') {
      return {
        callId: 'read-' + count,
        tool,
        status: 'succeeded',
        data: {
          content: {
            path: args.path,
            text: 'Verification marker: MARKER-' + args.path,
            contentHash: 'sha256:' + count,
          },
        },
      };
    }
    throw new Error('unexpected tool ' + tool);
  });
  const result = await runTransferRuntimePlan({
    services: servicesFor(toolRuntime),
    task: 'read variant sources',
    authorizedTools,
    steps: [
      searchStep(),
      {
        id: 'read',
        tool: 'file.read',
        objective: 'Read source files',
        action: 'Read matched source files',
        fromStep: 'search',
        pathPrefix: 'docs/evidence/variant/',
        dependsOn: ['search'],
        verification: ['content hash present'],
      },
    ],
  });
  assert.equal(result.status, 'succeeded');
  const readPaths = toolRuntime.calls
    .filter((call) => call.tool === 'file.read')
    .map((call) => call.args.path);
  assert.deepEqual(readPaths, [
    'docs/evidence/variant/record-alpha.md',
    'docs/evidence/variant/record-beta.md',
  ]);
  assert.ok(result.answer.includes('docs/evidence/variant/record-alpha.md'));
  assert.ok(result.answer.includes('docs/evidence/variant/record-beta.md'));
  assert.ok(!result.answer.includes('docs/other/unrelated.md'));
  assert.equal(result.toolCalls, 3);
  assert.deepEqual(result.planExecution.steps.map((step) => step.status), ['verified', 'verified']);
  assert.deepEqual(filterSearchHits([
    { path: 'docs/a.md' },
    { path: 'docs/b.md' },
  ], { pathContains: 'b.md' }), ['docs/b.md']);
});

test('failed search step blocks dependent reads and preserves failure evidence', async () => {
  const toolRuntime = fakeRuntime((tool) => ({
    callId: null,
    tool,
    status: 'failed',
    error: { message: 'search backend failed' },
  }));
  const result = await runTransferRuntimePlan({
    services: servicesFor(toolRuntime),
    task: 'test',
    authorizedTools,
    steps: [
      searchStep(),
      {
        id: 'read',
        tool: 'file.read',
        objective: 'Read source files',
        action: 'Read matched source files',
        fromStep: 'search',
        dependsOn: ['search'],
      },
    ],
  });
  assert.equal(result.status, 'failed');
  assert.equal(toolRuntime.calls.filter((call) => call.tool === 'file.read').length, 0);
  assert.equal(result.planExecution.steps.find((step) => step.stepId === 'search').status, 'failed');
  assert.equal(result.planExecution.steps.find((step) => step.stepId === 'read').status, 'blocked');
});

test('unverified search result without callId is never trusted as a read binding', async () => {
  const toolRuntime = fakeRuntime((tool) => {
    if (tool === 'file.search') {
      return {
        tool,
        status: 'succeeded',
        callId: undefined,
        data: { content: { hits: [{ path: 'docs/evidence/variant/record-alpha.md' }] } },
      };
    }
    throw new Error('file.read must not run without verified search evidence');
  });
  const result = await runTransferRuntimePlan({
    services: servicesFor(toolRuntime),
    task: 'test',
    authorizedTools,
    steps: [
      searchStep(),
      {
        id: 'read',
        tool: 'file.read',
        objective: 'Read source files',
        action: 'Read matched source files',
        fromStep: 'search',
        dependsOn: ['search'],
      },
    ],
  });
  assert.equal(result.status, 'failed');
  assert.equal(toolRuntime.calls.some((call) => call.tool === 'file.read'), false);
  assert.equal(result.planExecution.steps.find((step) => step.stepId === 'search').status, 'failed');
  assert.equal(result.planExecution.steps.find((step) => step.stepId === 'read').status, 'blocked');
});

test('read failure blocks dependent stat step and final output requires complete read evidence', async () => {
  const toolRuntime = fakeRuntime((tool, args, count) => {
    if (tool === 'file.search') {
      return {
        callId: 'search-1',
        tool,
        status: 'succeeded',
        data: { content: { hits: [{ path: 'docs/evidence/variant/record-alpha.md' }] } },
      };
    }
    if (tool === 'file.read') {
      return {
        callId: null,
        tool,
        status: 'failed',
        error: { message: 'disk read failed' },
      };
    }
    if (tool === 'file.stat') {
      return { callId: 'stat-' + count, tool, status: 'succeeded', data: { content: { exists: true } } };
    }
    throw new Error('unexpected tool');
  });
  const failed = await runTransferRuntimePlan({
    services: servicesFor(toolRuntime),
    task: 'test',
    authorizedTools,
    steps: [
      searchStep(),
      {
        id: 'read',
        tool: 'file.read',
        objective: 'Read source',
        action: 'Read matched source',
        fromStep: 'search',
        dependsOn: ['search'],
      },
      {
        id: 'stat',
        tool: 'file.stat',
        objective: 'Stat source',
        action: 'Check file metadata',
        fromStep: 'search',
        dependsOn: ['read'],
      },
    ],
  });
  assert.equal(failed.status, 'failed');
  assert.equal(toolRuntime.calls.some((call) => call.tool === 'file.stat'), false);
  assert.equal(failed.planExecution.steps.find((step) => step.stepId === 'stat').status, 'blocked');

  const outputMissingToolRuntime = fakeRuntime((tool, args, count) => ({
    callId: 'list-' + count,
    tool,
    status: 'succeeded',
    data: { content: { entries: [] } },
  }));
  const noRead = await runTransferRuntimePlan({
    services: servicesFor(outputMissingToolRuntime),
    task: 'test',
    authorizedTools,
    steps: [{
      id: 'list',
      tool: 'workspace.list',
      objective: 'List workspace',
      action: 'List files',
      dependsOn: [],
      verification: ['entries returned'],
    }],
  });
  assert.equal(noRead.status, 'failed');
  assert.match(String(noRead.reason), /result_formatting/);
  assert.equal(noRead.answer, '');
});
