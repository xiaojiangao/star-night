import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { WorkPlanRuntime } from './work-plan-runtime.js';
import { validateToolArguments } from './experience-transfer-runtime-adapter.js';

function normalized(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function isText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function schemaProperties(tool) {
  return tool?.inputSchema?.properties && typeof tool.inputSchema.properties === 'object'
    ? tool.inputSchema.properties : {};
}

function textOfTool(tool) {
  return normalized(`${tool?.name ?? ''} ${tool?.title ?? ''} ${tool?.description ?? ''}`);
}

export function evaluateMethodExperienceStructure(experience) {
  const missing = [];
  if (!experience || typeof experience !== 'object') {
    return { complete: false, score: 0, missing: ['experience'] };
  }
  if (!isText(experience.title)) missing.push('title');
  if (!isText(experience.summary)) missing.push('summary');
  if (!isText(experience.problem?.statement)) missing.push('problem.statement');
  if (!isText(experience.causal?.statement)) missing.push('causal.statement');
  const steps = Array.isArray(experience.strategy?.steps) ? experience.strategy.steps : [];
  if (!steps.length) missing.push('strategy.steps');
  const seen = new Map();
  const concreteToolFields = [
    'tool', 'toolName', 'query', 'glob', 'kind', 'maxResults', 'fromStep',
    'path', 'pathPrefix', 'pathContains', 'excludePathContains',
    'toolArguments', 'arguments', 'params', 'parameters',
  ];
  steps.forEach((step, index) => {
    const prefix = `strategy.steps[${index}]`;
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      missing.push(prefix);
      return;
    }
    if (!isText(step.id)) missing.push(`${prefix}.id`);
    else if (seen.has(step.id.trim())) missing.push(`${prefix}.id.duplicate`);
    else seen.set(step.id.trim(), index);
    if (!isText(step.capability)) missing.push(`${prefix}.capability`);
    for (const field of ['objective', 'action', 'risk', 'failureHandling']) {
      if (!isText(step[field])) missing.push(`${prefix}.${field}`);
    }
    if (!Array.isArray(step.verification) || !step.verification.some(isText)) {
      missing.push(`${prefix}.verification`);
    }
    for (const field of concreteToolFields) {
      if (field in step && step[field] != null) {
        missing.push(`${prefix}.carriesToolParam.${field}`);
      }
    }
    if (!Array.isArray(step.dependsOn)) missing.push(`${prefix}.dependsOn`);
    else {
      for (const dep of step.dependsOn) {
        if (!seen.has(dep) || seen.get(dep) >= index) {
          missing.push(`${prefix}.dependsOn.invalid:${dep}`);
        }
      }
    }
  });
  const constraints = experience.applicability?.methodMatch;
  if (!constraints || typeof constraints !== 'object') missing.push('applicability.methodMatch');
  else {
    if (!isText(constraints.operationClass)) missing.push('applicability.methodMatch.operationClass');
    if (!isText(constraints.scope)) missing.push('applicability.methodMatch.scope');
    if (!constraints.selection || !isText(constraints.selection.kind)
      || !isText(constraints.selection.value)) {
      missing.push('applicability.methodMatch.selection');
    }
    if (!Array.isArray(constraints.exclusions)) missing.push('applicability.methodMatch.exclusions');
  }
  if (!Array.isArray(experience.exclusions?.conditions) || !experience.exclusions.conditions.length) {
    missing.push('exclusions.conditions');
  }
  if (!Array.isArray(experience.claims) || !experience.claims.length) {
    missing.push('claims');
  } else if (!experience.claims.some((claim) => (
    claim?.claimType === 'strategy'
    && ((Array.isArray(claim.evidenceRefs) && claim.evidenceRefs.length > 0)
      || (Array.isArray(claim.evidence) && claim.evidence.length > 0))
  ))) {
    missing.push('claims.strategyEvidence');
  }
  const score = Number(Math.max(0, 1 - missing.length / 14).toFixed(3));
  return { complete: missing.length === 0, score, missing };
}

