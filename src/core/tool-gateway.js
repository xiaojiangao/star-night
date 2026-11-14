import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { extractPdfPages } from './indexer.js';
import { createPolicyEngine } from './policy-engine.js';
import { fileProvenance } from './provenance.js';
import { assertTransition } from './state-machine.js';

const MAX_READ_BYTES = 5 * 1024 * 1024;
const MAX_WRITE_BYTES = 2 * 1024 * 1024;
const APPROVAL_TTL_MS = 5 * 60 * 1000;

const SPECS = {
  'file.read': {
    description: '读取工作区内的文本 / 代码 / PDF 文件',
    risk: 'low',
    reversibility: 'read-only',
    policy: () => 'allow',
  },
  'file.write': {
    description: '写入工作区内的文件',
    risk: 'medium',
    reversibility: 'compensable',
    policy: () => 'ask',
  },
  'net.fetch': {
    description: '访问外部网络（M0-A 默认关闭）',
    risk: 'high',
    reversibility: 'irreversible',
    policy: () => 'deny',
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
  const redacted = {};
  for (const [key, value] of Object.entries(args || {})) {
    if (/key|token|secret|password/i.test(key)) {
      redacted[key] = '***';
    } else if (typeof value === 'string' && value.length > 200) {
      redacted[key] = `${value.slice(0, 200)}…(${value.length} chars)`;
    } else {
      redacted[key] = value;
    }
  }
  return JSON.stringify(redacted);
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
    deviceId = null,
    fencingToken = null,
    maxReadBytes = MAX_READ_BYTES,
    maxPdfBytes = 50 * 1024 * 1024,
    approvalTtlMs = APPROVAL_TTL_MS,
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
    this.deviceId = deviceId;
    this.fencingToken = fencingToken;
    this.maxReadBytes = maxReadBytes;
    this.maxPdfBytes = maxPdfBytes;
    this.approvalTtlMs = approvalTtlMs;
  }

  listTools() {
    return Object.entries(SPECS).map(([name, spec]) => ({
      name,
      description: spec.description,
      risk: spec.risk,
      reversibility: spec.reversibility,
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
    `).all(this.projectId, limit);
  }

  async readFile(relPath, { runId = null, traceId = null } = {}) {
    const outcome = await this.execute('file.read', { path: relPath }, { runId, traceId });
    return outcome.result;
  }

  async execute(tool, args = {}, { runId = null, traceId = null, approvalId = null } = {}) {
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

    if (policy === 'deny') {
      const reason = decision.reason ?? `工具 ${tool} 未启用。`;
      this._record({
        tool, args, policy, decision: 'denied', status: 'denied',
        risk: spec.risk, reversibility: spec.reversibility, runId, traceId,
        error: reason,
      });
      throw new ToolDeniedError(reason);
    }

    if (policy === 'ask') {
      if (approvalId) {
        this._consumeApproval(approvalId, tool, args);
      } else {
        const approval = this.createApproval(tool, args, { runId, traceId });
        throw new ApprovalRequiredError(
          approval.id,
          approval.token,
          `${tool} 需要用户审批后才能执行。`,
        );
      }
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
    const callId = randomUUID();
    this._insertCall({
      id: callId,
      tool,
      args,
      policy,
      decision: policy === 'ask' ? 'approved' : 'auto',
      status: 'executing',
      risk: spec.risk,
      reversibility: spec.reversibility,
      runId,
      traceId,
      startedAt,
    });

    try {
      const result = await this._run(tool, args, absolute);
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
          : { source: 'workspace', authority: 'file', trust: 'local-write', sensitivity: 'L2', path: args.path },
      };
    } catch (err) {
      this._finish(callId, {
        status: 'failed',
        error: err.message,
        durationMs: Date.now() - startedAt,
      });
      throw err;
    }
  }

  createApproval(tool, args = {}, { runId = null, traceId = null } = {}) {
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
    });
    return { id, token };
  }

  approve(approvalId, token) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    assertTransition('tool_call', row.status, 'approved');
    if (row.approval_hash !== sha256(String(token ?? ''))) {
      throw new ToolError('APPROVAL_TOKEN', '审批令牌不匹配。');
    }
    const now = Date.now();
    this.db.prepare(`
      UPDATE tool_calls
      SET status = 'approved', decision = 'approved', approved_at = ?, expires_at = ?
      WHERE id = ?
    `).run(now, now + this.approvalTtlMs, approvalId);
    return { id: approvalId, status: 'approved', expiresAt: now + this.approvalTtlMs };
  }

  deny(approvalId) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    assertTransition('tool_call', row.status, 'denied');
    this.db.prepare(`
      UPDATE tool_calls
      SET status = 'denied', decision = 'denied', finished_at = ?
      WHERE id = ? AND project_id = ? AND status = 'awaiting_approval'
    `).run(Date.now(), approvalId, this.projectId);
    return { id: approvalId, status: 'denied' };
  }

  _decision(tool, spec = SPECS[tool], args = {}) {
    if (!spec || !this.allowedTools.has(tool)) {
      return { policy: 'deny', reason: `工具不在白名单内：${tool}` };
    }
    return this.policyEngine.evaluate({
      tool,
      spec,
      args,
      sensitivity: String(args.sensitivity ?? 'L1'),
    });
  }

  _consumeApproval(approvalId, tool, args) {
    const row = this.db.prepare(
      'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
    ).get(approvalId, this.projectId);
    if (!row) throw new ToolError('APPROVAL_NOT_FOUND', '找不到审批请求。');
    if (row.tool !== tool) throw new ToolError('APPROVAL_TOOL', '审批请求与工具不匹配。');
    if (row.args_hash !== sha256(JSON.stringify(args))) {
      throw new ToolError('APPROVAL_ARGS', '审批参数与请求不一致。');
    }
    if (row.status !== 'approved' || row.decision !== 'approved') {
      throw new ToolError('APPROVAL_STATE', '审批请求尚未批准。');
    }
    if (row.expires_at && row.expires_at < Date.now()) {
      throw new ToolError('APPROVAL_EXPIRED', '审批已过期。');
    }
    this.db.prepare('UPDATE tool_calls SET status = ? WHERE id = ?').run('approved', approvalId);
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

      if (stat.size > this.maxReadBytes) {
        throw new ToolError('FILE_TOO_LARGE', `文件超过 ${Math.round(this.maxReadBytes / 1024 / 1024)}MB 读取上限。`);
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
    runId, traceId, error,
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
      startedAt: Date.now(),
    });
    this.db.prepare('UPDATE tool_calls SET error = ?, finished_at = ? WHERE id = ?')
      .run(error ?? null, Date.now(), id);
  }

  _insertCall({
    id, tool, args, policy, decision, status, risk, reversibility,
    runId, traceId, approvalHash = null, startedAt = Date.now(),
  }) {
    this.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, trace_id, tool, args_hash, args_redacted, status,
         policy, decision, risk, reversibility, approval_hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      runId,
      traceId,
      tool,
      sha256(JSON.stringify(args || {})),
      redactArgs(args),
      status,
      policy,
      decision,
      risk,
      reversibility,
      approvalHash,
      startedAt,
    );
  }

  _finish(callId, { status, resultHash = null, error = null, durationMs = null, taint = null }) {
    assertTransition('tool_call', 'executing', status);
    this.db.prepare(`
      UPDATE tool_calls
      SET status = ?, result_hash = ?, error = ?, duration_ms = ?, taint = ?, finished_at = ?
      WHERE id = ? AND status = 'executing'
    `).run(status, resultHash, error, durationMs, taint, Date.now(), callId);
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
