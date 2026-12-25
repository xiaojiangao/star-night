import test from 'node:test';
import assert from 'node:assert/strict';

import { bindVerifiedReadEvidenceToSteps, calculateDifficultyBenefit, runWorkPlanBenchmark } from '../src/core/experience-work-plan-benchmark.js';

const cases = [{
  id: 'd1-search',
  difficulty: 'D1',
  family: 'search',
  verify: async ({ result }) => ({
    passed: result.answer === 'verified answer',
    evidenceRefs: ['fixture:d1-search:verification'],
    evidence: [{ path: 'docs/a.md', contentHash: 'sha256:test' }],
  }),
}];

test('benchmark seed steps bind abstract read Capability to matching successful Episode evidence', () => {
  const steps = [{ id: 'read-a' }, { id: 'read-b' }];
  const expected = [{ path: 'docs/a.md' }, { path: 'docs/b.md' }];
  const evidence = [
    {
      path: 'docs/b.md',
      readSucceeded: true,
      readContainsRequiredTerms: true,
      contentHashConsistent: true,
      contentHash: 'sha256:b',
      toolCallIds: ['call-b'],
    },
    {
      path: 'docs/a.md',
      readSucceeded: true,
      readContainsRequiredTerms: true,
      contentHashConsistent: true,
      contentHash: 'sha256:a',
      toolCallIds: ['call-a', 'call-a-retry'],
    },
  ];

  const grounded = bindVerifiedReadEvidenceToSteps({ steps, expected, evidence });
  assert.deepEqual(grounded.map((step) => step.capability), [
    'repository.read',
    'repository.read',
  ]);
  assert.deepEqual(grounded.map((step) => step.evidenceRefs), [
    ['tool_call:call-a', 'tool_call:call-a-retry'],
    ['tool_call:call-b'],
  ]);
  assert.equal(grounded.some((step) => Object.hasOwn(step, 'tool')), false);

  assert.throws(
    () => bindVerifiedReadEvidenceToSteps({
      steps,
      expected,
      evidence: evidence.filter((item) => item.path !== 'docs/b.md'),
    }),
    (error) => error.code === 'WORK_PLAN_SEED_EVIDENCE_INCOMPLETE',
  );
  assert.throws(
    () => bindVerifiedReadEvidenceToSteps({
      steps,
      expected,
      evidence: [...evidence, { ...evidence[0] }],
    }),
    (error) => error.code === 'WORK_PLAN_SEED_EVIDENCE_PATH_DUPLICATE',
  );
});

test('benchmark compares matched baseline and Experience Runtime with independent verification', async () => {
  const result = await runWorkPlanBenchmark({
    cases,
    repeats: 2,
    baselineCommit: 'abc123',
    fixtureVersion: 'fixture-v1',
    now: () => '2026-12-17T00:00:00.000Z',
    runners: {
      C0_FULL_AGENT: async () => {
        await new Promise((resolve) => setTimeout(resolve, 8));
        return {
        answer: 'verified answer', modelCalls: 4, toolCalls: 3,
        usage: { inputTokens: 100, outputTokens: 50 },
        retries: 1, experienceIdsUsed: [], servedModels: ['deepseek-flash'],
        };
      },
      E1_EXPERIENCE_RUNTIME: async () => ({
        answer: 'verified answer', modelCalls: 0, toolCalls: 2,
        usage: { inputTokens: 0, outputTokens: 0 },
        planUsed: true, planSteps: 2, experienceIdsUsed: ['exp-1'], retries: 0,
      }),
    },
  });
  assert.equal(result.records.length, 4);
  assert.equal(result.summaries.C0_FULL_AGENT.strictPassRate, 1);
  assert.equal(result.summaries.E1_EXPERIENCE_RUNTIME.meanModelCalls, 0);
  assert.equal(result.acceptance.qualityGatePassed, true);
  assert.equal(result.acceptance.efficiencyImproved, true);
  assert.equal(result.byDifficulty.D1.E1_EXPERIENCE_RUNTIME.trials, 2);
  assert.deepEqual(result.records[0].evidence, [{ path: 'docs/a.md', contentHash: 'sha256:test' }]);
});

