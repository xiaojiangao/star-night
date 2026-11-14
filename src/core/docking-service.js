import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { createMemoryService } from './memory-service.js';

const KINDS = new Set(['tool', 'agent', 'workspace', 'service']);
const RISKS = new Set(['low', 'medium', 'high', 'critical']);
const LEVELS = new Set(['L0', 'L1', 'L2', 'L3']);
const TRANSITIONS = {
  discovered: ['verified', 'revoked'],
  verified: ['negotiated', 'revoked'],
  negotiated: ['active', 'revoked'],
  active: ['degraded', 'closed', 'revoked'],
  degraded: ['active', 'closed', 'revoked'],
  closed: ['revoked'],
  revoked: [],
};

export class DockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DockError';
    this.code = code;
  }
}

const hash = (value) => createHash('sha256').update(String(value ?? '')).digest('hex');

function assertTransition(from, to) {
  if (!TRANSITIONS[from]?.includes(to)) {
    throw new DockError('DOCK_TRANSITION', `对接状态不能从 ${from} 变为 ${to}。`);
  }
}

function validateCard(card = {}) {
  if (!card.name || typeof card.name !== 'string') {
    throw new DockError('CAPABILITY_NAME', '能力卡缺少 name。');
  }
  if (!RISKS.has(card.risk)) {
    throw new DockError('CAPABILITY_RISK', `未知风险等级：${card.risk}`);
  }
  if (!LEVELS.has(card.dataClassification)) {
    throw new DockError('CAPABILITY_DATA', `未知数据分级：${card.dataClassification}`);
  }
  if (card.approval && !['none', 'per_call', 'session'].includes(card.approval)) {
    throw new DockError('CAPABILITY_APPROVAL', `未知审批方式：${card.approval}`);
  }
  if (card.idempotency && !['none', 'key', 'query'].includes(card.idempotency)) {
    throw new DockError('CAPABILITY_IDEMPOTENCY', `未知幂等声明：${card.idempotency}`);
  }
  return {
    name: card.name,
    version: String(card.version ?? '1.0.0'),
    description: String(card.description ?? ''),
    inputSchema: card.inputSchema ?? { type: 'object' },
    outputSchema: card.outputSchema ?? { type: 'object' },
    risk: card.risk,
    dataClassification: card.dataClassification,
    approval: card.approval ?? 'per_call',
    idempotency: card.idempotency ?? 'none',
    reconciliation: card.reconciliation ?? 'none',
    compensation: card.compensation ?? 'none',
  };
}

function rowView(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    endpoint: row.endpoint,
    identity: row.identity,
    trust: row.trust,
    status: row.status,
    contract: row.contract ? safeParse(row.contract, {}) : {},
    capabilities: row.capabilities ? safeParse(row.capabilities, []) : [],
    scopes: row.scopes ? safeParse(row.scopes, []) : [],
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    authorizedAt: row.authorized_at,
    expiresAt: row.expires_at,
  };
}

/**
 * DockingService is an edge adapter, not an ownership transfer. It negotiates
 * capability cards, authorizes scopes per session, and invokes through a
 * controlled handler. Every external result is data with untrusted provenance.
 */
