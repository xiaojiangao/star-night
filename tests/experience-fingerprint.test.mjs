import test from 'node:test';
import assert from 'node:assert/strict';

import {
  matchExperienceFingerprints,
  normalizeFingerprint,
  classifyExperienceFingerprintMatch,
} from '../src/core/experience-fingerprint.js';

const projectId = 'project-a';
const taskFingerprint = {
  target: ['repair report totals'],
  object: ['xlsx report'],
  relations: ['date column feeds total row'],
  mechanism: ['formula reference'],
  constraints: ['preserve formulas', 'same project'],
  capabilities: ['spreadsheet.read', 'spreadsheet.edit'],
  outcomes: ['reopened workbook validates'],
};

function experience(overrides = {}) {
  return {
    id: 'exp-1',
    projectId,
    status: 'verified',
    updatedAt: 1_800_000_000_000,
    fingerprint: {
      target: ['repair report totals'],
      object: ['xlsx report'],
      relations: ['date column feeds total row'],
      mechanism: ['formula reference'],
      constraints: ['preserve formulas', 'same project'],
      capabilities: ['spreadsheet.read'],
      outcomes: ['reopened workbook validates'],
    },
    ...overrides,
  };
}

test('local fingerprint matcher identifies a strong structural match with trace', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [experience()],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.decision, 'shadow_candidate');
  assert.ok(match.score > 0.8);
  assert.equal(match.trace.at(-1).check, 'fingerprint_similarity');
  assert.equal(match.trace.at(-1).passed, true);
});

test('similar wording with a different mechanism is not promoted automatically', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [experience({
      fingerprint: {
        target: ['repair report totals'],
        object: ['xlsx report'],
        relations: ['date column feeds total row'],
        mechanism: ['pivot table refresh'],
        constraints: ['preserve formulas', 'same project'],
        capabilities: ['spreadsheet.read'],
        outcomes: ['reopened workbook validates'],
      },
    })],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.decision, 'reference_only');
});

test('changed hard constraints reject the candidate before similarity scoring', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [experience({ requiredConstraints: ['user approval required'] })],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.decision, 'rejected');
  assert.equal(match.reason, 'hard_constraint_mismatch');
  assert.deepEqual(match.details.missing, ['user approval required']);
});

test('negative transfer exclusions reject a structurally similar candidate', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [experience({ excludedConstraints: ['preserve formulas'] })],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.reason, 'hard_constraint_mismatch');
  assert.deepEqual(match.details.violated, ['preserve formulas']);
});

test('stale, conflicted and immature experiences fail closed', () => {
  const result = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [
      experience({ id: 'stale', updatedAt: 1 }),
      experience({ id: 'contested', status: 'contested' }),
      experience({ id: 'candidate', status: 'candidate' }),
      experience({ id: 'conflict-flag', conflicted: true }),
    ],
    projectId,
    now: 1_800_000_000_100,
    maxAgeMs: 1000,
  });
  assert.deepEqual(result.map((item) => item.reason), [
    'experience_stale',
    'experience_conflicted',
    'experience_not_mature',
    'experience_conflicted',
  ]);
});

test('cross-project experience is rejected', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint,
    experiences: [experience({ projectId: 'project-b' })],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.reason, 'project_scope_mismatch');
});

test('fingerprint rejects Capability-owned argument and schema fields recursively', () => {
  for (const forbidden of [
    { args: { path: 'secret.txt' } },
    { steps: [{ toolArguments: { path: 'secret.txt' } }] },
    { parameterSchema: { type: 'object' } },
    { argumentMapping: { path: 'task.path' } },
  ]) {
    assert.throws(
      () => normalizeFingerprint({ target: ['x'], ...forbidden }),
      (error) => error.code === 'EXPERIENCE_FINGERPRINT_CAPABILITY_FIELD',
    );
  }
});

test('matcher never calls a model or executes a tool and is deterministic', () => {
  const input = {
    taskFingerprint,
    experiences: [experience()],
    projectId,
    now: 1_800_000_000_100,
  };
  assert.deepEqual(matchExperienceFingerprints(input), matchExperienceFingerprints(input));
});

test('missing fingerprint facets contribute no positive evidence', () => {
  const [match] = matchExperienceFingerprints({
    taskFingerprint: { target: ['same target'] },
    experiences: [experience({
      fingerprint: { target: ['same target'] },
    })],
    projectId,
    now: 1_800_000_000_100,
  });
  assert.equal(match.decision, 'reference_only');
  assert.ok(match.score < 0.9);
  assert.equal(match.details.facetScores.mechanism.score, 0);
});

test('classifies only exact, structurally complete local matches as direct', () => {
  const task = {
    target: ['target'],
    object: ['object'],
    mechanism: ['mechanism'],
    constraints: ['constraint'],
    relations: ['relation'],
    capabilities: ['capability'],
    outcomes: ['outcome'],
  };
  const match = {
    decision: 'shadow_candidate',
    score: 1,
    details: {
      facetScores: Object.fromEntries(Object.keys(task).map((facet) => [
        facet,
        { score: 1, shared: ['exact'], missing: [] },
      ])),
    },
  };
  assert.equal(classifyExperienceFingerprintMatch(task, match).decision, 'direct');
  assert.equal(classifyExperienceFingerprintMatch({ target: ['target'] }, match), null);
  assert.equal(classifyExperienceFingerprintMatch(task, {
    ...match,
    details: {
      facetScores: {
        ...match.details.facetScores,
        mechanism: { score: 0.5, shared: [], missing: ['mechanism'] },
      },
    },
  }), null);
});
