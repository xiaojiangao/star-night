import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { AuditLog } from './audit-log.js';
import { extractPdfPages } from './indexer.js';
import { createPolicyEngine } from './policy-engine.js';
import { fileProvenance } from './provenance.js';
import { redactSecrets, redactStructuredSecrets } from './secrets.js';
import { assertTransition } from './state-machine.js';
import { runInTransaction } from './transaction.js';

const MAX_READ_BYTES = 5 * 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const APPROVAL_TTL_MS = 5 * 60 * 1000;

export function executionState(status) {
  switch (status) {
    case 'awaiting_approval':
    case 'approved':
      return 'not_started';
    case 'executing':
      return 'in_flight';
    case 'succeeded':
      return 'confirmed_succeeded';
    case 'failed':
      return 'confirmed_failed';
    case 'unknown':
      return 'unknown';
    case 'denied':
      return 'denied';
    case 'consumed':
      // Approval authorization was consumed; this is not an execution success.
      return 'approval_consumed';
    case 'expired':
    case 'revoked':
      return 'denied';
    default:
      return 'unknown';
  }
}

const SPECS = {
  'file.read': {
    description: '读取工作区内的文本 / 代码 / PDF 文件',
    risk: 'low',
    reversibility: 'read-only',
    policy: () => 'allow',
    capabilities: {
      idempotency: 'read-only',
      reconciliation: 'none',
      compensation: 'none',
      exactlyOnce: false,
    },
  },
  'file.write': {
    description: '写入工作区内的文件',
    risk: 'medium',
    // TOOL-06: overwriting destroys the previous bytes; M0 does not keep a
    // backup, so this is not advertised as undoable.
    reversibility: 'irreversible',
    policy: () => 'ask',
    capabilities: {
      idempotency: 'content-equal',
      reconciliation: 'content-hash',
      compensation: 'none',
      exactlyOnce: false,
    },
  },
  'net.fetch': {
    description: '访问外部网络（M0-A 默认关闭）',
    risk: 'high',
    reversibility: 'irreversible',
    policy: () => 'deny',
    capabilities: {
      idempotency: 'unknown',
      reconciliation: 'none',
      compensation: 'none',
      exactlyOnce: false,
    },
  },
};

export class ToolError extends Error {
  constructor(code, message, meta = {}) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    Object.assign(this, meta);
  }
}

export class ToolDeniedError extends ToolError {
  constructor(message, meta) {
    super('TOOL_DENIED', message, meta);
    this.name = 'ToolDeniedError';
  }
}

