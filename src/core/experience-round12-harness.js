import { performance } from 'node:perf_hooks';

export function extractRound12ToolEvidence(runResult = {}) {
  const capabilityResults = Array.isArray(runResult.experienceExecution?.steps)
    ? runResult.experienceExecution.steps.map((step) => step.toolResult).filter(Boolean)
    : [];
  const toolResults = capabilityResults.length
    ? capabilityResults
    : (Array.isArray(runResult.toolResults) ? runResult.toolResults : []);
  const evidence = [];
  for (const toolResult of toolResults) {
    const content = toolResult?.data?.content ?? toolResult?.content ?? null;
    const callId = toolResult?.callId ?? null;
    const evidenceRef = toolResult?.sourceRef
      ? String(toolResult.sourceRef)
      : (callId ? `tool_call:${callId}` : null);
    if (content && typeof content.path === 'string' && typeof content.text === 'string') {
      evidence.push({
        path: content.path,
        content: content.text,
        contentHash: content.contentHash ?? null,
        callId,
        evidenceRef,
      });
    }
    if (Array.isArray(content?.hits)) {
      for (const hit of content.hits) {
        if (typeof hit?.path !== 'string') continue;
        evidence.push({
          path: hit.path,
          content: hit.preview ?? '',
          contentHash: hit.contentHash ?? null,
          callId,
          evidenceRef,
        });
      }
    }
  }
  return evidence;
}

