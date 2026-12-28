import test from 'node:test';
import assert from 'node:assert/strict';

import { compileExperienceWorkPlan } from '../src/core/experience-work-plan.js';
import { WorkPlanController } from '../src/core/work-plan-controller.js';

const experience = {
  id: 'exp-report',
  currentVersion: 3,
  projectId: 'project-a',
  status: 'accepted',
  strategy: {
    steps: [
      {
        id: 'collect',
        objective: 'Collect source material',
        operations: ['Identify authoritative sources', 'Read the relevant documents'],
        preconditions: ['Project scope is authorized'],
        expectedOutputs: ['A source inventory'],
        verification: ['Every source has a reference'],
        dependsOn: [],
        failureHandling: 'Stop if a source is inaccessible',
      },
      {
        id: 'analyze',
        objective: 'Analyze the collected material',
        operations: ['Compare evidence', 'Identify agreements and conflicts'],
        expectedOutputs: ['An evidence-backed analysis'],
        verification: ['Every conclusion cites source evidence'],
        dependsOn: ['collect'],
        failureHandling: 'Return to collection when evidence is incomplete',
      },
    ],
  },
};

const applicability = { decision: 'direct', score: 0.98, risk: 0.05 };

test('compiles a general task plan without requiring tool or Capability bindings', () => {
  const plan = compileExperienceWorkPlan({
    experience, task: 'Research the project and write a report',
    taskProjectId: 'project-a', applicability, now: 100,
  });
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[0].operationRef, null);
  assert.deepEqual(plan.steps[1].dependsOn, ['collect']);
  assert.equal(plan.executionAuthorized, false);
  assert.equal(JSON.stringify(plan).includes('toolArguments'), false);
});

test('rejects immature, cross-project, low-confidence and risky Experience', () => {
  assert.throws(() => compileExperienceWorkPlan({
    experience: { ...experience, status: 'candidate' },
    task: 'x', taskProjectId: 'project-a', applicability,
  }), (error) => error.code === 'WORK_PLAN_EXPERIENCE_NOT_MATURE');
  assert.throws(() => compileExperienceWorkPlan({
    experience, task: 'x', taskProjectId: 'project-b', applicability,
  }), (error) => error.code === 'WORK_PLAN_PROJECT_SCOPE_MISMATCH');
  assert.throws(() => compileExperienceWorkPlan({
    experience, task: 'x', taskProjectId: 'project-a',
    applicability: { decision: 'direct', score: 0.7, risk: 0 },
  }), (error) => error.code === 'WORK_PLAN_NOT_APPLICABLE');
  assert.throws(() => compileExperienceWorkPlan({
    experience, task: 'x', taskProjectId: 'project-a',
    applicability: { decision: 'direct', score: 0.99, risk: 0.8 },
  }), (error) => error.code === 'WORK_PLAN_NOT_APPLICABLE');
});

test('rejects malformed dependencies, cycles and Capability-owned parameter schemas', () => {
  const invalid = {
    ...experience,
    strategy: { steps: [{ id: 'a', objective: 'A', operations: ['Do A'], dependsOn: ['missing'] }] },
  };
  assert.throws(() => compileExperienceWorkPlan({
    experience: invalid, task: 'x', taskProjectId: 'project-a', applicability,
  }), /unknown step/);
  const cyclic = {
    ...experience,
    strategy: { steps: [
      { id: 'a', objective: 'A', operations: ['A'], dependsOn: ['b'] },
      { id: 'b', objective: 'B', operations: ['B'], dependsOn: ['a'] },
    ] },
  };
  assert.throws(() => compileExperienceWorkPlan({
    experience: cyclic, task: 'x', taskProjectId: 'project-a', applicability,
  }), /acyclic/);
  const forbidden = {
    ...experience,
    strategy: { steps: [{ id: 'a', objective: 'A', operations: ['A'], args: { path: 'x' } }] },
  };
  assert.throws(() => compileExperienceWorkPlan({
    experience: forbidden, task: 'x', taskProjectId: 'project-a', applicability,
  }), (error) => error.code === 'WORK_PLAN_CAPABILITY_FIELD_FORBIDDEN');
});

test('controller enforces dependencies and evidence-backed step verification', () => {
  const plan = compileExperienceWorkPlan({
    experience, task: 'Research the project and write a report',
    taskProjectId: 'project-a', applicability, now: 100,
  });
  let clock = 1000;
  const runtime = new WorkPlanController({ plan, now: () => ++clock });
  assert.deepEqual(runtime.readySteps(), ['collect']);
  assert.throws(() => runtime.start('analyze'), (error) => error.code === 'WORK_PLAN_DEPENDENCY_UNMET');
  runtime.start('collect');
  assert.throws(() => runtime.complete('collect', { verified: true, evidence: [] }),
    (error) => error.code === 'WORK_PLAN_EVIDENCE_REQUIRED');
  runtime.complete('collect', { verified: true, evidence: ['source-index:1'] });
  assert.deepEqual(runtime.readySteps(), ['analyze']);
  runtime.start('analyze');
  runtime.complete('analyze', { verified: true, evidence: ['analysis:1'] });
  assert.equal(runtime.status(), 'verified');
});

test('failed step blocks dependent work and plan cannot report success', () => {
  const plan = compileExperienceWorkPlan({
    experience, task: 'Research the project and write a report',
    taskProjectId: 'project-a', applicability,
  });
  const runtime = new WorkPlanController({ plan });
  runtime.start('collect');
  runtime.complete('collect', { verified: false, evidence: ['source-error'], reason: 'source unavailable' });
  assert.equal(runtime.snapshot().steps[1].status, 'blocked');
  assert.equal(runtime.status(), 'incomplete');
});