test('benchmark rejects control contamination, ungrounded verification and missing model identity', async () => {
  const base = {
    C0_FULL_AGENT: async () => ({ answer: 'verified answer', experienceIdsUsed: ['wrong'] }),
    E1_EXPERIENCE_RUNTIME: async () => ({ answer: 'verified answer' }),
  };
  await assert.rejects(runWorkPlanBenchmark({ cases, runners: base }), /WORK_PLAN_CONTROL_CONTAMINATED/);
  await assert.rejects(runWorkPlanBenchmark({
    cases,
    runners: {
      C0_FULL_AGENT: async () => ({ answer: 'verified answer' }),
      E1_EXPERIENCE_RUNTIME: async () => ({ answer: 'verified answer', modelCalls: 1 }),
    },
  }), /WORK_PLAN_SERVED_MODEL_MISSING/);
  await assert.rejects(runWorkPlanBenchmark({
    cases: [{ ...cases[0], verify: async () => ({ passed: true, evidenceRefs: [] }) }],
    runners: {
      C0_FULL_AGENT: async () => ({ answer: 'verified answer' }),
      E1_EXPERIENCE_RUNTIME: async () => ({ answer: 'verified answer' }),
    },
  }), /WORK_PLAN_INDEPENDENT_VERIFIER_INVALID/);
});


test('benchmark records a failed trial even when no tool evidence was produced', async () => {
  const result = await runWorkPlanBenchmark({
    repeats: 1,
    cases: [{
      ...cases[0],
      verify: async () => ({ passed: false, evidenceRefs: [] }),
    }],
    runners: {
      C0_FULL_AGENT: async () => ({
        answer: 'no result', modelCalls: 1, toolCalls: 0,
        usage: { inputTokens: 10, outputTokens: 2 },
        servedModels: ['deepseek-flash'], experienceIdsUsed: [],
      }),
      E1_EXPERIENCE_RUNTIME: async () => ({
        answer: 'no result', modelCalls: 0, toolCalls: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        planUsed: false, experienceIdsUsed: [],
      }),
    },
  });
  assert.equal(result.records.length, 2);
  assert.equal(result.records.every((item) => item.passed === false), true);
  assert.deepEqual(result.records[0].evidenceRefs, []);
});


test('benchmark alternates C0/E1 execution order across repeats and records the order', async () => {
  const calls = [];
  const result = await runWorkPlanBenchmark({
    cases,
    repeats: 3,
    runners: {
      C0_FULL_AGENT: async ({ repeat }) => {
        calls.push(`C0_FULL_AGENT:${repeat}`);
        return {
          answer: 'verified answer', modelCalls: 0, toolCalls: 1,
          usage: { inputTokens: 0, outputTokens: 0 },
          experienceIdsUsed: [], servedModels: [],
        };
      },
      E1_EXPERIENCE_RUNTIME: async ({ repeat }) => {
        calls.push(`E1_EXPERIENCE_RUNTIME:${repeat}`);
        return {
          answer: 'verified answer', modelCalls: 0, toolCalls: 1,
          usage: { inputTokens: 0, outputTokens: 0 },
          planUsed: true, planSteps: 1, experienceIdsUsed: ['exp-1'],
          servedModels: [],
        };
      },
    },
  });
  assert.deepEqual(calls, [
    'C0_FULL_AGENT:1', 'E1_EXPERIENCE_RUNTIME:1',
    'E1_EXPERIENCE_RUNTIME:2', 'C0_FULL_AGENT:2',
    'C0_FULL_AGENT:3', 'E1_EXPERIENCE_RUNTIME:3',
  ]);
  assert.equal(result.executionOrderStrategy, 'alternating_per_case_repeat');
  assert.deepEqual(
    result.records.map((item) => `${item.arm}:${item.repeat}`),
    calls,
  );
  const repeat2First = result.records.find((item) => item.repeat === 2 && item.armPosition === 1);
  assert.equal(repeat2First.arm, 'E1_EXPERIENCE_RUNTIME');
  assert.deepEqual(repeat2First.armOrder, ['E1_EXPERIENCE_RUNTIME', 'C0_FULL_AGENT']);
});