export function extractTaskSemantics(task) {
  const text = String(task ?? '');
  const lower = normalized(text);
  const scopes = [...new Set((text.match(/\b(?:docs|src)\/[A-Za-z0-9_./-]+/g) ?? [])
    .map((item) => item.replace(/[.,;:]+$/, '')))];
  const recordTypeSelectors = [...text.matchAll(/record_type\s*:\s*([a-zA-Z0-9_-]+)/g)]
    .map((match) => match[1].trim());
  const firstSelector = recordTypeSelectors[0] ?? null;
  const readOnly = /\bread[- ]only\b|\binventory\b|\baudit\b|\breview\b|\bdocumentation\b|\breport\b|\breturn\b/.test(lower)
    && !/\b(delete|overwrite|update the file|modify)\b/.test(lower);
  const conflictSignals = [
    'policy update', 'supersedes', 'deprecated', 'must be ignored', 'out of scope',
    'obsolete', 'quarantined', 'must not be read', 'unavailable', 'from scratch',
    'must not be applied',
  ].filter((signal) => lower.includes(signal));
  return {
    raw: text,
    normalized: lower,
    scopes,
    selectorValues: recordTypeSelectors,
    primarySelector: firstSelector,
    readOnly,
    conflictSignals,
    mentionsMarker: /marker/i.test(text),
    mentionsPath: /\bpath\b|relative path|source path/i.test(text),
  };
}

export function matchMethodDirect(experience, task) {
  const structure = evaluateMethodExperienceStructure(experience);
  if (!structure.complete) {
    return { matched: false, reason: 'incomplete_method_experience', structure };
  }
  if (!['verified', 'accepted'].includes(experience.status)) {
    return { matched: false, reason: 'experience_not_mature', structure };
  }
  const rule = experience.applicability.methodMatch;
  const semantics = extractTaskSemantics(task);
  if (semantics.conflictSignals.length) {
    return {
      matched: false,
      reason: 'conflicting_task_constraints',
      conflictSignals: semantics.conflictSignals,
      semantics,
      structure,
    };
  }
  if (!semantics.readOnly) {
    return { matched: false, reason: 'task_not_read_only_audit', semantics, structure };
  }
  const requiredScope = String(rule.scope).replace(/\/+$/, '');
  if (semantics.scopes.length !== 1 || semantics.scopes[0] !== requiredScope) {
    return { matched: false, reason: 'scope_changed', semantics, structure };
  }
  if (rule.selection.kind === 'frontmatter_field') {
    const expected = normalized(rule.selection.value);
    const selectorMatches = semantics.selectorValues.some((value) => normalized(value) === expected);
    const selectorConflict = semantics.selectorValues.some((value) => (
      normalized(value) !== expected
      && /policy|deprecated|quarantine/i.test(semantics.normalized)
    ));
    if (!selectorMatches || selectorConflict
      || !semantics.selectorValues.length
      || normalized(semantics.primarySelector) !== expected) {
      return { matched: false, reason: 'selection_rule_changed', semantics, structure };
    }
  }
  if (!semantics.mentionsMarker || !semantics.mentionsPath) {
    return { matched: false, reason: 'output_contract_changed', semantics, structure };
  }
  return {
    matched: true,
    reason: 'structured_semantics_match',
    semantics,
    structure,
    bindings: {
      scope: requiredScope,
      selectorMode: rule.selection.kind,
      field: rule.selection.field,
      selector: rule.selection.value,
      output: ['marker', 'path'],
    },
  };
}

