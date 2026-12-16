import test from 'node:test';
import assert from 'node:assert/strict';

import { matchExperienceFingerprints } from '../src/core/experience-fingerprint.js';
import {
  ROUND12_FIXTURE_NOW,
  ROUND12_FIXTURE_PROJECT,
  ROUND12_SYNTHETIC_CASES,
  ROUND12_SYNTHETIC_EXPERIENCES,
  ROUND12_SYNTHETIC_FIXTURE_VERSION,
} from './fixtures/experience-round12-gold-cases.mjs';

test('synthetic D1-D5 gold fixtures produce exact local matches with perfect labelled metrics', () => {
  assert.equal(ROUND12_SYNTHETIC_FIXTURE_VERSION, 'synthetic-gold-v1');
  assert.deepEqual(ROUND12_SYNTHETIC_CASES.map((item) => item.difficulty), ['D1', 'D2', 'D3', 'D4', 'D5']);
  const outcomes = ROUND12_SYNTHETIC_CASES.map((item) => {
    const matches = matchExperienceFingerprints({
      taskFingerprint: item.taskFingerprint,
      experiences: ROUND12_SYNTHETIC_EXPERIENCES,
      projectId: ROUND12_FIXTURE_PROJECT,
      now: ROUND12_FIXTURE_NOW,
    }).filter((match) => match.decision === 'shadow_candidate');
    const selected = new Set(matches.map((match) => match.experienceId));
    const truePositives = item.goldExperienceIds.filter((id) => selected.has(id)).length;
    const recall = truePositives / item.goldExperienceIds.length;
    const precision = matches.length ? truePositives / matches.length : 0;
    return { id: item.id, recall, precision, selected: [...selected] };
  });
  assert.ok(outcomes.every((item) => item.recall === 1 && item.precision === 1), JSON.stringify(outcomes));
});

test('synthetic negative-transfer, stale, contested and cross-project examples are rejected', () => {
  const item = ROUND12_SYNTHETIC_CASES[1];
  const result = matchExperienceFingerprints({
    taskFingerprint: item.taskFingerprint,
    experiences: ROUND12_SYNTHETIC_EXPERIENCES,
    projectId: ROUND12_FIXTURE_PROJECT,
    now: ROUND12_FIXTURE_NOW,
  });
  const byId = new Map(result.map((entry) => [entry.experienceId, entry]));
  assert.equal(byId.get('exp-negative-transfer').reason, 'hard_constraint_mismatch');
  assert.equal(byId.get('exp-contested').reason, 'experience_conflicted');
  assert.equal(byId.get('exp-stale').reason, 'experience_stale');
  assert.equal(byId.get('exp-other-project').reason, 'project_scope_mismatch');
});
