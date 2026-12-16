const TERMINAL = new Set(['verified', 'failed', 'blocked', 'skipped']);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

/**
 * In-memory controller for one immutable WorkPlan instance. Persistence is
 * supplied by the host Runtime; this class owns legal step transitions and
 * dependency gates, not tools, model calls, or authorization.
 */
export class WorkPlanController {
  constructor({ plan, now = Date.now } = {}) {
    if (!plan || plan.schemaVersion !== 1 || plan.executionAuthorized !== false
      || !Array.isArray(plan.steps) || !plan.steps.length) {
      fail('WORK_PLAN_INVALID', 'A valid non-authorizing WorkPlan is required.');
    }
    this.plan = plan;
    this.now = now;
    this.steps = new Map(plan.steps.map((step) => [step.id, {
      stepId: step.id,
      status: 'pending',
      attempts: 0,
      startedAt: null,
      finishedAt: null,
      result: null,
      evidence: [],
      reason: null,
    }]));
  }

  snapshot() {
    return {
      planId: this.plan.planId,
      projectId: this.plan.projectId,
      status: this.status(),
      steps: this.plan.steps.map((step) => ({
        ...this.steps.get(step.id),
        dependsOn: [...step.dependsOn],
      })),
    };
  }

  status() {
    const states = [...this.steps.values()];
    if (states.every((item) => TERMINAL.has(item.status))) {
      return states.every((item) => item.status === 'verified') ? 'verified' : 'incomplete';
    }
    if (states.some((item) => item.status === 'running')) return 'running';
    return 'pending';
  }

  readySteps() {
    return this.plan.steps.filter((step) => {
      const state = this.steps.get(step.id);
      return state.status === 'pending'
        && step.dependsOn.every((id) => this.steps.get(id)?.status === 'verified');
    }).map((step) => step.id);
  }

  start(stepId) {
    const step = this.plan.steps.find((item) => item.id === stepId);
    const state = this.steps.get(stepId);
    if (!step || !state) fail('WORK_PLAN_STEP_NOT_FOUND', `Unknown step: ${stepId}`);
    if (state.status !== 'pending') fail('WORK_PLAN_STEP_STATE_INVALID', `Step ${stepId} is not pending.`);
    const unmet = step.dependsOn.filter((id) => this.steps.get(id)?.status !== 'verified');
    if (unmet.length) fail('WORK_PLAN_DEPENDENCY_UNMET', `Step ${stepId} has unverified dependencies: ${unmet.join(', ')}`);
    state.status = 'running';
    state.attempts += 1;
    state.startedAt = this.now();
    return { ...state };
  }

  complete(stepId, { verified, result = null, evidence = [], reason = null } = {}) {
    const state = this.steps.get(stepId);
    if (!state || state.status !== 'running') fail('WORK_PLAN_STEP_STATE_INVALID', `Step ${stepId} is not running.`);
    if (typeof verified !== 'boolean') fail('WORK_PLAN_VERIFICATION_REQUIRED', 'Step completion requires an explicit verification result.');
    if (!Array.isArray(evidence) || (verified && evidence.length === 0)) {
      fail('WORK_PLAN_EVIDENCE_REQUIRED', 'Verified steps require evidence references.');
    }
    state.status = verified ? 'verified' : 'failed';
    state.result = result;
    state.evidence = [...evidence];
    state.reason = reason == null ? null : String(reason);
    state.finishedAt = this.now();
    if (!verified) this._blockUnreachableDependents();
    return this.snapshot();
  }

  _blockUnreachableDependents() {
    let changed = true;
    while (changed) {
      changed = false;
      for (const step of this.plan.steps) {
        const state = this.steps.get(step.id);
        if (state.status !== 'pending') continue;
        const failedDependency = step.dependsOn.find((id) => {
          const dependency = this.steps.get(id);
          return dependency && ['failed', 'blocked', 'skipped'].includes(dependency.status);
        });
        if (failedDependency) {
          state.status = 'blocked';
          state.reason = `dependency_unavailable:${failedDependency}`;
          state.finishedAt = this.now();
          changed = true;
        }
      }
    }
  }

  block(stepId, reason) {
    const state = this.steps.get(stepId);
    if (!state || state.status !== 'pending') fail('WORK_PLAN_STEP_STATE_INVALID', `Step ${stepId} is not pending.`);
    state.status = 'blocked';
    state.reason = String(reason ?? 'blocked');
    state.finishedAt = this.now();
    this._blockUnreachableDependents();
    return this.snapshot();
  }
}
