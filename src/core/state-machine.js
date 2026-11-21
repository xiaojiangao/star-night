export class StateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StateError';
    this.code = code;
  }
}

const TRANSITIONS = {
  run: {
    running: ['completed', 'partial', 'not_found', 'failed', 'error', 'cancelled', 'interrupted'],
    error: ['running'],
    interrupted: ['running'],
  },
  agent_run: {
    running: ['done', 'partial', 'failed', 'canceled', 'waiting_approval'],
    waiting_approval: ['running', 'failed', 'canceled', 'expired'],
  },
  job: {
    queued: ['running', 'paused', 'cancelled'],
    paused: ['queued', 'cancelled'],
    running: ['verifying', 'error', 'cancelled', 'interrupted'],
    error: ['queued'],
    cancelled: ['queued'],
    interrupted: ['running', 'queued'],
    // VER-01: done is only reachable through verifying with a verification
    // record. Failed verification can go back to running for a repair attempt
    // or settle as partial / failed.
    verifying: ['done', 'partial', 'failed', 'running', 'cancelled', 'error', 'interrupted'],
  },
  tool_call: {
    awaiting_approval: ['approved', 'denied', 'expired', 'revoked'],
    // Approval lifecycle: consumption is a terminal authorization state, not
    // an execution state. Execution rows transition separately below.
    approved: ['consumed', 'expired', 'revoked'],
    consumed: [],
    denied: [],
    expired: [],
    revoked: [],
    executing: ['succeeded', 'failed', 'unknown'],
    // EXEC-02: an unknown outcome must be reconciled before it is retried or
    // declared successful/failed.
    unknown: ['succeeded', 'failed'],
  },
  memory: {
    proposed: ['active', 'rejected', 'archived'],
    active: ['archived', 'superseded', 'needs_review'],
    needs_review: ['active', 'archived', 'superseded'],
    rejected: ['archived'],
    superseded: ['archived'],
  },
};

/**
 * State authority: each entity has exactly one owner module allowed to move it
 * between states, and only along the declared transitions. Direct cross-module
 * updates are rejected here and by the architecture lint.
 */
export function assertTransition(entity, from, to) {
  const allowed = TRANSITIONS[entity]?.[from] ?? [];
  if (!allowed.includes(to)) {
    throw new StateError(
      'INVALID_TRANSITION',
      `${entity} 不能从 ${from} 转换到 ${to}。允许：${allowed.join(', ') || '无'}`,
    );
  }
  return true;
}

export const STATE_TRANSITIONS = TRANSITIONS;
