import { getTrace } from './trace.js';

const TERMINAL = new Set(['completed', 'partial', 'not_found', 'failed', 'error', 'cancelled', 'interrupted']);

function parseJson(value, fallback = null) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * VIEW-01/02: a read-only projection of one Run. The view compares persisted
 * steps with bus events, reports gaps instead of silently covering them, and
 * exposes a monotonically increasing cursor so clients can detect stale views.
 * `refresh` relays pending outbox rows before projecting.
 */
export function buildExecutionView({
  db,
  projectId,
  runId,
  messageBus = null,
  refresh = true,
} = {}) {
  if (refresh && messageBus) messageBus.relayPending();
  const trace = getTrace(db, runId);
  if (!trace || trace.run.project_id !== projectId) {
    return null;
  }

  const events = db.prepare(`
    SELECT id, type, payload, taint, created_at
    FROM bus_events
    WHERE run_id = ? AND project_id = ?
    ORDER BY id ASC
  `).all(runId, projectId);

  const types = events.map((event) => event.type);
  const stepEvents = types.filter((type) => type === 'step.completed' || type === 'step.failed').length;
  const expectedSteps = trace.steps.length;
  const plannedEvents = 1 // run.started
    + expectedSteps
    + (TERMINAL.has(trace.run.status) ? 1 : 0); // run.finished

  const gaps = [];
  if (expectedSteps > 0 && !types.includes('run.started')) {
    gaps.push('run.started');
  }
  if (stepEvents < expectedSteps) {
    gaps.push(`steps:${stepEvents}/${expectedSteps}`);
  }
  if (TERMINAL.has(trace.run.status) && !types.includes('run.finished')) {
    gaps.push('run.finished');
  }

  const pending = db.prepare(`
    SELECT id, topic, payload, attempts, last_error
    FROM outbox_events
    WHERE project_id = ? AND status = 'pending'
    ORDER BY id ASC
    LIMIT 100
  `).all(projectId).filter((row) => {
    const payload = parseJson(row.payload, {});
    return payload.runId === runId;
  });

  const approvals = db.prepare(`
    SELECT id, tool, status, created_at, expires_at
    FROM tool_calls
    WHERE project_id = ? AND run_id = ?
      AND status IN ('awaiting_approval', 'approved')
    ORDER BY created_at ASC
  `).all(projectId, runId);
  const waitingApproval = approvals.length > 0 && !TERMINAL.has(trace.run.status);
  const contradictory = approvals.length > 0 && TERMINAL.has(trace.run.status);

  const version = events.length ? events[events.length - 1].id : 0;
  const stale = gaps.length > 0 || pending.length > 0 || contradictory;
  return {
    runId,
    runStatus: waitingApproval ? 'waiting_approval' : trace.run.status,
    storedRunStatus: trace.run.status,
    approval: {
      waiting: waitingApproval,
      pending: approvals.map((row) => ({
        id: row.id,
        tool: row.tool,
        status: row.status,
        expiresAt: row.expires_at,
      })),
      consistent: !contradictory,
      effectiveStatus: waitingApproval ? 'waiting_approval' : trace.run.status,
    },
    // VIEW-02: clients must compare version, not overwrite a newer projection.
    version,
    targetVersion: plannedEvents,
    projection: {
      status: stale ? 'stale' : 'complete',
      acceptedButPending: pending.length > 0,
      pending: pending.map((row) => ({
        id: row.id,
        topic: row.topic,
        attempts: row.attempts,
        lastError: row.last_error,
      })),
      gaps,
      events: events.map((event) => ({
        id: event.id,
        type: event.type,
        taint: event.taint,
        at: event.created_at,
      })),
    },
    // VIEW-02: replay is safe and idempotent; it never lowers the cursor.
    replayable: true,
  };
}
