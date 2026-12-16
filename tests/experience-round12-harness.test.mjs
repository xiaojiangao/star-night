import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ROUND12_ARMS,
  extractRound12ToolEvidence,
  runRound12Harness,
} from '../src/core/experience-round12-harness.js';

const cases = [{
  id: 'spreadsheet-repair-D2',
  difficulty: 'D2',
  family: 'spreadsheet',
  taskFingerprint: { target: ['repair total formula'] },
  goldExperienceIds: ['exp-repair'],
  verify: async ({ arm, result }) => ({
    passed: result.correct === true,
    taskCorrect: result.correct === true,
    evidenceRefs: [`independent:${arm}:spreadsheet-repair-D2`],
    matchMetrics: arm === 'C1' ? { recallAtK: 1, precisionAtK: 1 } : null,
  }),
}];

function runners(overrides = {}) {
  const defaults = Object.fromEntries(ROUND12_ARMS.map((arm) => [arm, async () => ({
    correct: true,
    modelCalls: arm === 'T3' ? 1 : 0,
    toolCalls: arm === 'T1' || arm === 'T2' || arm === 'CAPABILITY_ONLY' ? 1 : 0,
    sideEffects: arm === 'C1' ? false : undefined,
    experienceIdsUsed: ['T1', 'T2', 'T3'].includes(arm) ? ['exp-repair'] : [],
    modelId: arm === 'T3' ? 'deepseek-flash' : null,
    usage: { inputTokens: arm === 'T3' ? 100 : 0, outputTokens: arm === 'T3' ? 20 : 0 },
  })]));
  return { ...defaults, ...overrides };
}

test('persists independent verifier failure dimensions and agent tool failure diagnostics', async () => {
  const result = await runRound12Harness({
    cases: [{
      ...cases[0],
      verify: async ({ arm }) => ({
        passed: false,
        evidenceRefs: ['independent:failed'],
        missingPaths: ['src/core/target.js'],
        missingSymbols: ['targetSymbol'],
        missingAnswerTerms: ['targetSymbol'],
        matchMetrics: arm === 'C1' ? { recallAtK: 0, precisionAtK: 0 } : null,
      }),
    }],
    runners: runners({
      T3: async () => ({
        status: 'partial',
        modelCalls: 1,
        servedModels: ['deepseek-flash'],
        experienceIdsUsed: ['exp-repair'],
        experienceRetrievalDiagnostics: { lexicalCandidateIds: ['exp-repair'], fingerprintMatchedIds: ['exp-repair'], presentedIds: ['exp-repair'] },
        toolCalls: 2,
        toolFailures: 1,
        terminationReason: 'tool_failure',
        diagnostics: {
          agentStatus: 'partial',
          terminationReason: 'tool_failure',
          toolFailures: 1,
          failedToolResults: [{
            tool: 'file.read',
            status: 'failed',
            error: { code: 'READ_FAILED', message: 'fixture failure' },
          }],
        },
        text: 'partial answer for diagnosis',
        usage: { inputTokens: 10, outputTokens: 5 },
      }),
    }),
    expectedModel: 'deepseek-flash',
  });
  const record = result.records.find((item) => item.arm === 'T3');
  assert.equal(record.passed, false);
  assert.equal(record.executionComplete, false);
  assert.equal(record.strictPass, false);
  assert.deepEqual(record.diagnostics.verification.missingPaths, ['src/core/target.js']);
  assert.deepEqual(record.diagnostics.verification.missingSymbols, ['targetSymbol']);
  assert.deepEqual(record.diagnostics.verification.missingAnswerTerms, ['targetSymbol']);
  assert.deepEqual(record.experienceRetrievalDiagnostics, { lexicalCandidateIds: ['exp-repair'], fingerprintMatchedIds: ['exp-repair'], presentedIds: ['exp-repair'] });
  assert.equal(record.diagnostics.agent.terminationReason, 'tool_failure');
  assert.equal(record.diagnostics.agent.failedToolResults[0].error.code, 'READ_FAILED');
  assert.equal(record.diagnostics.failedAnswerExcerpt, 'partial answer for diagnosis');
});

test('runs all six arms repeatedly and produces auditable metrics', async () => {
  const result = await runRound12Harness({
    cases,
    runners: runners(),
    repeats: 2,
    baselineCommit: 'abc123',
    fixtureVersion: 'fixture-v1',
    runId: 'round12-test-1',
    expectedModel: 'deepseek-flash',
  });
  assert.equal(result.records.length, 12);
  assert.equal(result.expectedModel, 'deepseek-flash');
  assert.deepEqual(result.arms, [...ROUND12_ARMS]);
  assert.equal(result.summary.T1.accuracy, 1);
  assert.equal(result.summary.T1.taskAccuracy, 1);
  assert.equal(result.summary.C1.taskAccuracy, null);
  assert.equal(result.summary.C1.taskAccuracyTrials, 0);
  assert.equal(result.summary.T3.meanTokens, 120);
  assert.equal(result.records[0].verificationEvidenceRefs.length, 1);
});

