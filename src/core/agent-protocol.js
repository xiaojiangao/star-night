import { randomUUID } from 'node:crypto';

const TAINTS = new Set(['trusted', 'untrusted', 'mixed']);
const KINDS = new Set(['request', 'response', 'event', 'handoff', 'challenge']);
const AGENTS = new Set(['supervisor', 'researcher', 'operator', 'reviewer', 'blackboard']);
const MAX_PAYLOAD_BYTES = 64 * 1024;
const SENSITIVE = [
  /sk-[A-Za-z0-9_-]{16,}/,
  /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/,
  /(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/i,
];

const ROUTES = {
  supervisor: new Set(['researcher', 'operator', 'reviewer', 'blackboard']),
  researcher: new Set(['supervisor', 'blackboard']),
  operator: new Set(['supervisor', 'blackboard']),
  reviewer: new Set(['supervisor', 'blackboard']),
  blackboard: new Set(['supervisor']),
};

const INTENTS = {
  'task.request': {
    required: { goal: 'string', question: 'string' },
    optional: { scope: 'string', evidenceIds: 'array' },
  },
  'task.result': {
    required: { answer: 'string', verification: 'object' },
    optional: { citations: 'array', claims: 'array', evidenceIds: 'array', runId: 'string' },
  },
  'review.challenge': {
    required: { reason: 'string' },
    optional: { claims: 'array', evidenceIds: 'array' },
  },
  'review.verdict': {
    required: { approved: 'boolean' },
    optional: { issues: 'array', reason: 'string' },
  },
  'arbitration': {
    required: { decision: 'string', rationale: 'string' },
    optional: { rounds: 'number' },
  },
  'task.start': {
    required: { role: 'string' },
    optional: {},
  },
};

export class AgentProtocolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'AgentProtocolError';
    this.code = code;
  }
}

function typeOk(value, type) {
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return value != null && typeof value === 'object' && !Array.isArray(value);
  return typeof value === type;
}

