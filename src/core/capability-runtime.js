function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * CapabilityRuntime is the only bridge from Experience EEP steps to Tools.
 * Argument binding and result verification are code-owned Capability logic;
 * all actual operations still pass through the existing ToolRuntime.
 */
export class CapabilityRuntime {
  constructor({
    toolRuntime,
    capabilities = [],
    authorizePlan,
    authorizeStep = async () => null,
    modelResolver = null,
  } = {}) {
    if (!toolRuntime || typeof toolRuntime.execute !== 'function') {
      throw new Error('CapabilityRuntime requires ToolRuntime.execute.');
    }
    if (!Array.isArray(capabilities)) throw new TypeError('capabilities must be an array.');
    if (typeof authorizePlan !== 'function') {
      throw new Error('CapabilityRuntime requires a host authorizePlan function.');
    }
    if (typeof authorizeStep !== 'function') throw new TypeError('authorizeStep must be a function.');
    this.toolRuntime = toolRuntime;
    this.authorizePlan = authorizePlan;
    this.authorizeStep = authorizeStep;
    if (modelResolver != null && typeof modelResolver !== 'function') {
      throw new TypeError('modelResolver must be a function.');
    }
    this.modelResolver = modelResolver;
    this.capabilities = new Map();
    for (const capability of capabilities) {
      if (!isObject(capability)
        || typeof capability.id !== 'string' || !capability.id.trim()
        || typeof capability.toolName !== 'string' || !capability.toolName.trim()
        || typeof capability.bindArguments !== 'function'
        || typeof capability.verify !== 'function') {
        throw new TypeError('Capability requires id, toolName, bindArguments and verify.');
      }
      if (this.capabilities.has(capability.id)) fail('CAPABILITY_DUPLICATE', capability.id);
      this.capabilities.set(capability.id, Object.freeze({ ...capability }));
    }
  }

  listCapabilityIds() {
    return [...this.capabilities.keys()].sort();
  }

  resolveCapabilityForTool(toolName) {
    const matches = [...this.capabilities.values()]
      .filter((capability) => capability.toolName === toolName);
    return matches.length === 1 ? matches[0] : null;
  }