test('rejects model calls in C1 and T1 and contaminated controls', async () => {
  await assert.rejects(
    () => runRound12Harness({
      cases,
      runners: runners({
        C1: async () => ({ modelCalls: 1, modelId: 'unexpected-model', sideEffects: false }),
      }),
    }),
    (error) => error.code === 'ROUND12_SHADOW_SIDE_EFFECT',
  );
  await assert.rejects(
    () => runRound12Harness({
      cases,
      runners: runners({
        T1: async () => ({ modelCalls: 1, modelId: 'unexpected-model' }),
      }),
    }),
    (error) => error.code === 'ROUND12_DETERMINISTIC_MODEL_CALL',
  );
  await assert.rejects(
    () => runRound12Harness({
      cases,
      runners: runners({
        C0: async () => ({ modelCalls: 0, experienceIdsUsed: ['exp-repair'] }),
      }),
    }),
    (error) => error.code === 'ROUND12_CONTROL_CONTAMINATED',
  );
});

test('requires served-model identity, bounded hybrid calls and independent evidence', async () => {
  await assert.rejects(
    () => runRound12Harness({
      cases,
      runners: runners({
        T3: async () => ({ modelCalls: 1, usage: { inputTokens: 10, outputTokens: 5 } }),
      }),
    }),
    (error) => error.code === 'ROUND12_MODEL_ID_MISSING',
  );
  await assert.rejects(
    () => runRound12Harness({
      cases: [{ ...cases[0], maxHybridModelCalls: 0 }],
      runners: runners({
        T2: async () => ({ modelCalls: 1, modelId: 'deepseek-flash', experienceIdsUsed: ['exp-repair'] }),
      }),
    }),
    (error) => error.code === 'ROUND12_HYBRID_BUDGET_EXCEEDED',
  );
  await assert.rejects(
    () => runRound12Harness({
      cases: [{ ...cases[0], verify: async () => ({ passed: true, evidenceRefs: [] }) }],
      runners: runners(),
    }),
    (error) => error.code === 'ROUND12_VERIFIER_INVALID',
  );
});

test('requires unique labelled D1-D5 cases and all control arms', async () => {
  await assert.rejects(
    () => runRound12Harness({
      cases: [{ ...cases[0], difficulty: 'easy' }],
      runners: runners(),
    }),
    (error) => error.code === 'ROUND12_DIFFICULTY_INVALID',
  );
  await assert.rejects(
    () => runRound12Harness({ cases, runners: { C0: async () => ({}) } }),
    (error) => error.code === 'ROUND12_ARM_MISSING',
  );
});

test('arm runners cannot access gold labels or independent verifier functions', async () => {
  let checked = false;
  await runRound12Harness({
    cases,
    runners: runners({
      C0: async ({ testCase }) => {
        checked = true;
        assert.equal(Object.hasOwn(testCase, 'goldExperienceIds'), false);
        assert.equal(Object.hasOwn(testCase, 'verify'), false);
        assert.equal(Object.hasOwn(testCase, 'fixtureRefs'), false);
        return {
          correct: true,
          modelCalls: 0,
          toolCalls: 0,
          experienceIdsUsed: [],
        };
      },
    }),
  });
  assert.equal(checked, true);
});

test('extracts source evidence from both model tool loops and Capability EEP results', () => {
  const result = extractRound12ToolEvidence({
    toolResults: [
      {
        callId: 'call-search',
        sourceRef: 'workspace:search',
        data: { content: { hits: [{ path: 'src/core/agent-runtime.js', preview: 'class AgentRuntime {}' }] } },
      },
      {
        callId: 'call-read',
        data: { content: { path: 'src/core/agent-runtime.js', text: 'export class AgentRuntime {}', contentHash: 'sha256:abc' } },
      },
    ],
  });
  assert.equal(result.length, 2);
  assert.equal(result[0].path, 'src/core/agent-runtime.js');
  assert.match(result[0].content, /AgentRuntime/);
  assert.equal(result[1].contentHash, 'sha256:abc');

  const capability = extractRound12ToolEvidence({
    experienceExecution: {
      steps: [{
        toolResult: {
          callId: 'call-eep',
          data: { content: { path: 'src/core/capability-runtime.js', text: 'bindArguments()' } },
        },
      }],
    },
  });
  assert.equal(capability.length, 1);
  assert.equal(capability[0].path, 'src/core/capability-runtime.js');
});


test('rejects any arm that serves a model outside the frozen experiment identity', async () => {
  await assert.rejects(
    () => runRound12Harness({
      cases,
      runners: runners({
        T3: async () => ({
          modelCalls: 1,
          modelId: 'deepseek-v4-pro',
          experienceIdsUsed: ['exp-repair'],
        }),
      }),
      expectedModel: 'deepseek-flash',
    }),
    (error) => error.code === 'ROUND12_MODEL_IDENTITY_MISMATCH',
  );
});