export function validateAgentMessage(message = {}) {
  for (const field of ['id', 'runId', 'traceId', 'from', 'to', 'kind', 'intent', 'payload', 'taint']) {
    if (message[field] == null) {
      throw new AgentProtocolError('MESSAGE_FIELD', `消息缺少字段：${field}`);
    }
  }
  if (!AGENTS.has(message.from) || !AGENTS.has(message.to)) {
    throw new AgentProtocolError('MESSAGE_AGENT', '消息的 from/to 不是已注册 Agent。');
  }
  if (!ROUTES[message.from]?.has(message.to)) {
    // SEC-09: experts report to the Supervisor, never directly to each other
    // or by granting another agent a capability.
    throw new AgentProtocolError(
      'MESSAGE_ROUTE',
      `不允许 ${message.from} → ${message.to} 的直连消息。`,
    );
  }
  if (!KINDS.has(message.kind)) {
    throw new AgentProtocolError('MESSAGE_KIND', `未知消息类型：${message.kind}`);
  }
  if (!TAINTS.has(message.taint)) {
    throw new AgentProtocolError('MESSAGE_TAINT', `未知 taint：${message.taint}`);
  }
  const schema = INTENTS[message.intent];
  if (!schema) {
    throw new AgentProtocolError('MESSAGE_INTENT', `未注册的 intent：${message.intent}`);
  }
  for (const [key, type] of Object.entries(schema.required)) {
    if (!typeOk(message.payload?.[key], type)) {
      throw new AgentProtocolError(
        'MESSAGE_SCHEMA',
        `intent ${message.intent} 的 payload.${key} 必须是 ${type}`,
      );
    }
  }
  for (const [key, type] of Object.entries(schema.optional ?? {})) {
    if (message.payload?.[key] != null && !typeOk(message.payload[key], type)) {
      throw new AgentProtocolError(
        'MESSAGE_SCHEMA',
        `intent ${message.intent} 的 payload.${key} 必须是 ${type}`,
      );
    }
  }
  const text = JSON.stringify(message.payload);
  if (Buffer.byteLength(text, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new AgentProtocolError('MESSAGE_TOO_LARGE', '消息 payload 超过 64KB。');
  }
  if (SENSITIVE.some((pattern) => pattern.test(text))) {
    throw new AgentProtocolError('MESSAGE_SECRET', '消息中包含疑似密钥，拒绝进入模型上下文。');
  }
  return true;
}

export function createAgentMessage({
  runId,
  traceId,
  from,
  to,
  kind,
  intent,
  payload,
  evidence = null,
  confidence = null,
  taint = 'trusted',
  provenance = null,
} = {}) {
  const message = {
    id: randomUUID(),
    runId,
    traceId,
    from,
    to,
    kind,
    intent,
    payload,
    evidence,
    confidence,
    taint,
    provenance,
    createdAt: Date.now(),
  };
  validateAgentMessage(message);
  return message;
}

export function appendAgentMessage(db, message) {
  validateAgentMessage(message);
  db.prepare(`
    INSERT INTO agent_messages
      (id, run_id, trace_id, from_agent, to_agent, kind, intent, payload,
       evidence, confidence, taint, provenance, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    message.id,
    message.runId,
    message.traceId,
    message.from,
    message.to,
    message.kind,
    message.intent,
    JSON.stringify(message.payload),
    message.evidence == null ? null : JSON.stringify(message.evidence),
    message.confidence,
    message.taint,
    message.provenance == null ? null : JSON.stringify(message.provenance),
    message.createdAt ?? Date.now(),
  );
  return message;
}

export function listAgentMessages(db, runId) {
  return db.prepare(`
    SELECT * FROM agent_messages WHERE run_id = ? ORDER BY rowid ASC
  `).all(runId).map((row) => ({
    id: row.id,
    runId: row.run_id,
    traceId: row.trace_id,
    from: row.from_agent,
    to: row.to_agent,
    kind: row.kind,
    intent: row.intent,
    payload: safeParse(row.payload, {}),
    evidence: safeParse(row.evidence, null),
    confidence: row.confidence,
    taint: row.taint,
    provenance: safeParse(row.provenance, null),
    createdAt: row.created_at,
  }));
}

export class Blackboard {
  constructor({ db, runId }) {
    this.db = db;
    this.runId = runId;
  }

  get(key) {
    const row = this.db.prepare(
      'SELECT * FROM agent_blackboard WHERE run_id = ? AND key = ?',
    ).get(this.runId, key);
    if (!row) return null;
    return {
      key: row.key,
      value: safeParse(row.value, null),
      version: row.version,
      updatedBy: row.updated_by,
      updatedAt: row.updated_at,
    };
  }

  list() {
    return this.db.prepare(
      'SELECT * FROM agent_blackboard WHERE run_id = ? ORDER BY key',
    ).all(this.runId).map((row) => this.get(row.key));
  }

  set(key, value, { updatedBy = 'supervisor', expectedVersion = null } = {}) {
    const current = this.get(key);
    if (expectedVersion != null && (current?.version ?? 0) !== expectedVersion) {
      throw new AgentProtocolError(
        'BLACKBOARD_VERSION',
        `黑板 key ${key} 版本冲突：期望 ${expectedVersion}，实际 ${current?.version ?? 0}`,
      );
    }
    const version = (current?.version ?? 0) + 1;
    this.db.prepare(`
      INSERT INTO agent_blackboard (run_id, key, value, version, updated_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, key) DO UPDATE SET
        value = excluded.value,
        version = excluded.version,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
    `).run(this.runId, key, JSON.stringify(value), version, updatedBy, Date.now());
    return this.get(key);
  }
}

/**
 * AGT-03: replay is derived only from persisted messages and tool calls.
 */
export function replayAgentRun(db, runId) {
  const messages = listAgentMessages(db, runId);
  const toolCalls = db.prepare(`
    SELECT id, run_id, tool, status, policy, decision, risk, error, duration_ms, created_at
    FROM tool_calls WHERE run_id = ? ORDER BY created_at ASC
  `).all(runId);
  const blackboard = new Blackboard({ db, runId }).list();
  return { runId, messages, toolCalls, blackboard };
}

function safeParse(value, fallback) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
