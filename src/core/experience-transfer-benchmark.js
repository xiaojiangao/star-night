import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

export const TRANSFER_ARMS = Object.freeze(['C0', 'E1', 'E2', 'E3', 'E4', 'E5']);
const DEFAULT_TRANSFER_ARMS = Object.freeze(['C0', 'E1', 'E2']);
export const TRANSFER_CATEGORIES = Object.freeze([
  'direct_reuse',
  'adapt_transfer',
  'same_kind_variant',
  'cross_scenario_transfer',
  'negative_transfer_trap',
  'recovery',
]);

export function hashTransferToolResult(content) {
  return 'sha256:' + createHash('sha256').update(JSON.stringify(content ?? null)).digest('hex');
}

export function hasVerifiedTransferReadReceipt(read) {
  return Boolean(read
    && typeof read.text === 'string'
    && typeof read.contentHash === 'string'
    && /^sha256:[a-f0-9]{64}$/i.test(read.contentHash)
    && typeof read.callId === 'string'
    && read.callId.trim());
}

export function hasPersistedTransferToolCall({ db, projectId, path, callId, resultHash } = {}) {
  if (!db || typeof db.prepare !== 'function'
    || typeof projectId !== 'string' || !projectId.trim()
    || typeof path !== 'string' || !path.trim()
    || typeof callId !== 'string' || !callId.trim()
    || typeof resultHash !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(resultHash)) return false;
  let row;
  try {
    row = db.prepare(`
      SELECT id, project_id, run_id, trace_id, tool, status, args_redacted, result_hash
      FROM tool_calls
      WHERE id = ? AND project_id = ?
      LIMIT 1
    `).get(callId, projectId);
  } catch {
    return false;
  }
  if (!row
    || row.id !== callId
    || row.project_id !== projectId
    || row.tool !== 'file.read'
    || row.status !== 'succeeded'
    || typeof row.run_id !== 'string' || !row.run_id.trim()
    || typeof row.trace_id !== 'string' || !row.trace_id.trim()
    || typeof row.result_hash !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(row.result_hash)
    || row.result_hash !== resultHash) return false;
  let args;
  try {
    args = JSON.parse(row.args_redacted ?? '{}');
  } catch {
    return false;
  }
  return args?.path === path;
}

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

