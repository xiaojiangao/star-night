import test from 'node:test';
import assert from 'node:assert/strict';

import { buildExperienceExecutionPlan } from '../src/core/experience-eep-builder.js';

const capabilityRuntime = {
  listCapabilityIds: () => ['workspace.file.read', 'workspace.file.stat'],
  resolveCapabilityForTool(toolName) {
    return ({
      'file.read': { id: 'workspace.file.read', toolName },
      'file.stat': { id: 'workspace.file.stat', toolName },
    })[toolName] ?? null;
  },
};

const experience = {
  id: 'exp-1',
  currentVersion: 4,
  projectId: 'project-a',
  status: 'verified',
  strategy: {
    steps: [
      {
        action: 'Read the report',
        tool: 'file.read',
        preconditions: ['The report is in the authorized project'],
        expectedOutcome: 'The report content is available',
        verification: ['The returned content hash is present'],
      },
      {
        action: 'Inspect report metadata',
        tool: 'file.stat',
        expectedOutcome: 'The report metadata is available',
        verification: ['The file exists and has a supported type'],
      },
    ],
    failureModes: ['The file may be missing or outside the project scope'],
  },
};

test('builds EEP from evidence-grounded Experience Tool choices and Capability bindings', () => {
  const plan = buildExperienceExecutionPlan({
    experience,
    taskProjectId: 'project-a',
    matchDecision: 'direct',
    matchScore: 0.97,
    capabilityRuntime,
  });
  assert.deepEqual(plan.steps.map((step) => step.toolName), ['file.read', 'file.stat']);
  assert.deepEqual(plan.steps.map((step) => step.capabilityId), [
    'workspace.file.read',
    'workspace.file.stat',
  ]);
  assert.deepEqual(plan.steps[1].dependsOn, ['step-1']);
  assert.equal(plan.executionAuthorized, false);
  assert.equal(JSON.stringify(plan).includes('toolArguments'), false);
});

test('fails closed when Experience Tool has no Capability binding or lacks verification', () => {
  assert.throws(
    () => buildExperienceExecutionPlan({
      experience: {
        ...experience,
        strategy: { ...experience.strategy, steps: [{ ...experience.strategy.steps[0], tool: 'unknown.tool' }] },
      },
      taskProjectId: 'project-a',
      matchDecision: 'direct',
      matchScore: 0.97,
      capabilityRuntime,
    }),
    (error) => error.code === 'EEP_CAPABILITY_UNAVAILABLE',
  );
  assert.throws(
    () => buildExperienceExecutionPlan({
      experience: {
        ...experience,
        strategy: { ...experience.strategy, steps: [{ ...experience.strategy.steps[0], verification: [] }] },
      },
      taskProjectId: 'project-a',
      matchDecision: 'direct',
      matchScore: 0.97,
      capabilityRuntime,
    }),
    (error) => error.code === 'EEP_VERIFICATION_MISSING',
  );
});