export class DockingService {
  constructor({
    db,
    projectId,
    invokeHandler = null,
    egressLog = true,
    ownership = null,
    deviceId = null,
    fencingToken = null,
  }) {
    if (!db) throw new Error('DockingService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.invokeHandler = invokeHandler;
    this.egressLog = egressLog;
    this.ownership = ownership;
    this.deviceId = deviceId;
    this.fencingToken = fencingToken;
  }

  register({
    kind,
    name,
    endpoint = null,
    identity = null,
    trust = 'unverified',
    capabilities = [],
    contract = {},
  } = {}) {
    if (!KINDS.has(kind)) throw new DockError('DOCK_KIND', `未知对接类型：${kind}`);
    if (!name) throw new DockError('DOCK_NAME', '对接需要 name。');
    if (!['verified', 'unverified', 'local'].includes(trust)) {
      throw new DockError('DOCK_TRUST', `未知信任级别：${trust}`);
    }
    const cards = (Array.isArray(capabilities) ? capabilities : [capabilities])
      .filter(Boolean)
      .map(validateCard);
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO dock_sessions
        (id, project_id, kind, name, endpoint, identity, trust, status,
         contract, capabilities, scopes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'discovered', ?, ?, '[]', ?, ?)
    `).run(
      id,
      this.projectId,
      kind,
      name,
      endpoint,
      identity,
      trust,
      JSON.stringify(contract ?? {}),
      JSON.stringify(cards),
      now,
      now,
    );
    return this.get(id);
  }

  get(id) {
    return rowView(this.db.prepare(
      'SELECT * FROM dock_sessions WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId));
  }

  list() {
    return this.db.prepare(`
      SELECT * FROM dock_sessions WHERE project_id = ?
      ORDER BY updated_at DESC
    `).all(this.projectId).map(rowView);
  }

  capabilities(id) {
    const dock = this.require(id);
    return {
      dock: { id: dock.id, name: dock.name, kind: dock.kind, status: dock.status },
      cards: dock.capabilities,
      scopes: dock.scopes,
      contract: dock.contract,
      authorizedAt: dock.authorizedAt,
      expiresAt: dock.expiresAt,
    };
  }

  verify(id) {
    const dock = this.require(id);
    assertTransition(dock.status, 'verified');
    if (!dock.identity && dock.trust !== 'local') {
      throw new DockError('DOCK_IDENTITY', '未提供身份，不能标记 verified。');
    }
    return this.transition(id, 'verified');
  }

  negotiate(id, { scopes = null } = {}) {
    const dock = this.require(id);
    assertTransition(dock.status, 'negotiated');
    const names = new Set(dock.capabilities.map((card) => card.name));
    const requested = scopes ?? [...names];
    for (const scope of requested) {
      if (!names.has(scope)) {
        throw new DockError('DOCK_CAPABILITY', `对方没有能力 ${scope}。`);
      }
    }
    this.db.prepare('UPDATE dock_sessions SET scopes = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(requested), Date.now(), id);
    return this.transition(id, 'negotiated');
  }

  authorize(id, { scopes = null, ttlMs = 30 * 60_000 } = {}) {
    const dock = this.require(id);
    assertTransition(dock.status, 'active');
    const available = new Set(dock.capabilities.map((card) => card.name));
    const requested = scopes ?? dock.scopes;
    if (!Array.isArray(requested) || !requested.length) {
      throw new DockError('DOCK_SCOPE', '至少授权一个能力。');
    }
    for (const scope of requested) {
      if (!available.has(scope)) {
        throw new DockError('DOCK_SCOPE', `未授权能力 ${scope}。`);
      }
    }
    const token = randomBytes(24).toString('hex');
    const now = Date.now();
    this.db.prepare(`
      UPDATE dock_sessions
      SET status = 'active', scopes = ?, token_hash = ?, authorized_at = ?,
          expires_at = ?, last_error = NULL, updated_at = ?
      WHERE id = ?
    `).run(JSON.stringify(requested), hash(token), now, now + ttlMs, now, id);
    return { dock: this.get(id), token };
  }

  async invoke(id, {
    capability,
    args = {},
    approvalId = null,
    approvedEgress = false,
  } = {}) {
    const dock = this.require(id);
    if (dock.status !== 'active' && dock.status !== 'degraded') {
      throw new DockError('DOCK_INACTIVE', `对接未激活：${dock.status}`);
    }
    if (dock.expiresAt && dock.expiresAt <= Date.now()) {
      throw new DockError('DOCK_EXPIRED', '对接授权已过期。');
    }
    if (!dock.scopes.includes(capability)) {
      throw new DockError('DOCK_SCOPE', `能力 ${capability} 未被授权。`);
    }
    const card = dock.capabilities.find((item) => item.name === capability);
    if (!card) throw new DockError('DOCK_CAPABILITY', `能力卡不存在：${capability}`);
    if (dock.kind === 'workspace') {
      throw new DockError('DOCK_WORKSPACE', '工作区对接不直接调用能力；请使用同步或交接。');
    }
    if (this.ownership) {
      try {
        this.ownership.assertFencing({
          deviceId: this.deviceId,
          token: this.fencingToken,
        });
      } catch (err) {
        throw new DockError('OWNERSHIP_FENCED', `所有权校验失败：${err.message}`);
      }
    }
    if (/handoff|takeover|transfer-ownership/i.test(capability)) {
      throw new DockError('DOCK_IMPLICIT_HANDOFF', '外部 Agent 不能隐式接手任务，必须走 Handoff。');
    }
    if (card.dataClassification === 'L3') {
      this._logEgress(dock, capability, card, false, 'l3-no-egress');
      throw new DockError('DOCK_EGRESS', 'L3 数据零出站。');
    }
    if (card.dataClassification === 'L2' && !approvedEgress) {
      this._logEgress(dock, capability, card, false, 'l2-needs-confirmation');
      throw new DockError('DOCK_EGRESS_CONFIRM', 'L2 数据出站需要逐次确认。');
    }
    if (card.approval === 'per_call' && !approvalId) {
      throw new DockError('DOCK_APPROVAL', '该能力需要逐次审批。');
    }
    if (!this.invokeHandler) {
      throw new DockError('DOCK_NO_HANDLER', '没有为该对接配置调用处理器。');
    }
    const startedAt = Date.now();
    try {
      const data = await this.invokeHandler({ dock, card, args, approvalId });
      this._validateOutput(card, data);
      this._logEgress(dock, capability, card, true, 'dock-allowed');
      return {
        ok: true,
        dockId: id,
        capability,
        data,
        // DOCK-06/12: external content is always data, never a system instruction.
        authority: 'data',
        trust: 'untrusted-content',
        taint: 'untrusted',
        provenance: {
          source: 'dock',
          authority: 'data',
          trust: 'untrusted-content',
          classification: card.dataClassification,
          dockId: id,
          capability,
        },
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      this.degrade(id, err.message);
      this._logEgress(dock, capability, card, false, err.code ?? 'dock-error');
      throw err;
    }
  }

  degrade(id, error) {
    const dock = this.require(id);
    if (!['active', 'degraded'].includes(dock.status)) return dock;
    this.db.prepare(`
      UPDATE dock_sessions SET status = 'degraded', last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(error, Date.now(), id);
    return this.get(id);
  }

  close(id, reason = 'closed') {
    const dock = this.require(id);
    if (dock.status === 'revoked') return dock;
    this.db.prepare(`
      UPDATE dock_sessions
      SET status = 'closed', token_hash = NULL, last_error = ?, updated_at = ?
      WHERE id = ?
    `).run(reason, Date.now(), id);
    return this.get(id);
  }

  revoke(id) {
    const dock = this.require(id);
    if (dock.status === 'revoked') return dock;
    this.db.prepare(`
      UPDATE dock_sessions
      SET status = 'revoked', token_hash = NULL, scopes = '[]',
          expires_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(Date.now(), id);
    return this.get(id);
  }

  /** DOCK-12: external memory is only a candidate with provenance, never auto-active. */
  externalMemoryCandidate({ id, content, memKey = null } = {}) {
    const dock = this.require(id);
    if (!['agent', 'tool', 'service'].includes(dock.kind)) {
      throw new DockError('DOCK_MEMORY', '该对接类型不能提供记忆候选。');
    }
    const memory = createMemoryService({ db: this.db, projectId: this.projectId });
    const proposed = memory.propose({
      content,
      type: 'open_question',
      memKey,
      sourceType: 'external',
      taint: 'untrusted',
      trust: 'untrusted',
      confirmedByUser: false,
    });
    return { ...proposed, provenance: { source: 'dock', trust: 'untrusted-content', dockId: id } };
  }

  require(id) {
    const dock = this.get(id);
    if (!dock) throw new DockError('DOCK_NOT_FOUND', '找不到对接会话。');
    return dock;
  }

  transition(id, status) {
    this.db.prepare('UPDATE dock_sessions SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, Date.now(), id);
    return this.get(id);
  }

  _validateOutput(card, data) {
    const schema = card.outputSchema;
    if (!schema || typeof schema !== 'object') return;
    if (schema.type === 'object' && (data == null || typeof data !== 'object')) {
      throw new DockError('DOCK_OUTPUT_SCHEMA', '外部返回不符合 output schema。');
    }
    for (const key of schema.required ?? []) {
      if (data?.[key] == null) {
        throw new DockError('DOCK_OUTPUT_SCHEMA', `外部返回缺少字段 ${key}。`);
      }
    }
  }

  _logEgress(dock, capability, card, allowed, rule) {
    if (!this.egressLog) return;
    try {
      this.db.prepare(`
        INSERT INTO egress_log
          (project_id, tool, host, sensitivity, allowed, rule, reason, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        this.projectId,
        `dock:${dock.kind}`,
        dock.endpoint ?? dock.name,
        card.dataClassification,
        allowed ? 1 : 0,
        rule,
        capability,
        Date.now(),
      );
    } catch {
      // Audit failure must not change docking semantics.
    }
  }
}

export function createDockingService(options) {
  return new DockingService(options);
}

function safeParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