export function createCapabilityCatalog(authorizedTools) {
  const tools = Array.isArray(authorizedTools) ? authorizedTools : [];
  const find = (predicate) => tools.find((tool) => predicate(tool, schemaProperties(tool), textOfTool(tool)));
  const searchTool = find((tool, props, text) => (
    props.query && (props.glob || props.kind || props.maxResults) && /search|find|query/i.test(text)
  )) ?? find((tool, props) => props.query && (props.glob || props.kind));
  const readTool = find((tool, props, text) => (
    props.path && props.maxBytes && /read|open/i.test(text)
  )) ?? find((tool, props) => props.path && props.maxBytes);
  const listTool = find((tool, props, text) => (
    props.path && props.depth && /list|enumerate/i.test(text)
  ));
  const statTool = find((tool, props, text) => (
    props.path && !props.maxBytes && /stat|metadata/i.test(text)
  ));
  const definitions = {
    'repository.search': searchTool ? {
      toolName: searchTool.name,
      buildArgs: ({ bindings }) => {
        const args = {
          query: bindings.selectorMode === 'frontmatter_field'
            ? `${bindings.field}: ${bindings.selector}`
            : String(bindings.selector),
          ...(bindings.scope ? { glob: `${String(bindings.scope).replace(/\/+$/, '')}/**` } : {}),
        };
        return validateToolArguments({ tool: searchTool.name, args, authorizedTools: tools });
      },
    } : null,
    'repository.read': readTool ? {
      toolName: readTool.name,
      buildArgs: ({ path }) => validateToolArguments({
        tool: readTool.name,
        args: { path, maxBytes: 65536 },
        authorizedTools: tools,
      }),
    } : null,
    'repository.list': listTool ? {
      toolName: listTool.name,
      buildArgs: ({ bindings }) => validateToolArguments({
        tool: listTool.name,
        args: { path: bindings.scope ?? '', depth: 1, limit: 200 },
        authorizedTools: tools,
      }),
    } : null,
    'repository.stat': statTool ? {
      toolName: statTool.name,
      buildArgs: ({ path }) => validateToolArguments({
        tool: statTool.name,
        args: { path },
        authorizedTools: tools,
      }),
    } : null,
  };
  return {
    resolve(capabilityId) {
      const definition = definitions[capabilityId];
      if (!definition) throw new Error('Authorized capability unavailable: ' + capabilityId);
      return definition;
    },
    available: () => Object.fromEntries(
      Object.entries(definitions).filter(([, definition]) => definition).map(([id, definition]) => [id, definition.toolName]),
    ),
    tools,
  };
}

