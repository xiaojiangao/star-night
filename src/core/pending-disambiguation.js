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
    this.opens = new Map();
    this.searches = new Map();
  }

  recordSearch(projectId, sessionId, { files = [], descriptor = '' } = {}) {
    this.searches.set(this._key(projectId, sessionId), {
      files: files.map((file) => (typeof file === 'string' ? file : file.path)).filter(Boolean),
      descriptor: String(descriptor ?? ''),
      at: this.now(),
    });
  }

  lastSearch(projectId, sessionId) {
    return this.searches.get(this._key(projectId, sessionId)) ?? null;
  }

  clearSearch(projectId, sessionId) {
    this.searches.delete(this._key(projectId, sessionId));
  }

  recordOpen(projectId, sessionId, file) {
    const key = this._key(projectId, sessionId);
    const previous = this.opens.get(key);
    const entry = {
      path: String(file.path ?? ''),
      format: file.format ?? null,
      at: this.now(),
      via: file.via ?? 'runtime',
    };
    this.opens.set(key, {
      last: entry,
      recent: [entry, ...(previous?.recent ?? [])].slice(0, 10),
    });
    return entry;
  }

  lastOpen(projectId, sessionId) {
    return this.opens.get(this._key(projectId, sessionId))?.last ?? null;
  }

  _key(projectId, sessionId) {
    return `${projectId}::${sessionId || 'default'}`;
  }

  _expire(record) {
    if (
      record
      && record.expiresAt <= this.now()
      && ['PENDING', 'RESOLVED'].includes(record.status)
    ) {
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
      lastSelectedIndex: null,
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

  /**
   * A resolved selection stays available as short-lived conversation context:
   * "第一个" followed by "那第二个呢" should select the second candidate
   * without re-discovering the whole workspace.
   */
  getContext(projectId, sessionId) {
    const key = this._key(projectId, sessionId);
    const record = this.records.get(key);
    if (!record) return null;
    if (this._expire(record) || !['PENDING', 'RESOLVED'].includes(record.status)) {
      this.records.delete(key);
      return null;
    }
    return record;
  }

  match(projectId, sessionId, question) {
    const record = this.getContext(projectId, sessionId);
    if (!record) return null;
    return parseDisambiguationReply(question, record.candidates);
  }

  resolve(projectId, sessionId, selectedIndex = null) {
    const record = this.getContext(projectId, sessionId);
    if (!record) return null;
    record.status = 'RESOLVED';
    record.lastSelectedIndex = selectedIndex;
    record.expiresAt = this.now() + this.ttlMs;
    return this.public(record);
  }

  cancel(projectId, sessionId) {
    const key = this._key(projectId, sessionId);
    const record = this.records.get(key);
    if (!record) return null;
    record.status = 'CANCELLED';
    this.records.delete(key);
    return this.public(record);
  }

  public(record) {
    if (!record) return null;
    return {
      id: record.id,
      intent: record.intent,
      target: record.target,
      candidates: record.candidates.map((candidate) => ({ ...candidate })),
      lastSelectedIndex: record.lastSelectedIndex ?? null,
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
  let action = false;
  let text = String(question ?? '').trim()
    .replace(/[呢吗？?。！!]+$/g, '')
    .replace(/^(?:请|帮我|麻烦)\s*/, '');
  text = text
    .replace(/^(?:打开|查看|预览|定位|显示|看一下|看看)\s*/, (match) => {
      action = true;
      return '';
    })
    .replace(/^(那|那么|还有|再看|我要|我想|换成|改成)\s*[，,]?\s*/, '');
  text = text.trim();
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
    return index == null ? { kind: 'other' } : { kind: 'ordinal', index, action };
  }

  const normalized = text.replace(/^["'“”‘’]|["'“”‘’]$/g, '').replace(/\\/g, '/');
  const pathMatches = candidates.filter((candidate) => {
    const path = String(candidate.path || '').replace(/\\/g, '/');
    return path === normalized || path.endsWith(`/${normalized}`) || normalized.endsWith(`/${path}`);
  });
  if (pathMatches.length) {
    return pathMatches.length === 1
      ? { kind: 'path', path: pathMatches[0].path, action }
      : { kind: 'path-ambiguous', paths: pathMatches.map((candidate) => candidate.path), action };
  }
  return { kind: 'other' };
}

export function createPendingDisambiguationStore(options) {
  return new PendingDisambiguationStore(options);
}
