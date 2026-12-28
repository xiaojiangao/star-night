import { compileExperienceWorkPlan } from './experience-work-plan.js';
import { createExperienceModelAdapter } from './experience-model-adapter.js';

/**
 * Runtime-owned Experience planning. Exact matches remain deterministic and
 * provider-free. Adaptable matches require a model review and a newly compiled
 * task-specific plan; the original plan is never executed unchanged.
 */
export class ExperienceWorkPlanEngine {
  constructor({
    experienceService,
    evaluateApplicability,
    capabilityRuntime = null,
    requireCapabilities = false,
    maxModelReviews = 2,
  } = {}) {
    if (!experienceService || typeof experienceService.searchExperiences !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires ExperienceService.searchExperiences.');
    }
    if (typeof evaluateApplicability !== 'function') {
      throw new TypeError('ExperienceWorkPlanEngine requires a deterministic applicability evaluator.');
    }
    if (requireCapabilities && (!capabilityRuntime
      || typeof capabilityRuntime.resolveCapabilityForTool !== 'function'
      || typeof capabilityRuntime.resolveCapabilityForAbstractId !== 'function'
      || typeof capabilityRuntime.listCapabilityIds !== 'function')) {
      throw new TypeError('Capability-backed planning requires a CapabilityRuntime resolver.');
    }
    this.experienceService = experienceService;
    this.evaluateApplicability = evaluateApplicability;
    this.capabilityRuntime = capabilityRuntime;
    this.requireCapabilities = requireCapabilities;
    this.maxModelReviews = Math.max(1, Math.min(3, Number(maxModelReviews) || 2));
  }

  _bindAndCompile({ experience, steps, task, taskProjectId, applicability, now }) {
    const availableCapabilityIds = new Set(this.capabilityRuntime?.listCapabilityIds?.() ?? []);
    const normalizedSteps = steps.map((source) => {
      const normalized = { ...source };
      const sourceCapability = source._sourceCapability ?? source.capability;
      const evidenceRefs = Array.isArray(source.evidenceRefs) ? source.evidenceRefs : [];
      const hasExecutedToolEvidence = evidenceRefs.some((ref) => (
        typeof ref === 'string' && ref.startsWith('tool_call:')
      ));
      // Stored Experience may contain legacy concrete bindings. Never trust
      // operationRef, capabilityId, toolName or tool at Runtime: resolve only
      // an abstract Capability whose step carries executed tool-call evidence.
      delete normalized.operationRef;
      delete normalized.capabilityId;
      delete normalized.toolName;
      delete normalized.tool;
      delete normalized._sourceTool;
      delete normalized._sourceCapability;
      delete normalized.capability;
      if (this.capabilityRuntime && sourceCapability && hasExecutedToolEvidence) {
        const capability = this.capabilityRuntime.resolveCapabilityForAbstractId(sourceCapability);
        if (capability) {
          normalized.capabilityId = capability.id;
          normalized.toolName = capability.toolName;
        }
      }
      return normalized;
    });
    if (this.requireCapabilities && normalizedSteps.some((step) => {
      const capabilityId = step?.operationRef?.id ?? step?.capabilityId;
      return typeof capabilityId !== 'string' || !availableCapabilityIds.has(capabilityId);
    })) {
      throw Object.assign(new Error('Every production WorkPlan step must bind to an available authorized Capability.'), {
        code: 'WORK_PLAN_CAPABILITY_UNAVAILABLE',
      });
    }
    const normalizedExperience = {
      ...experience,
      strategy: { ...experience.strategy, steps: normalizedSteps },
    };
    return compileExperienceWorkPlan({
      experience: normalizedExperience,
      task,
      taskProjectId,
      applicability,
      now,
    });
  }

  prepare({ task, taskProjectId, taskFingerprint = null, limit = 20, now = Date.now() } = {}) {
    const candidates = this.experienceService.searchExperiences(task, { limit });
    const decisions = [];
    for (const experience of candidates) {
      if (!['verified', 'accepted'].includes(experience.status)) continue;
      let applicability;
      try {
        applicability = this.evaluateApplicability({ task, taskFingerprint, experience, taskProjectId });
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
          ...(Array.isArray(applicability?.exclusionDiagnostics)
            ? { exclusionDiagnostics: applicability.exclusionDiagnostics }
            : {}),
        });
        continue;
      }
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
        const steps = sourceSteps.map((source) => source);
        const plan = this._bindAndCompile({
          experience, steps, task, taskProjectId, applicability, now,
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
      rejectedExperienceIds: decisions.filter((item) => item.decision === 'rejected').map((item) => item.experienceId),
    };
  }

