import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { matchExperienceFingerprints } from '../src/core/experience-fingerprint.js';
import { createRound12RepositoryReadOnlyCapabilities } from '../src/core/experience-round12-agent-runners.js';
import { ExperienceService } from '../src/core/experience-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import {
  ROUND12_REPOSITORY_EXPERIENCES,
  ROUND12_REPOSITORY_FIXTURE_VERSION,
  ROUND12_REPOSITORY_PROJECT_ID,
  ROUND12_REPOSITORY_TASK_CASES,
  seedRound12RepositoryExperiences,
} from '../src/core/experience-round12-repository-task-pack.js';

const now = 1_800_000_000_000;

test('repository task pack contains three reviewed tasks at each D1-D5 level', () => {
  assert.equal(ROUND12_REPOSITORY_FIXTURE_VERSION, 'star-night-repository-v4');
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

test('Gold labels follow task mechanisms rather than difficulty buckets or shared filenames', () => {
  const lifecycle = ROUND12_REPOSITORY_TASK_CASES.find((item) => item.id === 'd3-03-agent-lifecycle');
  const verification = ROUND12_REPOSITORY_TASK_CASES.find((item) => item.id === 'd4-02-work-verification');
  assert.deepEqual(lifecycle.goldExperienceIds, ['exp-approval-learning-lifecycle']);
  assert.deepEqual(verification.goldExperienceIds, ['exp-work-verification']);
  assert.ok(lifecycle.taskFingerprint.mechanism.includes('immutable episode snapshot and asynchronous learning job'));
  assert.ok(verification.taskFingerprint.mechanism.includes('independent evidence verification and outcome combination'));
  assert.notDeepEqual(lifecycle.taskFingerprint, ROUND12_REPOSITORY_TASK_CASES.find((item) => item.id === 'd3-01-eep-compilation').taskFingerprint);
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

test('same repository file does not make a different execution mechanism transferable', () => {
  const lifecycle = ROUND12_REPOSITORY_TASK_CASES.find((item) => item.id === 'd3-03-agent-lifecycle');
  const matches = matchExperienceFingerprints({
    taskFingerprint: lifecycle.taskFingerprint,
    experiences: ROUND12_REPOSITORY_EXPERIENCES.filter((item) => [
      'exp-deterministic-execution',
      'exp-approval-learning-lifecycle',
    ].includes(item.id)),
    projectId: ROUND12_REPOSITORY_PROJECT_ID,
    now,
  });
  const byId = new Map(matches.map((item) => [item.experienceId, item]));
  assert.equal(byId.get('exp-approval-learning-lifecycle').decision, 'shadow_candidate');
  assert.notEqual(byId.get('exp-deterministic-execution').decision, 'shadow_candidate');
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

test('package runtime verifier accepts semantically correct prose but still requires the exact version', () => {
  const item = ROUND12_REPOSITORY_TASK_CASES.find((entry) => entry.id === 'd1-01-package-runtime');
  const evidence = [{
    path: 'package.json',
    content: '{\n  "type": "module",\n  "version": "0.1.0"\n}',
    evidenceRef: 'tool_call:package-read',
  }];
  const correct = item.verify({
    arm: 'T3',
    result: {
      text: 'The module type (type) is module, meaning ESM. The package version is 0.1.0.',
      toolEvidence: evidence,
      experienceIdsUsed: [...item.goldExperienceIds],
    },
    testCase: item,
  });
  assert.equal(correct.passed, true);
  assert.equal(correct.taskCorrect, true);
  assert.equal(correct.experienceMatch, true);
  assert.deepEqual(correct.missingAnswerTerms, []);

  const correctAnswerWrongExperience = item.verify({
    arm: 'T3',
    result: {
      text: 'The module type is module. The package version is 0.1.0.',
      toolEvidence: evidence,
      experienceIdsUsed: ['unrelated-experience'],
    },
    testCase: item,
  });
  assert.equal(correctAnswerWrongExperience.passed, false);
  assert.equal(correctAnswerWrongExperience.taskCorrect, true);
  assert.equal(correctAnswerWrongExperience.experienceMatch, false);

  const wrongVersion = item.verify({
    arm: 'T3',
    result: {
      text: 'The module type is module. The package version is 0.2.0.',
      toolEvidence: evidence,
      experienceIdsUsed: [...item.goldExperienceIds],
    },
    testCase: item,
  });
  assert.equal(wrongVersion.passed, false);
  assert.ok(wrongVersion.missingAnswerTerms.includes('0.1.0'));
});

test('package metadata task requires every source evidence term before declaring the read verified', async () => {
  const [, read] = createRound12RepositoryReadOnlyCapabilities();
  const taskContext = {
    evidenceQueries: ['"type": "module"', '"version"', '"0.1.0"'],
  };
  const incomplete = await read.verify({
    taskContext,
    toolResult: {
      data: {
        content: {
          path: 'package.json',
          text: '{\n  "type": "module"\n}',
          contentHash: 'sha256:incomplete',
        },
      },
    },
  });
  assert.equal(incomplete.ok, false);
  assert.deepEqual(incomplete.evidence.missingQueries, ['"version"', '"0.1.0"']);

  const complete = await read.verify({
    taskContext,
    toolResult: {
      data: {
        content: {
          path: 'package.json',
          text: '{\n  "type": "module",\n  "version": "0.1.0"\n}',
          contentHash: 'sha256:complete',
        },
      },
    },
  });
  assert.equal(complete.ok, true);
  assert.deepEqual(complete.evidence.missingQueries, []);
  assert.match(complete.summary, /0.1.0/);
});

test('real ExperienceService shadow path retrieves exact project-scoped repository gold Experiences without a provider', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'star-night-round12-repository-pack-'));
  const project = openProject(root);
  try {
    const seeded = seedRound12RepositoryExperiences({
      db: project.db,
      projectId: project.projectId,
    });
    const service = new ExperienceService({
      db: project.db,
      projectId: project.projectId,
      store: seeded.store,
    });
    for (const item of seeded.taskCases) {
      const match = service.prepareShadowMatch({
        task: item.task,
        taskFingerprint: item.taskFingerprint,
      });
      assert.deepEqual(match.matchedExperienceIds, item.goldExperienceIds, item.id);
      assert.equal(match.providerCalls, 0);
      assert.equal(match.sideEffects, false);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
