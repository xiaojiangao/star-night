import test from 'node:test';
import assert from 'node:assert/strict';

import { ExperienceWorkPlanEngine } from '../src/core/experience-work-plan-engine.js';
import { WorkPlanRuntime } from '../src/core/work-plan-runtime.js';

const experience = {
  id: 'exp-local',
  currentVersion: 2,
  projectId: 'p1',
  status: 'verified',
  strategy: { steps: [
    { id: 'a', objective: 'Gather inputs', operations: 'Read the authorized source', expectedOutputs: 'Source content', verification: 'Source reference exists' },
    { id: 'b', objective: 'Produce result', operations: ['Synthesize the source'], expectedOutputs: ['A supported result'], verification: ['Every claim has evidence'] },
  ] },
};

function makeRuntime(overrides = {}) {
  return new WorkPlanRuntime({
    authorizePlan: async () => ({ allowed: true }),
    executeStep: async ({ step }) => ({ result: step.objective }),
    verifyStep: async ({ step }) => ({ verified: true, evidence: [`verify:${step.id}`] }),
    ...overrides,
  });
}

test('engine selects mature Experience using local evaluator and never calls a provider', () => {
  let providerCalls = 0;
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: ({ taskProjectId }) => ({
      decision: taskProjectId === 'p1' ? 'direct' : 'rejected',
      score: 0.99,
      risk: 0.01,
    }),
  });
  const result = engine.prepare({ task: 'Do the work', taskProjectId: 'p1' });
  assert.equal(result.mode, 'experience_plan');
  assert.equal(result.providerCalls, 0);
  assert.deepEqual(result.experienceIds, ['exp-local']);
  assert.equal(result.plan.steps.length, 2);
  assert.equal(providerCalls, 0);
});

test('runtime executes the plan in dependency order and requires independent evidence', async () => {
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0 }),
  });
  const { plan } = engine.prepare({ task: 'Do the work', taskProjectId: 'p1' });
  const order = [];
  const runtime = makeRuntime({
    executeStep: async ({ step }) => { order.push(step.id); return { result: step.objective }; },
  });
  const result = await runtime.execute({ plan });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(order, ['a', 'b']);
  assert.deepEqual(result.results.map((item) => item.status), ['verified', 'verified']);
});

test('runtime stops on failed verification and does not execute dependent steps', async () => {
  const engine = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0 }),
  });
  const { plan } = engine.prepare({ task: 'Do the work', taskProjectId: 'p1' });
  const order = [];
  const runtime = makeRuntime({
    executeStep: async ({ step }) => { order.push(step.id); return { result: 'done' }; },
    verifyStep: async ({ step }) => ({
      verified: step.id !== 'a',
      evidence: [`verify:${step.id}`],
      reason: 'not independently verified',
    }),
  });
  const result = await runtime.execute({ plan });
  assert.equal(result.status, 'failed');
  assert.deepEqual(order, ['a']);
  assert.equal(result.steps.find((item) => item.stepId === 'b').status, 'blocked');
});

test('runtime requires explicit plan authorization and denies before any operation', async () => {
  assert.throws(() => new WorkPlanRuntime({
    executeStep: async () => ({}),
    verifyStep: async () => ({ verified: true, evidence: ['e'] }),
  }), /explicit authorizePlan/);
  const runtime = makeRuntime({
    authorizePlan: async () => ({ allowed: false }),
    executeStep: async () => { throw new Error('must not execute'); },
  });
  const plan = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0 }),
  }).prepare({ task: 'Do the work', taskProjectId: 'p1' }).plan;
  const result = await runtime.execute({ plan });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'plan_authorization_denied');
});

test('runtime fails closed when preconditions or branch conditions have no evaluator', async () => {
  const conditioned = {
    schemaVersion: 1, executionAuthorized: false, projectId: 'p1',
    steps: [{
      id: 'conditional', objective: 'Conditional work', operations: ['Do it'],
      preconditions: ['Source is authorized'], branchConditions: ['Only if current'],
      expectedOutputs: [], verification: [], dependsOn: [], failureHandling: 'Stop',
      approvalRequired: false, modelPolicy: 'none', operationRef: null,
    }],
  };
  const result = await makeRuntime().execute({ plan: conditioned });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'precondition_evaluator_unavailable');
  assert.equal(result.steps[0].status, 'blocked');
});

test('runtime evaluates preconditions, branches and approval before side effects', async () => {
  const order = [];
  const plan = {
    schemaVersion: 1, executionAuthorized: false, projectId: 'p1',
    steps: [{
      id: 'protected', objective: 'Protected operation', operations: ['Run'],
      preconditions: ['Authorized source'], branchConditions: ['Proceed when current'],
      expectedOutputs: [], verification: [], dependsOn: [], failureHandling: 'Stop',
      approvalRequired: true, modelPolicy: 'none', operationRef: null,
    }],
  };
  const runtime = makeRuntime({
    checkPreconditions: async () => ({ passed: true }),
    evaluateBranchConditions: async () => ({ proceed: true }),
    authorizeStep: async () => ({ allowed: false, reason: 'approval_missing' }),
    executeStep: async () => { order.push('executed'); return {}; },
  });
  const result = await runtime.execute({ plan });
  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'approval_missing');
  assert.deepEqual(order, []);
});

