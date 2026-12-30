/**
 * M5.3-B B3: execute the original tool call after a host Resume.
 *
 * The execution service has already claimed the call. This module only builds
 * the approved ToolContext (grant + token), invokes the ToolRuntime, and
 * settles the execution claim. It never issues or consumes approvals itself.
 */
export function executeResumedToolCall({
  resumed,
  toolRuntime,
  executionService,
  context,
  approvalToken,
} = {}) {
  if (!resumed || resumed.status !== 'ready_to_execute') {
    return {
      status: 'failed',
      error: {
        code: 'RESUME_NOT_EXECUTABLE',
        message: `只有 ready_to_execute 可以执行，当前是 ${resumed?.status ?? 'missing'}。`,
      },
    };
  }
  if (!toolRuntime || typeof toolRuntime.execute !== 'function') {
    return { status: 'failed', error: { code: 'TOOL_RUNTIME_REQUIRED', message: '缺少 ToolRuntime。' } };
  }
  if (!executionService || typeof executionService.settle !== 'function') {
    return {
      status: 'failed',
      error: { code: 'EXECUTION_SERVICE_REQUIRED', message: '缺少执行证据服务。' },
    };
  }
  if (typeof approvalToken !== 'string' || !approvalToken) {
    return {
      status: 'failed',
      error: { code: 'APPROVAL_TOKEN_REQUIRED', message: '执行恢复调用需要宿主提供 Approval token。' },
    };
  }
  const original = resumed.originalCall;
  const pending = resumed.checkpoint?.pendingCall;
  const grant = resumed.ticket?.grant;
  if (!original || !pending || !grant) {
    return {
      status: 'failed',
      error: { code: 'RESUME_TICKET_INCOMPLETE', message: 'Resume 票据缺少原始调用或 Grant。' },
    };
  }
  const mergedContext = {
    ...context,
    waitId: resumed.ticket.waitId,
    approvalGrant: grant,
    approvalToken,
  };
  return toolRuntime.execute(pending.name, pending.arguments, {
    context: mergedContext,
    callId: pending.callId,
  }).then((result) => {
    let settleStatus = 'unknown';
    // ToolRuntime exposes execution evidence under result.execution, not a
    // top-level executionState field. A confirmed non-zero process exit is a
    // settled outcome (failed), not an ambiguous execution.
    if (result?.status === 'succeeded'
      || result?.execution?.state === 'confirmed_failed'
      || result?.execution?.outcome === 'confirmed_failure') settleStatus = 'settled';
    else if (result?.status === 'denied' || result?.status === 'cancelled' || result?.status === 'canceled') settleStatus = 'canceled';
    let execution = null;
    let settleError = null;
    try {
      execution = executionService.settle({
        executionId: resumed.execution.id,
        status: settleStatus,
        transactionId: result?.data?.content?.transactionId ?? null,
        evidence: {
          toolStatus: result?.status ?? 'unknown',
          code: result?.error?.code ?? null,
          summary: result?.summary ?? null,
        },
      });
    } catch (error) {
      settleError = error;
    }
    return {
      status: result?.status ?? 'failed',
      result,
      execution,
      settleError,
      settleStatus,
    };
  });
}

export function createResumedToolExecutor(options) {
  return (input) => executeResumedToolCall({ ...options, ...input });
}
