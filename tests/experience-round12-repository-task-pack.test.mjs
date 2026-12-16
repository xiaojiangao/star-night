import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { matchExperienceFingerprints } from '../src/core/experience-fingerprint.js';
import {
  ROUND12_REPOSITORY_EXPERIENCES,
  ROUND12_REPOSITORY_FIXTURE_VERSION,
  ROUND12_REPOSITORY_PROJECT_ID,
  ROUND12_REPOSITORY_TASK_CASES,
} from './fixtures/experience-round12-repository-task-pack.mjs';

const now = 1_800_000_000_000;

test('repository task pack contains three reviewed tasks at each D1-D5 level', () => {
  assert.equal(ROUND12_REPOSITORY_FIXTURE_VERSION, 'star-night-repository-v1');
  assert.equal(ROUND12_REPOSITORY_TASK_CASES.length, 15);
  for (const difficulty of ['D1', 'D2', 'D3', 'D4', 'D5']) {
    assert.equal(
      ROUND12_REPOSITORY_TASK_CASES.filter((item) => item.difficulty === difficulty).length,
      3,
    );
  }
});

test('repository task fixture references and required symbols exist at the pinned source tree', () => {
  for (const item of ROUND12_REPOSITORY_TASK_CASES) {
    const source = item.fixtureRefs.map((ref) => ({
      ref,
      content: readFileSync(path.resolve(ref), 'utf8'),
    }));
    const combined = source.map((entry) => entry.content).join('\n');
    for (const symbol of item.expectedSymbols) {
      assert.ok(combined.includes(symbol), `${item.id} missing source symbol: ${symbol}`);
    }
  }
});

test('curated repository Experiences achieve exact labelled local matches', () => {
  for (const item of ROUND12_REPOSITORY_TASK_CASES) {
    const matches = matchExperienceFingerprints({
      taskFingerprint: item.taskFingerprint,
      experiences: ROUND12_REPOSITORY_EXPERIENCES,
      projectId: ROUND12_REPOSITORY_PROJECT_ID,
      now,
    });
    const selected = matches.filter((match) => match.decision === 'shadow_candidate');
    assert.deepEqual(
      selected.map((match) => match.experienceId),
      item.goldExperienceIds,
      item.id,
    );
  }
});

test('independent repository verifier computes C1 match metrics and rejects missing execution evidence', () => {
  const item = ROUND12_REPOSITORY_TASK_CASES[0];
  const shadow = item.verify({
    arm: 'C1',
    result: { matchedExperienceIds: [...item.goldExperienceIds] },
    testCase: item,
  });
  assert.equal(shadow.passed, true);
  assert.equal(shadow.matchMetrics.recallAtK, 1);
  assert.equal(shadow.matchMetrics.precisionAtK, 1);

  const failed = item.verify({
    arm: 'T1',
    result: { text: 'answer', experienceIdsUsed: [...item.goldExperienceIds], toolEvidence: [] },
    testCase: item,
  });
  assert.equal(failed.passed, false);
  assert.equal(failed.evidenceRefs.length, 0);
});
