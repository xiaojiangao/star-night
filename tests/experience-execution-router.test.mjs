import test from 'node:test';
import assert from 'node:assert/strict';

import { routeExperienceExecution } from '../src/core/experience-execution-router.js';

const plan = {
  schemaVersion: 1,
  executionAuthorized: false,
  projectId: 'project-a',
  steps: [{ id: 'read', capabilityId: 'spreadsheet.read', modelPolicy: 'none' }],
};

test('routes a mature strong match with available Capabilities to deterministic execution', () => {
  assert.deepEqual(routeExperienceExecution({
    matchDecision: 'direct',
    matchScore: 0.96,
    plan,
    availableCapabilityIds: ['spreadsheet.read'],
    taskProjectId: 'project-a',
  }), { mode: 'deterministic', reason: 'verified_experience_plan' });
});

test('routes only explicitly bounded model subtasks to hybrid execution', () => {
  assert.deepEqual(routeExperienceExecution({
    matchDecision: 'adaptable',
    matchScore: 0.93,
    plan: {
      ...plan,
      steps: [{ ...plan.steps[0], modelPolicy: 'bounded' }],
    },
    availableCapabilityIds: ['spreadsheet.read'],
    taskProjectId: 'project-a',
  }), {
    mode: 'hybrid',
    reason: 'bounded_model_subtask_required',
    hybridStepIds: ['read'],
  });
});

test('falls back to model exploration when experience is absent, weak, or Capability is missing', () => {
  assert.equal(routeExperienceExecution({}).mode, 'model_exploration');
  assert.equal(routeExperienceExecution({
    matchDecision: 'reference',
    matchScore: 0.99,
    plan,
    availableCapabilityIds: ['spreadsheet.read'],
    taskProjectId: 'project-a',
  }).reason, 'experience_not_applicable');
  assert.deepEqual(routeExperienceExecution({
    matchDecision: 'direct',
    matchScore: 0.99,
    plan,
    availableCapabilityIds: [],
    taskProjectId: 'project-a',
  }), {
    mode: 'model_exploration',
    reason: 'capability_unavailable',
    missingCapabilityIds: ['spreadsheet.read'],
  });
});

test('never routes an already-authorized or malformed plan to execution', () => {
  assert.equal(routeExperienceExecution({
    matchDecision: 'direct',
    matchScore: 1,
    plan: { ...plan, executionAuthorized: true },
    availableCapabilityIds: ['spreadsheet.read'],
    taskProjectId: 'project-a',
  }).mode, 'model_exploration');
});

test('routes a cross-project plan away from Experience execution', () => {
  assert.deepEqual(routeExperienceExecution({
    matchDecision: 'direct',
    matchScore: 1,
    plan,
    availableCapabilityIds: ['spreadsheet.read'],
    taskProjectId: 'project-b',
  }), { mode: 'model_exploration', reason: 'project_scope_mismatch' });
});
