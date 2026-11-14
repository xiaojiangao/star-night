import { randomUUID } from 'node:crypto';

/**
 * Short-lived conversational state for "which candidate did you mean?".
 * It is deliberately in memory: this is Runtime working state, not Memory,
 * RAG evidence, or project data. A restart loses pending questions.
 */
export class PendingDisambiguationStore {
  constructor({ ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
    this.ttlMs = ttlMs;
    this.now = now;
    this.records = new Map();
  }

  _key(projectId, sessionId) {
    return `${projectId}::${sessionId || 'default'}`;
  }

  _expire(record) {
    if (record && record.expiresAt <= this.now() && record.status === 'PENDING') {
      record.status = 'EXPIRED';
      return true;
    }
    return false;
  }

  set({
    projectId,
    sessionId,
    intent,
    target,
    candidates,
    question = null,
  }) {
    const now = this.now();
    const record = {
      id: randomUUID(),
      projectId,
      sessionId: sessionId || 'default',
      intent,
      target,
      candidates: candidates.map((file, index) => ({
        index: index + 1,
        path: file.path,
        status: file.status,
        fileId: file.fileId ?? null,
      })),
      question,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      status: 'PENDING',
    };
    this.records.set(this._key(projectId, sessionId), record);
    return this.public(record);
  }

  get(projectId, sessionId) {
    const key = this._key(projectId, sessionId);
    const record = this.records.get(key);
    if (!record) return null;
    if (this._expire(record) || record.status !== 'PENDING') {
      this.records.delete(key);
      return null;
    }
    return record;
  }

  match(projectId, sessionId, question) {
    const record = this.get(projectId, sessionId);
    if (!record) return null;
    return parseDisambiguationReply(question, record.candidates);
  }

  resolve(projectId, sessionId) {
    const record = this.get(projectId, sessionId);
    if (!record) return null;
    record.status = 'RESOLVED';
    this.records.delete(this._key(projectId, sessionId));
    return this.public(record);
  }

  cancel(projectId, sessionId) {
    const record = this.get(projectId, sessionId);
    if (!record) return null;
    record.status = 'CANCELLED';
    this.records.delete(this._key(projectId, sessionId));
    return this.public(record);
  }

  public(record) {
    if (!record) return null;
    return {
      id: record.id,
      intent: record.intent,
      target: record.target,
      candidates: record.candidates.map((candidate) => ({ ...candidate })),
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      status: record.status,
    };
  }
}

const CHINESE_DIGITS = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9,
};

function parseChineseNumber(value) {
  const text = String(value ?? '').trim();
  if (/^\d+$/.test(text)) return Number(text);
  if (!text) return null;
  if (text === '十') return 10;
  if (text.includes('十')) {
    const [tens, ones] = text.split('十');
    const high = tens ? CHINESE_DIGITS[tens] : 1;
    const low = ones ? CHINESE_DIGITS[ones] : 0;
    if (high == null || low == null) return null;
    return high * 10 + low;
  }
  if (text.length === 1 && CHINESE_DIGITS[text] != null) return CHINESE_DIGITS[text];
  return null;
}

/**
 * Parse only the short replies that can refer to a pending candidate list.
 * Anything else is a new topic and must not silently reuse an old selection.
 */
export function parseDisambiguationReply(question, candidates = []) {
  const text = String(question ?? '').trim();
  if (!text) return { kind: 'other' };
  if (/^(取消|算了|不用了|cancel|stop)$/i.test(text)) return { kind: 'cancel' };
  if (/(换一个|换个文件|重新找|重新发现|重新选择)/.test(text)) return { kind: 'restart' };
  if (/^(不是这个|不是它|不，)/.test(text)) {
    const rest = text.replace(/^(不是这个|不是它|不，)\s*[，,]?\s*/, '');
    const ordinal = parseDisambiguationReply(rest, candidates);
    return ordinal.kind === 'other' ? { kind: 'other' } : ordinal;
  }

  const ordinalMatch = text.match(/^(?:第)?\s*([一二两三四五六七八九十\d]+)\s*(?:个|条|项)?\s*(?:文件)?$/);
  if (ordinalMatch) {
    const index = parseChineseNumber(ordinalMatch[1]);
    return index == null ? { kind: 'other' } : { kind: 'ordinal', index };
  }

  const normalized = text.replace(/^["'“”‘’]|["'“”‘’]$/g, '').replace(/\\/g, '/');
  const pathMatches = candidates.filter((candidate) => {
    const path = String(candidate.path || '').replace(/\\/g, '/');
    return path === normalized || path.endsWith(`/${normalized}`) || normalized.endsWith(`/${path}`);
  });
  if (pathMatches.length) {
    return pathMatches.length === 1
      ? { kind: 'path', path: pathMatches[0].path }
      : { kind: 'path-ambiguous', paths: pathMatches.map((candidate) => candidate.path) };
  }
  return { kind: 'other' };
}

export function createPendingDisambiguationStore(options) {
  return new PendingDisambiguationStore(options);
}