  async executePlan({ plan, taskContext, toolContext = {}, signal = null, onToolResult = null } = {}) {
    if (!isObject(plan) || plan.schemaVersion !== 1 || plan.executionAuthorized !== false
      || !Array.isArray(plan.steps) || !plan.steps.length) {
      fail('CAPABILITY_PLAN_INVALID', 'A valid, non-authorizing EEP is required.');
    }
    if (!plan.projectId || !toolContext?.projectId || plan.projectId !== toolContext.projectId) {
      fail('CAPABILITY_PROJECT_SCOPE_MISMATCH', 'EEP and ToolRuntime context must belong to the same project.');
    }
    let modelCalls = 0;
    let modelCallFailures = 0;
    const modelCallErrors = [];
    let modelInputTokens = 0;
    let modelOutputTokens = 0;
    const servedModels = new Set();
    const authorization = await this.authorizePlan({ plan, taskContext, signal });
    if (!authorization || authorization.allowed !== true) {
      return {
        status: 'blocked',
        reason: 'plan_authorization_denied',
        steps: [],
        modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels],
      };
    }
    const completed = new Map();
    const results = [];
    for (const step of plan.steps) {
      if (signal?.aborted) {
        return { status: 'cancelled', reason: 'aborted', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      const failedDependency = (Array.isArray(step.dependsOn) ? step.dependsOn : []).find((id) => completed.get(id)?.status !== 'verified');
      if (failedDependency) {
        const blocked = { stepId: step.id, status: 'blocked', reason: 'dependency_not_verified', dependency: failedDependency };
        completed.set(step.id, blocked);
        results.push(blocked);
        continue;
      }
      const capability = this.capabilities.get(step.capabilityId);
      if (!capability || capability.toolName !== step.toolName) {
        const missing = { stepId: step.id, status: 'failed', reason: capability ? 'capability_tool_mismatch' : 'capability_unavailable' };
        completed.set(step.id, missing);
        results.push(missing);
        return { status: 'failed', reason: capability ? 'capability_tool_mismatch' : 'capability_unavailable', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      let stepAuthorization = null;
      if (step.approval?.required) {
        stepAuthorization = await this.authorizeStep({ plan, step, taskContext, signal });
        if (!stepAuthorization || stepAuthorization.allowed !== true) {
          const blocked = {
            stepId: step.id,
            status: 'waiting_approval',
            reason: 'step_approval_required',
            approvalReason: step.approval.reason,
          };
          completed.set(step.id, blocked);
          results.push(blocked);
          return { status: 'waiting_approval', reason: 'step_approval_required', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
        }
      }
      let modelData = null;
      if (step.modelPolicy === 'bounded') {
        if (!this.modelResolver) {
          const failed = { stepId: step.id, status: 'failed', reason: 'bounded_model_unavailable' };
          completed.set(step.id, failed);
          results.push(failed);
          return { status: 'failed', reason: 'bounded_model_unavailable', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
        }
        try {
          modelCalls += 1;
          const generated = await this.modelResolver({
            task: step.modelSubtask,
            taskContext,
            completedSteps: Object.fromEntries(completed),
            maxInputTokens: step.maxInputTokens,
            maxOutputTokens: step.maxOutputTokens,
            signal,
          });
          const servedModel = generated?.usage?.model;
          if (typeof servedModel !== 'string' || !servedModel.trim()) {
            modelCallFailures += 1;
            modelCallErrors.push({ stepId: step.id, code: 'ROUND12_MODEL_ID_MISSING', message: 'Bounded model response did not include served-model identity.' });
            const failed = { stepId: step.id, status: 'failed', reason: 'bounded_model_served_model_missing', error: 'Bounded model response did not include served-model identity.' };
            completed.set(step.id, failed);
            results.push(failed);
            return { status: 'failed', reason: 'bounded_model_served_model_missing', steps: results, modelCalls, modelCallFailures, modelCallErrors, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
          }
          servedModels.add(servedModel);
          const inputTokens = Number(generated?.usage?.inputTokens);
          const outputTokens = Number(generated?.usage?.outputTokens);
          const validInputUsage = Number.isInteger(inputTokens) && inputTokens >= 0;
          const validOutputUsage = Number.isInteger(outputTokens) && outputTokens >= 0;
          if (validInputUsage) modelInputTokens += inputTokens;
          if (validOutputUsage) modelOutputTokens += outputTokens;
          const inputExceeded = !validInputUsage || inputTokens > step.maxInputTokens;
          const outputExceeded = !validOutputUsage || outputTokens > step.maxOutputTokens;
          if (inputExceeded || outputExceeded) {
            const error = {
              code: 'ROUND12_BOUNDED_MODEL_TOKEN_LIMIT_VIOLATION',
              inputTokens: validInputUsage ? inputTokens : null,
              outputTokens: validOutputUsage ? outputTokens : null,
              maxInputTokens: step.maxInputTokens,
              maxOutputTokens: step.maxOutputTokens,
              inputExceeded,
              outputExceeded,
            };
            modelCallFailures += 1;
            modelCallErrors.push({ stepId: step.id, ...error, message: 'Bounded model response exceeded its declared token budget.' });
            const failed = {
              stepId: step.id,
              status: 'failed',
              reason: 'bounded_model_token_limit_violation',
              error,
            };
            completed.set(step.id, failed);
            results.push(failed);
            return { status: 'failed', reason: 'bounded_model_token_limit_violation', steps: results, modelCalls, modelCallFailures, modelCallErrors, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
          }
          modelData = generated.data ?? null;
        } catch (error) {
          modelCallFailures += 1;
          modelCallErrors.push({
            stepId: step.id,
            code: String(error?.code || 'ROUND12_BOUNDED_MODEL_FAILED'),
            message: String(error?.message ?? error),
            requestedModel: error?.requestedModel ?? null,
            servedModel: error?.servedModel ?? null,
          });
          const failed = { stepId: step.id, status: 'failed', reason: 'bounded_model_failed', error: error?.message ?? String(error), errorCode: error?.code ?? null };
          completed.set(step.id, failed);
          results.push(failed);
          return { status: 'failed', reason: 'bounded_model_failed', steps: results, modelCalls, modelCallFailures, modelCallErrors, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
        }
      }
      let args;
      try {
        args = await capability.bindArguments({
          step,
          taskContext,
          modelData,
          completedSteps: Object.fromEntries(completed),
          signal,
        });
      } catch (error) {
        const failed = { stepId: step.id, status: 'failed', reason: 'argument_binding_failed', error: error?.message ?? String(error) };
        completed.set(step.id, failed);
        results.push(failed);
        return { status: 'failed', reason: 'argument_binding_failed', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      if (!isObject(args)) {
        const failed = { stepId: step.id, status: 'failed', reason: 'argument_binding_invalid' };
        completed.set(step.id, failed);
        results.push(failed);
        return { status: 'failed', reason: 'argument_binding_invalid', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      let toolResult;
      try {
        toolResult = await this.toolRuntime.execute(capability.toolName, args, {
          context: {
            ...toolContext,
            ...(stepAuthorization?.approvalGrant ? { approvalGrant: stepAuthorization.approvalGrant } : {}),
            signal,
          },
        });
      } catch (error) {
        const failed = {
          stepId: step.id,
          status: 'failed',
          reason: 'tool_execution_exception',
          error: error?.message ?? String(error),
        };
        completed.set(step.id, failed);
        results.push(failed);
        return { status: 'failed', reason: 'tool_execution_exception', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      if (typeof onToolResult === 'function') {
        try { onToolResult(toolResult, step); } catch { /* telemetry must not affect execution */ }
      }
      if (!toolResult || !['succeeded', 'success'].includes(String(toolResult.status))) {
        const failed = {
          stepId: step.id,
          status: 'failed',
          reason: 'tool_execution_failed',
          toolStatus: toolResult?.status ?? 'unknown',
          toolError: toolResult?.error ?? null,
        };
        completed.set(step.id, failed);
        results.push(failed);
        return { status: 'failed', reason: 'tool_execution_failed', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      let verification;
      try {
        verification = await capability.verify({
          step,
          toolResult,
          taskContext,
          signal,
        });
      } catch (error) {
        verification = { ok: false, reason: error?.message ?? 'verification_failed' };
      }
      if (!verification || verification.ok !== true) {
        const failed = {
          stepId: step.id,
          status: 'verification_failed',
          reason: verification?.reason ?? 'independent_verification_failed',
          toolResult,
        };
        completed.set(step.id, failed);
        results.push(failed);
        return { status: 'failed', reason: 'verification_failed', steps: results, modelCalls, modelInputTokens, modelOutputTokens, servedModels: [...servedModels] };
      }
      const verified = {
        stepId: step.id,
        status: 'verified',
        capabilityId: capability.id,
        toolName: capability.toolName,
        expectedOutcome: step.expectedOutcome ?? null,
        toolResult,
        verificationEvidence: verification.evidence ?? null,
        verificationSummary: typeof verification.summary === 'string' && verification.summary.trim()
          ? verification.summary.trim() : null,
      };
      completed.set(step.id, verified);
      results.push(verified);
    }
    const allVerified = results.length === plan.steps.length
      && results.every((item) => item.status === 'verified');
    return {
      status: allVerified ? 'succeeded' : 'partial',
      reason: allVerified ? 'all_steps_independently_verified' : 'some_steps_not_verified',
      steps: results,
      modelCalls,
      modelInputTokens,
      modelOutputTokens,
      servedModels: [...servedModels],
    };
  }
}

export function createCapabilityRuntime(options = {}) {
  return new CapabilityRuntime(options);
}
