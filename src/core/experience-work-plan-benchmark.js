import { performance } from 'node:perf_hooks';

export const WORK_PLAN_ARMS = Object.freeze(['C0_FULL_AGENT', 'E1_EXPERIENCE_RUNTIME']);

function integer(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Matched baseline/treatment benchmark for the first Experience-driven Runtime
 * phase. Independent task verifiers are the sole correctness authority.
 */
export function calculateDifficultyBenefit(byDifficulty = {}) {
  const levels = ['D1', 'D2', 'D3', 'D4', 'D5'];
  const benefit = levels.map((difficulty, index) => {
    const c0 = byDifficulty[difficulty]?.C0_FULL_AGENT ?? {};
    const e1 = byDifficulty[difficulty]?.E1_EXPERIENCE_RUNTIME ?? {};
    const delta = (left, right) => (
      left != null && right != null
        && Number.isFinite(Number(left)) && Number.isFinite(Number(right))
        ? Number(left) - Number(right)
        : null
    );
    return {
      difficulty,
      level: index + 1,
      strictPassDelta: delta(e1.strictPassRate, c0.strictPassRate) == null
        ? null
        : Number(e1.strictPassRate) - Number(c0.strictPassRate),
      tokenSavings: delta(c0.meanTokens, e1.meanTokens),
      inputTokenSavings: delta(c0.meanInputTokens, e1.meanInputTokens),
      outputTokenSavings: delta(c0.meanOutputTokens, e1.meanOutputTokens),
      timeSavingsMs: delta(c0.medianDurationMs, e1.medianDurationMs),
      modelCallSavings: delta(c0.meanModelCalls, e1.meanModelCalls),
      toolCallSavings: delta(c0.meanToolCalls, e1.meanToolCalls),
    };
  });
  const slope = (field) => {
    const points = benefit
      .filter((item) => Number.isFinite(item[field]))
      .map((item) => ({ x: item.level, y: item[field] }));
    if (points.length < 2) return null;
    const meanX = points.reduce((sum, item) => sum + item.x, 0) / points.length;
    const meanY = points.reduce((sum, item) => sum + item.y, 0) / points.length;
    const numerator = points.reduce((sum, item) => sum + (item.x - meanX) * (item.y - meanY), 0);
    const denominator = points.reduce((sum, item) => sum + ((item.x - meanX) ** 2), 0);
    return denominator ? numerator / denominator : null;
  };
  const trend = {
    tokenSavingsSlope: slope('tokenSavings'),
    inputTokenSavingsSlope: slope('inputTokenSavings'),
    outputTokenSavingsSlope: slope('outputTokenSavings'),
    timeSavingsSlopeMs: slope('timeSavingsMs'),
    modelCallSavingsSlope: slope('modelCallSavings'),
    toolCallSavingsSlope: slope('toolCallSavings'),
  };
  return {
    byDifficulty: benefit,
    trend,
    savingsGrowWithDifficulty: (
      Number.isFinite(trend.tokenSavingsSlope)
      && trend.tokenSavingsSlope > 0
      && Number.isFinite(trend.timeSavingsSlopeMs)
      && trend.timeSavingsSlopeMs > 0
    ),
  };
}

/**
 * Attach only independently verified seed Episode read evidence to benchmark
 * Experience steps. Production WorkPlan binding requires an abstract
 * Capability plus successful tool-call provenance on each step.
 */
export function bindVerifiedReadEvidenceToSteps({ steps, expected, evidence } = {}) {
  if (!Array.isArray(steps) || !Array.isArray(expected) || !Array.isArray(evidence)
    || !steps.length || steps.length !== expected.length) {
    throw Object.assign(new Error('WORK_PLAN_SEED_STEP_EVIDENCE_INVALID'), {
      code: 'WORK_PLAN_SEED_STEP_EVIDENCE_INVALID',
    });
  }
  const evidenceByPath = new Map();
  for (const item of evidence) {
    if (typeof item?.path === 'string' && item.path.trim()) {
      if (evidenceByPath.has(item.path)) {
        throw Object.assign(new Error('WORK_PLAN_SEED_EVIDENCE_PATH_DUPLICATE:' + item.path), {
          code: 'WORK_PLAN_SEED_EVIDENCE_PATH_DUPLICATE',
        });
      }
      evidenceByPath.set(item.path, item);
    }
  }
  return steps.map((step, index) => {
    const source = expected[index];
    const row = evidenceByPath.get(source?.path);
    const callIds = [...new Set((Array.isArray(row?.toolCallIds) ? row.toolCallIds : [])
      .filter((id) => typeof id === 'string' && id.trim()))];
    if (!step || typeof step !== 'object' || Array.isArray(step)
      || typeof source?.path !== 'string' || !source.path.trim()
      || row?.readSucceeded !== true
      || row?.contentHashConsistent !== true
      || typeof row?.contentHash !== 'string' || !row.contentHash.trim()
      || row?.readContainsRequiredTerms !== true
      || !callIds.length) {
      throw Object.assign(new Error('WORK_PLAN_SEED_EVIDENCE_INCOMPLETE:' + String(source?.path ?? index)), {
        code: 'WORK_PLAN_SEED_EVIDENCE_INCOMPLETE',
      });
    }
    return {
      ...step,
      capability: 'repository.read',
      evidenceRefs: callIds.map((id) => 'tool_call:' + id),
    };
  });
}

export async function runWorkPlanBenchmark({
  cases,
  runners,
  repeats = 3,
  baselineCommit,
  fixtureVersion,
  runId,
  now = () => new Date().toISOString(),
} = {}) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('WORK_PLAN_CASES_REQUIRED');
  if (!runners || WORK_PLAN_ARMS.some((arm) => typeof runners[arm] !== 'function')) {
    throw new Error('WORK_PLAN_RUNNERS_REQUIRED');
  }
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new Error('WORK_PLAN_REPEATS_INVALID');
  const ids = new Set();
  for (const item of cases) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)) {
      throw new Error('WORK_PLAN_CASE_ID_INVALID');
    }
    ids.add(item.id);
    if (!/^D[1-5]$/.test(item.difficulty ?? '') || typeof item.verify !== 'function') {
      throw new Error(`WORK_PLAN_CASE_INVALID:${item.id}`);
    }
  }
  const records = [];
  for (const [caseIndex, item] of cases.entries()) {
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      const pairIndex = caseIndex * repeats + (repeat - 1);
      const orderedArms = pairIndex % 2 === 0
        ? [...WORK_PLAN_ARMS]
        : [...WORK_PLAN_ARMS].reverse();
      for (const [armPositionIndex, arm] of orderedArms.entries()) {
        const started = performance.now();
        const result = await runners[arm]({ testCase: item, repeat, arm });
        const durationMs = Number((performance.now() - started).toFixed(3));
        if (!result || typeof result !== 'object') throw new Error('WORK_PLAN_RESULT_INVALID');
        const modelCalls = integer(result.modelCalls);
        const servedModels = Array.isArray(result.servedModels)
          ? result.servedModels.filter((value) => typeof value === 'string' && value.trim())
          : [];
        if (modelCalls > 0 && !servedModels.length) throw new Error('WORK_PLAN_SERVED_MODEL_MISSING');
        const experienceIdsUsed = Array.isArray(result.experienceIdsUsed)
          ? result.experienceIdsUsed.filter((value) => typeof value === 'string' && value.trim())
          : [];
        if (arm === 'C0_FULL_AGENT' && experienceIdsUsed.length) {
          throw new Error('WORK_PLAN_CONTROL_CONTAMINATED');
        }
        if (arm === 'E1_EXPERIENCE_RUNTIME' && result.planUsed === true && !experienceIdsUsed.length) {
          throw new Error('WORK_PLAN_TREATMENT_ATTRIBUTION_MISSING');
        }
        const verification = await item.verify({ arm, result, repeat, testCase: item });
        if (!verification || typeof verification.passed !== 'boolean'
          || !Array.isArray(verification.evidenceRefs)
          || (verification.passed && !verification.evidenceRefs.length)) {
          throw new Error('WORK_PLAN_INDEPENDENT_VERIFIER_INVALID');
        }
        const inputTokens = integer(result.usage?.inputTokens);
        const outputTokens = integer(result.usage?.outputTokens);
        records.push({
          caseId: item.id,
          difficulty: item.difficulty,
          family: item.family ?? 'unspecified',
          arm,
          repeat,
          armOrder: [...orderedArms],
          armPosition: armPositionIndex + 1,
          passed: verification.passed,
          failureType: verification.failureType ?? null,
          failureDetails: verification.failureDetails ?? null,
          evidenceRefs: verification.evidenceRefs,
          evidence: Array.isArray(verification.evidence) ? verification.evidence : [],
          durationMs,
          modelCalls,
          toolCalls: integer(result.toolCalls),
          inputTokens,
          outputTokens,
          totalTokens: integer(result.usage?.totalTokens) || inputTokens + outputTokens,
          planUsed: result.planUsed === true,
          planSteps: integer(result.planSteps),
          experienceIdsUsed,
          servedModels,
          retries: integer(result.retries),
        });
      }
    }
  }
  const summarize = (rows) => {
    const summaries = {};
    for (const arm of WORK_PLAN_ARMS) {
      const armRows = rows.filter((item) => item.arm === arm);
      const failureTypes = {};
      for (const item of armRows.filter((row) => !row.passed)) {
        const key = item.failureType || 'unclassified';
        failureTypes[key] = (failureTypes[key] || 0) + 1;
      }
      summaries[arm] = {
        trials: armRows.length,
        passed: armRows.filter((item) => item.passed).length,
        strictPassRate: armRows.length
          ? armRows.filter((item) => item.passed).length / armRows.length
          : 0,
        failureTypes,
        medianDurationMs: median(armRows.map((item) => item.durationMs)),
        meanTokens: mean(armRows.map((item) => item.totalTokens)),
        meanInputTokens: mean(armRows.map((item) => item.inputTokens)),
        meanOutputTokens: mean(armRows.map((item) => item.outputTokens)),
        meanModelCalls: mean(armRows.map((item) => item.modelCalls)),
        meanToolCalls: mean(armRows.map((item) => item.toolCalls)),
        meanRetries: mean(armRows.map((item) => item.retries)),
        planUseRate: armRows.length
          ? armRows.filter((item) => item.planUsed).length / armRows.length
          : 0,
      };
    }
    const byDifficulty = {};
    for (const difficulty of ['D1', 'D2', 'D3', 'D4', 'D5']) {
      byDifficulty[difficulty] = {};
      for (const arm of WORK_PLAN_ARMS) {
        const armRows = rows.filter((item) => item.difficulty === difficulty && item.arm === arm);
        const failureTypes = {};
        for (const item of armRows.filter((row) => !row.passed)) {
          const key = item.failureType || 'unclassified';
          failureTypes[key] = (failureTypes[key] || 0) + 1;
        }
        byDifficulty[difficulty][arm] = {
          trials: armRows.length,
          strictPassRate: armRows.length
            ? armRows.filter((item) => item.passed).length / armRows.length
            : null,
          failureTypes,
          medianDurationMs: median(armRows.map((item) => item.durationMs)),
          meanTokens: mean(armRows.map((item) => item.totalTokens)),
          meanInputTokens: mean(armRows.map((item) => item.inputTokens)),
          meanOutputTokens: mean(armRows.map((item) => item.outputTokens)),
          meanModelCalls: mean(armRows.map((item) => item.modelCalls)),
          meanToolCalls: mean(armRows.map((item) => item.toolCalls)),
          meanRetries: mean(armRows.map((item) => item.retries)),
        };
      }
    }
    return {
      summaries,
      byDifficulty,
      difficultyBenefit: calculateDifficultyBenefit(byDifficulty),
    };
  };
  const { summaries, byDifficulty, difficultyBenefit } = summarize(records);
  const familyNames = [...new Set(records.map((item) => item.family))];
  const byFamily = Object.fromEntries(familyNames.map((family) => {
    const familyRows = records.filter((item) => item.family === family);
    return [family, { ...summarize(familyRows), records: familyRows }];
  }));
  return {
    schemaVersion: 1,
    runId: runId ?? `work-plan-${Date.now()}`,
    generatedAt: now(),
    baselineCommit: baselineCommit ?? null,
    fixtureVersion: fixtureVersion ?? null,
    repeats,
    executionOrderStrategy: 'alternating_per_case_repeat',
    cases: cases.map(({ id, difficulty, family = 'unspecified' }) => ({ id, difficulty, family })),
    summaries,
    byDifficulty,
    difficultyBenefit,
    byFamily,
    records,
    acceptance: {
      qualityGatePassed: summaries.E1_EXPERIENCE_RUNTIME.strictPassRate
        >= summaries.C0_FULL_AGENT.strictPassRate,
      difficultyBenefitsGrow: difficultyBenefit.savingsGrowWithDifficulty,
      efficiencyImproved: summaries.E1_EXPERIENCE_RUNTIME.meanTokens
        < summaries.C0_FULL_AGENT.meanTokens
        && summaries.E1_EXPERIENCE_RUNTIME.medianDurationMs
          < summaries.C0_FULL_AGENT.medianDurationMs,
    },
  };
}
