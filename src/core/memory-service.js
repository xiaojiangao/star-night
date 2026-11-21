import { createHash, randomUUID } from 'node:crypto';

import { withTransaction } from './outbox.js';
import { assertTransition } from './state-machine.js';
import { SyncOutbox } from './sync-outbox.js';
import { buildFtsQuery, tokenize } from './text.js';

const SENSITIVE_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
  /(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/i,
  /\b\d{17}[\dXx]\b/,
];

const EVIDENCE_STATUSES = new Set(['verified', 'inferred', 'uncertain']);

const TYPE_WEIGHTS = {
  decision: 1.3,
  glossary: 1.3,
  preference: 1.2,
  fact: 1,
  entity: 1,
  outcome: 0.9,
  open_question: 0.7,
};

const RECENCY_DECAY_MS = 30 * 24 * 60 * 60 * 1000;

// SEC-03: content derived from files/tools/web/imports is not automatically a
// trusted fact or decision. A user confirmation is required to promote it.
const UNTRUSTED_SOURCE_TYPES = new Set([
  'file', 'tool', 'web', 'import', 'imported', 'inferred', 'sync', 'handoff',
]);

export class MemoryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

function significantTokens(value) {
  return new Set(
    tokenize(value).filter((token) => /^[a-z0-9][a-z0-9_.-]*$/i.test(token) && token.length >= 2),
  );
}

function characterSet(value) {
  return new Set(
    String(value ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ''),
  );
}

function isSimilar(a, b) {
  // Different concrete values (HMAC vs RSA, 5s vs 30s) must stay a conflict,
  // never be silently merged as "similar wording".
  const sigLeft = significantTokens(a);
  const sigRight = significantTokens(b);
  for (const token of sigLeft) if (!sigRight.has(token)) return false;
  for (const token of sigRight) if (!sigLeft.has(token)) return false;

  const left = characterSet(a);
  const right = characterSet(b);
  if (!left.size || !right.size) return false;
  let intersection = 0;
  for (const char of left) if (right.has(char)) intersection += 1;
  const containment = intersection / Math.min(left.size, right.size);
  return containment >= 0.75;
}

