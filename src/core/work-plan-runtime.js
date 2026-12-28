import { WorkPlanController } from './work-plan-controller.js';

/**
 * Executes a WorkPlan through host-owned policy and operation handlers.
 * Every condition that can change whether work is safe to run is fail-closed.
 * No model call or authorization is implicit.
 */
export class WorkPlanRuntime {
  constructor({
    executeStep,
    verifyStep,
    authorizePlan,
    checkPreconditions = null,
    evaluateBranchConditions = null,
    authorizeStep = null,
    executeCapabilityStep = null,
    resolveModelStep = null,
    formatResult = null,
    verifyAdaptation = null,
    now = Date.now,
  } = {}) {
    if (typeof executeStep !== 'function') throw new TypeError('WorkPlanRuntime requires executeStep.');
    if (typeof verifyStep !== 'function') throw new TypeError('WorkPlanRuntime requires verifyStep.');
    if (typeof authorizePlan !== 'function') throw new TypeError('WorkPlanRuntime requires an explicit authorizePlan handler.');
    for (const [name, handler] of Object.entries({
      checkPreconditions,
      evaluateBranchConditions,
      authorizeStep,
      executeCapabilityStep,
      resolveModelStep,
      formatResult,
      verifyAdaptation,
    })) {
      if (handler != null && typeof handler !== 'function') {
        throw new TypeError(`${name} must be a function when provided.`);
      }
    }
    this.executeStep = executeStep;
    this.verifyStep = verifyStep;
    this.authorizePlan = authorizePlan;
    this.checkPreconditions = checkPreconditions;
    this.evaluateBranchConditions = evaluateBranchConditions;
    this.authorizeStep = authorizeStep;
    this.executeCapabilityStep = executeCapabilityStep;
    this.resolveModelStep = resolveModelStep;
    this.formatResult = formatResult;
    this.verifyAdaptation = verifyAdaptation;
    this.now = now;
  }

