import { redactSecrets, redactStructuredSecrets } from './secrets.js';

export class BudgetExceededError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BudgetExceeded';
    this.code = 'BUDGET_EXCEEDED';
  }
}

/**
 * LOOP-02: every phase transition is recorded so a run can be replayed from
 * loop_events. Query Runs take the short circuit; the table is the seam for
 * Reflection / Planning loops without changing the transcript format.
 */
export function recordLoopEvent(db, {
  projectId,
  runId,
  step = 0,
  from = null,
  to,
  reason = null,
  budgetUsed = null,
  budgetLimit = null,
  payload = null,
} = {}) {
  if (!runId || !to) throw new Error('loop event 需要 runId / to。');
  db.prepare(`
    INSERT INTO loop_events
      (project_id, run_id, step, from_phase, to_phase, reason,
       budget_used, budget_limit, payload, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    projectId,
    runId,
    step,
    from,
    to,
    reason: reason == null ? null : redactSecrets(String(reason)),
    budgetUsed,
    budgetLimit,
    payload == null ? null : JSON.stringify(redactStructuredSecrets(payload)),
    Date.now(),
  );
}

export function listLoopEvents(db, runId) {
  return db.prepare(`
    SELECT * FROM loop_events WHERE run_id = ? ORDER BY id ASC
  `).all(runId).map((row) => ({
    id: row.id,
    step: row.step,
    from: row.from_phase,
    to: row.to_phase,
    reason: row.reason == null ? null : redactSecrets(String(row.reason)),
    budgetUsed: row.budget_used,
    budgetLimit: row.budget_limit,
    payload: row.payload ? redactStructuredSecrets(safeParse(row.payload)) : null,
    at: row.created_at,
  }));
}

function safeParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