function normalizeContent(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeKey(value) {
  return normalizeContent(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 80);
}

function recencyWeight(updatedAt, now = Date.now()) {
  if (!updatedAt) return 1;
  const age = Math.max(0, now - updatedAt);
  return 0.6 + 0.4 * Math.max(0, 1 - age / RECENCY_DECAY_MS);
}

/**
 * Memory kernel (M0-A slice): explicit project memories with audit, dedupe,
 * conflict links, retrieval and JSONL export. Automatic extraction, session
 * summaries and vector recall belong to M1/M0-B.
 */
export class MemoryService {
  constructor({ db, projectId }) {
    if (!db) throw new Error('MemoryService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.sync = new SyncOutbox({ db, projectId });
  }

  _syncMemory(memory, op = 'upsert') {
    this.sync.enqueue({
      entityType: 'memory',
      entityId: memory.id,
      op,
      stateVersion: memory.version ?? 1,
      payload: {
        id: memory.id,
        type: memory.type,
        scope: memory.scope,
        memKey: memory.memKey,
        content: memory.content,
        status: memory.status,
        confidence: memory.confidence,
        importance: memory.importance,
        taint: memory.taint ?? 'trusted',
        evidenceStatus: memory.evidenceStatus ?? 'uncertain',
        updatedAt: memory.updatedAt,
      },
    });
  }

  propose({
    content,
    type = 'fact',
    scope = 'project',
    memKey = null,
    chatId = null,
    sourceType = 'user_explicit',
    sourceChunkId = null,
    sourceChunkIds = [],
    sourceRunId = null,
    evidenceStatus = 'uncertain',
    confidence = 0.8,
    importance = 1,
    sensitivity = 'normal',
    taint = null,
    trust = null,
    confirmedByUser = false,
  } = {}) {
    const text = normalizeContent(content);
    if (text.length < 2) throw new MemoryError('EMPTY_MEMORY', '记忆内容过短。');
    if (text.length > 2000) throw new MemoryError('MEMORY_TOO_LONG', '记忆内容超过 2000 字。');
    if (sensitivity !== 'sensitive' && SENSITIVE_PATTERNS.some((pattern) => pattern.test(text))) {
      throw new MemoryError('SENSITIVE_REJECTED', '疑似密钥或敏感信息，拒绝写入记忆。');
    }
    if (!['fact', 'preference', 'decision', 'glossary', 'entity', 'open_question', 'outcome'].includes(type)) {
      throw new MemoryError('UNKNOWN_TYPE', `未知记忆类型：${type}`);
    }
    if (!['project', 'global', 'session'].includes(scope)) {
      throw new MemoryError('UNKNOWN_SCOPE', `未知记忆范围：${scope}`);
    }
    if (!EVIDENCE_STATUSES.has(evidenceStatus)) {
      throw new MemoryError('UNKNOWN_EVIDENCE_STATUS', `未知证据状态：${evidenceStatus}`);
    }
    const sourceUntrusted = trust
      ? trust !== 'trusted'
      : UNTRUSTED_SOURCE_TYPES.has(String(sourceType));
    if (
      sourceUntrusted
      && !confirmedByUser
      && ['fact', 'decision'].includes(type)
    ) {
      throw new MemoryError(
        'UNTRUSTED_PROMOTION',
        '不可信来源的内容不能自动提升为 fact / decision，需要用户确认。',
      );
    }
    const memoryTaint = taint ?? (sourceUntrusted ? 'untrusted' : 'trusted');
    if (!['trusted', 'untrusted', 'mixed'].includes(memoryTaint)) {
      throw new MemoryError('UNKNOWN_TAINT', `未知 taint：${memoryTaint}`);
    }

    const chunkSourceIds = [...new Set([
      sourceChunkId,
      ...(Array.isArray(sourceChunkIds) ? sourceChunkIds : []),
    ].filter(Boolean))];
    const primaryChunkId = chunkSourceIds[0] ?? null;
    const sourceRefs = chunkSourceIds.length ? chunkSourceIds : [null];
    const requestedEvidenceStatus = evidenceStatus;
    // A proposal cannot certify its own evidence. verified is only set by
    // verifyEvidence() after source chunks are checked.
    const effectiveEvidenceStatus = evidenceStatus === 'verified' ? 'uncertain' : evidenceStatus;

    const key = memKey ? normalizeKey(memKey) : normalizeKey(text);
    const existing = this.db.prepare(`
      SELECT * FROM memories
      WHERE project_id = ? AND scope = ? AND mem_key = ? AND status IN ('active', 'proposed')
      ORDER BY created_at DESC
      LIMIT 1
    `).get(this.projectId, scope, key);

    const normalizedConfidence = Math.min(Math.max(Number(confidence) || 0.8, 0), 1);
    const normalizedImportance = Math.max(Number(importance) || 1, 1);

    if (existing && normalizeContent(existing.content) === text) {
      for (const chunkId of sourceRefs) {
        this._addSource(existing.id, sourceType, chunkId, sourceRunId);
      }
      return { memory: this.get(existing.id), duplicate: true, conflict: false };
    }
    if (existing && existing.type === type && isSimilar(existing.content, text)) {
      for (const chunkId of sourceRefs) {
        this._addSource(existing.id, sourceType, chunkId, sourceRunId);
      }
      this.db.prepare(`
        UPDATE memories
        SET confidence = MAX(confidence, ?), importance = MAX(importance, ?), updated_at = ?
        WHERE id = ?
      `).run(normalizedConfidence, normalizedImportance, Date.now(), existing.id);
      this._syncMemory(this.get(existing.id));
      return {
        memory: this.get(existing.id),
        duplicate: false,
        merged: true,
        conflict: false,
        mergedInto: existing.id,
      };
    }

    const id = randomUUID();
    const now = Date.now();

    withTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO memories
          (id, scope, project_id, chat_id, type, mem_key, content, confidence, importance,
           sensitivity, taint, evidence_status, status, source_type, source_chunk_id,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)
      `).run(
        id, scope, this.projectId, chatId, type, key, text,
        normalizedConfidence, normalizedImportance,
        sensitivity, memoryTaint, effectiveEvidenceStatus, sourceType, primaryChunkId, now, now,
      );
      this._index(id, text, key);
      this._event(id, 'propose', 'user', null, hash(text));
      if (requestedEvidenceStatus === 'verified') {
        this._event(
          id,
          'evidence_status_downgraded',
          'system',
          null,
          null,
          'verified requires evidence verification after proposal',
        );
      }
      for (const chunkId of sourceRefs) {
        this._addSource(id, sourceType, chunkId, sourceRunId);
      }

      if (existing) {
        this.db.prepare(`
          INSERT OR IGNORE INTO memory_links (from_id, to_id, relation)
          VALUES (?, ?, 'contradicts')
        `).run(id, existing.id);
        this._event(existing.id, 'update', 'system', hash(existing.content), hash(existing.content), 'detected conflict');
      }

      this._syncMemory({
        id,
        type,
        scope,
        memKey: key,
        content: text,
        status: 'proposed',
        confidence: normalizedConfidence,
        importance: normalizedImportance,
        taint: memoryTaint,
        evidenceStatus: effectiveEvidenceStatus,
        version: 1,
        updatedAt: now,
      });
    });

    return {
      memory: this.get(id),
      duplicate: false,
      conflict: Boolean(existing),
      conflictsWith: existing ? existing.id : null,
    };
  }

  /**
   * Set verified only after the caller has checked source chunks. The checks
   * are intentionally explicit: a chunk reference alone is not proof that the
   * chunk supports the memory conclusion.
   */
  verifyEvidence(id, { checks = [], actor = 'system' } = {}) {
    const row = this._require(id);
    if (!Array.isArray(checks) || !checks.length) {
      throw new MemoryError('EVIDENCE_REQUIRED', '证据核验至少需要一条 Chunk 检查。');
    }
    const sourceRefs = new Set([
      row.source_chunk_id,
      ...this.sources(id).map((source) => source.sourceRef),
    ].filter(Boolean));
    const normalized = checks.map((check) => ({
      chunkId: String(check?.chunkId ?? ''),
      contains: String(check?.contains ?? ''),
    }));
    for (const check of normalized) {
      if (!check.chunkId || !check.contains) {
        throw new MemoryError('EVIDENCE_CHECK_INVALID', '证据检查缺少 chunkId 或 contains。');
      }
      if (!sourceRefs.has(check.chunkId)) {
        throw new MemoryError('EVIDENCE_SOURCE_MISMATCH', `证据 Chunk 不属于该记忆来源：${check.chunkId}`);
      }
      const chunk = this.db.prepare(`
        SELECT c.content FROM chunks c
        JOIN files f ON f.id = c.file_id
        WHERE c.id = ? AND f.project_id = ?
      `).get(check.chunkId, this.projectId);
      if (!chunk) {
        throw new MemoryError('EVIDENCE_CHUNK_NOT_FOUND', `找不到证据 Chunk：${check.chunkId}`);
      }
      if (!String(chunk.content).includes(check.contains)) {
        throw new MemoryError(
          'EVIDENCE_MISMATCH',
          `Chunk 未包含预期证据：${check.chunkId} / ${check.contains}`,
        );
      }
    }
    withTransaction(this.db, () => {
      this.db.prepare(
        "UPDATE memories SET evidence_status = 'verified', updated_at = ? WHERE id = ?",
      ).run(Date.now(), id);
      this._event(
        id,
        'evidence_verified',
        actor,
        null,
        null,
        JSON.stringify(normalized),
      );
      this._syncMemory(this.get(id));
    });
    return this.get(id);
  }

  activate(id, { supersedeExisting = false, actor = 'user' } = {}) {
    const row = this._require(id);
    if (row.status === 'active') return this.get(id);
    if (row.source_type === 'answer' && row.evidence_status === 'verified') {
      const proof = this.db.prepare(`
        SELECT 1 AS found FROM memory_events
        WHERE memory_id = ? AND action = 'evidence_verified'
        LIMIT 1
      `).get(id);
      if (!proof) {
        throw new MemoryError(
          'EVIDENCE_NOT_VERIFIED',
          'answer 来源的 verified 需要先通过服务端证据核验。',
        );
      }
    }
    if (
      row.sensitivity !== 'sensitive'
      && SENSITIVE_PATTERNS.some((pattern) => pattern.test(String(row.content ?? '')))
    ) {
      throw new MemoryError('SENSITIVE_REJECTED', '疑似密钥或敏感信息，拒绝写入记忆。');
    }
    assertTransition('memory', row.status, 'active');
    withTransaction(this.db, () => {
      if (supersedeExisting) {
        const others = this.db.prepare(`
          SELECT * FROM memories
          WHERE project_id = ? AND scope = ? AND mem_key = ? AND id <> ? AND status = 'active'
        `).all(this.projectId, row.scope, row.mem_key, id);
        for (const other of others) {
          assertTransition('memory', other.status, 'superseded');
          this.db.prepare(`
            UPDATE memories SET status = 'superseded', supersedes_id = ?, updated_at = ? WHERE id = ?
          `).run(id, Date.now(), other.id);
          this.db.prepare(`
            INSERT OR IGNORE INTO memory_links (from_id, to_id, relation)
            VALUES (?, ?, 'supersedes')
          `).run(id, other.id);
          this._event(other.id, 'update', actor, hash(other.content), hash(other.content), 'superseded');
          this._syncMemory(this.get(other.id));
        }
      }
      this.db.prepare(
        'UPDATE memories SET status = ?, updated_at = ? WHERE id = ?',
      ).run('active', Date.now(), id);
      this._event(id, 'activate', actor, hash(row.content), hash(row.content));
      this._syncMemory(this.get(id));
    });
    return this.get(id);
  }

  reject(id, { actor = 'user' } = {}) {
    const row = this._require(id);
    if (row.status === 'rejected') return this.get(id);
    assertTransition('memory', row.status, 'rejected');
    withTransaction(this.db, () => {
      this.db.prepare('UPDATE memories SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
        .run('rejected', Date.now(), id, row.status);
      this._event(id, 'reject', actor, hash(row.content), hash(row.content));
      this._syncMemory(this.get(id));
    });
    return this.get(id);
  }

  forget(id, { actor = 'user' } = {}) {
    const row = this._require(id);
    if (row.status === 'archived') return this.get(id);
    assertTransition('memory', row.status, 'archived');
    withTransaction(this.db, () => {
      this.db.prepare('UPDATE memories SET status = ?, updated_at = ? WHERE id = ? AND status = ?')
        .run('archived', Date.now(), id, row.status);
      this._event(id, 'archive', actor, hash(row.content), hash(row.content));
      this._syncMemory(this.get(id));
    });
    return this.get(id);
  }

  get(id) {
    const row = this.db.prepare(
      'SELECT * FROM memories WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return row ? this._row(row) : null;
  }

  list({ status = 'active', limit = 100 } = {}) {
    const rows = status === 'all'
      ? this.db.prepare(`
          SELECT * FROM memories WHERE project_id = ?
          ORDER BY updated_at DESC LIMIT ?
        `).all(this.projectId, limit)
      : this.db.prepare(`
          SELECT * FROM memories WHERE project_id = ? AND status = ?
          ORDER BY updated_at DESC LIMIT ?
        `).all(this.projectId, status, limit);
    return rows.map((row) => this._row(row));
  }

  retrieve(query, {
    limit = 6,
    scopes = ['project', 'global'],
    sessionId = null,
    includeSensitive = false,
  } = {}) {
    const ftsQuery = buildFtsQuery(query);
    if (!ftsQuery) return [];
    const allowedScopes = scopes.filter((scope) => (
      ['project', 'global', 'session'].includes(scope)
      && (scope !== 'session' || sessionId)
    ));
    if (!allowedScopes.length) return [];
    const scopeSql = allowedScopes.map(() => '?').join(',');
    const sessionSql = allowedScopes.includes('session')
      ? "AND (m.scope != 'session' OR m.chat_id = ?)"
      : '';
    const params = [ftsQuery, this.projectId, ...allowedScopes];
    if (sessionSql) params.push(sessionId);
    params.push(Math.max(limit * 5, 20));
    const rows = this.db.prepare(`
      SELECT m.*, bm25(memories_fts) AS bm25_score
      FROM memories_fts
      JOIN memories m ON m.id = memories_fts.memory_id
      WHERE memories_fts MATCH ? AND m.project_id = ? AND m.status = 'active'
        AND m.scope IN (${scopeSql}) ${sessionSql}
      ORDER BY bm25(memories_fts)
      LIMIT ?
    `).all(...params);

    const now = Date.now();
    const ranked = rows
      .map((row) => ({
        ...row,
        score: Math.max(0.0001, -row.bm25_score)
          * (TYPE_WEIGHTS[row.type] || 1)
          * Number(row.confidence ?? 0.8)
          * recencyWeight(row.updated_at, now),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    const visible = includeSensitive
      ? ranked
      : ranked.filter((row) => row.sensitivity !== 'sensitive');
    if (visible.length) {
      const mark = this.db.prepare(
        'UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?',
      );
      for (const row of visible) mark.run(now, row.id);
    }

    return visible.map((row) => this._row(row));
  }

  exportJsonl() {
    return this.list({ status: 'all', limit: 1000 })
      .map((memory) => JSON.stringify({
        schema_version: 1,
        ...memory,
        sources: this.sources(memory.id),
      }))
      .join('\n');
  }

  /**
   * MEM-06: JSONL round-trip preserves ids, status, timestamps and provenance.
   * Re-importing the same file is a no-op rather than creating duplicates.
   */
  importJsonl(jsonl, { actor = 'import' } = {}) {
    const lines = String(jsonl ?? '').split(/\r?\n/).filter((line) => line.trim());
    const result = { imported: 0, duplicates: 0, rejected: 0 };
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO memories
        (id, scope, project_id, chat_id, type, mem_key, content, structured,
         confidence, importance, sensitivity, taint, evidence_status, status, source_type,
         source_chunk_id, supersedes_id, version, last_used_at, use_count,
         created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const line of lines) {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        result.rejected += 1;
        continue;
      }
      if (!record?.id || !record.content) {
        result.rejected += 1;
        continue;
      }
      if (this.db.prepare(
        'SELECT 1 AS found FROM memories WHERE id = ? AND project_id = ?',
      ).get(record.id, this.projectId)) {
        result.duplicates += 1;
        continue;
      }
      const now = Date.now();
      const evidenceStatus = EVIDENCE_STATUSES.has(record.evidenceStatus)
        ? record.evidenceStatus
        : 'uncertain';
      const inserted = insert.run(
        record.id,
        record.scope ?? 'project',
        this.projectId,
        record.chatId ?? null,
        record.type ?? 'fact',
        record.memKey ?? null,
        normalizeContent(record.content),
        record.structured == null ? null : JSON.stringify(record.structured),
        record.confidence ?? 0.8,
        record.importance ?? 1,
        record.sensitivity ?? 'normal',
        record.taint ?? 'trusted',
        evidenceStatus,
        record.status ?? 'proposed',
        record.sourceType ?? 'imported',
        record.sourceChunkId ?? null,
        record.supersedesId ?? null,
        record.version ?? 1,
        record.lastUsedAt ?? null,
        record.useCount ?? 0,
        record.createdAt ?? now,
        record.updatedAt ?? now,
      );
      if (!inserted.changes) {
        result.duplicates += 1;
        continue;
      }
      this._index(record.id, normalizeContent(record.content), record.memKey ?? '');
      for (const source of Array.isArray(record.sources) ? record.sources : []) {
        this._addSource(record.id, source.sourceType, source.sourceRef, source.sourceRunId);
      }
      if (record.status === 'active') {
        this._event(record.id, 'activate', actor, null, hash(record.content));
      }
      result.imported += 1;
    }
    return result;
  }

  _require(id) {
    const row = this.db.prepare(
      'SELECT * FROM memories WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (!row) throw new MemoryError('MEMORY_NOT_FOUND', '找不到这条记忆。');
    return row;
  }

  _addSource(memoryId, sourceType, sourceRef = null, sourceRunId = null) {
    this.db.prepare(`
      INSERT OR IGNORE INTO memory_sources
        (memory_id, source_type, source_ref, source_run_id, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      memoryId,
      sourceType || 'unknown',
      sourceRef || '',
      sourceRunId || null,
      Date.now(),
    );
  }

  /**
   * KB-08 / MEM-05: evidence disappeared or changed, so conclusions that cited
   * it can no longer be treated as facts. The row is kept for review.
   */
  markNeedsReviewByChunkIds(chunkIds = []) {
    const ids = [...new Set(chunkIds.filter(Boolean))];
    if (!ids.length) return 0;
    const rows = this.db.prepare(`
      SELECT * FROM memories
      WHERE project_id = ? AND status IN ('active', 'proposed')
        AND source_chunk_id IN (${ids.map(() => '?').join(',')})
    `).all(this.projectId, ...ids);
    let changed = 0;
    for (const row of rows) {
      assertTransition('memory', row.status, 'needs_review');
      this.db.prepare(`
        UPDATE memories SET status = 'needs_review', updated_at = ? WHERE id = ?
      `).run(Date.now(), row.id);
      this._event(row.id, 'needs_review', 'system', hash(row.content), hash(row.content), 'source_missing');
      this._syncMemory(this.get(row.id));
      changed += 1;
    }
    return changed;
  }

  sources(memoryId) {
    return this.db.prepare(`
      SELECT source_type, source_ref, source_run_id, created_at
      FROM memory_sources WHERE memory_id = ?
      ORDER BY created_at ASC
    `).all(memoryId).map((row) => ({
      sourceType: row.source_type,
      sourceRef: row.source_ref,
      sourceRunId: row.source_run_id ?? null,
      createdAt: row.created_at,
    }));
  }

  _index(id, content, key) {
    const tokens = tokenize(`${content} ${key}`).join(' ');
    this.db.prepare(
      'INSERT INTO memories_fts (memory_id, tokens) VALUES (?, ?)',
    ).run(id, tokens);
  }

  _event(memoryId, action, actor, beforeHash, afterHash, detail = null) {
    this.db.prepare(`
      INSERT INTO memory_events (memory_id, action, actor, before_hash, after_hash, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(memoryId, action, actor, beforeHash, afterHash, detail, Date.now());
  }

  _row(row) {
    return {
      id: row.id,
      scope: row.scope,
      projectId: row.project_id,
      type: row.type,
      memKey: row.mem_key,
      content: row.content,
      confidence: row.confidence,
      importance: row.importance,
      sensitivity: row.sensitivity,
      taint: row.taint ?? 'trusted',
      evidenceStatus: row.evidence_status ?? 'uncertain',
      sourceCount: this.db.prepare(
        'SELECT COUNT(*) AS count FROM memory_sources WHERE memory_id = ?',
      ).get(row.id).count,
      status: row.status,
      sourceType: row.source_type,
      sourceChunkId: row.source_chunk_id,
      supersedesId: row.supersedes_id,
      version: row.version,
      useCount: row.use_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export function createMemoryService(options) {
  return new MemoryService(options);
}
