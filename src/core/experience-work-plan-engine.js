import { compileExperienceWorkPlan } from './experience-work-plan.js';

/**
 * Provider-free Experience planning. ExperienceService supplies project-scoped
 * mature candidates; the injected evaluator must be deterministic and local.
 * No LLM is called to select or reconstruct a known work sequence.
 */
export class ExperienceWorkPlanEngine {
  constructor({ experienceService, evaluateApplicability } = {}) {
    if (!experienceService || typeof experienceService.searchExperiences !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires ExperienceService.searchExperiences.');
    }
    if (typeof evaluateApplicability !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires a deterministic applicability evaluator.');
    }
    this.experienceService = experienceService;
    this.evaluateApplicability = evaluateApplicability;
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
      try {
        const plan = compileExperienceWorkPlan({
          experience,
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
      providerCalls: 0,
      experienceIds: selected ? [selected.experienceId] : [],
      plan: selected?.plan ?? null,
      decisions: decisions.map(({ plan: _plan, ...item }) => item),
      rejectedExperienceIds: decisions
        .filter((item) => item.decision === 'rejected')
        .map((item) => item.experienceId),
    };
  }
}
