const FORBIDDEN_KEYS = new Set([
  'args', 'arguments', 'params', 'parameters', 'toolarguments',
  'inputschema', 'parameterschema', 'argumentschema', 'argumentmapping',
  'parametermapping', 'toolparams', 'toolparameters',
]);

function keyOf(value) {
  return String(value).replace(/[^a-z]/gi, '').toLowerCase();
}

function findForbidden(value, path = '$') {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const found = findForbidden(value[i], `${path}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(keyOf(key))) return `${path}.${key}`;
    const found = findForbidden(child, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

function text(value, field, { optional = false } = {}) {
  if (optional && (value == null || value === '')) return null;
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`EEP ${field} must be a non-empty string.`);
  }
  return value.trim();
}

function stringList(value, field, { optional = false } = {}) {
  if (value == null && optional) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new TypeError(`EEP ${field} must be an array of non-empty strings.`);
  }
  return [...new Set(value.map((item) => item.trim()))];
}

function assertAcyclic(stepsById) {
  const visiting = new Set();
  const visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) throw new TypeError('EEP dependencies must be acyclic.');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of stepsById.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of stepsById.keys()) visit(id);
}

/**
 * Compile a verified Experience into a Runtime-owned, declarative EEP.
 * The plan names Capabilities but never contains their schemas or arguments.
 * It is a plan only: this module does not authorize or execute anything.
 */
export function compileExperienceExecutionPlan({
  experience,
  taskProjectId,
  matchDecision,
  matchScore = 0,
  availableCapabilityIds = [],
} = {}) {
  if (!experience || typeof experience !== 'object') throw new TypeError('EEP requires an Experience.');
  if (experience.projectId !== taskProjectId || !taskProjectId) {
    const error = new Error('Experience project scope does not match the task.');
    error.code = 'EEP_PROJECT_SCOPE_MISMATCH';
    throw error;
  }
  if (!['verified', 'accepted'].includes(experience.status)) {
    const error = new Error('Only verified/accepted Experiences can produce an EEP.');
    error.code = 'EEP_EXPERIENCE_NOT_MATURE';
    throw error;
  }
  if (!['direct', 'adaptable'].includes(matchDecision)
    || !Number.isFinite(Number(matchScore)) || Number(matchScore) < 0.9) {
    const error = new Error('Experience match is not strong enough to produce an executable plan.');
    error.code = 'EEP_MATCH_NOT_EXECUTABLE';
    throw error;
  }
  const raw = experience.strategy?.executionPlan;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.steps) || raw.steps.length === 0) {
    const error = new Error('Experience has no structured execution plan.');
    error.code = 'EEP_PLAN_MISSING';
    throw error;
  }
  const forbiddenPath = findForbidden(raw);
  if (forbiddenPath) {
    const error = new TypeError(`EEP cannot contain Capability-owned fields: ${forbiddenPath}`);
    error.code = 'EEP_CAPABILITY_FIELD_FORBIDDEN';
    throw error;
  }
  const capabilities = new Set(availableCapabilityIds);
  const steps = raw.steps.map((step, index) => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      throw new TypeError(`EEP step ${index} must be an object.`);
    }
    const id = text(step.id, `steps[${index}].id`);
    const capabilityId = text(step.capabilityId, `steps[${index}].capabilityId`);
    const toolName = text(step.toolName, `steps[${index}].toolName`);
    if (!capabilities.has(capabilityId)) {
      const error = new Error(`EEP references unavailable Capability: ${capabilityId}`);
      error.code = 'EEP_CAPABILITY_UNAVAILABLE';
      throw error;
    }
    if (step.approval != null && (typeof step.approval !== 'object' || Array.isArray(step.approval))) {
      throw new TypeError(`EEP steps[${index}].approval must be an object.`);
    }
    const approvalRequired = step.approval?.required === true;
    const approval = step.approval == null ? { required: false, reason: null } : {
      required: approvalRequired,
      reason: text(step.approval.reason, `steps[${index}].approval.reason`, { optional: !approvalRequired }),
    };
    const modelPolicy = step.modelPolicy ?? 'none';
    if (!['none', 'bounded'].includes(modelPolicy)) {
      throw new TypeError(`EEP steps[${index}].modelPolicy is invalid.`);
    }
    const modelSubtask = modelPolicy === 'bounded'
      ? text(step.modelSubtask, `steps[${index}].modelSubtask`)
      : null;
    const maxInputTokens = modelPolicy === 'bounded' ? Number(step.maxInputTokens) : 0;
    const maxOutputTokens = modelPolicy === 'bounded' ? Number(step.maxOutputTokens) : 0;
    if (modelPolicy === 'bounded'
      && (!Number.isInteger(maxInputTokens) || maxInputTokens < 1 || maxInputTokens > 8192
        || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 2048)) {
      throw new TypeError(`EEP steps[${index}] must set maxInputTokens 1..8192 and maxOutputTokens 1..2048.`);
    }
    return {
      id,
      intent: text(step.intent, `steps[${index}].intent`),
      capabilityId,
      toolName,
      dependsOn: stringList(step.dependsOn, `steps[${index}].dependsOn`, { optional: true }),
      preconditions: stringList(step.preconditions, `steps[${index}].preconditions`, { optional: true }),
      expectedOutcome: text(step.expectedOutcome, `steps[${index}].expectedOutcome`),
      verification: stringList(step.verification, `steps[${index}].verification`),
      risk: text(step.risk, `steps[${index}].risk`),
      approval,
      fallback: text(step.fallback, `steps[${index}].fallback`),
      modelPolicy,
      modelSubtask,
      maxInputTokens,
      maxOutputTokens,
    };
  });
  const stepsById = new Map();
  for (const step of steps) {
    if (stepsById.has(step.id)) throw new TypeError(`EEP contains duplicate step id: ${step.id}`);
    stepsById.set(step.id, step);
  }
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!stepsById.has(dependency)) {
        throw new TypeError(`EEP step ${step.id} depends on unknown step: ${dependency}`);
      }
    }
  }
  assertAcyclic(stepsById);
  return Object.freeze({
    schemaVersion: 1,
    planId: `eep:${experience.id}:v${experience.version ?? 1}`,
    experienceId: experience.id,
    experienceVersion: experience.version ?? 1,
    projectId: taskProjectId,
    sourceMatch: { decision: matchDecision, score: Number(matchScore) },
    steps: steps.map((step) => Object.freeze({
      ...step,
      dependsOn: Object.freeze(step.dependsOn),
      preconditions: Object.freeze(step.preconditions),
      verification: Object.freeze(step.verification),
      approval: Object.freeze(step.approval),
    })),
    executionAuthorized: false,
  });
}
