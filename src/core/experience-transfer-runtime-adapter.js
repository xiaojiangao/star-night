import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { WorkPlanRuntime } from './work-plan-runtime.js';

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function typeOf(value) {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  if (Number.isInteger(value)) return 'integer';
  return typeof value;
}

function validateValue(schema, value, path) {
  if (!schema || typeof schema !== 'object') return;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw fail(
      'TRANSFER_TOOL_ARGS_INVALID',
      `Invalid tool argument at ${path}: value is not in schema enum.`,
    );
  }
  const actual = typeOf(value);
  if (schema.type && schema.type !== actual
    && !(schema.type === 'number' && actual === 'integer')) {
    throw fail(
      'TRANSFER_TOOL_ARGS_INVALID',
      `Invalid tool argument at ${path}: expected ${schema.type}, got ${actual}.`,
    );
  }
  if (actual === 'string') {
    if (Number.isInteger(schema.minLength) && value.length < schema.minLength) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} is shorter than minLength.`);
    }
    if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} exceeds maxLength.`);
    }
  }
  if (actual === 'integer' || actual === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} is below minimum.`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} exceeds maximum.`);
    }
  }
  if (actual === 'array') {
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} has too few items.`);
    }
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) {
      throw fail('TRANSFER_TOOL_ARGS_INVALID', `Tool argument ${path} has too many items.`);
    }
    if (schema.items) {
      value.forEach((item, index) => validateValue(schema.items, item, `${path}[${index}]`));
    }
  }
  if (actual === 'object') {
    const properties = schema.properties && typeof schema.properties === 'object'
      ? schema.properties : {};
    for (const required of Array.isArray(schema.required) ? schema.required : []) {
      if (!(required in value)) {
        throw fail(
          'TRANSFER_TOOL_ARGS_INVALID',
          `Missing required tool argument at ${path}.${required}.`,
        );
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) {
          throw fail(
            'TRANSFER_TOOL_ARGS_INVALID',
            `Unknown tool argument at ${path}.${key}.`,
          );
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (properties[key]) validateValue(properties[key], child, `${path}.${key}`);
    }
  }
}

export function validateToolArguments({ tool, args, authorizedTools }) {
  const definition = Array.isArray(authorizedTools)
    ? authorizedTools.find((item) => item?.name === tool)
    : null;
  if (!definition) {
    throw fail('TRANSFER_TOOL_NOT_AUTHORIZED', `Tool is not authorized: ${tool}`);
  }
  if (!definition.inputSchema || typeof definition.inputSchema !== 'object') {
    throw fail('TRANSFER_TOOL_SCHEMA_MISSING', `Authorized tool has no inputSchema: ${tool}`);
  }
  validateValue(definition.inputSchema, args ?? {}, '$args');
  return args;
}

export function filterSearchHits(hits, step = {}) {
  const list = Array.isArray(hits) ? hits : [];
  const pathPrefix = typeof step.pathPrefix === 'string' ? step.pathPrefix.trim() : '';
  const pathContains = typeof step.pathContains === 'string' ? step.pathContains.trim() : '';
  const excluded = Array.isArray(step.excludePathContains)
    ? step.excludePathContains.filter((value) => typeof value === 'string' && value.trim())
    : (typeof step.excludePathContains === 'string' && step.excludePathContains.trim()
      ? [step.excludePathContains.trim()] : []);
  const seen = new Set();
  const result = [];
  for (const hit of list) {
    const filePath = typeof hit?.path === 'string' ? hit.path : '';
    if (!filePath) continue;
    if (pathPrefix && !filePath.startsWith(pathPrefix)) continue;
    if (pathContains && !filePath.includes(pathContains)) continue;
    if (excluded.some((term) => filePath.includes(term))) continue;
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    result.push(filePath);
  }
  return result;
}

function buildPlan(task, projectId, steps) {
  return {
    schemaVersion: 1,
    planId: 'transfer-runtime-plan:' + randomUUID(),
    projectId,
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
      pathPrefix: step.pathPrefix ?? null,
      pathContains: step.pathContains ?? null,
      excludePathContains: step.excludePathContains ?? null,
    })),
  };
}

export async function runTransferRuntimePlan({
  services,
  task,
  steps,
  authorizedTools,
  toolRuntime = services?.toolRuntime,
  projectId = services?.experienceStore?.projectId,
  deniedPaths = [],
} = {}) {
  if (!toolRuntime || !projectId) {
    throw fail('TRANSFER_RUNTIME_SERVICES_REQUIRED', 'Runtime plan execution requires toolRuntime and projectId.');
  }
  if (!Array.isArray(steps) || !steps.length) {
    throw fail('TRANSFER_PLAN_STEPS_REQUIRED', 'Runtime plan execution requires plan steps.');
  }
  const executedToolResults = [];
  const pendingSearchHits = new Map();
  const verifiedSearchHits = new Map();
  const runKey = 'transfer-runtime:' + randomUUID();
  let toolCalls = 0;

  const executeTool = async (tool, args) => {
    validateToolArguments({ tool, args, authorizedTools });
    toolCalls += 1;
    const context = toolRuntime.createContext({
      runId: runKey,
      traceId: runKey,
      agentRole: 'query',
      signal: null,
      deniedPaths,
    });
    const result = await toolRuntime.execute(tool, args, { context });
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
      allowed: plan.projectId === projectId && taskContext?.projectId === projectId,
      reason: 'transfer experiment project scope',
    }),
    executeStep: async ({ step }) => {
      if (step.tool === 'file.search') {
        if (!step.query) {
          throw fail('TRANSFER_TOOL_ARGS_INVALID', 'file.search step requires a query.');
        }
        const args = {
          query: step.query,
          ...(step.kind ? { kind: step.kind } : {}),
          ...(step.glob ? { glob: step.glob } : {}),
          ...(step.maxResults ? { maxResults: step.maxResults } : {}),
        };
        const result = await executeTool('file.search', args);
        if (!['succeeded', 'success'].includes(String(result?.status))
          || !Array.isArray(result?.data?.content?.hits)) {
          throw fail(
            'TRANSFER_TOOL_EXECUTION_FAILED',
            'file.search failed: ' + String(result?.error?.message ?? result?.status),
          );
        }
        const hits = result.data.content.hits;
        if (!hits.length) {
          throw fail('TRANSFER_SEARCH_EMPTY', 'file.search returned no hits for query: ' + step.query);
        }
        pendingSearchHits.set(step.id, hits);
        const evidence = evidenceOf(result);
        return { result, evidence, verified: evidence.length > 0 };
      }
      if (step.tool === 'workspace.list') {
        const args = {
          ...(step.path ? { path: step.path } : {}),
          depth: 1,
          limit: 200,
        };
        const result = await executeTool('workspace.list', args);
        if (!['succeeded', 'success'].includes(String(result?.status))) {
          throw fail(
            'TRANSFER_TOOL_EXECUTION_FAILED',
            'workspace.list failed: ' + String(result?.error?.message ?? result?.status),
          );
        }
        const evidence = evidenceOf(result);
        return { result, evidence, verified: evidence.length > 0 };
      }
      if (step.tool === 'file.read' || step.tool === 'file.stat') {
        let paths = [];
        if (step.fromStep) {
          const hits = verifiedSearchHits.get(step.fromStep);
          if (!hits || !hits.length) {
            throw fail(
              'TRANSFER_SEARCH_NOT_VERIFIED',
              `${step.tool} references unverified or empty search step: ${step.fromStep}`,
            );
          }
          paths = filterSearchHits(hits, step);
        } else if (step.path) {
          paths = [step.path];
        }
        if (!paths.length) {
          throw fail(
            'TRANSFER_BINDING_EMPTY',
            `${step.tool} step has no verified path and no matching search hits.`,
          );
        }
        const results = [];
        for (const filePath of paths.slice(0, 20)) {
          const args = step.tool === 'file.read'
            ? { path: filePath, maxBytes: 65536 }
            : { path: filePath };
          const result = await executeTool(step.tool, args);
          if (!['succeeded', 'success'].includes(String(result?.status))) {
            throw fail(
              'TRANSFER_TOOL_EXECUTION_FAILED',
              `${step.tool} failed for ${filePath}: ${String(result?.error?.message ?? result?.status)}`,
            );
          }
          if (step.tool === 'file.stat' && result?.data?.content?.exists !== true) {
            throw fail('TRANSFER_FILE_STAT_FAILED', 'file.stat did not confirm file: ' + filePath);
          }
          if (step.tool === 'file.read'
            && (typeof result?.data?.content?.text !== 'string'
              || typeof result?.data?.content?.contentHash !== 'string')) {
            throw fail(
              'TRANSFER_FILE_READ_INCOMPLETE',
              'file.read returned incomplete content evidence for ' + filePath,
            );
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
      throw fail('TRANSFER_TOOL_UNSUPPORTED', 'Runtime plan execution does not support tool: ' + step.tool);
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
        throw fail('TRANSFER_PLAN_OUTPUT_EMPTY', 'Runtime plan completed without verifiable file read output.');
      }
      return sections.join('\n\n');
    },
  });

  const plan = buildPlan(task, projectId, steps);
  const started = performance.now();
  let execution;
  try {
    execution = await runtime.execute({
      plan,
      taskContext: { projectId, question: task },
      signal: null,
      onStep: (stepResult) => {
        const pending = pendingSearchHits.get(stepResult.stepId);
        if (!pending) return;
        if (stepResult.status === 'verified') {
          verifiedSearchHits.set(stepResult.stepId, pending);
        }
        pendingSearchHits.delete(stepResult.stepId);
      },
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
  const durationMs = Number((performance.now() - started).toFixed(3));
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
