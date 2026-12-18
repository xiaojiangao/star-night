/**
 * Unified contract for StartNight office & browser tool adapters.
 * Provides stable capability names (`domain.action`) for Experience Runtime binding,
 * consistent error codes, and hard safety gates shared by ToolGateway and UI.
 */

export const RISK_LEVELS = Object.freeze({
  L0: 'L0', // Read-only
  L1: 'L1', // Reversible local write (with backupId)
  L2: 'L2', // High-risk overwrite / external form submit
  L3: 'L3', // Hard guardrail: L3 confidential egress or irreversible hard delete
});

export const EXECUTION_MODES = Object.freeze({
  AUTO: 'auto',
  HIGH_RISK_ONLY: 'high_risk_only',
  STEP_REVIEW: 'step_review',
});

export const ERROR_CODES = Object.freeze({
  E_PATH_DENIED: 'E_PATH_DENIED',
  E_FORMULA_PROTECTED: 'E_FORMULA_PROTECTED',
  E_CONFIRM_REQUIRED: 'E_CONFIRM_REQUIRED',
  E_MISSING_DEPENDENCY: 'E_MISSING_DEPENDENCY',
  E_TEMPLATE_ERROR: 'E_TEMPLATE_ERROR',
  E_TOOL_NOT_FOUND: 'E_TOOL_NOT_FOUND',
  E_INVALID_INPUT: 'E_INVALID_INPUT',
  E_USER_TAKEOVER: 'E_USER_TAKEOVER',
  E_EXECUTION_FAILED: 'E_EXECUTION_FAILED',
});

/**
 * Resolve whether a tool invocation can run directly or must pause for confirmation.
 * Hard guardrail: L3 confidential egress and irreversible hard deletes ALWAYS require
 * explicit confirmation, even when executionMode === 'auto'.
 */
export function resolvePermissionDecision({
  riskLevel = RISK_LEVELS.L0,
  executionMode = EXECUTION_MODES.AUTO,
  hasL3Egress = false,
  isIrreversibleDelete = false,
} = {}) {
  if (hasL3Egress || isIrreversibleDelete || riskLevel === RISK_LEVELS.L3) {
    return {
      allowed: false,
      requiresConfirmation: true,
      hardGuardrail: true,
      reason: hasL3Egress
        ? '涉及 L3 机密数据外发，必须手动确认'
        : isIrreversibleDelete
          ? '涉及不可恢复的硬删除，必须手动确认'
          : '高风险 L3 操作，必须手动确认',
    };
  }

  if (riskLevel === RISK_LEVELS.L0) {
    return { allowed: true, requiresConfirmation: false, hardGuardrail: false };
  }

  if (executionMode === EXECUTION_MODES.STEP_REVIEW) {
    return {
      allowed: false,
      requiresConfirmation: true,
      hardGuardrail: false,
      reason: '当前处于逐步审阅模式，写入前需确认',
    };
  }

  if (executionMode === EXECUTION_MODES.HIGH_RISK_ONLY && riskLevel === RISK_LEVELS.L2) {
    return {
      allowed: false,
      requiresConfirmation: true,
      hardGuardrail: false,
      reason: '当前处于仅高风险确认模式，L2 操作需确认',
    };
  }

  return { allowed: true, requiresConfirmation: false, hardGuardrail: false };
}

export function okResult({
  capability,
  data,
  changedFiles = [],
  backupId,
  preserveRisk = 'low',
  verifyHints = [],
  warnings = [],
}) {
  return {
    ok: true,
    capability,
    ...(data !== undefined ? { data } : {}),
    ...(changedFiles.length ? { changedFiles } : {}),
    ...(backupId ? { backupId } : {}),
    preserveRisk,
    ...(verifyHints.length ? { verifyHints } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

export function errResult({
  capability,
  code = ERROR_CODES.E_EXECUTION_FAILED,
  message = 'Tool execution failed',
  warnings = [],
  verifyHints = [],
}) {
  return {
    ok: false,
    capability,
    ...(warnings.length ? { warnings } : {}),
    ...(verifyHints.length ? { verifyHints } : {}),
    error: { code, message },
  };
}