  /**
   * Model review is permitted only for locally classified adaptable candidates.
   * The model must produce a new task-specific plan whose every step maps to
   * exactly one grounded source step. Runtime owns capability binding and
   * compilation; malformed, rejected or unbindable plans fall back cleanly.
   */
  async prepareWithModelReview({
    task,
    taskProjectId,
    taskFingerprint = null,
    provider = null,
    model = null,
    signal = null,
    limit = 20,
    now = Date.now(),
  } = {}) {
    const deterministic = this.prepare({ task, taskProjectId, taskFingerprint, limit, now });
    if (deterministic.plan || !provider || typeof provider.generate !== 'function') return deterministic;

    const candidates = this.experienceService.searchExperiences(task, { limit });
    const decisions = [...deterministic.decisions];
    let modelReviewAttempted = false;
    let modelReviewCount = 0;
    const modelUsage = { inputTokens: 0, outputTokens: 0 };
    let providerCalls = 0;
    for (const experience of candidates) {
      if (!['verified', 'accepted'].includes(experience.status)) continue;
      let applicability;
      try {
        applicability = this.evaluateApplicability({ task, taskFingerprint, experience, taskProjectId });
      } catch {
        continue;
      }
      if (applicability?.decision !== 'adaptable') continue;
      const rejectedIndex = decisions.findIndex((item) => (
        item.experienceId === experience.id && item.reason === 'adaptation_requires_model_review'
      ));
      if (rejectedIndex < 0) continue;
      if (modelReviewCount >= this.maxModelReviews) break;
      modelReviewCount += 1;
      try {
        const responses = [];
        let providerRequestCount = 0;
        const trackedProvider = {
          generate: async (request) => {
            providerRequestCount += 1;
            const response = await provider.generate(request);
            responses.push(response);
            return response;
          },
        };
        const recordUsage = () => {
          providerCalls += providerRequestCount;
          providerRequestCount = 0;
          for (const response of responses) {
            modelUsage.inputTokens += Number(
              response?.usage?.inputTokens ?? response?.usage?.prompt_tokens ?? 0,
            );
            modelUsage.outputTokens += Number(
              response?.usage?.outputTokens ?? response?.usage?.completion_tokens ?? 0,
            );
          }
          responses.length = 0;
        };
        const adapter = createExperienceModelAdapter({ provider: trackedProvider, model });
        modelReviewAttempted = true;
        let reviewed;
        const rawSourceSteps = Array.isArray(experience.strategy?.steps)
          ? experience.strategy.steps
          : experience.strategy?.executionPlan?.steps ?? [];
        const sourceCapabilityBindings = rawSourceSteps.flatMap((source, index) => {
          const abstractCapabilityId = source?._sourceCapability ?? source?.capability;
          if (typeof abstractCapabilityId !== 'string' || !abstractCapabilityId.trim()) return [];
          const capability = this.capabilityRuntime?.resolveCapabilityForAbstractId(abstractCapabilityId.trim());
          if (!capability) return [];
          return [{
            stepId: typeof source.id === 'string' && source.id.trim() ? source.id.trim() : `step-${index + 1}`,
            abstractCapabilityId: abstractCapabilityId.trim(),
            toolName: capability.toolName,
          }];
        });
        try {
          reviewed = await adapter.adaptWorkPlan({
            task,
            experience,
            applicability,
            sourceCapabilityBindings,
            signal,
          });
        } finally {
          recordUsage();
        }
        if (reviewed.decision !== 'adapt') {
          decisions[rejectedIndex] = {
            experienceId: experience.id,
            decision: 'rejected',
            reason: 'model_review_rejected',
            reviewReason: String(reviewed.reason ?? '').slice(0, 500),
            differences: Array.isArray(reviewed.differences) ? reviewed.differences.slice(0, 8) : [],
          };
          continue;
        }
        const reviewReason = typeof reviewed.reason === 'string' ? reviewed.reason.trim() : '';
        const differences = Array.isArray(reviewed.differences)
          ? reviewed.differences.filter((item) => typeof item === 'string' && item.trim()).slice(0, 8)
          : [];
        const requiredChecks = Array.isArray(reviewed.requiredChecks)
          ? reviewed.requiredChecks.slice(0, 8)
          : [];
        // An "adapt" decision is not actionable unless the reviewer explains
        // what changed and names task-specific checks that will verify the
        // adaptation. Otherwise the model could approve a paraphrase-only
        // replay with no auditable account of the transfer boundary.
        if (!reviewReason || !differences.length || !requiredChecks.length
          || reviewed.requiredChecks.length > 8) {
          throw Object.assign(new Error('Adaptation review must explain task differences and required checks.'), {
            code: 'WORK_PLAN_ADAPTATION_REVIEW_INCOMPLETE',
          });
        }
        const sourceSteps = Array.isArray(experience.strategy?.steps)
          ? experience.strategy.steps
          : experience.strategy?.executionPlan?.steps ?? [];
        const sourceIds = sourceSteps.map((step, index) => String(step?.id ?? `step-${index + 1}`));
        const sourceById = new Map(sourceSteps.map((step, index) => [sourceIds[index], step]));
        if (new Set(sourceIds).size !== sourceIds.length) {
          throw Object.assign(new Error('Adaptation source steps contain duplicate IDs.'), {
            code: 'WORK_PLAN_ADAPTATION_SOURCE_STEP_IDS_INVALID',
          });
        }
        // Preserve the source WorkPlan's effective dependency graph. The
        // compiler treats an omitted dependsOn on non-root steps as a
        // sequential dependency on the preceding step, so adaptation must
        // preserve that implicit edge as well as explicit edges.
        const sourceDependenciesById = new Map(sourceSteps.map((step, index) => {
          const rawDependencies = step?.dependsOn ?? (index > 0 ? [sourceIds[index - 1]] : []);
          const dependencies = typeof rawDependencies === 'string'
            ? [rawDependencies]
            : rawDependencies;
          if (!Array.isArray(dependencies) || dependencies.some((dependency) => (
            typeof dependency !== 'string' || !dependency.trim() || !sourceById.has(dependency.trim())
          ))) {
            throw Object.assign(new Error('Adaptation source step contains an invalid dependency.'), {
              code: 'WORK_PLAN_ADAPTATION_SOURCE_DEPENDENCY_INVALID',
            });
          }
          return [sourceIds[index], dependencies.map((dependency) => dependency.trim())];
        }));
        const generatedIds = new Set();
        const allowedKeys = new Set([
          'id', 'basedOnStepIds', 'objective', 'operations', 'preconditions',
          'expectedOutputs', 'verification', 'dependsOn', 'failureHandling',
        ]);
        if (!Array.isArray(reviewed.steps) || !reviewed.steps.length) {
          throw Object.assign(new Error('Adapted WorkPlan has no steps.'), { code: 'WORK_PLAN_ADAPTATION_EMPTY' });
        }
        if (reviewed.steps.length > Math.min(20, Math.max(1, sourceSteps.length * 2))) {
          throw Object.assign(new Error('Adapted WorkPlan exceeds the bounded source-step expansion limit.'), {
            code: 'WORK_PLAN_ADAPTATION_STEP_LIMIT',
          });
        }
        const adaptationMappings = [];
        const adaptedSteps = reviewed.steps.map((step, index) => {
          if (!step || typeof step !== 'object' || Array.isArray(step)
            || Object.keys(step).some((key) => !allowedKeys.has(key))) {
            throw Object.assign(new Error('Adapted step contains unsupported fields.'), {
              code: 'WORK_PLAN_ADAPTATION_FIELDS_INVALID',
            });
          }
          const id = String(step.id ?? '').trim();
          const refs = Array.isArray(step.basedOnStepIds) ? step.basedOnStepIds : [];
          if (!id || generatedIds.has(id) || refs.length !== 1 || !sourceById.has(String(refs[0]))) {
            throw Object.assign(new Error('Every adapted step must map to one unique grounded source step.'), {
              code: 'WORK_PLAN_ADAPTATION_PROVENANCE_INVALID',
            });
          }
          generatedIds.add(id);
          const source = sourceById.get(String(refs[0]));
          const sourceEvidenceRefs = Array.isArray(source?.evidenceRefs)
            ? source.evidenceRefs.filter((item) => typeof item === 'string' && item.trim())
            : [];
          if (!sourceEvidenceRefs.length) {
            throw Object.assign(new Error('Adaptation source step has no persisted evidence references.'), {
              code: 'WORK_PLAN_ADAPTATION_SOURCE_EVIDENCE_MISSING',
            });
          }
          const hasText = (value) => (typeof value === 'string' && value.trim())
            || (Array.isArray(value) && value.length > 0
              && value.every((item) => typeof item === 'string' && item.trim()));
          if (!hasText(step.objective) || !hasText(step.operations)
            || !hasText(step.expectedOutputs) || !hasText(step.verification)
            || !hasText(step.failureHandling)) {
            throw Object.assign(new Error('Adapted steps require objective, operations, outputs, verification and failure handling.'), {
              code: 'WORK_PLAN_ADAPTATION_VERIFICATION_REQUIRED',
            });
          }
          adaptationMappings.push({
            adaptedStepId: id,
            sourceStepId: String(refs[0]),
            evidenceRefs: sourceEvidenceRefs,
          });
          const normalized = {
            id,
            objective: step.objective,
            operations: step.operations,
            preconditions: step.preconditions ?? [],
            expectedOutputs: step.expectedOutputs,
            verification: step.verification,
            dependsOn: step.dependsOn ?? [],
            failureHandling: step.failureHandling,
            evidenceRefs: sourceEvidenceRefs,
          };
          const hasExecutedToolEvidence = sourceEvidenceRefs.some((ref) => ref.startsWith('tool_call:'));
          const sourceCapability = source?._sourceCapability ?? source?.capability;
          if (hasExecutedToolEvidence
            && typeof sourceCapability === 'string' && sourceCapability.trim()) {
            normalized._sourceCapability = sourceCapability.trim();
          }
          return normalized;
        });
        const adaptedIdsBySourceId = new Map();
        const sourceIdByAdaptedId = new Map();
        for (const mapping of adaptationMappings) {
          const mapped = adaptedIdsBySourceId.get(mapping.sourceStepId) ?? [];
          mapped.push(mapping.adaptedStepId);
          adaptedIdsBySourceId.set(mapping.sourceStepId, mapped);
          sourceIdByAdaptedId.set(mapping.adaptedStepId, mapping.sourceStepId);
        }
        const unmappedSourceStepIds = sourceIds.filter((sourceId) => (
          !adaptedIdsBySourceId.has(sourceId)
        ));
        if (unmappedSourceStepIds.length) {
          throw Object.assign(new Error('Adapted WorkPlan must account for every grounded source step.'), {
            code: 'WORK_PLAN_ADAPTATION_SOURCE_STEP_COVERAGE_INVALID',
          });
        }
        for (const step of adaptedSteps) {
          if (!Array.isArray(step.dependsOn)
            || step.dependsOn.some((dependency) => typeof dependency !== 'string' || !generatedIds.has(dependency))) {
            throw Object.assign(new Error('Adapted WorkPlan contains an unknown or invalid dependency.'), {
              code: 'WORK_PLAN_ADAPTATION_DEPENDENCY_INVALID',
            });
          }
          const sourceId = sourceIdByAdaptedId.get(step.id);
          for (const sourceDependencyId of sourceDependenciesById.get(sourceId) ?? []) {
            const requiredAdaptedDependencies = adaptedIdsBySourceId.get(sourceDependencyId) ?? [];
            if (!requiredAdaptedDependencies.length
              || requiredAdaptedDependencies.some((dependencyId) => !step.dependsOn.includes(dependencyId))) {
              throw Object.assign(new Error('Adapted WorkPlan must preserve every source-step dependency, including all adapted steps mapped from its prerequisites.'), {
                code: 'WORK_PLAN_ADAPTATION_DEPENDENCY_PRESERVATION_INVALID',
              });
            }
          }
        }
        const allowedCheckTypes = new Set([
          'step_verified_with_evidence',
          'file_read_current_task_input',
          'file_search_nonempty',
          'project_status_matches_current_project',
          'document_proposal_created',
        ]);
        if (requiredChecks.some((check) => (
          !check || typeof check !== 'object' || Array.isArray(check)
          || Object.keys(check).some((key) => !['type', 'stepId', 'reason'].includes(key))
          || !allowedCheckTypes.has(check.type)
          || typeof check.stepId !== 'string' || !generatedIds.has(check.stepId)
          || typeof check.reason !== 'string' || !check.reason.trim()
        ))) {
          throw Object.assign(new Error('Adaptation requiredChecks must use supported executable check types and adapted step IDs.'), {
            code: 'WORK_PLAN_ADAPTATION_CHECKS_INVALID',
          });
        }
        if (this.requireCapabilities
          && !requiredChecks.some((check) => check.type !== 'step_verified_with_evidence')) {
          throw Object.assign(new Error('Production adaptation requires at least one task-specific executable check.'), {
            code: 'WORK_PLAN_ADAPTATION_CHECKS_NOT_TASK_SPECIFIC',
          });
        }
        const compiledPlan = this._bindAndCompile({
          experience,
          steps: adaptedSteps,
          task,
          taskProjectId,
          applicability,
          now,
        });
        const expectedToolByCheckType = {
          file_read_current_task_input: 'file.read',
          file_search_nonempty: 'file.search',
          project_status_matches_current_project: 'project.status',
          document_proposal_created: 'document.propose_edit',
        };
        for (const check of requiredChecks) {
          const step = compiledPlan.steps.find((item) => item.id === check.stepId);
          const expectedTool = expectedToolByCheckType[check.type];
          if (!step || (expectedTool && step.operationRef?.toolName !== expectedTool)) {
            const sourceStepId = sourceIdByAdaptedId.get(check.stepId) ?? null;
            throw Object.assign(new Error('Adaptation check does not match its bound Capability step.'), {
              code: 'WORK_PLAN_ADAPTATION_CHECK_BINDING_INVALID',
              diagnostics: {
                checkType: check.type,
                adaptedStepId: check.stepId,
                sourceStepId,
                expectedSourceTool: expectedTool ?? null,
                actualBoundTool: step?.operationRef?.toolName ?? null,
              },
            });
          }
        }
        const frozenRequiredChecks = requiredChecks.map((check) => Object.freeze({ ...check }));
        const plan = Object.freeze({
          ...compiledPlan,
          source: Object.freeze({
            ...compiledPlan.source,
            adaptation: Object.freeze({
              reviewed: true,
              reason: reviewReason.slice(0, 500),
              differences: Object.freeze(differences),
              requiredChecks: Object.freeze(frozenRequiredChecks),
              stepMappings: Object.freeze(adaptationMappings.map((mapping) => Object.freeze({
                ...mapping,
                evidenceRefs: Object.freeze([...mapping.evidenceRefs]),
              }))),
            }),
          }),
        });
        decisions[rejectedIndex] = {
          experienceId: experience.id,
          decision: 'selected',
          selection: 'model_reviewed_adaptation',
          score: Number(applicability.score),
          risk: Number(applicability.risk ?? 0),
          differences,
          requiredChecks: frozenRequiredChecks,
          reviewReason: reviewReason.slice(0, 500),
          plan,
        };
      } catch (error) {
        decisions[rejectedIndex] = {
          experienceId: experience.id,
          decision: 'rejected',
          reason: error?.code ?? 'model_adaptation_failed',
          ...(error?.diagnostics && typeof error.diagnostics === 'object'
            ? {
              diagnostics: {
                checkType: typeof error.diagnostics.checkType === 'string' ? error.diagnostics.checkType : null,
                adaptedStepId: typeof error.diagnostics.adaptedStepId === 'string' ? error.diagnostics.adaptedStepId : null,
                sourceStepId: typeof error.diagnostics.sourceStepId === 'string' ? error.diagnostics.sourceStepId : null,
                expectedSourceTool: typeof error.diagnostics.expectedSourceTool === 'string' ? error.diagnostics.expectedSourceTool : null,
                actualBoundTool: typeof error.diagnostics.actualBoundTool === 'string' ? error.diagnostics.actualBoundTool : null,
              },
            }
            : {}),
        };
      }
    }
    const selected = decisions
      .filter((item) => item.decision === 'selected')
      .sort((a, b) => (Number(b.score ?? 0) - Number(b.risk ?? 0))
        - (Number(a.score ?? 0) - Number(a.risk ?? 0)))[0] ?? null;
    return {
      mode: selected ? 'experience_plan' : 'full_exploration',
      reason: selected ? null : (candidates.length ? 'no_adapted_candidate_selected' : deterministic.reason),
      providerCalls,
      modelReview: modelReviewAttempted,
      modelUsage,
      candidateCount: deterministic.candidateCount,
      candidateExperienceIds: deterministic.candidateExperienceIds,
      experienceIds: selected ? [selected.experienceId] : [],
      plan: selected?.plan ?? null,
      decisions: decisions.map(({ plan: _plan, ...item }) => item),
      rejectedExperienceIds: decisions.filter((item) => item.decision === 'rejected').map((item) => item.experienceId),
    };
  }
}