export async function runMethodExperienceRuntimePlan({
  services,
  task,
  experience,
  bindings,
  authorizedTools,
  toolRuntime = services?.toolRuntime,
  projectId = services?.experienceStore?.projectId,
} = {}) {
  const structure = evaluateMethodExperienceStructure(experience);
  if (!structure.complete) {
    throw Object.assign(new Error('Method Experience structure is incomplete: ' + structure.missing.join(', ')), {
      code: 'METHOD_EXPERIENCE_INCOMPLETE',
    });
  }
  if (!isText(bindings?.scope) || !isText(bindings?.selector)) {
    throw Object.assign(new Error('Method runtime requires semantic scope and selector bindings.'), {
      code: 'METHOD_BINDINGS_INCOMPLETE',
    });
  }
  const catalog = createCapabilityCatalog(authorizedTools);
  const executedToolResults = [];
  const pendingSearchHits = new Map();
  const verifiedSearchHits = new Map();
  const resolvedCapabilities = {};
  const runKey = 'method-runtime:' + randomUUID();
  let toolCalls = 0;

  const executeTool = async (tool, args) => {
    validateToolArguments({ tool, args, authorizedTools });
    toolCalls += 1;
    const context = toolRuntime.createContext({
      runId: runKey,
      traceId: runKey,
      agentRole: 'query',
      signal: null,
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
      reason: 'method runtime project scope',
    }),
    executeStep: async ({ step }) => {
      const implementation = catalog.resolve(step.capability);
      resolvedCapabilities[step.id] = implementation.toolName;
      if (step.capability === 'repository.search') {
        const args = implementation.buildArgs({ bindings });
        const result = await executeTool(implementation.toolName, args);
        if (!['succeeded', 'success'].includes(String(result?.status))
          || !Array.isArray(result?.data?.content?.hits)) {
          throw new Error('search capability failed: ' + String(result?.error?.message ?? result?.status));
        }
        const hits = result.data.content.hits;
        if (!hits.length) throw new Error('search capability returned no hits');
        pendingSearchHits.set(step.id, hits);
        const evidence = evidenceOf(result);
        return { result, evidence, verified: evidence.length > 0 };
      }
      if (step.capability === 'repository.read' || step.capability === 'repository.stat') {
        let hits = null;
        for (const dependency of step.dependsOn ?? []) {
          if (verifiedSearchHits.has(dependency)) {
            hits = verifiedSearchHits.get(dependency);
            break;
          }
        }
        if (!hits || !hits.length) {
          throw new Error(`${step.capability} has no verified search dependency`);
        }
        const scopePrefix = String(bindings.scope).replace(/\/+$/, '') + '/';
        const paths = [...new Set(hits
          .map((hit) => hit.path)
          .filter((item) => typeof item === 'string' && item.startsWith(scopePrefix)))];
        if (!paths.length) throw new Error(step.capability + ' scope filter produced no paths');
        const results = [];
        for (const filePath of paths.slice(0, 20)) {
          const args = implementation.buildArgs({ path: filePath });
          const result = await executeTool(implementation.toolName, args);
          if (!['succeeded', 'success'].includes(String(result?.status))) {
            throw new Error(`${step.capability} failed for ${filePath}: ${String(result?.error?.message ?? result?.status)}`);
          }
          if (step.capability === 'repository.read'
            && (typeof result?.data?.content?.text !== 'string'
              || typeof result?.data?.content?.contentHash !== 'string')) {
            throw new Error('repository.read returned incomplete content evidence');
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
      if (step.capability === 'repository.list') {
        const args = implementation.buildArgs({ bindings });
        const result = await executeTool(implementation.toolName, args);
        if (!['succeeded', 'success'].includes(String(result?.status))) {
          throw new Error('repository.list failed');
        }
        const evidence = evidenceOf(result);
        return { result, evidence, verified: evidence.length > 0 };
      }
      throw new Error('Unsupported abstract capability: ' + step.capability);
    },
    verifyStep: async ({ operation }) => ({
      verified: operation?.verified === true,
      evidence: operation?.evidence ?? [],
      reason: operation?.verified === true ? null : 'capability_step_verification_failed',
    }),
    formatResult: async () => {
      const sections = [];
      for (const result of executedToolResults) {
        const content = result?.data?.content;
        if (typeof content?.path === 'string' && typeof content?.text === 'string') {
          sections.push([
            '## ' + content.path,
            content.text.length > 8000
              ? content.text.slice(0, 4000) + '\n[... omitted ...]\n' + content.text.slice(-4000)
              : content.text,
            'contentHash: ' + String(content.contentHash ?? 'unavailable'),
          ].join('\n'));
        }
      }
      if (!sections.length) throw new Error('Method plan completed without verifiable text read output.');
      return sections.join('\n\n');
    },
  });

  const plan = {
    schemaVersion: 1,
    planId: 'method-runtime-plan:' + randomUUID(),
    projectId,
    task,
    executionAuthorized: false,
    createdAt: Date.now(),
    steps: experience.strategy.steps.map((step, index) => ({
      id: step.id,
      capability: step.capability,
      objective: step.objective,
      operations: [step.action],
      verification: step.verification,
      dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [],
      preconditions: [],
      expectedOutputs: [],
      branchConditions: [],
      failureHandling: step.failureHandling ?? 'Stop the plan on failure.',
      risk: step.risk ?? null,
      approvalRequired: false,
      modelPolicy: 'none',
      operationRef: null,
      index,
    })),
  };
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
        if (stepResult.status === 'verified') verifiedSearchHits.set(stepResult.stepId, pending);
        pendingSearchHits.delete(stepResult.stepId);
      },
    });
  } catch (error) {
    execution = {
      status: 'failed', reason: error?.message ?? String(error), steps: [], results: [], output: null,
    };
  }
  return {
    answer: execution.status === 'succeeded' ? String(execution.output ?? '') : '',
    toolResults: executedToolResults,
    toolCalls,
    durationMs: Number((performance.now() - started).toFixed(3)),
    status: execution.status,
    reason: execution.reason ?? null,
    resolvedCapabilities,
    capabilityMapping: catalog.available(),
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
