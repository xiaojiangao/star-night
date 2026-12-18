import { compileExperienceWorkPlan } from './experience-work-plan.js';

/**
 * Provider-free Experience planning. ExperienceService supplies project-scoped
 * mature candidates; the injected evaluator must be deterministic and local.
 * No LLM is called to select or reconstruct a known work sequence.
 */
export class ExperienceWorkPlanEngine {
  constructor({
    experienceService,
    evaluateApplicability,
    capabilityRuntime = null,
    requireCapabilities = false,
  } = {}) {
    if (!experienceService || typeof experienceService.searchExperiences !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires ExperienceService.searchExperiences.');
    }
    if (typeof evaluateApplicability !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires a deterministic applicability evaluator.');
    }
    if (requireCapabilities && (!capabilityRuntime
      || typeof capabilityRuntime.resolveCapabilityForTool !== 'function'
      || typeof capabilityRuntime.listCapabilityIds !== 'function')) {
      throw new TypeError('Capability-backed planning requires a CapabilityRuntime resolver.');
    }
    this.experienceService = experienceService;
    this.evaluateApplicability = evaluateApplicability;
    this.capabilityRuntime = capabilityRuntime;
    this.requireCapabilities = requireCapabilities;
  }

  prepare({ task, taskProjectId, taskFingerprint = null, limit = 20, now = Date.now() } = {}) {
    const candidates = this.experienceService.searchExperiences(task, { limit });
    const decisions = [];
    for (const experience of candidates) {
      if (!['verified', 'accepted'].includes(experience.status)) continue;
      let applicability;
      try {
        applicability = this.evaluateApplicability({
          task,
          taskFingerprint,
          experience,
          taskProjectId,
        });
      } catch (error) {
        decisions.push({
          experienceId: experience.id,
          decision: 'rejected',
          reason: 'applicability_evaluation_failed',
          error: error?.message ?? String(error),
        });
        continue;
      }
      if (!applicability || !['direct', 'adaptable'].includes(applicability.decision)) {
        decisions.push({
          experienceId: experience.id,
          decision: 'rejected',
          reason: applicability?.reason ?? 'not_applicable',
          score: Number(applicability?.score ?? 0),
        });
        continue;
      }
      // An adaptable match is only a signal for model-mediated comparison.
      // This deterministic engine has no adaptation/revalidation stage, so it
      // must never execute the original steps unchanged for a merely similar task.
      if (applicability.decision === 'adaptable') {
        decisions.push({
          experienceId: experience.id,
          decision: 'rejected',
          reason: 'adaptation_requires_model_review',
          score: Number(applicability.score ?? 0),
          risk: Number(applicability.risk ?? 0),
          differences: applicability.differences ?? [],
        });
        continue;
      }
      try {
        const sourceSteps = Array.isArray(experience.strategy?.steps)
          ? experience.strategy.steps
          : experience.strategy?.executionPlan?.steps;
        if (!Array.isArray(sourceSteps) || !sourceSteps.length) {
          throw Object.assign(new Error('Experience has no structured work steps.'), {
            code: 'WORK_PLAN_STEPS_MISSING',
          });
        }
        const normalizedSteps = sourceSteps.map((source) => {
          if (!source || typeof source !== 'object' || source.operationRef || source.capabilityId) {
            return source;
          }
          const toolName = source.tool ?? source.toolName;
          if (typeof toolName !== 'string' || !toolName.trim() || !this.capabilityRuntime) {
            return source;
          }
          const capability = this.capabilityRuntime.resolveCapabilityForTool(toolName.trim());
          return capability
            ? { ...source, capabilityId: capability.id, toolName: capability.toolName }
            : source;
        });
        const availableCapabilityIds = new Set(
          this.capabilityRuntime?.listCapabilityIds?.() ?? [],
        );
        if (this.requireCapabilities && normalizedSteps.some((step) => {
          const capabilityId = step?.operationRef?.id ?? step?.capabilityId;
          return typeof capabilityId !== 'string' || !availableCapabilityIds.has(capabilityId);
        })) {
          throw Object.assign(new Error('Every step in this production slice must bind to an available Capability.'), {
            code: 'WORK_PLAN_CAPABILITY_UNAVAILABLE',
          });
        }
        const normalizedExperience = {
          ...experience,
          strategy: {
            ...experience.strategy,
            steps: normalizedSteps,
          },
        };
        const plan = compileExperienceWorkPlan({
          experience: normalizedExperience,
          task,
          taskProjectId,
          applicability,
          now,
        });
        decisions.push({
          experienceId: experience.id,
          decision: 'selected',
          score: Number(applicability.score),
          risk: Number(applicability.risk ?? 0),
          differences: applicability.differences ?? [],
          plan,
        });
      } catch (error) {
        decisions.push({
          experienceId: experience.id,
          decision: 'rejected',
          reason: error?.code ?? 'plan_compilation_failed',
        });
      }
    }
    const selected = decisions
      .filter((item) => item.decision === 'selected')
      .sort((a, b) => (b.score - b.risk) - (a.score - a.risk))[0] ?? null;
    return {
      mode: selected ? 'experience_plan' : 'full_exploration',
      reason: selected ? null : (candidates.length ? 'no_candidate_selected' : 'no_retrieval_candidates'),
      providerCalls: 0,
      candidateCount: candidates.length,
      candidateExperienceIds: candidates.map((item) => item.id),
      experienceIds: selected ? [selected.experienceId] : [],
      plan: selected?.plan ?? null,
      decisions: decisions.map(({ plan: _plan, ...item }) => item),
      rejectedExperienceIds: decisions
        .filter((item) => item.decision === 'rejected')
        .map((item) => item.experienceId),
    };
  }
}
