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
    running: ['done', 'partial', 'failed', 'canceled'],
  },
  job: {
    queued: ['running', 'cancelled'],
    running: ['done', 'error', 'cancelled', 'interrupted'],
    interrupted: ['running'],
  },
  tool_call: {
    awaiting_approval: ['approved', 'denied'],
    approved: ['executing'],
    executing: ['succeeded', 'failed'],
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
