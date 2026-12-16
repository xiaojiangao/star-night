/**
 * Pure execution-mode decision. It never calls providers or executes tools.
 * CapabilityRuntime remains the only component allowed to run an EEP.
 */
export function routeExperienceExecution({
  matchDecision = null,
  matchScore = 0,
  plan = null,
  availableCapabilityIds = [],
  taskProjectId = null,
} = {}) {
  if (!plan) return { mode: 'model_exploration', reason: 'no_execution_plan' };
  if (!['direct', 'adaptable'].includes(matchDecision)
    || !Number.isFinite(Number(matchScore)) || Number(matchScore) < 0.9) {
    return { mode: 'model_exploration', reason: 'experience_not_applicable' };
  }
  if (plan.schemaVersion !== 1 || plan.executionAuthorized !== false
    || !Array.isArray(plan.steps) || !plan.steps.length) {
    return { mode: 'model_exploration', reason: 'execution_plan_invalid' };
  }
  if (!taskProjectId || plan.projectId !== taskProjectId) {
    return { mode: 'model_exploration', reason: 'project_scope_mismatch' };
  }
  const available = new Set(availableCapabilityIds);
  const missing = [...new Set(plan.steps
    .map((step) => step?.capabilityId)
    .filter((id) => typeof id !== 'string' || !available.has(id)))];
  if (missing.length) {
    return {
      mode: 'model_exploration',
      reason: 'capability_unavailable',
      missingCapabilityIds: missing,
    };
  }
  const hybridSteps = plan.steps
    .filter((step) => step.modelPolicy === 'bounded')
    .map((step) => step.id);
  return hybridSteps.length
    ? { mode: 'hybrid', reason: 'bounded_model_subtask_required', hybridStepIds: hybridSteps }
    : { mode: 'deterministic', reason: 'verified_experience_plan' };
}
