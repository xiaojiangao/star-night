import { redactSecrets, redactStructuredSecrets } from './secrets.js';
import { randomUUID } from 'node:crypto';

import { listLoopEvents } from './loop.js';
import { assertTransition } from './state-machine.js';

function safeJson(value, maxChars = 20000) {
  try {
    const text = JSON.stringify(redactStructuredSecrets(value));
    if (text == null) return null;
    return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
  } catch {
    return null;
  }
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function redactJsonText(value) {
  if (value == null) return null;
  try {
    return JSON.stringify(redactStructuredSecrets(JSON.parse(String(value))));
  } catch {
    return redactSecrets(String(value));
  }
}

export function createRun(db, {
  projectId,
  question,
  model,
  verifySpec = null,
}) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO runs (id, project_id, question, model, status, verify_spec, started_at)
    VALUES (?, ?, ?, ?, 'running', ?, ?)
  `).run(id, projectId, redactSecrets(String(question ?? '')), model ?? null, safeJson(verifySpec), Date.now());
  return id;
}

export function addStep(db, {
  runId,
  ordinal,
  kind,
  input,
  output,
  checkpoint = null,
  checkpointText = null,
  startedAt = Date.now(),
  finishedAt = Date.now(),
}) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO steps
      (id, run_id, ordinal, kind, input, output, checkpoint, started_at, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    runId,
    ordinal,
    kind,
    safeJson(input),
    safeJson(output),
    checkpointText == null ? safeJson(checkpoint) : redactJsonText(checkpointText),
    startedAt,
    finishedAt,
  );
  return id;
}

export function addCitation(db, { runId, citation }) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO citations
      (id, run_id, chunk_id, file_id, file_path, locator, quote, supported, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    runId,
    citation.chunkId ?? null,
    citation.fileId ?? null,
    citation.file ?? null,
    citation.locator ?? null,
    citation.quote == null ? null : redactSecrets(String(citation.quote)),
    citation.supported ? 1 : 0,
    citation.reason == null ? null : redactSecrets(String(citation.reason)),
  );
  return id;
}

export function finishRun(db, {
  runId,
  status,
  answer = null,
  verification = null,
  claims = null,
  assumption = null,
}) {
  const run = getRun(db, runId);
  if (!run) throw new Error(`找不到 Run：${runId}`);
  assertTransition('run', run.status, status);
  // 完成即验证：没有通过核验的结果不能标记为 completed。
  if (status === 'completed' && verification?.status !== 'verified') {
    throw new Error('Verification 未通过，Run 不能标记为 completed。');
  }
  db.prepare(`
    UPDATE runs
    SET status = ?, answer = ?, verification = ?, claims = ?, assumption = ?,
        finished_at = ?
    WHERE id = ? AND status = 'running'
  `).run(
    status,
    answer == null ? null : redactSecrets(String(answer)),
    safeJson(verification),
    safeJson(claims),
    assumption == null ? null : redactSecrets(String(assumption)),
    Date.now(),
    runId,
  );
}

/** Reopen an interrupted/failed Run for checkpoint-based resume. */
export function reopenRun(db, runId) {
  const run = getRun(db, runId);
  if (!run) throw new Error(`找不到 Run：${runId}`);
  assertTransition('run', run.status, 'running');
  db.prepare(`
    UPDATE runs
    SET status = 'running', resume_count = COALESCE(resume_count, 0) + 1,
        answer = NULL, verification = NULL, claims = NULL, assumption = NULL,
        finished_at = NULL
    WHERE id = ? AND status = ?
  `).run(runId, run.status);
  return getRun(db, runId);
}

export function getRun(db, runId) {
  const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) ?? null;
  if (!row) return null;
  return {
    ...row,
    question: row.question == null ? null : redactSecrets(String(row.question)),
    answer: row.answer == null ? null : redactSecrets(String(row.answer)),
    verification: redactJsonText(row.verification),
    claims: redactJsonText(row.claims),
    verify_spec: redactJsonText(row.verify_spec),
    assumption: row.assumption == null ? null : redactSecrets(String(row.assumption)),
  };
}

/**
 * KB-08 / KB-07: citations are immutable history, but their source can vanish
 * or change. Mark them instead of silently serving a stale quote.
 */
export function markCitationsSource(db, {
  projectId,
  filePath,
  reason,
}) {
  const result = db.prepare(`
    UPDATE citations
    SET supported = 0,
        reason = ?
    WHERE file_path = ? AND run_id IN (
      SELECT id FROM runs WHERE project_id = ?
    )
  `).run(reason, filePath, projectId);
  return Number(result.changes || 0);
}

export function markCitationsSourceDeleted(db, { projectId, filePath }) {
  return markCitationsSource(db, {
    projectId,
    filePath,
    reason: '来源已删除',
  });
}

export function markCitationsSourceChanged(db, { projectId, filePath }) {
  return markCitationsSource(db, {
    projectId,
    filePath,
    reason: '来源已更新（旧版本引用）',
  });
}

export function getTrace(db, runId) {
  const run = getRun(db, runId);
  if (!run) return null;
  const steps = db.prepare(
    'SELECT * FROM steps WHERE run_id = ? ORDER BY ordinal',
  ).all(runId).map((step) => ({
    ...step,
    input: redactStructuredSecrets(parseJson(step.input)),
    output: redactStructuredSecrets(parseJson(step.output)),
    checkpoint: redactStructuredSecrets(parseJson(step.checkpoint)),
  }));
  const citations = db.prepare(
    'SELECT * FROM citations WHERE run_id = ?',
  ).all(runId).map((citation) => redactStructuredSecrets(citation));
  return {
    run: {
      ...run,
      verification: parseJson(run.verification),
      claims: parseJson(run.claims),
      verifySpec: parseJson(run.verify_spec),
    },
    steps,
    citations,
    loops: redactStructuredSecrets(listLoopEvents(db, runId)),
  };
}

export function listRuns(db, projectId, limit = 20) {
  return db.prepare(`
    SELECT id, question, model, status, verify_spec, started_at, finished_at
    FROM runs
    WHERE project_id = ?
    ORDER BY started_at DESC
    LIMIT ?
  `).all(projectId, limit).map((row) => ({
    ...row,
    question: row.question == null ? null : redactSecrets(String(row.question)),
    verify_spec: redactJsonText(row.verify_spec),
  }));
}
