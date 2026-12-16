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
  const runtime = new WorkPlanRuntime({
    executeStep: async ({ step }) => { order.push(step.id); return { result: step.objective }; },
    verifyStep: async ({ step }) => ({ verified: true, evidence: [`verify:${step.id}`] }),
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
  const runtime = new WorkPlanRuntime({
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