test('records failed bounded model calls without requiring a served-model identity', async () => {
  const result = await runRound12Harness({
    cases,
    runners: runners({
      T2: async () => ({
        status: 'failed',
        correct: false,
        modelCalls: 1,
        modelCallFailures: 1,
        modelCallErrors: [{
          stepId: 'read',
          code: 'ROUND12_BOUNDED_MODEL_INVALID_JSON',
          message: 'Bounded model returned invalid JSON path selection.',
        }],
        servedModels: [],
        experienceIdsUsed: ['exp-repair'],
        text: 'Bounded model subtask failed: Bounded model returned invalid JSON path selection.',
        terminationReason: 'bounded_model_failed',
        usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      }),
    }),
    expectedModel: 'deepseek-flash',
  });
  const record = result.records.find((item) => item.arm === 'T2');
  assert.equal(record.modelCalls, 1);
  assert.equal(record.modelCallFailures, 1);
  assert.deepEqual(record.servedModels, []);
  assert.equal(record.modelCallErrors[0].code, 'ROUND12_BOUNDED_MODEL_INVALID_JSON');
  assert.equal(record.executionStatus, 'failed');
  assert.match(record.executionError, /invalid JSON/);
  assert.equal(record.passed, false);
});

test('does not count a correct answer as strict success when execution is partial or token-limited', async () => {
  const result = await runRound12Harness({
    cases: [{ ...cases[0], verify: async ({ arm }) => ({
      passed: true,
      taskCorrect: true,
      experienceMatch: ['T1', 'T2', 'T3'].includes(arm) ? true : null,
      evidenceRefs: [`independent:${arm}:correct-answer`],
      matchMetrics: arm === 'C1' ? { recallAtK: 1, precisionAtK: 1 } : null,
    }) }],
    runners: runners({
      T3: async () => ({ status: 'partial', terminationReason: 'max_tokens', modelCalls: 1,
        servedModels: ['deepseek-flash'], experienceIdsUsed: ['exp-repair'],
        usage: { inputTokens: 10, outputTokens: 64 } }),
    }),
    expectedModel: 'deepseek-flash',
  });
  const record = result.records.find((item) => item.arm === 'T3');
  assert.equal(record.passed, true, 'legacy verifier result remains separately visible');
  assert.equal(record.taskCorrect, true);
  assert.equal(record.executionComplete, false);
  assert.equal(record.strictPass, false);
  assert.equal(result.summary.T3.strictPass, 0);
  assert.equal(result.summary.T3.executionComplete, 0);
  assert.equal(result.summary.C1.strictPass, null);
  assert.equal(result.summary.T3.accuracy, 1);
});

test('a succeeded status with any tool failure is not execution-complete', async () => {
  const result = await runRound12Harness({
    cases: [{ ...cases[0], verify: async ({ arm }) => ({
      passed: true, taskCorrect: true,
      experienceMatch: ['T1', 'T2', 'T3'].includes(arm) ? true : null,
      evidenceRefs: [`independent:${arm}:correct`],
      matchMetrics: arm === 'C1' ? { recallAtK: 1, precisionAtK: 1 } : null,
    }) }],
    runners: runners({
      T3: async () => ({
        status: 'succeeded', terminationReason: 'completed', toolFailures: 1,
        diagnostics: { toolFailures: 1 }, modelCalls: 1,
        servedModels: ['deepseek-flash'], experienceIdsUsed: ['exp-repair'],
      }),
    }),
    expectedModel: 'deepseek-flash',
  });
  const record = result.records.find((item) => item.arm === 'T3');
  assert.equal(record.taskCorrect, true);
  assert.equal(record.executionStatus, 'succeeded');
  assert.equal(record.toolFailureCount, 1);
  assert.equal(record.executionComplete, false);
  assert.equal(record.strictPass, false);
});

test('does not treat a verifier pass without an explicit task-correct result as strict success', async () => {
  const result = await runRound12Harness({
    cases: [{ ...cases[0], verify: async ({ arm }) => ({
      passed: true,
      evidenceRefs: [`independent:${arm}:verifier-pass`],
      experienceMatch: ['T1', 'T2', 'T3'].includes(arm) ? true : null,
      matchMetrics: arm === 'C1' ? { recallAtK: 1, precisionAtK: 1 } : null,
    }) }],
    runners: runners(Object.fromEntries(ROUND12_ARMS.map((arm) => [arm, async () => ({
      status: 'succeeded', correct: true, modelCalls: arm === 'T3' ? 1 : 0,
      servedModels: arm === 'T3' ? ['deepseek-flash'] : [],
      experienceIdsUsed: ['T1', 'T2', 'T3'].includes(arm) ? ['exp-repair'] : [],
      sideEffects: arm === 'C1' ? false : undefined,
      toolFailures: 0,
    })]))),
    expectedModel: 'deepseek-flash',
  });
  assert.equal(result.summary.T3.verifierPassRate, 1);
  assert.equal(result.summary.T3.accuracy, null);
  assert.equal(result.summary.T3.strictPass, 0);
});
