import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TRANSFER_ARMS,
  runExperienceTransferBenchmark,
} from '../src/core/experience-transfer-benchmark.js';

const makeCases = () => ([
  {
    id: 'same-kind-1',
    category: 'same_kind_variant',
    verify: async ({ result }) => ({
      passed: result.answer === 'ok',
      evidenceRefs: ['evidence:1'],
      evidence: [{ path: 'a.md' }],
      failureType: result.answer === 'ok' ? null : 'incomplete_read',
      failureDetails: result.answer === 'ok' ? null : { incompletePaths: ['a.md'] },
    }),
  },
]);

const okResult = (arm) => ({
  answer: 'ok',
  modelCalls: arm === 'C0' ? 2 : 0,
  toolCalls: 1,
  usage: { inputTokens: arm === 'C0' ? 100 : 0, outputTokens: 10 },
  servedModels: arm === 'C0' ? ['deepseek-flash'] : [],
  experienceDecision: arm === 'C0' ? 'none' : arm === 'E1' ? 'direct_replay' : 'adapted',
});

test('transfer benchmark rotates three arms and records decisions plus category summaries', async () => {
  const calls = [];
  const result = await runExperienceTransferBenchmark({
    cases: makeCases(),
    repeats: 3,
    baselineCommit: 'abc123',
    fixtureVersion: 'transfer-v1',
    now: () => '2026-12-17T00:00:00.000Z',
    runners: Object.fromEntries(TRANSFER_ARMS.map((arm) => [
      arm,
      async ({ repeat }) => {
        calls.push(`${arm}:${repeat}`);
        return okResult(arm);
      },
    ])),
  });
  assert.deepEqual(calls, [
    'C0:1', 'E1:1', 'E2:1',
    'E1:2', 'E2:2', 'C0:2',
    'E2:3', 'C0:3', 'E1:3',
  ]);
  assert.equal(result.records.length, 9);
  assert.equal(result.executionOrderStrategy, 'rotating_per_case_repeat');
  assert.equal(result.summaries.C0.strictPassRate, 1);
  assert.equal(result.summaries.E2.experienceDecisions.adapted, 3);
  assert.equal(result.byCategory.same_kind_variant.E1.trials, 3);
  assert.deepEqual(result.records[0].armOrder, ['C0', 'E1', 'E2']);
  assert.deepEqual(result.records[3].armOrder, ['E1', 'E2', 'C0']);
  assert.ok(result.records[0].evidenceRefs.includes('evidence:1'));
});

test('transfer benchmark records failure attribution and rejects invalid cases', async () => {
  const result = await runExperienceTransferBenchmark({
    cases: makeCases(),
    repeats: 1,
    runners: Object.fromEntries(TRANSFER_ARMS.map((arm) => [
      arm,
      async () => (arm === 'C0'
        ? { ...okResult(arm), answer: 'wrong' }
        : okResult(arm)),
    ])),
  });
  assert.equal(result.records.find((item) => item.arm === 'C0').failureType, 'incomplete_read');
  assert.equal(result.summaries.C0.failureTypes.incomplete_read, 1);
  await assert.rejects(runExperienceTransferBenchmark({
    cases: [{ ...makeCases()[0], category: 'unknown' }],
    runners: {
      C0: async () => okResult('C0'),
      E1: async () => okResult('E1'),
      E2: async () => okResult('E2'),
    },
  }), /TRANSFER_CASE_INVALID/);
});