test('benchmark records failure attribution and per-family summaries', async () => {
  const familyCases = [
    {
      ...cases[0],
      id: 'family-a-d1',
      family: 'family-a',
      verify: async () => ({
        passed: false,
        evidenceRefs: [],
        evidence: [],
        failureType: 'not_read',
        failureDetails: { unreadPaths: ['docs/a.md'] },
      }),
    },
    {
      ...cases[0],
      id: 'family-b-d1',
      family: 'family-b',
      verify: async () => ({
        passed: true,
        evidenceRefs: ['fixture:family-b'],
        evidence: [{ path: 'docs/b.md', contentHash: 'sha256:test-b' }],
        failureType: null,
        failureDetails: null,
      }),
    },
  ];
  const result = await runWorkPlanBenchmark({
    cases: familyCases,
    repeats: 1,
    runners: {
      C0_FULL_AGENT: async () => ({
        answer: 'verified answer', modelCalls: 0, toolCalls: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
        experienceIdsUsed: [], servedModels: [],
      }),
      E1_EXPERIENCE_RUNTIME: async () => ({
        answer: 'verified answer', modelCalls: 0, toolCalls: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
        planUsed: true, planSteps: 1, experienceIdsUsed: ['exp-1'],
        servedModels: [],
      }),
    },
  });
  assert.equal(result.records[0].family, 'family-a');
  assert.equal(result.records[0].failureType, 'not_read');
  assert.deepEqual(result.records[0].failureDetails, { unreadPaths: ['docs/a.md'] });
  assert.equal(result.summaries.C0_FULL_AGENT.failureTypes.not_read, 1);
  assert.equal(result.summaries.E1_EXPERIENCE_RUNTIME.failureTypes.not_read, 1);
  assert.equal(result.byFamily['family-a'].records?.[0]?.failureType, 'not_read');
  assert.equal(result.byFamily['family-a'].summaries.E1_EXPERIENCE_RUNTIME.strictPassRate, 0);
  assert.equal(result.byFamily['family-b'].summaries.E1_EXPERIENCE_RUNTIME.strictPassRate, 1);
});

test('difficulty benefit reports whether token and time savings grow with task difficulty', () => {
  const byDifficulty = {};
  for (let level = 1; level <= 5; level += 1) {
    byDifficulty['D' + level] = {
      C0_FULL_AGENT: {
        strictPassRate: 1,
        meanTokens: level * 100,
        meanInputTokens: level * 60,
        meanOutputTokens: level * 40,
        medianDurationMs: level * 1000,
        meanModelCalls: level,
        meanToolCalls: level,
      },
      E1_EXPERIENCE_RUNTIME: {
        strictPassRate: 1,
        meanTokens: level * 20,
        meanInputTokens: level * 10,
        meanOutputTokens: level * 10,
        medianDurationMs: level * 100,
        meanModelCalls: 0,
        meanToolCalls: level,
      },
    };
  }
  const result = calculateDifficultyBenefit(byDifficulty);
  assert.equal(result.byDifficulty.length, 5);
  assert.equal(result.savingsGrowWithDifficulty, true);
  assert.ok(result.trend.tokenSavingsSlope > 0);
  assert.ok(result.trend.inputTokenSavingsSlope > 0);
  assert.ok(result.trend.outputTokenSavingsSlope > 0);
  assert.ok(result.trend.timeSavingsSlopeMs > 0);
  assert.equal(result.byDifficulty[0].difficulty, 'D1');
  assert.equal(result.byDifficulty[4].difficulty, 'D5');
});
