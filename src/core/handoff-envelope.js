import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

function hash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function signingPayload(envelope) {
  const { signature, ...rest } = envelope;
  return JSON.stringify(canonical(rest));
}

export function signHandoffEnvelope(envelope, key) {
  if (!key) throw new Error('交接签名需要 ticket 令牌。');
  return createHmac('sha256', String(key)).update(signingPayload(envelope)).digest('hex');
}

export function verifyHandoffSignature(envelope, key) {
  if (!envelope?.signature || !key) return false;
  const expected = signHandoffEnvelope(envelope, key);
  const left = Buffer.from(String(envelope.signature), 'hex');
  const right = Buffer.from(expected, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * HO-02/14: one envelope for device-to-device and agent-to-agent handoff.
 * It contains a briefing, context hashes, evidence, pending approvals (metadata
 * only, never tokens) and completed side effects (facts, not replays).
 */
export function buildHandoffEnvelope({
  db,
  projectId,
  root,
  handoff = null,
} = {}) {
  const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId);
  const runs = db.prepare(`
    SELECT id, question, status, answer, started_at, finished_at, assumption
    FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 5
  `).all(projectId);
  const citations = db.prepare(`
    SELECT c.file_path, c.locator, c.quote, c.supported, c.run_id
    FROM citations c JOIN runs r ON r.id = c.run_id
    WHERE r.project_id = ?
    ORDER BY c.run_id DESC LIMIT 50
  `).all(projectId);
  const pendingApprovals = db.prepare(`
    SELECT id, tool, args_redacted, risk, created_at
    FROM tool_calls
    WHERE project_id = ? AND status IN ('awaiting_approval', 'approved')
    ORDER BY created_at DESC LIMIT 50
  `).all(projectId).map((row) => ({
    callId: row.id,
    tool: row.tool,
    argsRedacted: row.args_redacted,
    risk: row.risk,
    createdAt: row.created_at,
  }));
  const sideEffects = db.prepare(`
    SELECT id, tool, status, result_hash, taint, finished_at
    FROM tool_calls
    WHERE project_id = ? AND status = 'succeeded' AND tool != 'file.read'
    ORDER BY finished_at DESC LIMIT 50
  `).all(projectId).map((row) => ({
    callId: row.id,
    tool: row.tool,
    status: row.status,
    resultHash: row.result_hash,
    taint: row.taint,
    finishedAt: row.finished_at,
  }));
  const documents = db.prepare(`
    SELECT rel_path, display_path, hash FROM files WHERE project_id = ? ORDER BY rel_path
  `).all(projectId).map((row) => ({ path: row.display_path ?? row.rel_path, hash: row.hash }));
  const rulesPath = path.join(root, '.startnight', 'rules.md');
  const rules = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : '';

  return {
    kind: 'startnight.handoff.envelope',
    version: 1,
    createdAt: Date.now(),
    source: handoff?.sourceDeviceId ?? null,
    target: handoff?.targetDeviceId ?? null,
    expiresAt: handoff?.expiresAt ?? null,
    briefing: {
      project: project?.name ?? null,
      status: handoff ? 'frozen' : 'active',
      recentRuns: runs.map((run) => ({
        id: run.id,
        question: run.question,
        status: run.status,
        assumption: run.assumption,
      })),
      lastAnswer: runs[0]?.answer ?? null,
    },
    context: {
      rulesHash: hash(rules),
      documents,
    },
    evidence: citations.map((citation) => ({
      runId: citation.run_id,
      file: citation.file_path,
      locator: citation.locator,
      quote: citation.quote,
      supported: citation.supported === 1,
    })),
    pendingApprovals,
    sideEffects,
    // HO-05: approval tokens are deliberately absent; the target must ask again.
    approvalPolicy: 'reconfirm',
    // HO-08: completed side effects are historical facts, never replayed.
    sideEffectPolicy: 'never-replay',
  };
}
