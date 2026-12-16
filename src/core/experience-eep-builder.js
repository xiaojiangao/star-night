import { compileExperienceExecutionPlan } from './experience-execution-plan.js';

function list(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    const error = new TypeError(`Experience cannot build EEP: ${label} is missing.`);
    error.code = 'EEP_SOURCE_INCOMPLETE';
    throw error;
  }
  return value.trim();
}

/**
 * Translate evidence-grounded Experience tool choices into a Runtime-owned EEP.
 * Experience chooses the Tool; the Capability registry supplies parameter
 * binding and verification. No arguments or schemas cross this boundary.
 */
export function buildExperienceExecutionPlan({
  experience,
  taskProjectId,
  matchDecision,
  matchScore,
  capabilityRuntime,
} = {}) {
  if (!experience || typeof experience !== 'object') {
    const error = new TypeError('Experience is required.');
    error.code = 'EEP_EXPERIENCE_REQUIRED';
    throw error;
  }
  if (!capabilityRuntime || typeof capabilityRuntime.resolveCapabilityForTool !== 'function') {
    const error = new TypeError('CapabilityRuntime resolver is required.');
    error.code = 'EEP_CAPABILITY_REGISTRY_REQUIRED';
    throw error;
  }
  const sourceSteps = Array.isArray(experience.strategy?.steps)
    ? experience.strategy.steps : [];
  if (!sourceSteps.length) {
    const error = new Error('Experience has no strategy steps.');
    error.code = 'EEP_PLAN_MISSING';
    throw error;
  }
  const failureModes = list(experience.strategy?.failureModes).filter((item) => typeof item === 'string' && item.trim());
  const sourceStepIds = sourceSteps.map((source, index) => (
    typeof source?.id === 'string' && source.id.trim() ? source.id.trim() : `step-${index + 1}`
  ));
  const steps = sourceSteps.map((source, index) => {
    const toolName = requiredText(source?.tool, `strategy.steps[${index}].tool`);
    const capability = capabilityRuntime.resolveCapabilityForTool(toolName);
    if (!capability) {
      const error = new Error(`No unique Capability binding for Experience-selected Tool: ${toolName}`);
      error.code = 'EEP_CAPABILITY_UNAVAILABLE';
      throw error;
    }
    const id = sourceStepIds[index];
    const verification = list(source.verification).filter((item) => typeof item === 'string' && item.trim());
    if (!verification.length) {
      const error = new Error(`Experience step ${id} has no verification condition.`);
      error.code = 'EEP_VERIFICATION_MISSING';
      throw error;
    }
    const risk = typeof source.risk === 'string' && source.risk.trim()
      ? source.risk.trim()
      : failureModes[0];
    if (!risk) {
      const error = new Error(`Experience step ${id} has no evidence-grounded risk description.`);
      error.code = 'EEP_RISK_MISSING';
      throw error;
    }
    const approvalRequired = source.approvalRequired === true || capability.approvalRequired === true;
    const approvalReason = approvalRequired
      ? (source.approvalReason ?? capability.approvalReason ?? 'Capability policy requires user approval.')
      : null;
    return {
      id,
      intent: requiredText(source.action ?? source.intent, `strategy.steps[${index}].action`),
      capabilityId: capability.id,
      toolName,
      dependsOn: Array.isArray(source.dependsOn)
        ? source.dependsOn
        : (index > 0 ? [sourceStepIds[index - 1]] : []),
      preconditions: list(source.preconditions).filter((item) => typeof item === 'string' && item.trim()),
      expectedOutcome: requiredText(source.expectedOutcome, `strategy.steps[${index}].expectedOutcome`),
      verification,
      risk,
      approval: { required: approvalRequired, reason: approvalReason },
      fallback: typeof source.fallback === 'string' && source.fallback.trim()
        ? source.fallback.trim()
        : 'Stop without further side effects and request user review.',
      modelPolicy: source.modelPolicy ?? 'none',
      ...(source.modelPolicy === 'bounded' ? {
        modelSubtask: source.modelSubtask,
        maxInputTokens: source.maxInputTokens,
        maxOutputTokens: source.maxOutputTokens,
      } : {}),
    };
  });
  return compileExperienceExecutionPlan({
    experience: {
      ...experience,
      strategy: { executionPlan: { steps } },
      version: experience.currentVersion ?? experience.current_version ?? experience.version ?? 1,
    },
    taskProjectId,
    matchDecision,
    matchScore,
    availableCapabilityIds: capabilityRuntime.listCapabilityIds(),
  });
}
