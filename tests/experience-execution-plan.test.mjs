import test from 'node:test';
import assert from 'node:assert/strict';

import { compileExperienceExecutionPlan } from '../src/core/experience-execution-plan.js';

const base = {
  id: 'exp-1',
  version: 3,
  projectId: 'project-a',
  status: 'verified',
  strategy: {
    executionPlan: {
      steps: [
        {
          id: 'inspect',
          intent: 'Inspect the workbook structure',
          capabilityId: 'spreadsheet.read',
          toolName: 'file.read',
          dependsOn: [],
          preconditions: ['Workbook is in the authorized project'],
          expectedOutcome: 'Relevant sheets and formulas are identified',
          verification: ['Sheet inventory is present', 'Formula cells are detected'],
          risk: 'May encounter protected sheets',
          approval: { required: false },
          fallback: 'Stop and request access if protected',
        },
        {
          id: 'repair',
          intent: 'Repair the affected total formula',
          capabilityId: 'spreadsheet.edit',
          toolName: 'document.propose_edit',
          dependsOn: ['inspect'],
          preconditions: ['Target formula is uniquely identified'],
          expectedOutcome: 'Formula references the intended date range',
          verification: ['Reopen workbook and recalculate totals'],
          risk: 'Incorrect range may change reported totals',
          approval: { required: true, reason: 'User approval before modifying workbook' },
          fallback: 'Do not modify; produce a proposed change for review',
        },
      ],
    },
  },
};

const options = {
  experience: base,
  taskProjectId: 'project-a',
  matchDecision: 'direct',
  matchScore: 0.96,
  availableCapabilityIds: ['spreadsheet.read', 'spreadsheet.edit'],
};

test('compiles a declarative EEP that references Capabilities without arguments', () => {
  const plan = compileExperienceExecutionPlan(options);
  assert.equal(plan.schemaVersion, 1);
  assert.equal(plan.executionAuthorized, false);
  assert.deepEqual(plan.steps.map((step) => step.capabilityId), [
    'spreadsheet.read',
    'spreadsheet.edit',
  ]);
  assert.deepEqual(plan.steps[1].dependsOn, ['inspect']);
  assert.equal(plan.steps[1].approval.required, true);
  assert.equal(JSON.stringify(plan).includes('toolArguments'), false);
});

test('rejects cross-project, immature and low-confidence matches', () => {
  assert.throws(
    () => compileExperienceExecutionPlan({ ...options, taskProjectId: 'project-b' }),
    (error) => error.code === 'EEP_PROJECT_SCOPE_MISMATCH',
  );
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: { ...base, status: 'candidate' },
    }),
    (error) => error.code === 'EEP_EXPERIENCE_NOT_MATURE',
  );
  assert.throws(
    () => compileExperienceExecutionPlan({ ...options, matchScore: 0.89 }),
    (error) => error.code === 'EEP_MATCH_NOT_EXECUTABLE',
  );
});

test('rejects unavailable Capabilities and missing plan', () => {
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      availableCapabilityIds: ['spreadsheet.read'],
    }),
    (error) => error.code === 'EEP_CAPABILITY_UNAVAILABLE',
  );
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: { ...base, strategy: {} },
    }),
    (error) => error.code === 'EEP_PLAN_MISSING',
  );
});

test('rejects missing dependencies, dependency cycles and duplicate step ids', () => {
  const mutate = (steps) => ({
    ...base,
    strategy: { executionPlan: { steps } },
  });
  const step = base.strategy.executionPlan.steps[0];
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: mutate([{ ...step, dependsOn: ['missing'] }]),
    }),
    /unknown step/,
  );
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: mutate([
        { ...step, dependsOn: ['repair'] },
        { ...base.strategy.executionPlan.steps[1], dependsOn: ['inspect'] },
      ]),
    }),
    /acyclic/,
  );
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: mutate([step, { ...step }]),
    }),
    /duplicate step id/,
  );
});

test('rejects Capability-owned tool arguments and schemas recursively', () => {
  for (const forbidden of [
    { args: { path: 'x' } },
    { parameterSchema: { type: 'object' } },
    { toolArguments: { path: 'x' } },
    { nested: [{ argumentMapping: { path: 'task.path' } }] },
  ]) {
    assert.throws(
      () => compileExperienceExecutionPlan({
        ...options,
        experience: {
          ...base,
          strategy: { executionPlan: { ...base.strategy.executionPlan, ...forbidden } },
        },
      }),
      (error) => error.code === 'EEP_CAPABILITY_FIELD_FORBIDDEN',
    );
  }
});

test('does not execute or authorize any operation', () => {
  const plan = compileExperienceExecutionPlan(options);
  assert.equal(plan.executionAuthorized, false);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.steps[0]), true);
});

test('rejects non-finite match scores and malformed approval metadata', () => {
  assert.throws(
    () => compileExperienceExecutionPlan({ ...options, matchScore: Number.NaN }),
    (error) => error.code === 'EEP_MATCH_NOT_EXECUTABLE',
  );
  const steps = base.strategy.executionPlan.steps.map((step) => ({ ...step }));
  steps[1].approval = 'yes';
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: { ...base, strategy: { executionPlan: { steps } } },
    }),
    /approval must be an object/,
  );
  steps[1].approval = { required: true };
  assert.throws(
    () => compileExperienceExecutionPlan({
      ...options,
      experience: { ...base, strategy: { executionPlan: { steps } } },
    }),
    /approval.reason must be a non-empty string/,
  );
});

test('EEP accepts bounded model subtasks only with explicit input and output budgets', () => {
  const steps = base.strategy.executionPlan.steps.map((step, index) => index === 0 ? {
    ...step,
    modelPolicy: 'bounded',
    modelSubtask: 'Resolve a dynamic field',
    maxInputTokens: 512,
    maxOutputTokens: 64,
  } : step);
  const plan = compileExperienceExecutionPlan({
    ...options,
    experience: { ...base, strategy: { executionPlan: { steps } } },
  });
  assert.equal(plan.steps[0].modelPolicy, 'bounded');
  assert.equal(plan.steps[0].maxInputTokens, 512);
  assert.equal(plan.steps[0].maxOutputTokens, 64);
  for (const invalid of [
    { maxInputTokens: 0, maxOutputTokens: 64 },
    { maxInputTokens: 512, maxOutputTokens: 4096 },
    { maxOutputTokens: undefined },
  ]) {
    const invalidSteps = steps.map((step, index) => index === 0 ? {
      ...step,
      ...invalid,
    } : step);
    assert.throws(
      () => compileExperienceExecutionPlan({
        ...options,
        experience: { ...base, strategy: { executionPlan: { steps: invalidSteps } } },
      }),
      /maxInputTokens/,
    );
  }
});
