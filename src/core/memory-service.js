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
        updatedAt: memory.updatedAt,
      },
    });
  }

  propose({
    content,
    type = 'fact',
    scope = 'project',
    memKey = null,
    sourceType = 'user_explicit',
    sourceChunkId = null,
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

    const key = memKey ? normalizeKey(memKey) : normalizeKey(text);
    const existing = this.db.prepare(`
      SELECT * FROM memories
      WHERE project_id = ? AND scope = ? AND mem_key = ? AND status IN ('active', 'proposed')
      ORDER BY created_at DESC
      LIMIT 1
    `).get(this.projectId, scope, key);

    if (existing && normalizeContent(existing.content) === text) {
      return { memory: this._row(existing), duplicate: true, conflict: false };
    }

    const id = randomUUID();
    const now = Date.now();
    const normalizedConfidence = Math.min(Math.max(Number(confidence) || 0.8, 0), 1);
    const normalizedImportance = Math.max(Number(importance) || 1, 1);

    withTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO memories
          (id, scope, project_id, type, mem_key, content, confidence, importance,
           sensitivity, taint, status, source_type, source_chunk_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)
      `).run(
        id, scope, this.projectId, type, key, text,
        normalizedConfidence, normalizedImportance,
        sensitivity, memoryTaint, sourceType, sourceChunkId, now, now,
      );
      this._index(id, text, key);
      this._event(id, 'propose', 'user', null, hash(text));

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

  activate(id, { supersedeExisting = false, actor = 'user' } = {}) {
    const row = this._require(id);
    if (row.status === 'active') return this.get(id);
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

  retrieve(query, { limit = 6 } = {}) {
    const ftsQuery = buildFtsQuery(query);
    if (!ftsQuery) return [];
    const rows = this.db.prepare(`
      SELECT m.*, bm25(memories_fts) AS bm25_score
      FROM memories_fts
      JOIN memories m ON m.id = memories_fts.memory_id
      WHERE memories_fts MATCH ? AND m.project_id = ? AND m.status = 'active'
      ORDER BY bm25(memories_fts)
      LIMIT ?
    `).all(ftsQuery, this.projectId, Math.max(limit * 5, 20));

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

    if (ranked.length) {
      const mark = this.db.prepare(
        'UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?',
      );
      for (const row of ranked) mark.run(now, row.id);
    }

    return ranked.map((row) => this._row(row));
  }

  exportJsonl() {
    return this.list({ status: 'all', limit: 1000 })
      .map((memory) => JSON.stringify({
        schema_version: 1,
        ...memory,
      }))
      .join('\n');
  }

  _require(id) {
    const row = this.db.prepare(
      'SELECT * FROM memories WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (!row) throw new MemoryError('MEMORY_NOT_FOUND', '找不到这条记忆。');
    return row;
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