export class ApprovalRequiredError extends ToolError {
  constructor(approvalId, token, message) {
    super('APPROVAL_REQUIRED', message, { approvalId, token });
    this.name = 'ApprovalRequiredError';
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function redactArgs(args) {
  const redacted = redactStructuredSecrets(args ?? {});
  if (!redacted || typeof redacted !== 'object' || Array.isArray(redacted)) {
    return JSON.stringify({});
  }
  for (const key of Object.keys(redacted)) {
    if (/key|token|secret|password/i.test(key)) {
      redacted[key] = '***';
    } else if (typeof redacted[key] === 'string') {
      const masked = redactSecrets(redacted[key]);
      redacted[key] = masked.length > 200
        ? `${masked.slice(0, 200)}…(${masked.length} chars)`
        : masked;
    }
  }
  return JSON.stringify(redacted);
}

function assertRealInside(root, absolute) {
  // SEC-04: resolve the nearest existing ancestor so symlinks / junctions that
  // point outside the workspace are rejected for reads and writes alike.
  let probe = absolute;
  while (!existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  let real;
  try {
    real = realpathSync(probe);
  } catch {
    throw new ToolDeniedError('无法解析目标路径。', { code: 'PATH_UNRESOLVABLE' });
  }
  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch {
    throw new ToolDeniedError('无法解析工作区路径。', { code: 'ROOT_UNRESOLVABLE' });
  }
  const relative = path.relative(realRoot, real);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ToolDeniedError('符号链接指向工作区外。', { code: 'SYMLINK_OUTSIDE_WORKSPACE' });
  }
}

function insideWorkspace(root, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new ToolDeniedError('路径不能为空。', { code: 'BAD_PATH' });
  }
  if (path.isAbsolute(relPath)) {
    throw new ToolDeniedError('只允许工作区内的相对路径。', { code: 'ABSOLUTE_PATH' });
  }
  const absolute = path.resolve(root, relPath);
  const relative = path.relative(root, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new ToolDeniedError('路径越出工作区。', { code: 'PATH_OUTSIDE_WORKSPACE' });
  }
  assertRealInside(root, absolute);
  return absolute;
}

/**
 * ToolGateway is the single execution boundary for side effects.
 *
 * M0-A scope:
 *  - tool allowlist, workspace path confinement, risk grading
 *  - file reads are audited and tagged as untrusted content
 *  - file writes require an explicit, expiring approval token
 *  - external network is denied by default
 */
export class ToolGateway {
  constructor({
    db,
    projectId,
    root,
    allowedTools = Object.keys(SPECS),
    allowWrite = false,
    allowNetwork = false,
    allowedHosts = [],
    policyEngine = null,
    ownership = null,
    identity = 'local-user',
    deviceId = null,
    fencingToken = null,
    maxReadBytes = MAX_READ_BYTES,
    maxPdfBytes = 50 * 1024 * 1024,
    maxDocBytes = 200 * 1024 * 1024,
    approvalTtlMs = APPROVAL_TTL_MS,
    timeoutMs = 30_000,
    maxConcurrent = 4,
    maxResultBytes = 10 * 1024 * 1024,
  }) {
    if (!db) throw new Error('ToolGateway 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.allowedTools = new Set(allowedTools);
    this.allowWrite = Boolean(allowWrite);
    this.allowNetwork = Boolean(allowNetwork);
    this.policyEngine = policyEngine ?? createPolicyEngine({
      allowWrite,
      allowNetwork,
      allowedHosts,
      allowedTools,
    });
    this.ownership = ownership;
    this.identity = identity;
    this.deviceId = deviceId;
    this.fencingToken = fencingToken;
    this.maxReadBytes = maxReadBytes;
    this.maxPdfBytes = maxPdfBytes;
    this.maxDocBytes = maxDocBytes;
    this.approvalTtlMs = approvalTtlMs;
    this.timeoutMs = timeoutMs;
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.maxResultBytes = maxResultBytes;
    this.activeTools = 0;
    this.toolWaiters = [];
  }

  listTools() {
    return Object.entries(SPECS).map(([name, spec]) => ({
      name,
      description: spec.description,
      risk: spec.risk,
      reversibility: spec.reversibility,
      capabilities: spec.capabilities,
      policy: this._decision(name, spec).policy,
      enabled: this.allowedTools.has(name),
    }));
  }

  listCalls(limit = 20) {
    return this.db.prepare(`
      SELECT id, run_id, tool, status, policy, decision, risk, error, duration_ms, created_at, finished_at
      FROM tool_calls
      WHERE project_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      ...row,
      error: row.error == null ? null : redactSecrets(String(row.error)),
      execution_state: executionState(row.status),
    }));
  }

  /**
   * M5.2 Runtime audit bridge. The Runtime owns tool policy/validation, but
   * tool_calls remains the single persisted call ledger and state machine.
   * These helpers never execute a tool.
   */
  beginCall({
    tool,
    args = {},
    runId = null,
    traceId = null,
    risk = 'low',
    reversibility = 'read-only',
    policy = 'allow',
    decision = 'auto',
    toolVersion = null,
  } = {}) {
    const id = randomUUID();
    this._insertCall({
      id,
      tool,
      args,
      policy,
      decision,
      status: 'executing',
      risk,
      reversibility,
      runId,
      traceId,
      toolVersion,
      auditStart: true,
      startedAt: Date.now(),
    });
    return id;
  }

  finishCall(callId, {
    status = 'succeeded',
    resultHash = null,
    error = null,
    durationMs = null,
    taint = null,
  } = {}) {
    this._finish(callId, { status, resultHash, error, durationMs, taint });
    return { callId, status };
  }

  denyCall({
    tool,
    args = {},
    runId = null,
    traceId = null,
    risk = 'low',
    reversibility = 'read-only',
    policy = 'deny',
    error = '工具调用被拒绝。',
    toolVersion = null,
  } = {}) {
    const callId = this._record({
      tool,
      args,
      policy,
      decision: 'denied',
      status: 'denied',
      risk,
      reversibility,
      runId,
      traceId,
      toolVersion,
      error,
    });
    return { callId, status: 'denied' };
  }

  async readFile(relPath, { runId = null, traceId = null } = {}) {
    const outcome = await this.execute('file.read', { path: relPath }, { runId, traceId });
    return outcome.result;
  }

  async execute(tool, args = {}, {
    runId = null,
    traceId = null,
    approvalId = null,
    approvalToken = null,
    identity = null,
    deviceId = null,
  } = {}) {
    const spec = SPECS[tool];
    if (!spec || !this.allowedTools.has(tool)) {
      this._record({
        tool, args, policy: 'deny', decision: 'denied', status: 'denied',
        risk: spec?.risk ?? 'unknown', reversibility: spec?.reversibility ?? 'unknown',
        runId, traceId, error: '工具不在白名单内。',
      });
      throw new ToolDeniedError(`工具不在白名单内：${tool}`);
    }

    let absolute = null;
    if (tool.startsWith('file.')) {
      try {
        absolute = insideWorkspace(this.root, args.path);
      } catch (err) {
        this._record({
          tool, args, policy: 'deny', decision: 'denied', status: 'denied',
          risk: spec.risk, reversibility: spec.reversibility, runId, traceId,
          error: err.message,
        });
        throw err;
      }
    }

    const decision = this._decision(tool, spec, args);
    const policy = decision.policy;
    if (tool === 'net.fetch') {
      this._logEgress({
        host: String(args.host ?? args.url ?? ''),
        sensitivity: String(args.classification ?? args.sensitivity ?? 'L1'),
        allowed: policy !== 'deny',
        rule: decision.rule ?? null,
        reason: decision.reason ?? null,
      });
    }

    if (policy === 'deny') {
      const reason = decision.reason ?? `工具 ${tool} 未启用。`;
      this._record({
        tool, args, policy, decision: 'denied', status: 'denied',
        risk: spec.risk, reversibility: spec.reversibility, runId, traceId,
        error: reason,
      });
      throw new ToolDeniedError(reason);
    }

    if (['file.write', 'net.fetch'].includes(tool) && this.ownership) {
      try {
        this.ownership.assertFencing({
          deviceId: this.deviceId,
          token: this.fencingToken,
        });
      } catch (err) {
        const reason = `所有权校验失败：${err.message}`;
        this._record({
          tool, args, policy, decision: 'denied', status: 'denied',
          risk: spec.risk, reversibility: spec.reversibility, runId, traceId,
          error: reason,
        });
        throw new ToolDeniedError(reason);
      }
    }

    const startedAt = Date.now();
    let callId;
    if (policy === 'ask') {
      if (!approvalId) {
        const approval = this.createApproval(tool, args, {
          runId, traceId, identity, deviceId,
        });
        throw new ApprovalRequiredError(
          approval.id,
          approval.token,
          `${tool} 需要用户审批后才能执行。`,
        );
      }
      try {
        callId = runInTransaction(this.db, () => {
          this._consumeApproval(approvalId, tool, args, {
            identity,
            deviceId,
            approvalToken,
          });
          const id = randomUUID();
          this._insertCall({
            id,
            tool,
            args,
            policy,
            decision: 'approved',
            status: 'executing',
            risk: spec.risk,
            reversibility: spec.reversibility,
            runId,
            traceId,
            reconcileHash: tool === 'file.write'
              ? sha256(String(args.content ?? ''))
              : null,
            startedAt,
          });
          return id;
        });
      } catch (error) {
        if (error.code === 'APPROVAL_EXPIRED') this._markApprovalExpired(approvalId);
        throw error;
      }
    } else {
      callId = randomUUID();
      this._insertCall({
        id: callId,
        tool,
        args,
        policy,
        decision: 'auto',
        status: 'executing',
        risk: spec.risk,
        reversibility: spec.reversibility,
        runId,
        traceId,
        reconcileHash: tool === 'file.write'
          ? sha256(String(args.content ?? ''))
          : null,
        startedAt,
      });
    }

    const releaseSlot = await this._acquireSlot();
    try {
      const result = await this._withTimeout(
        () => this._run(tool, args, absolute),
        this.timeoutMs,
      );
      this._validateResult(tool, result);
      const durationMs = Date.now() - startedAt;
      this._finish(callId, {
        status: 'succeeded',
        resultHash: sha256(this._resultDigest(result)),
        durationMs,
        taint: tool === 'file.read' ? 'untrusted-content' : 'local-write',
      });
      return {
        status: 'succeeded',
        policy,
        decision: policy === 'ask' ? 'approved' : 'auto',
        callId,
        durationMs,
        result,
        provenance: tool === 'file.read'
          ? { ...fileProvenance({ path: args.path }), taint: ['untrusted-content'] }
          : {
            source: 'workspace',
            authority: 'file',
            trust: 'local-write',
            classification: 'L2',
            sensitivity: 'L2',
            path: args.path,
            derivedFrom: [args.path],
          },
        capabilities: spec.capabilities,
      };
    } catch (err) {
      this._finish(callId, {
        status: 'failed',
        error: err.message,
        durationMs: Date.now() - startedAt,
      });
      throw err;
    } finally {
      releaseSlot();
    }
  }

  _acquireSlot() {
    if (this.activeTools < this.maxConcurrent) {
      this.activeTools += 1;
      return Promise.resolve(() => this._releaseSlot());
    }
    return new Promise((resolve) => {
      this.toolWaiters.push(() => {
        this.activeTools += 1;
        resolve(() => this._releaseSlot());
      });
    });
  }

  _releaseSlot() {
    this.activeTools = Math.max(0, this.activeTools - 1);
    const next = this.toolWaiters.shift();
    if (next) next();
  }

  async _withTimeout(fn, timeoutMs) {
    if (!timeoutMs) return fn();
    let timer = null;
    try {
      return await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new ToolError('TOOL_TIMEOUT', `工具执行超过 ${timeoutMs}ms。`)),
            timeoutMs,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  _validateResult(tool, result) {
    const serialized = JSON.stringify(this._resultDigest(result));
    if (Buffer.byteLength(serialized, 'utf8') > this.maxResultBytes) {
      throw new ToolError('TOOL_RESULT_TOO_LARGE', '工具输出超过大小上限。');
    }
    if (tool === 'file.read' && (!result || typeof result !== 'object' || !result.path)) {
      throw new ToolError('TOOL_RESULT_SCHEMA', 'file.read 返回值不符合 schema。');
    }
    if (tool === 'file.write' && (!result || typeof result.bytes !== 'number')) {
      throw new ToolError('TOOL_RESULT_SCHEMA', 'file.write 返回值不符合 schema。');
    }
    return result;
  }

  /**
   * TOOL-04: submitting for approval returns immediately and does not occupy
   * an execution slot. `resume` continues after the user approves.
   */
  submit(tool, args = {}, options = {}) {
    return this.createApproval(tool, args, options);
  }

  async resume(approvalId, {
    tool,
    args = {},
    runId = null,
    traceId = null,
    approvalToken = null,
    identity = null,
    deviceId = null,
  } = {}) {
    if (!tool) {
      const row = this.db.prepare(
        'SELECT tool FROM tool_calls WHERE id = ? AND project_id = ?',
      ).get(approvalId, this.projectId);
      if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
      tool = row.tool;
    }
    return this.execute(tool, args, {
      approvalId, runId, traceId, approvalToken, identity, deviceId,
    });
  }

  pendingApprovals(limit = 50) {
    return this.db.prepare(`
      SELECT id, tool, args_redacted, risk, status, created_at, expires_at
      FROM tool_calls
      WHERE project_id = ? AND status IN ('awaiting_approval', 'approved')
      ORDER BY created_at DESC LIMIT ?
    `).all(this.projectId, limit).map((row) => ({
      ...row,
      args_redacted: row.args_redacted == null
        ? null
        : redactStructuredSecrets(row.args_redacted),
    }));
  }

  createApproval(tool, args = {}, {
    runId = null,
    traceId = null,
    identity = null,
    deviceId = null,
  } = {}) {
    const spec = SPECS[tool];
    if (!spec) throw new ToolError('UNKNOWN_TOOL', `未知工具：${tool}`);
    if (this._decision(tool, spec, args).policy !== 'ask') {
      throw new ToolError('NOT_APPROVABLE', `${tool} 当前策略不是 ask。`);
    }
    if (tool.startsWith('file.')) insideWorkspace(this.root, args.path);

    const token = randomBytes(24).toString('hex');
    const id = randomUUID();
    this._insertCall({
      id,
      tool,
      args,
      policy: 'ask',
      decision: null,
      status: 'awaiting_approval',
      risk: spec.risk,
      reversibility: spec.reversibility,
      runId,
      traceId,
      approvalHash: sha256(token),
      // New approvals always store the resolving host identity. Device may be
      // null only when the host has no device configured; that null is an
      // explicit binding value, not a wildcard.
      approvalIdentity: identity ?? this.identity ?? 'local-user',
      approvalDeviceId: deviceId ?? this.deviceId ?? null,
    });
    return { id, token, expiresAt: Date.now() + this.approvalTtlMs };
  }

  approve(approvalId, token, { identity = null, deviceId = null } = {}) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    assertTransition('tool_call', row.status, 'approved');
    if (row.approval_hash !== sha256(String(token ?? ''))) {
      throw new ToolError('APPROVAL_TOKEN', '审批令牌不匹配。');
    }
    this._assertBinding(row, { identity, deviceId });
    const now = Date.now();
    this.db.prepare(`
      UPDATE tool_calls
      SET status = 'approved', decision = 'approved', approved_at = ?, expires_at = ?
      WHERE id = ?
    `).run(now, now + this.approvalTtlMs, approvalId);
    return { id: approvalId, status: 'approved', expiresAt: now + this.approvalTtlMs };
  }

  /** SEC-10: revoke every pending/approved approval for this project. */
  revokeApprovals() {
    const result = this.db.prepare(`
      UPDATE tool_calls
      SET status = 'revoked', decision = 'revoked', error = ?
      WHERE project_id = ? AND status IN ('awaiting_approval', 'approved')
    `).run('Kill switch 撤销了临时能力', this.projectId);
    return Number(result.changes || 0);
  }

  deny(approvalId) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    assertTransition('tool_call', row.status, 'denied');
    this.db.prepare(`
      UPDATE tool_calls
      SET status = 'denied', decision = 'denied'
      WHERE id = ? AND project_id = ? AND status = 'awaiting_approval'
    `).run(approvalId, this.projectId);
    return { id: approvalId, status: 'denied' };
  }

  /**
   * EXEC-02: reconcile a tool call whose outcome is unknown after a crash.
   * file.write is reconciled by comparing the target bytes with the hash of the
   * requested content; the call is never blindly replayed.
   */
  /**
   * C3.0: reconcile a call from transaction evidence (not from the tool's own
   * output). Accepts `executing` (normal finish) and `unknown` (after restart).
   * The state machine already allows unknown -> succeeded/failed.
   */
  reconcileByEvidence(callId, { status, resultHash = null, error = null } = {}) {
    if (!['succeeded', 'failed'].includes(status)) {
      throw new ToolError('TOOL_STATE', `不支持的对账结果：${status}`);
    }
    const row = this.db.prepare(
      'SELECT status FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(callId, this.projectId);
    if (!row) throw new ToolError('TOOL_CALL_NOT_FOUND', '找不到工具调用。');
    if (row.status === 'executing') {
      const finished = this.finishCall(callId, { status, resultHash, error });
      return { callId, reconciled: true, status: finished.status };
    }
    if (row.status !== 'unknown') {
      return { callId, reconciled: false, status: row.status };
    }
    assertTransition('tool_call', row.status, status);
    const finishedAt = Date.now();
    const result = this.db.prepare(`
      UPDATE tool_calls
      SET status = ?, result_hash = ?, error = ?, finished_at = ?
      WHERE id = ? AND project_id = ? AND status = 'unknown'
    `).run(status, resultHash, error, finishedAt, callId, this.projectId);
    if (Number(result.changes) !== 1) {
      return { callId, reconciled: false, status: 'unknown' };
    }
    this._audit('tool.result', { callId, status, error, reconciled: true });
    return { callId, reconciled: true, status };
  }

  /**
   * C3.0: move a stuck `executing` call to `unknown` when there is no evidence
   * to decide success or failure. `unknown` is a valid resting state; it must
   * not be forced to succeeded/failed without evidence.
   */
  markUnknown(callId, reason = '结果未知，等待对账') {
    const row = this.db.prepare(
      'SELECT status FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(callId, this.projectId);
    if (!row) throw new ToolError('TOOL_CALL_NOT_FOUND', '找不到工具调用。');
    if (row.status === 'unknown') return { callId, marked: false, status: 'unknown' };
    if (row.status !== 'executing') return { callId, marked: false, status: row.status };
    assertTransition('tool_call', row.status, 'unknown');
    const result = this.db.prepare(`
      UPDATE tool_calls SET status = 'unknown', error = ?, finished_at = ?
      WHERE id = ? AND project_id = ? AND status = 'executing'
    `).run(reason, Date.now(), callId, this.projectId);
    if (Number(result.changes) !== 1) {
      return { callId, marked: false, status: 'unknown' };
    }
    this._audit('tool.result', { callId, status: 'unknown', error: reason, deferred: true });
    return { callId, marked: true, status: 'unknown' };
  }

  reconcile(callId) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(callId, this.projectId);
    if (!row) throw new ToolError('TOOL_CALL_NOT_FOUND', '找不到工具调用。');
    if (row.status !== 'unknown') {
      return {
        callId,
        reconciled: false,
        status: row.status,
        reason: '该调用不处于 unknown 状态。',
      };
    }
    if (row.tool !== 'file.write' || !row.reconcile_hash) {
      assertTransition('tool_call', row.status, 'failed');
      this.db.prepare(`
        UPDATE tool_calls SET status = 'failed', error = ?, finished_at = ?
        WHERE id = ? AND project_id = ? AND status = 'unknown'
      `).run('无法对账：工具不提供内容哈希', Date.now(), callId, this.projectId);
      return { callId, reconciled: true, status: 'failed', reason: '工具不提供对账依据。' };
    }

    let actual = null;
    let pathValue = null;
    try {
      pathValue = JSON.parse(row.args_redacted || '{}').path;
      const absolute = insideWorkspace(this.root, pathValue);
      actual = sha256(readFileSync(absolute));
    } catch {
      actual = null;
    }
    const matched = actual != null && actual === row.reconcile_hash;
    const status = matched ? 'succeeded' : 'failed';
    assertTransition('tool_call', row.status, status);
    this.db.prepare(`
      UPDATE tool_calls
      SET status = ?, result_hash = ?, error = ?, finished_at = ?
      WHERE id = ? AND project_id = ? AND status = 'unknown'
    `).run(
      status,
      matched ? row.reconcile_hash : null,
      matched ? null : '对账失败：目标文件内容与请求不一致',
      Date.now(),
      callId,
      this.projectId,
    );
    return {
      callId,
      reconciled: true,
      status,
      reason: matched
        ? '目标文件内容与执行请求一致，确认成功。'
        : '目标文件内容与执行请求不一致或不可读取。',
      path: pathValue,
    };
  }

  _logEgress({ host, sensitivity, allowed, rule, reason }) {
    try {
      this.db.prepare(`
        INSERT INTO egress_log
          (project_id, tool, host, sensitivity, allowed, rule, reason, created_at)
        VALUES (?, 'net.fetch', ?, ?, ?, ?, ?, ?)
      `).run(
        this.projectId,
        host || null,
        sensitivity || null,
        allowed ? 1 : 0,
        rule,
        reason,
        Date.now(),
      );
    } catch {
      // Audit must not turn a policy denial into a crash.
    }
  }

  _decision(tool, spec = SPECS[tool], args = {}) {
    if (!spec || !this.allowedTools.has(tool)) {
      return { policy: 'deny', reason: `工具不在白名单内：${tool}` };
    }
    return this.policyEngine.evaluate({
      tool,
      spec,
      args,
      sensitivity: String(args.classification ?? args.sensitivity ?? 'L1'),
    });
  }

  _assertBinding(row, { identity = null, deviceId = null } = {}) {
    // TOOL-05: approval is bound to callId, argsHash, identity, device and
    // expiry. A different identity/device cannot reuse the token. Omitted
    // caller identity/device resolve to this gateway's host binding.
    const expectedIdentity = identity ?? this.identity ?? 'local-user';
    const expectedDevice = deviceId ?? this.deviceId;
    // Exact binding, including null. NULL is an explicit "no device" value,
    // not a wildcard for historical rows.
    if (row.approval_identity !== expectedIdentity) {
      throw new ToolError('APPROVAL_IDENTITY', '审批令牌属于其他身份。');
    }
    if (row.approval_device_id !== expectedDevice) {
      throw new ToolError('APPROVAL_DEVICE', '审批令牌属于其他设备。');
    }
  }

  _argsHash(args) {
    // Keep the same normalization as createApproval/_insertCall. Do not
    // replace this with a different serializer.
    return sha256(JSON.stringify(args || {}));
  }

  _markApprovalExpired(approvalId) {
    try {
      this.db.prepare(`
        UPDATE tool_calls SET status = 'expired'
        WHERE id = ? AND project_id = ? AND status = 'approved'
      `).run(approvalId, this.projectId);
    } catch {
      // Best effort; the approval remains approved and expire-checked on retry.
    }
  }

  _consumeApproval(approvalId, tool, args, {
    identity = null,
    deviceId = null,
    approvalToken = null,
  } = {}) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    if (row.tool !== tool) throw new ToolError('APPROVAL_TOOL', '审批请求与工具不匹配。');
    if (row.args_hash !== this._argsHash(args)) {
      throw new ToolError('APPROVAL_ARGS', '审批参数与请求不一致。');
    }
    this._assertBinding(row, { identity, deviceId });
    if (approvalToken != null && row.approval_hash !== sha256(String(approvalToken))) {
      throw new ToolError('APPROVAL_TOKEN', '审批令牌不匹配。');
    }
    if (row.status === 'consumed') {
      throw new ToolError('APPROVAL_STATE', '审批请求已被消费。');
    }
    if (row.status === 'expired') {
      throw new ToolError('APPROVAL_EXPIRED', '审批已过期。');
    }
    if (row.status !== 'approved' || row.decision !== 'approved') {
      throw new ToolError(
        'APPROVAL_STATE',
        `审批请求状态不可消费：${row.status}/${row.decision ?? 'null'}。`,
      );
    }
    const now = Date.now();
    if (row.expires_at && row.expires_at < now) {
      throw new ToolError('APPROVAL_EXPIRED', '审批已过期。');
    }
    const expectedIdentity = identity ?? this.identity ?? 'local-user';
    const expectedDevice = deviceId ?? this.deviceId;
    const consumed = this.db.prepare(`
      UPDATE tool_calls
      SET status = 'consumed', decision = 'approved'
      WHERE id = ? AND project_id = ? AND tool = ? AND args_hash = ?
        AND status = 'approved' AND decision = 'approved'
        AND approval_hash IS NOT NULL
        AND approval_identity IS ?
        AND approval_device_id IS ?
        AND (expires_at IS NULL OR expires_at >= ?)
    `).run(
      approvalId,
      this.projectId,
      tool,
      this._argsHash(args),
      expectedIdentity,
      expectedDevice,
      now,
    );
    if (Number(consumed.changes) !== 1) {
      throw new ToolError('APPROVAL_STATE', '审批请求已被消费或状态已变化。');
    }
    return row;
  }

  async _run(tool, args, absolute) {
    if (tool === 'file.read') {
      const stat = statSync(absolute);
      if (!stat.isFile()) throw new ToolError('NOT_A_FILE', '目标不是文件。');
      const ext = path.extname(absolute).toLowerCase();

      if (ext === '.pdf') {
        if (stat.size > this.maxPdfBytes) {
          throw new ToolError('FILE_TOO_LARGE', `PDF 超过 ${Math.round(this.maxPdfBytes / 1024 / 1024)}MB 读取上限。`);
        }
        return {
          path: args.path,
          ext,
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          pages: extractPdfPages(absolute),
        };
      }

      const limit = ext === '.doc' ? this.maxDocBytes : this.maxReadBytes;
      if (stat.size > limit) {
        throw new ToolError('FILE_TOO_LARGE', `文件超过 ${Math.round(limit / 1024 / 1024)}MB 读取上限。`);
      }
      return {
        path: args.path,
        ext,
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        buffer: readFileSync(absolute),
      };
    }

    if (tool === 'file.write') {
      const content = String(args.content ?? '');
      const bytes = Buffer.byteLength(content);
      if (bytes > MAX_WRITE_BYTES) {
        throw new ToolError('FILE_TOO_LARGE', `写入内容超过 ${Math.round(MAX_WRITE_BYTES / 1024 / 1024)}MB 上限。`);
      }
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, content, 'utf8');
      return { path: args.path, bytes };
    }

    if (tool === 'net.fetch') {
      throw new ToolError('NOT_IMPLEMENTED', '外部网络在 M0-A 未开放。');
    }

    throw new ToolError('UNKNOWN_TOOL', `未知工具：${tool}`);
  }

  _record({
    tool, args, policy, decision, status, risk, reversibility,
    runId, traceId, error, toolVersion = null,
  }) {
    const id = randomUUID();
    this._insertCall({
      id,
      tool,
      args,
      policy,
      decision,
      status,
      risk,
      reversibility,
      runId,
      traceId,
      toolVersion,
      auditStart: true,
      startedAt: Date.now(),
    });
    this.db.prepare('UPDATE tool_calls SET error = ?, finished_at = ? WHERE id = ?')
      .run(error ?? null, Date.now(), id);
    this._audit('tool.denied', { tool, policy, decision, error });
    return id;
  }

  _audit(action, payload) {
    try {
      new AuditLog({ db: this.db, projectId: this.projectId }).append(action, payload);
    } catch {
      // Audit must not change execution semantics.
    }
  }

  _insertCall({
    id, tool, args, policy, decision, status, risk, reversibility,
    runId = null, traceId = null, approvalHash = null, approvalIdentity = null,
    approvalDeviceId = null, reconcileHash = null, startedAt = Date.now(),
    toolVersion = null, auditStart = tool !== 'file.read',
  }) {
    this.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, trace_id, tool, args_hash, args_redacted, status,
         policy, decision, risk, reversibility, approval_hash,
         approval_identity, approval_device_id, reconcile_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      runId,
      traceId,
      tool,
      this._argsHash(args),
      redactArgs(args),
      status,
      policy,
      decision,
      risk,
      reversibility,
      approvalHash,
      approvalIdentity,
      approvalDeviceId,
      reconcileHash,
      startedAt,
    );
    if (auditStart) {
      this._audit('tool.call', {
        callId: id,
        tool,
        toolVersion,
        status,
        policy,
        args: JSON.parse(redactArgs(args)),
      });
    }
  }

  _finish(callId, { status, resultHash = null, error = null, durationMs = null, taint = null }) {
    assertTransition('tool_call', 'executing', status);
    this.db.prepare(`
      UPDATE tool_calls
      SET status = ?, result_hash = ?, error = ?, duration_ms = ?, taint = ?, finished_at = ?
      WHERE id = ? AND status = 'executing'
    `).run(status, resultHash, error == null ? null : redactSecrets(String(error)), durationMs, taint, Date.now(), callId);
    this._audit('tool.result', { callId, status, error, durationMs });
  }

  _resultDigest(result) {
    if (result?.buffer) {
      return JSON.stringify({ path: result.path, size: result.size, hash: sha256(result.buffer) });
    }
    return JSON.stringify(result ?? null);
  }
}

export function createToolGateway(options) {
  return new ToolGateway(options);
}

/**
 * Shared workspace-bound path resolution for read-only tool handlers.
 * Resolution is repeated at execution time; callers must not cache it across
 * approval/wait boundaries.
 */
export function resolveWorkspacePath(root, relPath) {
  return insideWorkspace(root, relPath);
}

export function assertWorkspacePath(root, absolutePath) {
  assertRealInside(root, absolutePath);
  return absolutePath;
}
