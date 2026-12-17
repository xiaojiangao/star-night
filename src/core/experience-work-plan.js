const FORBIDDEN_KEYS = new Set([
  'args', 'arguments', 'params', 'parameters', 'toolarguments',
  'inputschema', 'parameterschema', 'argumentschema', 'argumentmapping',
  'parametermapping', 'toolparams', 'toolparameters',
]);

function keyOf(value) {
  return String(value).replace(/[^a-z]/gi, '').toLowerCase();
}

function forbiddenPath(value, path = '$') {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = forbiddenPath(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(keyOf(key))) return `${path}.${key}`;
    const found = forbiddenPath(child, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    const error = new TypeError(`WorkPlan ${field} must be a non-empty string.`);
    error.code = 'WORK_PLAN_FIELD_REQUIRED';
    throw error;
  }
  return value.trim();
}

function textList(value, field) {
  if (value == null) return [];
  const items = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(items) || items.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new TypeError(`WorkPlan ${field} must be an array of non-empty strings.`);
  }
  return [...new Set(items.map((item) => item.trim()))];
}

function assertAcyclic(stepsById) {
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) throw new TypeError('WorkPlan dependencies must be acyclic.');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of stepsById.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of stepsById.keys()) visit(id);
}

/**
 * Compile mature Experience into a task-specific, Runtime-owned plan.
 * Steps describe work; operation bindings are optional. No model or tool
 * provider is called, and no Capability schemas or arguments are accepted.
 */
export function compileExperienceWorkPlan({
  experience,
  task,
  taskProjectId,
  applicability,
  now = Date.now(),
} = {}) {
  if (!experience || typeof experience !== 'object') throw new TypeError('WorkPlan requires an Experience.');
  if (!taskProjectId || experience.projectId !== taskProjectId) {
    const error = new Error('Experience project scope does not match the task.');
    error.code = 'WORK_PLAN_PROJECT_SCOPE_MISMATCH';
    throw error;
  }
  if (!['verified', 'accepted'].includes(experience.status)) {
    const error = new Error('Only Verified or Accepted Experience may drive a WorkPlan.');
    error.code = 'WORK_PLAN_EXPERIENCE_NOT_MATURE';
    throw error;
  }
  if (!applicability || !['direct', 'adaptable'].includes(applicability.decision)
    || !Number.isFinite(Number(applicability.score))
    || Number(applicability.score) < (applicability.decision === 'direct' ? 0.9 : 0.95)
    || Number(applicability.risk ?? 0) > 0.2) {
    const error = new Error('Experience applicability is insufficient for WorkPlan compilation.');
    error.code = 'WORK_PLAN_NOT_APPLICABLE';
    throw error;
  }
  const rawSteps = Array.isArray(experience.strategy?.steps)
    ? experience.strategy.steps
    : experience.strategy?.executionPlan?.steps;
  if (!Array.isArray(rawSteps) || !rawSteps.length) {
    const error = new Error('Experience has no structured work steps.');
    error.code = 'WORK_PLAN_STEPS_MISSING';
    throw error;
  }
  const forbidden = forbiddenPath(rawSteps);
  if (forbidden) {
    const error = new TypeError(`WorkPlan cannot contain Capability-owned fields: ${forbidden}`);
    error.code = 'WORK_PLAN_CAPABILITY_FIELD_FORBIDDEN';
    throw error;
  }
  const ids = rawSteps.map((step, index) => (
    typeof step?.id === 'string' && step.id.trim() ? step.id.trim() : `step-${index + 1}`
  ));
  const steps = rawSteps.map((source, index) => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      throw new TypeError(`WorkPlan step ${index} must be an object.`);
    }
    const id = ids[index];
    const operations = source.operations == null
      ? [source.action ?? source.intent ?? source.description].filter(Boolean)
      : textList(source.operations, `steps[${index}].operations`);
    if (!operations.length) {
      const error = new Error(`WorkPlan step ${id} has no operation description.`);
      error.code = 'WORK_PLAN_OPERATIONS_MISSING';
      throw error;
    }
    const operationRef = source.operationRef ?? (source.capabilityId ? {
      kind: 'capability',
      id: source.capabilityId,
      toolName: source.tool ?? source.toolName ?? null,
    } : null);
    if (operationRef && (typeof operationRef !== 'object'
      || operationRef.kind !== 'capability'
      || typeof operationRef.id !== 'string' || !operationRef.id.trim())) {
      throw new TypeError(`WorkPlan step ${id} has an invalid operationRef.`);
    }
    return Object.freeze({
      id,
      objective: requiredText(source.objective ?? source.intent ?? source.action ?? source.description, `steps[${index}].objective`),
      operations: Object.freeze(operations.map((item) => requiredText(item, `steps[${index}].operations`))),
      preconditions: Object.freeze(textList(source.preconditions, `steps[${index}].preconditions`)),
      expectedOutputs: Object.freeze(textList(
        source.expectedOutputs ?? source.expectedOutcome,
        `steps[${index}].expectedOutputs`,
      )),
      verification: Object.freeze(textList(source.verification, `steps[${index}].verification`)),
      dependsOn: Object.freeze(textList(
        source.dependsOn ?? (index > 0 ? [ids[index - 1]] : []),
        `steps[${index}].dependsOn`,
      )),
      branchConditions: Object.freeze(textList(source.branchConditions, `steps[${index}].branchConditions`)),
      failureHandling: requiredText(
        source.failureHandling ?? source.fallback ?? 'Stop, preserve evidence, and request review.',
        `steps[${index}].failureHandling`,
      ),
      risk: source.risk == null ? null : String(source.risk),
      approvalRequired: source.approvalRequired === true || source.approval?.required === true,
      modelPolicy: ['none', 'bounded', 'targeted'].includes(source.modelPolicy)
        ? source.modelPolicy : 'none',
      operationRef: operationRef ? Object.freeze({ ...operationRef }) : null,
    });
  });
  const byId = new Map();
  for (const step of steps) {
    if (byId.has(step.id)) throw new TypeError(`WorkPlan contains duplicate step id: ${step.id}`);
    byId.set(step.id, step);
  }
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!byId.has(dependency)) throw new TypeError(`WorkPlan step ${step.id} depends on unknown step: ${dependency}`);
    }
  }
  assertAcyclic(byId);
  return Object.freeze({
    schemaVersion: 1,
    planId: `work-plan:${experience.id}:v${experience.currentVersion ?? experience.version ?? 1}:${String(now)}`,
    projectId: taskProjectId,
    task: requiredText(task, 'task'),
    source: Object.freeze({
      experienceId: experience.id,
      experienceVersion: experience.currentVersion ?? experience.version ?? 1,
      applicability: Object.freeze({
        decision: applicability.decision,
        score: Number(applicability.score),
        risk: Number(applicability.risk ?? 0),
        differences: Object.freeze(Array.isArray(applicability.differences) ? [...applicability.differences] : []),
      }),
    }),
    steps: Object.freeze(steps),
    executionAuthorized: false,
    createdAt: now,
  });
}