function summarizeRows(rows, arms) {
  const summaries = {};
  for (const arm of arms) {
    const armRows = rows.filter((item) => item.arm === arm);
    const failureTypes = {};
    const experienceDecisions = {};
    const decisions = {};
    for (const item of armRows) {
      if (!item.passed) {
        const key = item.failureType || 'unclassified';
        failureTypes[key] = (failureTypes[key] || 0) + 1;
      }
      const decision = item.experienceDecision || 'none';
      experienceDecisions[decision] = (experienceDecisions[decision] || 0) + 1;
      if (typeof item.decision === 'string' && item.decision) {
        decisions[item.decision] = (decisions[item.decision] || 0) + 1;
      }
    }
    const judgedRows = armRows.filter((item) => item.decisionCorrect != null);
    const decisionAccuracy = judgedRows.length
      ? judgedRows.filter((item) => item.decisionCorrect === true).length / judgedRows.length
      : null;
    summaries[arm] = {
      trials: armRows.length,
      passed: armRows.filter((item) => item.passed).length,
      strictPassRate: armRows.length
        ? armRows.filter((item) => item.passed).length / armRows.length
        : 0,
      failureTypes,
      experienceDecisions,
      decisions,
      decisionAccuracy,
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
  return summaries;
}

export async function runExperienceTransferBenchmark({
  cases,
  runners,
  arms = DEFAULT_TRANSFER_ARMS,
  repeats = 3,
  baselineCommit,
  fixtureVersion,
  runId,
  now = () => new Date().toISOString(),
} = {}) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('TRANSFER_CASES_REQUIRED');
  const selectedArms = Array.isArray(arms) ? [...new Set(arms)] : [];
  if (!selectedArms.length || selectedArms.some((arm) => !TRANSFER_ARMS.includes(arm))
    || !runners || selectedArms.some((arm) => typeof runners[arm] !== 'function')) {
    throw new Error('TRANSFER_RUNNERS_REQUIRED');
  }
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    throw new Error('TRANSFER_REPEATS_INVALID');
  }
  const ids = new Set();
  for (const item of cases) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)) {
      throw new Error('TRANSFER_CASE_ID_INVALID');
    }
    ids.add(item.id);
    if (!TRANSFER_CATEGORIES.includes(item.category) || typeof item.verify !== 'function') {
      throw new Error(`TRANSFER_CASE_INVALID:${item.id}`);
    }
    if (item.expectedDecision != null
      && (typeof item.expectedDecision !== 'string' || !item.expectedDecision.trim())) {
      throw new Error(`TRANSFER_EXPECTED_DECISION_INVALID:${item.id}`);
    }
    if (item.decisionRequiredArms != null
      && (!Array.isArray(item.decisionRequiredArms)
        || !item.decisionRequiredArms.length
        || new Set(item.decisionRequiredArms).size !== item.decisionRequiredArms.length
        || item.decisionRequiredArms.some((arm) => !TRANSFER_ARMS.includes(arm))
        || item.decisionRequiredArms.some((arm) => !selectedArms.includes(arm)))) {
      throw new Error(`TRANSFER_DECISION_REQUIRED_ARMS_INVALID:${item.id}`);
    }
  }
  const records = [];
  for (const [caseIndex, item] of cases.entries()) {
    for (let repeat = 1; repeat <= repeats; repeat += 1) {
      const offset = (caseIndex * repeats + (repeat - 1)) % selectedArms.length;
      const orderedArms = [
        ...selectedArms.slice(offset),
        ...selectedArms.slice(0, offset),
      ];
      for (const [armPositionIndex, arm] of orderedArms.entries()) {
        const started = performance.now();
        let result;
        let runnerError = null;
        try {
          result = await runners[arm]({ testCase: item, repeat, arm });
          if (!result || typeof result !== 'object') throw new Error('TRANSFER_RESULT_INVALID');
        } catch (error) {
          runnerError = error?.message ?? String(error);
          result = {
            answer: '',
            modelCalls: 0,
            toolCalls: 0,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            servedModels: [],
            experienceDecision: 'runner_error',
            executionStatus: 'runner_error',
            executionError: runnerError,
          };
        }
        const durationMs = Number((performance.now() - started).toFixed(3));
        const verificationStarted = performance.now();
        let verification;
        let verifierError = null;
        if (runnerError) {
          verification = {
            passed: false,
            evidenceRefs: [],
            failureType: 'runner_error',
            failureDetails: { message: runnerError },
          };
        } else {
          try {
            verification = await item.verify({ arm, result, repeat, testCase: item });
            if (!verification || typeof verification.passed !== 'boolean'
              || !Array.isArray(verification.evidenceRefs)
              || (verification.passed && !verification.evidenceRefs.length)) {
              throw new Error('TRANSFER_INDEPENDENT_VERIFIER_INVALID');
            }
          } catch (error) {
            verifierError = error?.message ?? String(error);
            verification = {
              passed: false,
              evidenceRefs: [],
              failureType: 'verifier_error',
              failureDetails: { message: verifierError },
            };
          }
        }
        const verificationDurationMs = Number((performance.now() - verificationStarted).toFixed(3));
        const servedModels = Array.isArray(result.servedModels)
          ? result.servedModels.filter((value) => typeof value === 'string' && value.trim())
          : [];
        const inputTokens = integer(result.usage?.inputTokens);
        const outputTokens = integer(result.usage?.outputTokens);
        const zeroPhase = () => ({
          durationMs: 0, modelCalls: 0, toolCalls: 0,
          inputTokens: 0, outputTokens: 0, totalTokens: 0,
        });
        const providedPhases = result.phaseMetrics && typeof result.phaseMetrics === 'object'
          ? result.phaseMetrics
          : {};
        const phaseMetrics = {
          decision: providedPhases.decision ?? zeroPhase(),
          planning: providedPhases.planning ?? zeroPhase(),
          execution: providedPhases.execution ?? {
            durationMs,
            modelCalls: integer(result.modelCalls),
            toolCalls: integer(result.toolCalls),
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
          },
          verification: {
            durationMs: verificationDurationMs,
            modelCalls: 0,
            toolCalls: 0,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
          },
        };
        const decisionRequired = item.expectedDecision != null
          && (item.decisionRequiredArms == null || item.decisionRequiredArms.includes(arm));
        const decisionPresent = typeof result.decision === 'string' && result.decision.trim().length > 0;
        const decisionCorrect = decisionRequired
          ? decisionPresent
            && result.decision.trim().toLowerCase() === item.expectedDecision.trim().toLowerCase()
          : null;
        const decisionSource = typeof result.decisionSource === 'string'
          ? result.decisionSource.trim()
          : null;
        const decisionPhaseModelCalls = integer(result.phaseMetrics?.decision?.modelCalls);
        const decisionRationalePresent = typeof result.decisionRationale === 'string'
          && result.decisionRationale.trim().length > 0;
        const decisionProvenanceValid = !decisionRequired || (
          decisionSource === 'model'
          && decisionPhaseModelCalls > 0
          && servedModels.length > 0
          && decisionRationalePresent
        );
        const decisionExecutionValid = !decisionRequired || item.expectedDecision.trim().toLowerCase() !== 'reject' || (
          result.experienceDecision === 'rejected_fallback'
          && result.executionStatus === 'fallback_full_agent'
          && result.planUsed !== true
          && Array.isArray(result.plannedSteps)
          && result.plannedSteps.length === 0
        );
        const decisionFailure = decisionRequired && !decisionPresent
          ? 'decision_missing'
          : decisionRequired && decisionCorrect === false
            ? 'decision_mismatch'
            : decisionRequired && !decisionProvenanceValid
              ? 'decision_provenance_missing'
              : decisionRequired && !decisionExecutionValid
                ? 'decision_execution_mismatch'
                : null;
        const strictPassed = verification.passed && (!decisionRequired || (
          decisionCorrect === true && decisionProvenanceValid && decisionExecutionValid
        ));
        const failureType = verification.passed && decisionFailure
          ? decisionFailure
          : verification.failureType ?? null;
        const failureDetails = verification.passed && decisionFailure
          ? {
            ...(verification.failureDetails ?? {}),
            expectedDecision: item.expectedDecision,
            actualDecision: decisionPresent ? result.decision : null,
            decisionSource,
            decisionPhaseModelCalls,
            decisionRationalePresent,
            decisionExecutionStatus: result.executionStatus ?? null,
            experienceDecision: result.experienceDecision ?? null,
          }
          : verification.failureDetails ?? null;
        records.push({
          caseId: item.id,
          category: item.category,
          arm,
          repeat,
          armOrder: [...orderedArms],
          armPosition: armPositionIndex + 1,
          passed: strictPassed,
          failureType,
          failureDetails: failureDetails ?? (runnerError || verifierError
            ? { runnerError, verifierError }
            : null),
          runnerError,
          verifierError,
          evidenceRefs: verification.evidenceRefs,
          evidence: Array.isArray(verification.evidence) ? verification.evidence : [],
          deniedAccessAttempts: Array.isArray(verification.deniedAccessAttempts)
            ? verification.deniedAccessAttempts
            : [],
          durationMs,
          modelCalls: integer(result.modelCalls),
          toolCalls: integer(result.toolCalls),
          inputTokens,
          outputTokens,
          totalTokens: integer(result.usage?.totalTokens) || inputTokens + outputTokens,
          servedModels,
          expectedDecision: item.expectedDecision ?? null,
          decision: result.decision ?? null,
          decisionSource,
          decisionCorrect,
          decisionProvenanceValid,
          decisionExecutionValid,
          planUsed: result.planUsed === true,
          planSteps: integer(result.planSteps),
          plannedSteps: Array.isArray(result.plannedSteps) ? result.plannedSteps : [],
          methodBindings: result.methodBindings ?? null,
          bindingValidation: result.bindingValidation ?? null,
          recoveryContext: result.recoveryContext ?? null,
          decisionRationale: result.decisionRationale ?? null,
          retries: integer(result.retries),
          experienceDecision: result.experienceDecision ?? null,
          adaptationDifferences: Array.isArray(result.adaptationDifferences)
            ? result.adaptationDifferences
            : [],
          executionStatus: result.executionStatus ?? null,
          executionError: result.executionError ?? null,
          planExecution: result.planExecution ?? null,
          phaseMetrics,
        });
      }
    }
  }
  const summaries = summarizeRows(records, selectedArms);
  const byCategory = {};
  for (const category of TRANSFER_CATEGORIES) {
    const rows = records.filter((item) => item.category === category);
    if (rows.length) byCategory[category] = summarizeRows(rows, selectedArms);
  }
  return {
    schemaVersion: 1,
    runId: runId ?? `transfer-${Date.now()}`,
    generatedAt: now(),
    baselineCommit: baselineCommit ?? null,
    fixtureVersion: fixtureVersion ?? null,
    repeats,
    arms: [...selectedArms],
    executionOrderStrategy: 'rotating_per_case_repeat',
    summaries,
    byCategory,
    records,
  };
}