export const ROUND12_ARMS = Object.freeze([
  'C0',
  'C1',
  'T1',
  'T2',
  'T3',
  'CAPABILITY_ONLY',
]);

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function integer(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function summarizeRecords(records) {
  const arms = {};
  for (const arm of ROUND12_ARMS) {
    const items = records.filter((record) => record.arm === arm);
    const durations = items.map((item) => item.durationMs).sort((a, b) => a - b);
    const tokenCounts = items.map((item) => item.totalTokens);
    const mean = (values) => values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;
    const median = durations.length
      ? (durations.length % 2
        ? durations[(durations.length - 1) / 2]
        : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2)
      : 0;
    const taskAccuracyItems = items.filter((item) => typeof item.taskCorrect === 'boolean');
    const taskCorrectCount = taskAccuracyItems.filter((item) => item.taskCorrect).length;
    const experienceMatchItems = items.filter((item) => typeof item.experienceMatch === 'boolean');
    const experienceMatchCount = experienceMatchItems.filter((item) => item.experienceMatch).length;
    const executionCompleteCount = items.filter((item) => item.executionComplete === true).length;
    const strictPassCount = items.filter((item) => item.strictPass === true).length;
    arms[arm] = {
      trials: items.length,
      passed: items.filter((item) => item.passed).length,
      verifierPassRate: items.length ? items.filter((item) => item.passed).length / items.length : null,
      accuracy: taskAccuracyItems.length ? taskCorrectCount / taskAccuracyItems.length : null,
      executionComplete: executionCompleteCount,
      executionCompleteRate: items.length ? executionCompleteCount / items.length : null,
      strictPass: arm === 'C1' ? null : strictPassCount,
      strictPassRate: arm === 'C1' || !items.length ? null : strictPassCount / items.length,
      taskCorrect: taskCorrectCount,
      taskAccuracy: taskAccuracyItems.length ? taskCorrectCount / taskAccuracyItems.length : null,
      taskAccuracyTrials: taskAccuracyItems.length,
      experienceMatches: experienceMatchCount,
      experienceMatchTrials: experienceMatchItems.length,
      experienceMatchRate: experienceMatchItems.length ? experienceMatchCount / experienceMatchItems.length : null,
      medianDurationMs: median,
      meanDurationMs: mean(items.map((item) => item.durationMs)),
      meanTokens: mean(tokenCounts),
      meanModelCalls: mean(items.map((item) => item.modelCalls)),
      meanToolCalls: mean(items.map((item) => item.toolCalls)),
    };
  }
  return arms;
}

/**
 * Repeatable Round 12 arm runner. Correctness comes only from the fixture's
 * independent verifier and its evidence references, never the Agent's claim.
 */
export async function runRound12Harness({
  cases,
  runners,
  repeats = 3,
  baselineCommit,
  fixtureVersion,
  runId,
  expectedModel = null,
  now = () => new Date().toISOString(),
} = {}) {
  if (!Array.isArray(cases) || !cases.length) fail('ROUND12_CASES_REQUIRED', 'Round12 requires cases.');
  if (!runners || typeof runners !== 'object') fail('ROUND12_RUNNERS_REQUIRED', 'Round12 requires arm runners.');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    fail('ROUND12_REPEATS_INVALID', 'repeats must be 1..20.');
  }
  for (const arm of ROUND12_ARMS) {
    if (typeof runners[arm] !== 'function') fail('ROUND12_ARM_MISSING', `Missing runner: ${arm}`);
  }
  const caseIds = new Set();
  for (const item of cases) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || caseIds.has(item.id)) {
      fail('ROUND12_CASE_INVALID', 'Every case requires a unique id.');
    }
    caseIds.add(item.id);
    if (!/^D[1-5]$/.test(item.difficulty ?? '')) {
      fail('ROUND12_DIFFICULTY_INVALID', `Case ${item.id} must declare D1..D5.`);
    }
    if (!item.taskFingerprint || typeof item.verify !== 'function') {
      fail('ROUND12_CASE_INVALID', `Case ${item.id} requires taskFingerprint and independent verify().`);
    }
    if (!Array.isArray(item.goldExperienceIds)) {
      fail('ROUND12_CASE_INVALID', `Case ${item.id} requires goldExperienceIds.`);
    }
  }

  const records = [];
  for (const item of cases) {
    const runnerCase = Object.freeze({
      id: item.id,
      difficulty: item.difficulty,
      family: item.family ?? 'unspecified',
      task: item.task ?? null,
      taskFingerprint: item.taskFingerprint,
      taskContext: item.taskContext ?? null,
      maxHybridModelCalls: integer(item.maxHybridModelCalls, 1),
    });
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      for (const arm of ROUND12_ARMS) {
        const started = performance.now();
        const result = await runners[arm]({
          testCase: runnerCase,
          repeat,
          arm,
        });
        const durationMs = Math.max(0, performance.now() - started);
        if (!result || typeof result !== 'object') {
          fail('ROUND12_ARM_RESULT_INVALID', `${arm}/${item.id} returned no result object.`);
        }
        const modelCalls = integer(result.modelCalls);
        const toolCalls = integer(result.toolCalls);
        const usage = result.usage ?? {};
        const inputTokens = integer(usage.inputTokens);
        const outputTokens = integer(usage.outputTokens);
        const totalTokens = integer(usage.totalTokens, inputTokens + outputTokens);
        const servedModels = Array.isArray(result.servedModels)
          ? [...new Set(result.servedModels.filter((value) => typeof value === 'string' && value.trim()))]
          : (typeof result.modelId === 'string' && result.modelId.trim() ? [result.modelId] : []);
        const modelCallFailures = integer(result.modelCallFailures);
        const modelCallErrors = Array.isArray(result.modelCallErrors)
          ? result.modelCallErrors.filter((entry) => entry && typeof entry.message === 'string')
          : [];
        if (modelCallFailures > modelCalls) {
          fail('ROUND12_MODEL_CALL_ACCOUNTING_INVALID', `${arm}/${item.id} reported more failed model calls than attempted calls.`);
        }
        if (modelCalls > modelCallFailures && servedModels.length === 0) {
          fail('ROUND12_MODEL_ID_MISSING', `${arm}/${item.id} had successful model calls without served-model identity.`);
        }
        if (expectedModel && modelCalls > modelCallFailures && servedModels.some((served) => served !== expectedModel)) {
          fail('ROUND12_MODEL_IDENTITY_MISMATCH', `${arm}/${item.id} served a model other than the frozen ${expectedModel}.`);
        }
        if (arm === 'C1' && (modelCalls !== 0 || result.sideEffects !== false)) {
          fail('ROUND12_SHADOW_SIDE_EFFECT', 'C1 must be local-only and side-effect free.');
        }
        if (arm === 'T1' && modelCalls !== 0) {
          fail('ROUND12_DETERMINISTIC_MODEL_CALL', 'T1 must complete with zero model calls.');
        }
        if (arm === 'T2' && modelCalls > integer(item.maxHybridModelCalls, 1)) {
          fail('ROUND12_HYBRID_BUDGET_EXCEEDED', `T2 exceeded the model-call budget for ${item.id}.`);
        }
        if (arm === 'T3' && modelCalls < 1) {
          fail('ROUND12_FULL_MODEL_CONTROL_INVALID', 'T3 must exercise the full-model control.');
        }
        const experienceIdsUsed = Array.isArray(result.experienceIdsUsed)
          ? result.experienceIdsUsed.filter((id) => typeof id === 'string' && id.trim())
          : null;
        if (['C0', 'CAPABILITY_ONLY'].includes(arm)
          && (!experienceIdsUsed || experienceIdsUsed.length)) {
          fail('ROUND12_CONTROL_CONTAMINATED', `${arm} must explicitly prove zero Experience usage.`);
        }
        if (['T1', 'T2', 'T3'].includes(arm) && !experienceIdsUsed) {
          fail('ROUND12_TREATMENT_ATTRIBUTION_MISSING', `${arm} must report an Experience ID array, including an empty array when none was used.`);
        }
        const executionStatus = result.status ?? null;
        const terminationReason = result.terminationReason ?? null;
        const toolFailureCount = integer(result.toolFailures ?? result.diagnostics?.toolFailures ?? result.diagnostics?.agent?.toolFailures);
        // A correct answer is not a completed Agent workflow. Only an explicit
        // succeeded status with no tool failures or partial/failure termination counts complete.
        const executionComplete = executionStatus === 'succeeded'
          && toolFailureCount === 0
          && !['max_tokens', 'tool_failure', 'bounded_model_failed', 'agent_runtime_failed', 'max_steps', 'aborted'].includes(terminationReason);
        const assessment = await item.verify({
          arm,
          result,
          repeat,
          testCase: item,
        });
        if (!assessment || typeof assessment.passed !== 'boolean'
          || !Array.isArray(assessment.evidenceRefs) || !assessment.evidenceRefs.length) {
          fail('ROUND12_VERIFIER_INVALID', `Independent verifier for ${item.id}/${arm} must return passed and evidenceRefs.`);
        }
        if (arm === 'C1'
          && (!assessment.matchMetrics
            || !Number.isFinite(Number(assessment.matchMetrics.recallAtK))
            || !Number.isFinite(Number(assessment.matchMetrics.precisionAtK)))) {
          fail('ROUND12_MATCH_METRICS_MISSING', 'C1 requires independently computed Recall@K and Precision@K.');
        }
        const taskCorrect = typeof assessment.taskCorrect === 'boolean'
          ? assessment.taskCorrect
          : (arm === 'C1' ? null : assessment.passed);
        const experienceMatch = typeof assessment.experienceMatch === 'boolean' ? assessment.experienceMatch : null;
        const experienceMatchRequired = ['T1', 'T2', 'T3'].includes(arm);
        const strictPass = arm !== 'C1'
          && assessment.passed === true
          && executionComplete
          && taskCorrect === true
          && (!experienceMatchRequired || experienceMatch === true);
        records.push({
          caseId: item.id,
          difficulty: item.difficulty,
          family: item.family ?? 'unspecified',
          arm,
          repeat,
          passed: assessment.passed,
          verifierPassed: assessment.passed,
          taskCorrect,
          experienceMatch,
          executionComplete,
          toolFailureCount,
          strictPass,
          verificationEvidenceRefs: assessment.evidenceRefs,
          durationMs: Number(durationMs.toFixed(3)),
          modelCalls,
          modelCallFailures,
          modelCallErrors,
          toolCalls,
          inputTokens,
          outputTokens,
          totalTokens,
          servedModels,
          matchMetrics: assessment.matchMetrics ?? null,
          experienceIdsUsed,
          experienceRetrievalDiagnostics: result.experienceRetrievalDiagnostics ?? null,
          treatmentApplied: ['T1', 'T2', 'T3'].includes(arm) ? experienceIdsUsed.length > 0 : false,
          terminationReason,
          executionStatus,
          executionComplete,
          toolFailureCount,
          strictPass,
          executionError: typeof result.text === 'string' && result.status === 'failed' ? result.text : null,
          diagnostics: {
            verification: {
              passed: assessment.passed,
              verifierPassed: assessment.passed,
              taskCorrect,
              experienceMatch,
              executionComplete,
              toolFailureCount,
              strictPass,
              missingPaths: assessment.missingPaths ?? [],
              missingSymbols: assessment.missingSymbols ?? [],
              missingAnswerTerms: assessment.missingAnswerTerms ?? [],
              reason: assessment.reason ?? null,
            },
            agent: result.diagnostics ?? null,
            failedAnswerExcerpt: assessment.passed
              ? null
              : String(result.text ?? result.answer ?? '').slice(0, 1600),
          },
        });
      }
    }
  }
  return {
    schemaVersion: 1,
    runId: runId ?? `round12:${now()}`,
    createdAt: now(),
    baselineCommit: baselineCommit ?? null,
    fixtureVersion: fixtureVersion ?? null,
    expectedModel: expectedModel ?? null,
    repeats,
    caseIds: [...caseIds],
    arms: [...ROUND12_ARMS],
    records,
    summary: summarizeRecords(records),
  };
}
