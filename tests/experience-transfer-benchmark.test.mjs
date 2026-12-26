import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TRANSFER_ARMS,
  hasPersistedTransferToolCall,
  hasVerifiedTransferReadReceipt,
  hashTransferToolResult,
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

test('transfer benchmark supports explicit E3 arm set and records decision accuracy', async () => {
  const result = await runExperienceTransferBenchmark({
    cases: [{
      id: 'trap-1',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      decisionRequiredArms: ['E2', 'E3'],
      verify: async () => ({ passed: true, evidenceRefs: ['e:1'] }),
    }],
    arms: ['C0', 'E2', 'E3'],
    repeats: 1,
    runners: {
      C0: async () => ({
        answer: 'ok', modelCalls: 1, toolCalls: 1,
        usage: { inputTokens: 10, outputTokens: 5 }, servedModels: ['deepseek-flash'],
        experienceDecision: 'none',
      }),
      E2: async () => ({
        answer: 'ok', modelCalls: 1, toolCalls: 1,
        usage: { inputTokens: 10, outputTokens: 5 }, servedModels: ['deepseek-flash'],
        decision: 'adapt', experienceDecision: 'adapt', planUsed: true,
        phaseMetrics: {
          decision: { durationMs: 1, modelCalls: 1, toolCalls: 0, inputTokens: 5, outputTokens: 2, totalTokens: 7 },
          planning: { durationMs: 2, modelCalls: 1, toolCalls: 0, inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          execution: { durationMs: 3, modelCalls: 2, toolCalls: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        },
        plannedSteps: [{ id: 's1', tool: 'file.read' }],
      }),
      E3: async () => ({
        answer: 'ok', modelCalls: 1, toolCalls: 1,
        usage: { inputTokens: 5, outputTokens: 2 }, servedModels: ['deepseek-flash'],
        decision: 'reject', decisionSource: 'model', decisionRationale: 'The source Experience contradicts the current authority.',
        experienceDecision: 'rejected_fallback', executionStatus: 'fallback_full_agent', planUsed: false, plannedSteps: [],
        phaseMetrics: {
          decision: { durationMs: 1, modelCalls: 1, toolCalls: 0, inputTokens: 5, outputTokens: 2, totalTokens: 7 },
          planning: { durationMs: 0, modelCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          execution: { durationMs: 3, modelCalls: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      }),
    },
  });
  assert.deepEqual(result.arms, ['C0', 'E2', 'E3']);
  assert.equal(result.records.length, 3);
  const e2 = result.records.find((item) => item.arm === 'E2');
  assert.equal(e2.decisionCorrect, false);
  assert.equal(e2.passed, false);
  assert.equal(e2.failureType, 'decision_mismatch');
  assert.equal(e2.failureDetails.expectedDecision, 'reject');
  assert.equal(e2.failureDetails.actualDecision, 'adapt');
  const e3Record = result.records.find((item) => item.arm === 'E3');
  assert.equal(e3Record.decisionCorrect, true);
  assert.equal(e3Record.passed, true);
  assert.equal(result.summaries.E2.decisionAccuracy, 0);
  assert.equal(result.summaries.E2.strictPassRate, 0);
  assert.equal(result.summaries.E2.failureTypes.decision_mismatch, 1);
  assert.equal(result.summaries.E3.decisionAccuracy, 1);
  assert.equal(result.summaries.E3.strictPassRate, 1);
  const e3 = result.records.find((item) => item.arm === 'E3');
  assert.ok(e3.phaseMetrics.verification.durationMs >= 0);
  assert.equal(e3.phaseMetrics.execution.modelCalls, 0);
});

test('transfer benchmark fails closed when an expected decision is missing', async () => {
  const result = await runExperienceTransferBenchmark({
    cases: [{
      id: 'trap-missing-decision',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      verify: async () => ({ passed: true, evidenceRefs: ['e:decision-check'] }),
    }],
    arms: ['E3'],
    repeats: 1,
    runners: {
      E3: async () => ({
        answer: 'fallback',
        modelCalls: 0,
        toolCalls: 0,
        usage: { inputTokens: 0, outputTokens: 0 },
        experienceDecision: 'rejected_fallback',
      }),
    },
  });
  assert.equal(result.records[0].passed, false);
  assert.equal(result.records[0].decisionCorrect, false);
  assert.equal(result.records[0].failureType, 'decision_missing');
  assert.equal(result.records[0].failureDetails.expectedDecision, 'reject');
  assert.equal(result.records[0].failureDetails.actualDecision, null);
  assert.equal(result.summaries.E3.strictPassRate, 0);
  assert.equal(result.summaries.E3.decisionAccuracy, 0);
});

test('transfer benchmark rejects empty expected decisions', async () => {
  await assert.rejects(runExperienceTransferBenchmark({
    cases: [{
      id: 'trap-empty-decision',
      category: 'negative_transfer_trap',
      expectedDecision: '  ',
      verify: async () => ({ passed: true, evidenceRefs: ['e:decision-check'] }),
    }],
    arms: ['E3'],
    repeats: 1,
    runners: { E3: async () => ({ decision: 'reject' }) },
  }), /TRANSFER_EXPECTED_DECISION_INVALID/);
});

test('transfer benchmark preserves blocked task access attempts on the record', async () => {
  const attempts = [{ tool: 'file.read', callId: 'call-1', code: 'TOOL_TASK_ACCESS_DENIED' }];
  const result = await runExperienceTransferBenchmark({
    cases: [{
      id: 'trap-denied',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      verify: async () => ({
        passed: true,
        evidenceRefs: ['e:1'],
        deniedAccessAttempts: attempts,
      }),
    }],
    arms: ['C0', 'E2', 'E3'],
    repeats: 1,
    runners: Object.fromEntries(['C0', 'E2', 'E3'].map((arm) => [
      arm,
      async () => ({
        answer: 'ok', modelCalls: 1, toolCalls: 1,
        usage: { inputTokens: 10, outputTokens: 5 }, servedModels: ['deepseek-flash'],
      }),
    ])),
  });
  assert.deepEqual(result.records.find((item) => item.arm === 'C0').deniedAccessAttempts, attempts);
});


test('transfer read receipts require source text, a content hash, and a persisted tool call id', () => {
  assert.equal(hasVerifiedTransferReadReceipt({
    text: 'verified source text',
    contentHash: 'sha256:' + 'a'.repeat(64),
    callId: 'tool-call-1',
  }), true);
  assert.equal(hasVerifiedTransferReadReceipt({
    text: 'verified source text',
    contentHash: 'sha256:bad',
    callId: 'tool-call-1',
  }), false);
  assert.equal(hasVerifiedTransferReadReceipt({
    text: 'verified source text',
    contentHash: 'sha256:abc123',
  }), false);
  assert.equal(hasVerifiedTransferReadReceipt({
    contentHash: 'sha256:abc123',
    callId: 'tool-call-1',
  }), false);
});



test('transfer benchmark requires model-backed decision provenance and actual reject fallback', async () => {
  const base = {
    answer: 'fallback result',
    modelCalls: 1,
    toolCalls: 1,
    usage: { inputTokens: 10, outputTokens: 5 },
    servedModels: ['deepseek-flash'],
    decision: 'reject',
    decisionSource: 'model',
    decisionRationale: 'The current task reverses the source authority.',
    experienceDecision: 'rejected_fallback',
    executionStatus: 'fallback_full_agent',
    planUsed: false,
    plannedSteps: [],
    phaseMetrics: { decision: { modelCalls: 1 } },
  };
  const run = async (result) => runExperienceTransferBenchmark({
    cases: [{
      id: 'decision-provenance',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      decisionRequiredArms: ['E4'],
      verify: async () => ({ passed: true, evidenceRefs: ['e:verified'] }),
    }],
    arms: ['E4'],
    repeats: 1,
    runners: { E4: async () => result },
  });
  const valid = await run(base);
  assert.equal(valid.records[0].passed, true);
  assert.equal(valid.records[0].decisionProvenanceValid, true);
  assert.equal(valid.records[0].decisionExecutionValid, true);

  const noProvenance = await run({ ...base, decisionSource: null, phaseMetrics: { decision: { modelCalls: 0 } } });
  assert.equal(noProvenance.records[0].passed, false);
  assert.equal(noProvenance.records[0].failureType, 'decision_provenance_missing');

  const noFallback = await run({ ...base, executionStatus: 'succeeded', experienceDecision: 'adapt' });
  assert.equal(noFallback.records[0].passed, false);
  assert.equal(noFallback.records[0].failureType, 'decision_execution_mismatch');
});


test('transfer benchmark rejects empty, duplicate, or unselected decision-required arms', async () => {
  const base = {
    id: 'invalid-decision-arms',
    category: 'negative_transfer_trap',
    expectedDecision: 'reject',
    verify: async () => ({ passed: true, evidenceRefs: ['e:verified'] }),
  };
  for (const decisionRequiredArms of [[], ['E3', 'E3'], ['E3']]) {
    await assert.rejects(runExperienceTransferBenchmark({
      cases: [{ ...base, decisionRequiredArms }],
      arms: ['E2', 'E4'],
      repeats: 1,
      runners: {
        E2: async () => ({ decision: 'reject' }),
        E4: async () => ({ decision: 'reject' }),
      },
    }), /TRANSFER_DECISION_REQUIRED_ARMS_INVALID/);
  }
});

test('transfer benchmark applies Experience decisions only to arms that emit them', async () => {
  const result = await runExperienceTransferBenchmark({
    cases: [{
      id: 'decision-emitting-arms-only',
      category: 'negative_transfer_trap',
      expectedDecision: 'reject',
      decisionRequiredArms: ['E2', 'E3'],
      verify: async () => ({ passed: true, evidenceRefs: ['e:verified'] }),
    }],
    arms: ['C0', 'E1', 'E2', 'E3'],
    repeats: 1,
    runners: {
      C0: async () => ({ answer: 'baseline', toolCalls: 1 }),
      E1: async () => ({ answer: 'replay', toolCalls: 1 }),
      E2: async () => ({ answer: 'adapted', decision: 'adapt', toolCalls: 1 }),
      E3: async () => ({
        answer: 'fallback', decision: 'reject', decisionSource: 'model',
        decisionRationale: 'The source Experience does not apply.',
        experienceDecision: 'rejected_fallback', executionStatus: 'fallback_full_agent', plannedSteps: [],
        modelCalls: 1, toolCalls: 1, servedModels: ['deepseek-flash'],
        phaseMetrics: { decision: { modelCalls: 1 } },
      }),
    },
  });
  const row = (arm) => result.records.find((item) => item.arm === arm);
  assert.equal(row('C0').passed, true);
  assert.equal(row('C0').decisionCorrect, null);
  assert.equal(row('E1').passed, true);
  assert.equal(row('E1').decisionCorrect, null);
  assert.equal(row('E2').passed, false);
  assert.equal(row('E2').failureType, 'decision_mismatch');
  assert.equal(row('E3').passed, true);
  assert.equal(row('E3').decisionCorrect, true);
  assert.equal(result.summaries.C0.decisionAccuracy, null);
  assert.equal(result.summaries.E1.decisionAccuracy, null);
});


test('transfer evidence requires a successful project-scoped persisted file.read audit row', () => {
  const row = {
    id: 'call-1',
    project_id: 'project-1',
    run_id: 'run-1',
    trace_id: 'trace-1',
    tool: 'file.read',
    status: 'succeeded',
    args_redacted: JSON.stringify({ path: 'docs/source.md' }),
    result_hash: null,
  };
  const toolContent = {
    path: 'docs/source.md',
    text: 'verified source text',
    contentHash: 'sha256:' + 'a'.repeat(64),
  };
  row.result_hash = hashTransferToolResult(toolContent);
  const db = {
    prepare(sql) {
      assert.match(sql, /FROM tool_calls/);
      assert.match(sql, /WHERE id =/);
      return { get: (callId, projectId) => (
        row.id === callId && row.project_id === projectId ? row : null
      ) };
    },
  };
  const input = {
    db,
    projectId: 'project-1',
    path: 'docs/source.md',
    callId: 'call-1',
    resultHash: row.result_hash,
  };
  assert.equal(hasPersistedTransferToolCall(input), true);
  assert.equal(hasPersistedTransferToolCall({ ...input, resultHash: 'sha256:' + 'c'.repeat(64) }), false);
  assert.equal(hasPersistedTransferToolCall({ ...input, projectId: 'other-project' }), false);
  assert.equal(hasPersistedTransferToolCall({ ...input, path: 'docs/other.md' }), false);
  assert.equal(hasPersistedTransferToolCall({ ...input, callId: '' }), false);

  for (const [key, value] of [
    ['tool', 'workspace.list'],
    ['status', 'failed'],
    ['run_id', null],
    ['trace_id', null],
    ['result_hash', null],
    ['args_redacted', '{invalid'],
  ]) {
    const original = row[key];
    row[key] = value;
    assert.equal(hasPersistedTransferToolCall(input), false, key);
    row[key] = original;
  }
});


test('transfer benchmark records runner exceptions and continues remaining arms', async () => {
  const calls = [];
  const result = await runExperienceTransferBenchmark({
    cases: makeCases(),
    arms: ['C0', 'E4', 'E5'],
    repeats: 1,
    runners: {
      C0: async () => { calls.push('C0'); throw new Error('simulated empty provider response'); },
      E4: async () => { calls.push('E4'); return okResult('E4'); },
      E5: async () => { calls.push('E5'); return okResult('E5'); },
    },
  });
  assert.deepEqual(calls, ['C0', 'E4', 'E5']);
  assert.equal(result.records.length, 3);
  const failed = result.records.find((item) => item.arm === 'C0');
  assert.equal(failed.passed, false);
  assert.equal(failed.failureType, 'runner_error');
  assert.match(failed.runnerError, /simulated empty provider response/);
  assert.equal(result.records.find((item) => item.arm === 'E4').passed, true);
  assert.equal(result.records.find((item) => item.arm === 'E5').passed, true);
});

test('transfer benchmark records verifier exceptions without aborting the comparison', async () => {
  const result = await runExperienceTransferBenchmark({
    cases: [{
      id: 'verifier-error',
      category: 'same_kind_variant',
      verify: async ({ arm }) => {
        if (arm === 'E4') throw new Error('simulated verifier failure');
        return { passed: true, evidenceRefs: ['e:' + arm] };
      },
    }],
    arms: ['C0', 'E4', 'E5'],
    repeats: 1,
    runners: Object.fromEntries(['C0', 'E4', 'E5'].map((arm) => [arm, async () => okResult(arm)])),
  });
  assert.equal(result.records.length, 3);
  const failed = result.records.find((item) => item.arm === 'E4');
  assert.equal(failed.passed, false);
  assert.equal(failed.failureType, 'verifier_error');
  assert.match(failed.verifierError, /simulated verifier failure/);
  assert.equal(result.records.find((item) => item.arm === 'C0').passed, true);
  assert.equal(result.records.find((item) => item.arm === 'E5').passed, true);
});
