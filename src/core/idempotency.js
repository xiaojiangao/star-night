function parse(value) {
  try {
    return JSON.parse(value ?? 'null');
  } catch {
    return null;
  }
}

/**
 * Write-request idempotency. A requestId identifies one logical write; retries
 * with the same id return the recorded result instead of applying the write a
 * second time. Callers without a requestId keep the old non-idempotent path.
 */
export function withIdempotency({
  db,
  projectId,
  requestId = null,
  operation = 'write',
}, fn) {
  if (!requestId) return fn();

  const existing = db.prepare(`
    SELECT operation, result FROM write_requests
    WHERE project_id = ? AND request_id = ?
  `).get(projectId, String(requestId));

  if (existing) {
    if (existing.operation && existing.operation !== operation) {
      throw new Error(`requestId ${requestId} 已用于 ${existing.operation}，不能复用到 ${operation}。`);
    }
    return { ...parse(existing.result), idempotentReplay: true };
  }

  const result = fn();
  db.prepare(`
    INSERT OR REPLACE INTO write_requests
      (project_id, request_id, operation, result, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(projectId, String(requestId), operation, JSON.stringify(result), Date.now());
  return result;
}
