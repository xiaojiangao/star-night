import { normalizeFingerprint } from './experience-fingerprint.js';

function list(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function collect(...items) {
  const result = [];
  const visit = (value) => {
    if (typeof value === 'string' && value.trim()) result.push(value.trim());
    else if (Array.isArray(value)) value.forEach(visit);
  };
  items.forEach(visit);
  return result;
}

/**
 * Build an indexable fingerprint only from explicit structured Experience
 * fields. No free-form recursive scraping, provider calls, or tool parameters.
 */
export function deriveExperienceFingerprint(experience = {}) {
  const problem = experience.problem && typeof experience.problem === 'object'
    ? experience.problem : {};
  const causal = experience.causal && typeof experience.causal === 'object'
    ? experience.causal : {};
  const strategy = experience.strategy && typeof experience.strategy === 'object'
    ? experience.strategy : {};
  const steps = list(strategy.steps).filter((step) => step && typeof step === 'object');
  return normalizeFingerprint({
    target: collect(problem.goal, problem.statement, strategy.objective),
    object: collect(problem.object, problem.objects, problem.entities),
    relations: collect(problem.relations, causal.relations, causal.relationships),
    mechanism: collect(causal.mechanism, causal.hypothesis),
    constraints: collect(problem.constraints, experience.applicability, experience.exclusions),
    capabilities: collect(
      steps.map((step) => (step.capabilityId ? `capability:${step.capabilityId}` : null)),
      steps.map((step) => (step.tool ? `tool:${step.tool}` : null)),
    ),
    outcomes: collect(steps.map((step) => step.expectedOutcome), strategy.verification),
  });
}
