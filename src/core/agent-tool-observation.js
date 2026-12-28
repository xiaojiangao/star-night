import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { redactSecrets, redactStructuredSecrets } from './secrets.js';

const DEFAULT_MAX_INLINE_BYTES = 256 * 1024;
const DEFAULT_PREVIEW_CHARS = 4096;

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function safeSegment(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'project';
}

function serializeObservation(result) {
  const payload = {
    tool: result?.tool ?? null,
    status: result?.status ?? null,
    summary: result?.summary ?? null,
    data: result?.data ?? null,
    error: result?.error ?? null,
    verification: result?.verification ?? null,
    execution: result?.execution ?? null,
  };
  try {
    return JSON.stringify(payload);
  } catch {
    return JSON.stringify({ tool: payload.tool, status: payload.status, serializationError: true });
  }
}

function preview(text, maxChars) {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars))}…`;
}

/**
 * Persists a bounded, redacted observation for every executed tool call.
 *
 * Observations are Episode evidence, not Experience. They never include
 * credentials; large results are written to a project-local artifact and the
 * row keeps only a preview + hash.
 */
export class AgentToolObservationRecorder {
  constructor({
    db,
    projectId,
    root,
    now = Date.now,
    maxInlineBytes = DEFAULT_MAX_INLINE_BYTES,
    previewChars = DEFAULT_PREVIEW_CHARS,
    idFactory = () => randomUUID(),
  } = {}) {
    if (!db) throw new Error('ObservationRecorder 需要数据库连接。');
    if (!projectId) throw new Error('ObservationRecorder 需要 projectId。');
    if (!root) throw new Error('ObservationRecorder 需要项目根目录。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.now = now;
    this.maxInlineBytes = Math.max(1, Number(maxInlineBytes) || DEFAULT_MAX_INLINE_BYTES);
    this.previewChars = Math.max(1, Number(previewChars) || DEFAULT_PREVIEW_CHARS);
    this.idFactory = idFactory;
  }

  record({
    agentRunId,
    toolCallId = null,
    tool,
    status,
    result,
  } = {}) {
    if (typeof agentRunId !== 'string' || !agentRunId) {
      throw new Error('ObservationRecorder 需要 agentRunId。');
    }
    if (typeof tool !== 'string' || !tool) {
      throw new Error('ObservationRecorder 需要 tool。');
    }
    if (toolCallId) {
      const existing = this.db.prepare(`
        SELECT * FROM agent_tool_observations
        WHERE project_id = ? AND tool_call_id = ?
        LIMIT 1
      `).get(this.projectId, toolCallId);
      if (existing) {
        return this._savedView(existing);
      }
    }

    const id = this.idFactory();
    const serialized = serializeObservation(result);
    const full = JSON.stringify(redactStructuredSecrets(JSON.parse(serialized)));
    const contentHash = sha256(full);
    const contentBytes = Buffer.byteLength(full, 'utf8');
    const truncated = contentBytes > this.maxInlineBytes;
    let artifactRef = null;
    let contentJson = full;
    if (truncated) {
      artifactRef = this._writeArtifact(id, full);
      contentJson = preview(full, this.previewChars);
    }
    const taint = Array.isArray(result?.data?.taint)
      ? result.data.taint.map((value) => redactSecrets(String(value))).join(',') || null
      : null;
    const rawSummary = result?.summary ?? result?.error?.message ?? null;
    const summary = rawSummary == null ? null : redactSecrets(String(rawSummary));
    const createdAt = this.now();

    this.db.prepare(`
      INSERT OR IGNORE INTO agent_tool_observations
        (id, project_id, agent_run_id, tool_call_id, tool, status, summary,
         content_json, content_hash, content_bytes, truncated, taint,
         artifact_ref, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      agentRunId,
      toolCallId || null,
      tool,
      String(status ?? 'unknown'),
      summary == null ? null : String(summary),
      contentJson,
      contentHash,
      contentBytes,
      truncated ? 1 : 0,
      taint,
      artifactRef,
      createdAt,
    );

    const row = this.db.prepare(
      'SELECT * FROM agent_tool_observations WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (row) return this._savedView(row);
    if (toolCallId) {
      const conflict = this.db.prepare(`
        SELECT * FROM agent_tool_observations
        WHERE project_id = ? AND tool_call_id = ?
        LIMIT 1
      `).get(this.projectId, toolCallId);
      if (conflict) return this._savedView(conflict);
    }
    throw new Error('观察记录写入失败。');
  }

  get(id) {
    const row = this.db.prepare(
      'SELECT * FROM agent_tool_observations WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId) ?? null;
    return row ? this._redactStoredRow(row) : null;
  }

  listForRun(agentRunId, { limit = 200 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 200, 1000));
    return this.db.prepare(`
      SELECT * FROM agent_tool_observations
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC
      LIMIT ?
    `).all(this.projectId, agentRunId, max).map((row) => this._redactStoredRow(row));
  }

  // Historical rows predate recursive redaction. Sanitize both the inline
  // representation and its full-size artifact before exposing either one.
  _redactStoredRow(row) {
    let contentJson = row.content_json;
    let contentHash = row.content_hash;
    let contentBytes = row.content_bytes;

    if (row.truncated === 1 && row.artifact_ref) {
      const absolute = path.resolve(this.root, row.artifact_ref);
      const relative = path.relative(path.resolve(this.root), absolute);
      if (!relative.startsWith('..') && !path.isAbsolute(relative) && existsSync(absolute)) {
        try {
          const realRoot = realpathSync(this.root);
          const realArtifact = realpathSync(absolute);
          const realRelative = path.relative(realRoot, realArtifact);
          if (!realRelative.startsWith('..') && !path.isAbsolute(realRelative)) {
            const raw = readFileSync(realArtifact, 'utf8');
            const parsed = JSON.parse(raw);
            const safe = JSON.stringify(redactStructuredSecrets(parsed));
            if (safe !== raw) {
              const temp = `${absolute}.redacted-${randomUUID()}`;
              writeFileSync(temp, safe, 'utf8');
              renameSync(temp, absolute);
            }
            contentHash = sha256(safe);
            contentBytes = Buffer.byteLength(safe, 'utf8');
            contentJson = preview(safe, this.previewChars);
            this.db.prepare(`
              UPDATE agent_tool_observations
              SET content_json = ?, content_hash = ?, content_bytes = ?
              WHERE id = ? AND project_id = ?
            `).run(contentJson, contentHash, contentBytes, row.id, this.projectId);
          }
        } catch {
          // A malformed or inaccessible legacy artifact is not exposed inline.
          contentJson = null;
        }
      } else {
        contentJson = null;
      }
    } else if (contentJson != null) {
      try {
        contentJson = JSON.stringify(redactStructuredSecrets(JSON.parse(String(contentJson))));
      } catch {
        contentJson = redactSecrets(String(contentJson));
      }
      contentHash = sha256(contentJson);
      contentBytes = Buffer.byteLength(contentJson, 'utf8');
      this.db.prepare(`
        UPDATE agent_tool_observations
        SET content_json = ?, content_hash = ?, content_bytes = ?
        WHERE id = ? AND project_id = ?
      `).run(contentJson, contentHash, contentBytes, row.id, this.projectId);
    }

    return {
      ...row,
      summary: row.summary == null ? null : redactSecrets(String(row.summary)),
      taint: row.taint == null ? null : redactSecrets(String(row.taint)),
      content_json: contentJson,
      content_hash: contentHash,
      content_bytes: contentBytes,
    };
  }

  _savedView(row) {
    return {
      id: row.id,
      agentRunId: row.agent_run_id,
      toolCallId: row.tool_call_id,
      tool: row.tool,
      status: row.status,
      truncated: row.truncated === 1,
      artifactRef: row.artifact_ref,
      contentHash: row.content_hash,
      contentBytes: row.content_bytes,
    };
  }

  _writeArtifact(id, content) {
    const relative = path.join(
      '.startnight',
      'agent-observations',
      safeSegment(this.projectId),
      `${id}.json`,
    );
    const absolute = path.join(this.root, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const temp = `${absolute}.tmp-${randomUUID()}`;
    writeFileSync(temp, content, 'utf8');
    renameSync(temp, absolute);
    return relative.replace(/\\/g, '/');
  }
}

export function createObservationRecorder(options = {}) {
  return new AgentToolObservationRecorder(options);
}