test('runtime requires explicit capability and model handlers for those plan steps', async () => {
  const base = {
    schemaVersion: 1, executionAuthorized: false, projectId: 'p1',
    steps: [{
      id: 'bound', objective: 'Bound operation', operations: ['Run'],
      preconditions: [], branchConditions: [], expectedOutputs: [], verification: [],
      dependsOn: [], failureHandling: 'Stop', approvalRequired: false,
      modelPolicy: 'none', operationRef: { kind: 'capability', id: 'workspace.read' },
    }],
  };
  const capabilityResult = await makeRuntime().execute({ plan: base });
  assert.equal(capabilityResult.status, 'blocked');
  assert.equal(capabilityResult.reason, 'capability_step_handler_unavailable');

  const modelPlan = {
    ...base,
    steps: [{ ...base.steps[0], operationRef: null, modelPolicy: 'targeted' }],
  };
  const modelResult = await makeRuntime().execute({ plan: modelPlan });
  assert.equal(modelResult.status, 'blocked');
  assert.equal(modelResult.reason, 'model_step_resolver_unavailable');
});


test('runtime converts thrown policy handlers into fail-closed blocked results', async () => {
  const plan = {
    schemaVersion: 1, executionAuthorized: false, projectId: 'p1',
    steps: [{
      id: 'guarded', objective: 'Guarded operation', operations: ['Run'],
      preconditions: ['Source is authorized'], branchConditions: [], expectedOutputs: [],
      verification: [], dependsOn: [], failureHandling: 'Stop',
      approvalRequired: false, modelPolicy: 'none', operationRef: null,
    }],
  };
  const authorizationFailure = await makeRuntime({
    authorizePlan: async () => { throw new Error('policy unavailable'); },
  }).execute({ plan });
  let adopted = 0;
  const denied = await makeRuntime({
    authorizePlan: async () => ({ allowed: false }),
  }).execute({ plan, onAdopted: () => { adopted += 1; } });
  assert.equal(denied.status, 'blocked');
  assert.equal(denied.reason, 'plan_authorization_denied');
  assert.equal(adopted, 0);

  assert.equal(authorizationFailure.status, 'blocked');
  assert.equal(authorizationFailure.reason, 'plan_authorization_error');

  const preconditionFailure = await makeRuntime({
    checkPreconditions: async () => { throw new Error('condition service unavailable'); },
  }).execute({ plan });
  assert.equal(preconditionFailure.status, 'blocked');
  assert.equal(preconditionFailure.reason, 'precondition_evaluation_failed');
  assert.equal(preconditionFailure.steps[0].status, 'blocked');
});


function adaptedPlan() {
  const base = new ExperienceWorkPlanEngine({
    experienceService: { searchExperiences: () => [experience] },
    evaluateApplicability: () => ({ decision: 'direct', score: 0.99, risk: 0 }),
  }).prepare({ task: 'Do the work', taskProjectId: 'p1' }).plan;
  return {
    ...base,
    source: {
      ...base.source,
      adaptation: {
        reviewed: true,
        requiredChecks: [{ type: 'step_verified_with_evidence', stepId: 'a', reason: 'Verify the current task source was used.' }],
      },
    },
  };
}

test('adapted plans fail closed before execution when no executable adaptation verifier is configured', async () => {
  let executions = 0;
  const runtime = makeRuntime({
    executeStep: async () => { executions += 1; return {}; },
  });
  const result = await runtime.execute({ plan: adaptedPlan() });

  assert.equal(result.status, 'blocked');
  assert.equal(result.reason, 'adaptation_verifier_unavailable');
  assert.equal(executions, 0);
});

test('adapted plans fail when the adaptation verifier does not prove required checks', async () => {
  const runtime = makeRuntime({
    verifyAdaptation: async ({ requiredChecks, results }) => {
      assert.deepEqual(requiredChecks, [{ type: 'step_verified_with_evidence', stepId: 'a', reason: 'Verify the current task source was used.' }]);
      assert.equal(results.length, 2);
      return { passed: false, evidence: [] };
    },
  });
  const result = await runtime.execute({ plan: adaptedPlan() });

  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'adaptation_verification_failed');
  assert.equal(result.adaptationVerification.passed, false);
});

test('adapted plans succeed only with positive adaptation verification and evidence', async () => {
  const runtime = makeRuntime({
    verifyAdaptation: async ({ requiredChecks, results }) => ({
      passed: requiredChecks.length === 1 && results.length === 2,
      evidence: ['adaptation-check:current-task-source'],
    }),
  });
  const result = await runtime.execute({ plan: adaptedPlan() });

  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.adaptationVerification.evidence, ['adaptation-check:current-task-source']);
});
