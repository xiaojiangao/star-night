import { WorkPlanController } from './work-plan-controller.js';

/**
 * Executes a WorkPlan through host-owned operation handlers. The controller
 * owns sequencing and state; the host owns authorization, actual operations,
 * and independent verification. No model call is implicit.
 */
export class WorkPlanRuntime {
  constructor({ executeStep, verifyStep, authorizePlan = async () => ({ allowed: true }), now = Date.now } = {}) {
    if (typeof executeStep !== 'function') throw new TypeError('WorkPlanRuntime requires executeStep.');
    if (typeof verifyStep !== 'function') throw new TypeError('WorkPlanRuntime requires verifyStep.');
    if (typeof authorizePlan !== 'function') throw new TypeError('authorizePlan must be a function.');
    this.executeStep = executeStep;
    this.verifyStep = verifyStep;
    this.authorizePlan = authorizePlan;
    this.now = now;
  }

  async execute({ plan, taskContext = {}, signal = null, onStep = null } = {}) {
    const controller = new WorkPlanController({ plan, now: this.now });
    const authorization = await this.authorizePlan({ plan, taskContext, signal });
    if (!authorization || authorization.allowed !== true) {
      return { status: 'blocked', reason: 'plan_authorization_denied', ...controller.snapshot() };
    }
    const results = [];
    while (true) {
      if (signal?.aborted) return { status: 'cancelled', reason: 'aborted', ...controller.snapshot(), results };
      const ready = controller.readySteps();
      if (!ready.length) break;
      for (const stepId of ready) {
        const step = plan.steps.find((item) => item.id === stepId);
        controller.start(stepId);
        let operation;
        try {
          operation = await this.executeStep({ plan, step, taskContext, signal });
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
          if (!verified) return { status: 'failed', reason: 'step_verification_failed', ...controller.snapshot(), results };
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
          return { status: 'failed', reason: 'step_execution_failed', ...controller.snapshot(), results };
        }
      }
    }
    const snapshot = controller.snapshot();
    return {
      status: snapshot.status === 'verified' ? 'succeeded' : 'incomplete',
      reason: snapshot.status === 'verified' ? 'all_steps_verified' : 'no_runnable_steps',
      ...snapshot,
      results,
    };
  }
}