  async execute({ plan, taskContext = {}, signal = null, onStep = null, onAdopted = null } = {}) {
    const controller = new WorkPlanController({ plan, now: this.now });
    let authorization;
    try {
      authorization = await this.authorizePlan({ plan, taskContext, signal });
    } catch {
      return { ...controller.snapshot(), status: 'blocked', reason: 'plan_authorization_error', results: [] };
    }
    if (!authorization || authorization.allowed !== true) {
      return { ...controller.snapshot(), status: 'blocked', reason: 'plan_authorization_denied', results: [] };
    }
    const adaptation = plan?.source?.adaptation;
    const isAdaptedPlan = adaptation?.reviewed === true;
    if (isAdaptedPlan) {
      const requiredChecks = adaptation.requiredChecks;
      const supportedCheckTypes = new Set([
        'step_verified_with_evidence',
        'file_read_current_task_input',
        'file_search_nonempty',
        'project_status_matches_current_project',
        'document_proposal_created',
      ]);
      if (!Array.isArray(requiredChecks) || !requiredChecks.length
        || requiredChecks.some((check) => (
          !check || typeof check !== 'object' || Array.isArray(check)
          || Object.keys(check).some((key) => !['type', 'stepId', 'reason'].includes(key))
          || !supportedCheckTypes.has(check.type)
          || typeof check.stepId !== 'string'
          || !plan.steps.some((step) => step.id === check.stepId)
          || typeof check.reason !== 'string' || !check.reason.trim()
        ))) {
        return {
          ...controller.snapshot(),
          status: 'blocked',
          reason: 'adaptation_required_checks_invalid',
          results: [],
        };
      }
      if (!this.verifyAdaptation) {
        return {
          ...controller.snapshot(),
          status: 'blocked',
          reason: 'adaptation_verifier_unavailable',
          results: [],
        };
      }
    }
    if (typeof onAdopted === 'function') {
      try { onAdopted({ plan, authorization }); } catch { /* telemetry cannot change execution */ }
    }
    const results = [];
    while (true) {
      if (signal?.aborted) return { ...controller.snapshot(), status: 'cancelled', reason: 'aborted', results };
      const ready = controller.readySteps();
      if (!ready.length) break;
      for (const stepId of ready) {
        const step = plan.steps.find((item) => item.id === stepId);
        const block = (reason) => {
          controller.block(stepId, reason);
          return { ...controller.snapshot(), status: 'blocked', reason, results };
        };

        if (step.preconditions.length) {
          if (!this.checkPreconditions) return block('precondition_evaluator_unavailable');
          let checked;
          try {
            checked = await this.checkPreconditions({
              plan, step, taskContext, signal, completedResults: [...results],
            });
          } catch {
            return block('precondition_evaluation_failed');
          }
          if (!checked || checked.passed !== true) {
            return block(checked?.reason ?? 'precondition_not_satisfied');
          }
        }
        if (step.branchConditions.length) {
          if (!this.evaluateBranchConditions) return block('branch_evaluator_unavailable');
          let branch;
          try {
            branch = await this.evaluateBranchConditions({ plan, step, taskContext, signal });
          } catch {
            return block('branch_evaluation_failed');
          }
          if (!branch || branch.proceed !== true) {
            return block(branch?.reason ?? 'branch_condition_not_satisfied');
          }
        }
        let stepAuthorization = null;
        if (step.approvalRequired) {
          if (!this.authorizeStep) return block('step_authorization_unavailable');
          try {
            stepAuthorization = await this.authorizeStep({ plan, step, taskContext, signal });
          } catch {
            return block('step_authorization_error');
          }
          if (!stepAuthorization || stepAuthorization.allowed !== true) {
            return block(stepAuthorization?.reason ?? 'step_authorization_denied');
          }
        }
        if (step.modelPolicy !== 'none' && !this.resolveModelStep) {
          return block('model_step_resolver_unavailable');
        }
        if (step.operationRef && !this.executeCapabilityStep) {
          return block('capability_step_handler_unavailable');
        }

        controller.start(stepId);
        let operation;
        try {
          const modelResult = step.modelPolicy === 'none'
            ? null
            : await this.resolveModelStep({ plan, step, taskContext, signal });
          const execute = step.operationRef ? this.executeCapabilityStep : this.executeStep;
          operation = await execute({
            plan,
            step,
            taskContext,
            completedResults: [...results],
            signal,
            authorization: stepAuthorization,
            modelResult,
          });
          const verification = await this.verifyStep({
            plan, step, operation, taskContext, signal,
          });
          const verified = verification?.verified === true;
          const evidence = Array.isArray(verification?.evidence) ? verification.evidence : [];
          controller.complete(stepId, {
            verified,
            result: operation?.result ?? operation ?? null,
            evidence,
            reason: verification?.reason ?? null,
          });
          const item = {
            stepId,
            status: verified ? 'verified' : 'failed',
            result: operation?.result ?? operation ?? null,
            evidence,
            reason: verification?.reason ?? null,
          };
          results.push(item);
          if (typeof onStep === 'function') {
            try { onStep(item, step); } catch { /* telemetry cannot change execution */ }
          }
          if (!verified) return { ...controller.snapshot(), status: 'failed', reason: 'step_verification_failed', results };
        } catch (error) {
          const evidence = Array.isArray(error?.evidence) ? error.evidence : [];
          controller.complete(stepId, {
            verified: false,
            result: null,
            evidence,
            reason: error?.message ?? String(error),
          });
          const item = {
            stepId,
            status: 'failed',
            evidence,
            reason: error?.message ?? String(error),
          };
          results.push(item);
          if (typeof onStep === 'function') {
            try { onStep(item, step); } catch { /* telemetry cannot change execution */ }
          }
          return { ...controller.snapshot(), status: 'failed', reason: 'step_execution_failed', results };
        }
      }
    }
    const snapshot = controller.snapshot();
    if (snapshot.status !== 'verified') {
      return {
        ...snapshot,
        status: 'incomplete',
        reason: 'no_runnable_steps',
        results,
        output: null,
      };
    }
    let adaptationVerification = null;
    if (isAdaptedPlan) {
      try {
        adaptationVerification = await this.verifyAdaptation({
          plan,
          requiredChecks: [...adaptation.requiredChecks],
          results: [...results],
          taskContext,
          signal,
        });
      } catch (error) {
        return {
          ...snapshot,
          status: 'failed',
          reason: 'adaptation_verification_error',
          results,
          adaptationVerification: null,
          verificationError: error?.message ?? String(error),
          output: null,
        };
      }
      if (adaptationVerification?.passed !== true
        || !Array.isArray(adaptationVerification.evidence)
        || adaptationVerification.evidence.length === 0) {
        return {
          ...snapshot,
          status: 'failed',
          reason: 'adaptation_verification_failed',
          results,
          adaptationVerification: adaptationVerification ?? null,
          output: null,
        };
      }
    }
    let output = null;
    if (this.formatResult) {
      try {
        output = await this.formatResult({ plan, results, taskContext, signal });
      } catch (error) {
        return {
          ...snapshot,
          status: 'failed',
          reason: 'result_formatting_failed',
          results,
          output: null,
          formattingError: error?.message ?? String(error),
        };
      }
      if (typeof output !== 'string' || !output.trim()) {
        return {
          ...snapshot,
          status: 'failed',
          reason: 'result_formatting_empty',
          results,
          output: null,
        };
      }
    }
    return {
      ...snapshot,
      status: 'succeeded',
      reason: 'all_steps_verified',
      results,
      ...(isAdaptedPlan ? { adaptationVerification } : {}),
      output,
    };
  }
}
