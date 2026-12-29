/**
 * M5 Tool Runtime.
 *
 * Default mode is read-only (Batch B). M5.3-B adds an opt-in write mode:
 *   Registry definition → context/permission/scope/schema checks
 *   → ApprovalGate / ApprovalGrant check → handler
 *   → timeout/abort/concurrency → output schema + size checks → ToolResult
 *
 * The Runtime never issues approvals and never writes user files itself.
 * `audit:'runtime'` records through ToolGateway/tool_calls; `audit:'handler'`
 * leaves the single audit row to the handler (for EditService apply/save).
 * Provider tool-calling and the Agent loop live outside this module.
 */
import { createHash } from 'node:crypto';
import { isTaskPathDenied, normalizeDeniedPaths } from './task-access-policy.js';

import {
  READ_ONLY_TOOL_DEFINITIONS,
  READ_ONLY_TOOL_NAMES,
} from './tool-catalog.js';
import { createToolGateway, resolveWorkspacePath } from './tool-gateway.js';
import { validateValue } from './tool-schema.js';
import { createToolRegistry } from './tool-registry.js';
import { createReadOnlyHandlers } from './tool-handlers/index.js';

const ROLES = new Set(['query', 'researcher', 'operator', 'developer', 'reviewer', 'supervisor']);
const SCOPE_TYPES = new Set(['project', 'collection', 'file', 'task']);
const HANDLER_CODES = new Set([
  'FILE_TOO_LARGE',
  'FILE_EXISTS',
  'UNSUPPORTED_FORMAT',
  'NOT_A_FILE',
  'NOT_A_DIRECTORY',
  'UNSUPPORTED_FILE_TYPE',
  'INVALID_RANGE',
  'INVALID_CURSOR',
  'SYMLINK_NOT_ALLOWED',
  'SENSITIVE_PATH',
  'PATH_OUTSIDE_WORKSPACE',
  'ABSOLUTE_PATH',
  'BAD_PATH',
  'PATH_UNRESOLVABLE',
  'SYMLINK_OUTSIDE_WORKSPACE',
  'SYMLINK_DOCUMENT',
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_TOO_LARGE',
  'DOCUMENT_READ_ONLY',
  'SESSION_NOT_FOUND',
  'SESSION_CLOSED',
  'VERSION_NOT_FOUND',
  'EXTERNAL_CHANGE',
  'MODEL_UPDATE_INVALID',
  'MODEL_UPDATE_NOT_FOUND',
  'MODEL_UPDATE_AMBIGUOUS',
  'MODEL_UPDATE_EMPTY',
  'MODEL_UPDATE_TOO_LARGE',
  'OPERATION_INVALID',
  'OPERATION_BEFORE_MISMATCH',
  'OPERATION_OVERLAP',
  'OPERATION_UNSUPPORTED',
  'OPERATIONS_REQUIRED',
  'RATIONALE_REQUIRED',
  'SESSION_STALE',
  'PROPOSAL_NOT_FOUND',
  'PROPOSAL_STATE',
  'PROPOSAL_REJECTED',
  'PROPOSAL_EXPIRED',
  'DECLARATION_MISMATCH',
]);

function sha256(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function abortError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function mapHandlerError(error, { timedOut, cancelled }) {
  if (timedOut) {
    return { code: 'TOOL_TIMEOUT', status: 'timeout', message: '工具执行超时。', retryable: true };
  }
  if (cancelled) {
    return { code: 'TOOL_CANCELLED', status: 'cancelled', message: '工具执行已取消。', retryable: false };
  }
  if (error?.code === 'TOOL_TIMEOUT' || error?.code === 'TOOL_CANCELLED') {
    return {
      code: error.code,
      status: error.code === 'TOOL_CANCELLED' ? 'cancelled' : 'timeout',
      message: error.message,
      retryable: error.code === 'TOOL_TIMEOUT',
    };
  }
  if (error?.code === 'TOOL_RESULT_SCHEMA' || error?.code === 'TOOL_RESULT_TOO_LARGE') {
    return {
      code: error.code,
      status: 'failed',
      message: error.message,
      retryable: false,
    };
  }
  if (error?.code && HANDLER_CODES.has(error.code)) {
    const scopeDenied = ['SYMLINK_NOT_ALLOWED', 'SENSITIVE_PATH', 'PATH_OUTSIDE_WORKSPACE',
      'ABSOLUTE_PATH', 'BAD_PATH', 'PATH_UNRESOLVABLE',
      'SYMLINK_OUTSIDE_WORKSPACE', 'SYMLINK_DOCUMENT'].includes(error.code);
    return {
      code: scopeDenied ? 'TOOL_SCOPE_DENIED' : `TOOL_${error.code}`,
      status: 'failed',
      message: error.message,
      retryable: false,
    };
  }
  return {
    code: 'TOOL_HANDLER_ERROR',
    status: 'failed',
    message: error?.message ? `工具执行失败：${error.message}` : '工具执行失败。',
    retryable: false,
  };
}

function resultHash(value) {
  return `sha256:${sha256(JSON.stringify(value ?? null))}`;
}

function stableStringify(value) {
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function toolArgsHash(args) {
  return `sha256:${sha256(stableStringify(args ?? {}))}`;
}

const APPROVAL_KINDS = new Set(['apply', 'save', 'exec']);

function validateApprovalGrant(value) {
  if (!isPlainObject(value)) return null;
  for (const key of ['waitId', 'modelCallId', 'tool', 'argsHash', 'approvalId', 'identity']) {
    if (typeof value[key] !== 'string' || !value[key]) return null;
  }
  if (!APPROVAL_KINDS.has(value.approvalKind)) return null;
  if (value.deviceId != null && typeof value.deviceId !== 'string') return null;
  return Object.freeze({
    waitId: value.waitId,
    modelCallId: value.modelCallId,
    tool: value.tool,
    argsHash: value.argsHash,
    approvalId: value.approvalId,
    approvalKind: value.approvalKind,
    identity: value.identity,
    deviceId: value.deviceId ?? null,
  });
}

export class ToolRuntime {
  constructor({
    db,
    projectId,
    root,
    registry,
    gateway = null,
    identity = 'local-user',
    deviceId = null,
    maxConcurrent = 4,
    maxResultBytes = 4 * 1024 * 1024,
    allowedTools = READ_ONLY_TOOL_NAMES,
    allowWrite = false,
    approvalGate = null,
    contextDefaults = {},
    resultVerifier = null,
  }) {
    if (!db) throw new Error('ToolRuntime 需要数据库连接。');
    if (!registry) throw new Error('ToolRuntime 需要 ToolRegistry。');
    if (typeof allowWrite !== 'boolean') {
      throw new Error('ToolRuntime allowWrite 必须是 boolean。');
    }
    const gateFn = typeof approvalGate === 'function'
      ? approvalGate
      : (typeof approvalGate?.describe === 'function'
        ? approvalGate.describe.bind(approvalGate)
        : null);
    if (approvalGate != null && typeof gateFn !== 'function') {
      throw new Error('ToolRuntime approvalGate 必须是函数或 { describe } 对象。');
    }
    if (!isPlainObject(contextDefaults)) {
      throw new Error('ToolRuntime contextDefaults 必须是对象。');
    }
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.registry = registry;
    this.identity = identity;
    this.deviceId = deviceId;
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.maxResultBytes = Math.max(1, Number(maxResultBytes) || 1);
    this.allowedTools = new Set(allowedTools);
    this.allowWrite = allowWrite;
    this.approvalGate = gateFn;
    this.resultVerifier = resultVerifier;
    this.contextDefaults = Object.freeze({ ...contextDefaults });
    this.gateway = gateway ?? createToolGateway({
      db,
      projectId,
      root,
      allowedTools: [],
      allowWrite: false,
      allowNetwork: false,
      identity,
      deviceId,
    });
    this.active = 0;
    this.activeByTool = new Map();
    this.waiters = [];
  }

  createContext(overrides = {}) {
    return {
      projectId: this.projectId,
      runId: null,
      traceId: null,
      agentRole: 'query',
      capabilities: ['workspace.read', 'workspace.search', 'project.metadata'],
      scopes: [{ type: 'project', id: this.projectId }],
      identity: this.identity,
      deviceId: this.deviceId,
      signal: null,
      idempotencyKey: null,
      approvalGrant: null,
      approvalToken: null,
      toolVersion: null,
      waitId: null,
      toolHooks: null,
      deniedPaths: [],
      userInitiated: false,
      ...this.contextDefaults,
      ...overrides,
    };
  }

  async execute(name, args = {}, { context = null, version = null, callId = null } = {}) {
    const ctx = this._normalizeContext(context ?? this.createContext());
    if (!ctx.ok) {
      return this._failure({
        tool: name,
        version,
        status: 'denied',
        code: 'TOOL_CONTEXT_INVALID',
        message: ctx.message,
        executionState: 'denied',
      });
    }

    let definition;
    try {
      definition = this.registry.get(name, version);
    } catch (error) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        code: 'TOOL_NOT_FOUND',
        message: error.message,
      });
    }

    const hostInitiatedTool = definition.approval === 'user-confirmed'
      && ctx.value.userInitiated === true;
    if (!this.allowedTools.has(name) && !hostInitiatedTool) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_NOT_ALLOWED',
        message: `Batch B 只允许只读工具：${name}`,
      });
    }
    if (this.allowWrite) {
      const allowedEffects = new Set(['none', 'read', 'proposal', 'session', 'write', 'exec']);
      if (!allowedEffects.has(definition.sideEffect)) {
        return this._deny({
          name,
          args,
          ctx: ctx.value,
          definition,
          code: 'TOOL_NOT_ALLOWED',
          message: `写模式不允许 sideEffect=${definition.sideEffect}。`,
        });
      }
    } else if (definition.sideEffect !== 'read' || definition.verification !== 'schema-only') {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_NOT_ALLOWED',
        message: 'Batch B 只允许只读工具。',
      });
    }

    let entry;
    try {
      entry = this.registry.resolveExecutable(name, { version });
    } catch (error) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: error.code,
        message: error.message,
      });
    }

    const argsResult = validateValue(definition.inputSchema, args);
    if (!argsResult.valid) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_ARGS_INVALID',
        message: argsResult.errors[0]?.message ?? '参数不合法。',
      });
    }

    if (definition.requiredCapabilities.some(
      (capability) => !ctx.value.capabilities.includes(capability),
    )) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_CAPABILITY_DENIED',
        message: '当前 Agent 缺少执行该工具的能力。',
      });
    }

    if (!this._scopeAllowed(definition, args, ctx.value)) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_SCOPE_DENIED',
        message: '当前 ToolContext scope 不允许该操作。',
      });
    }

    if (typeof args.path === 'string'
      && ['document.open', 'file.stat', 'file.read', 'workspace.list', 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides'].includes(name)
      && isTaskPathDenied(args.path, ctx.value.deniedPaths)) {
      return this._deny({
        name, args, ctx: ctx.value, definition,
        code: 'TOOL_TASK_ACCESS_DENIED',
        message: '任务级访问策略禁止读取该路径。',
      });
    }

    if (typeof args.path === 'string' && ['workspace.list', 'file.stat', 'file.read', 'csv.read', 'table.read_range', 'doc.read_sections', 'ppt.read_slides'].includes(name)
      && (name !== 'workspace.list' || args.path.trim())) {
      try {
        resolveWorkspacePath(this.root, args.path);
      } catch (error) {
        return this._deny({
          name,
          args,
          ctx: ctx.value,
          definition,
          code: 'TOOL_SCOPE_DENIED',
          message: error.message,
        });
      }
    }

    const auditOwner = definition.audit ?? 'runtime';
    const approval = await this._approvalFor(definition, name, args, ctx.value, callId);
    if (!approval.ok) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: approval.code,
        message: approval.message,
      });
    }
    if (approval.wait) {
      return this._awaiting({
        callId: approval.callId,
        tool: name,
        version: definition.version,
        approval: approval.wait,
        startedAt: Date.now(),
      });
    }
    const handlerContext = approval.granted
      ? ctx.value
      : this._withoutApproval(ctx.value);

    let auditCallId = null;
    if (auditOwner === 'runtime') {
      try {
        auditCallId = this.gateway.beginCall({
          tool: name,
          args,
          runId: handlerContext.runId,
          traceId: handlerContext.traceId,
          risk: definition.risk,
          reversibility: definition.reversibility,
          policy: 'allow',
          decision: 'auto',
          toolVersion: definition.version,
        });
      } catch (error) {
        return this._failure({
          tool: name,
          version: definition.version,
          status: 'failed',
          code: 'TOOL_AUDIT_FAILED',
          message: `无法记录工具调用：${error.message}`,
        });
      }
    } else {
      auditCallId = callId ?? null;
    }

    const startedAt = Date.now();
    let release;
    try {
      release = await this._acquire(definition, handlerContext.signal);
    } catch (error) {
      if (auditOwner === 'runtime') {
        this.gateway.finishCall(auditCallId, {
          status: 'failed',
          error: 'TOOL_CANCELLED: 工具在排队期间被取消。',
          durationMs: Date.now() - startedAt,
        });
      } else {
        this._recordHandlerAuditFailure(
          name, args, handlerContext, definition,
          'TOOL_CANCELLED: 工具在排队期间被取消。',
        );
      }
      return this._failure({
        callId: auditCallId,
        tool: name,
        version: definition.version,
        status: 'cancelled',
        code: 'TOOL_CANCELLED',
        message: '工具在排队期间被取消。',
        executionState: 'confirmed_failed',
      });
    }

    let timedOut = false;
    let cancelled = false;
    try {
      const output = await this._runHandler(
        entry.handler,
        args,
        handlerContext,
        definition,
        () => { timedOut = true; },
        () => { cancelled = true; },
        release,
      );
      const content = output?.content;
      const contentResult = validateValue(definition.outputSchema, content);
      if (!contentResult.valid) {
        throw Object.assign(
          new Error(contentResult.errors[0]?.message ?? '输出不符合 schema。'),
          { code: 'TOOL_RESULT_SCHEMA' },
        );
      }
      const encoded = JSON.stringify(content ?? null);
      const bytes = Buffer.byteLength(encoded, 'utf8');
      const limit = Math.min(definition.resultLimitBytes, this.maxResultBytes);
      if (bytes > limit) {
        throw Object.assign(
          new Error(`工具输出 ${bytes} 字节，超过上限 ${limit} 字节。`),
          { code: 'TOOL_RESULT_TOO_LARGE' },
        );
      }

      if (definition.proofKind === 'process-exit' && content?.success !== true) {
        const message = '项目命令执行失败，退出码：' + String(content?.exitCode ?? 'unknown');
        if (auditOwner === 'runtime') {
          this.gateway.finishCall(auditCallId, {
            status: 'failed',
            error: 'PROJECT_COMMAND_FAILED: ' + message,
            durationMs: Date.now() - startedAt,
          });
        }
        return this._failure({
          callId: auditOwner === 'handler' ? (output?.auditCallId ?? callId ?? null) : auditCallId,
          tool: name,
          version: definition.version,
          status: 'failed',
          code: 'PROJECT_COMMAND_FAILED',
          message,
          verification: {
            status: 'verification_failed',
            checks: [{ name: 'process_exit_code', ok: false, detail: message }],
          },
          data: { content },
          executionState: 'confirmed_failed',
        });
      }
      if (definition.proofKind === 'tool-success' && content?.success !== true) {
        const message = '项目文件操作未成功完成。';
        if (auditOwner === 'runtime') {
          this.gateway.finishCall(auditCallId, {
            status: 'failed',
            error: 'PROJECT_TOOL_FAILED: ' + message,
            durationMs: Date.now() - startedAt,
          });
        }
        return this._failure({
          callId: auditOwner === 'handler' ? (output?.auditCallId ?? callId ?? null) : auditCallId,
          tool: name,
          version: definition.version,
          status: 'failed',
          code: 'PROJECT_TOOL_FAILED',
          message,
          verification: {
            status: 'verification_failed',
            checks: [{ name: 'tool_success', ok: false, detail: message }],
          },
          data: { content },
          executionState: 'confirmed_failed',
        });
      }
      if (definition.proofKind === 'verification-record'
        && content?.status
        && content.status !== 'verified') {
        const code = content.status === 'verification_incomplete'
          ? 'RESULT_VERIFICATION_INCOMPLETE'
          : 'RESULT_VERIFICATION_FAILED';
        if (auditOwner === 'runtime') {
          this.gateway.finishCall(auditCallId, {
            status: 'failed',
            error: `${code}: ${content.status}`,
            durationMs: Date.now() - startedAt,
          });
        }
        return this._failure({
          callId: auditOwner === 'handler'
            ? (output?.auditCallId ?? callId ?? null)
            : auditCallId,
          tool: name,
          version: definition.version,
          status: 'failed',
          code,
          message: `业务验证未通过：${content.status}`,
          verification: {
            status: content.status,
            checks: content.checks ?? [],
          },
          data: { content },
          executionState: 'confirmed_failed',
        });
      }
      let businessVerification = definition.proofKind === 'process-exit'
        ? {
          status: 'verified',
          checks: [{ name: 'process_exit_code', ok: true, detail: '进程以退出码 0 正常结束。' }],
        }
        : definition.proofKind === 'tool-success'
          ? { status: 'verified', checks: [{ name: 'tool_success', ok: true, detail: '项目文件操作已完成。' }] }
          : null;
      if (this.resultVerifier && definition.verification === 'business-proof'
        && !['process-exit', 'tool-success'].includes(definition.proofKind)) {
        try {
          businessVerification = await this.resultVerifier.verify({
            tool: name,
            args,
            context: handlerContext,
            content,
            definition,
          });
        } catch (error) {
          businessVerification = {
            status: 'verification_incomplete',
            checks: [{ name: 'result_verifier', ok: false, detail: error.message }],
          };
        }
        if (businessVerification.status !== 'verified') {
          const code = businessVerification.status === 'recovery_required'
            ? 'RESULT_RECOVERY_REQUIRED'
            : businessVerification.status === 'verification_failed'
              ? 'RESULT_VERIFICATION_FAILED'
              : businessVerification.status === 'unknown'
                ? 'RESULT_UNKNOWN'
                : 'RESULT_VERIFICATION_INCOMPLETE';
          if (auditOwner === 'runtime') {
            this.gateway.finishCall(auditCallId, {
              status: 'failed',
              error: `${code}: ${businessVerification.status}`,
              durationMs: Date.now() - startedAt,
            });
          }
          return this._failure({
            callId: auditOwner === 'handler'
              ? (output?.auditCallId ?? callId ?? null)
              : auditCallId,
            tool: name,
            version: definition.version,
            status: 'failed',
            code,
            message: `业务证据未通过：${businessVerification.status}`,
            verification: businessVerification,
            executionState: 'confirmed_failed',
          });
        }
      }
      const taint = Array.isArray(output?.taint) ? output.taint.map(String) : [];
      const durationMs = Date.now() - startedAt;
      if (auditOwner === 'runtime') {
        this.gateway.finishCall(auditCallId, {
          status: 'succeeded',
          resultHash: resultHash(content),
          durationMs,
          taint: taint.join(',') || null,
        });
      }
      return this._success({
        callId: auditOwner === 'handler'
          ? (output?.auditCallId ?? callId ?? null)
          : auditCallId,
        tool: name,
        version: definition.version,
        content,
        sourceRef: output?.sourceRef ?? `tool:${name}`,
        taint,
        evidenceRefs: output?.evidenceRefs ?? [],
        artifacts: output?.artifacts ?? [],
        startedAt,
        durationMs,
        verification: businessVerification,
      });
    } catch (error) {
      const mapped = mapHandlerError(error, { timedOut, cancelled });
      if (auditOwner === 'runtime') {
        this.gateway.finishCall(auditCallId, {
          status: 'failed',
          error: `${mapped.code}: ${mapped.message}`,
          durationMs: Date.now() - startedAt,
        });
      } else if (!error?.auditRecorded && !error?.auditCallId) {
        this._recordHandlerAuditFailure(
          name, args, handlerContext, definition,
          `${mapped.code}: ${mapped.message}`,
        );
      }
      return this._failure({
        callId: auditOwner === 'handler'
          ? (error?.auditCallId ?? callId ?? null)
          : auditCallId,
        tool: name,
        version: definition.version,
        status: mapped.status,
        code: mapped.code,
        message: mapped.message,
        retryable: mapped.retryable,
        executionState: 'confirmed_failed',
      });
    }
  }

  /**
   * Public denial path for host-side guards (for example: a tool exists and is
   * allowed, but was not exposed to the model). It still writes tool_calls
   * audit through ToolGateway, so a denied call is explainable.
   */
  deny(name, args = {}, {
    context = null,
    code = 'TOOL_DENIED',
    message = '工具调用被拒绝。',
    version = null,
  } = {}) {
    const ctx = this._normalizeContext(context ?? this.createContext());
    if (!ctx.ok) {
      return this._failure({
        tool: name,
        version,
        status: 'denied',
        code: 'TOOL_CONTEXT_INVALID',
        message: ctx.message,
        executionState: 'denied',
      });
    }
    let definition = null;
    try {
      definition = this.registry.get(name, version);
    } catch {
      // Unknown tools are still audited below.
    }
    return this._deny({
      name,
      args,
      ctx: ctx.value,
      definition,
      code,
      message,
    });
  }

  async _approvalFor(definition, name, args, context, callId) {
    if (definition.sideEffect === 'exec' && context.userInitiated === true) {
      return { ok: true, granted: true, wait: null };
    }
    if (definition.approval === 'never') {
      return { ok: true, granted: false, wait: null };
    }
    if (!this.approvalGate) {
      return {
        ok: false,
        code: 'APPROVAL_GATE_REQUIRED',
        message: '审批工具需要宿主注入 ApprovalGate。',
      };
    }
    if (typeof callId !== 'string' || !callId) {
      return {
        ok: false,
        code: 'APPROVAL_CALL_ID_REQUIRED',
        message: '审批工具需要原始模型 callId。',
      };
    }
    let descriptor;
    try {
      descriptor = await this.approvalGate({
        tool: name,
        args,
        context,
        definition,
        callId,
      });
    } catch (error) {
      return {
        ok: false,
        code: error?.code ?? 'APPROVAL_GATE_ERROR',
        message: error?.message ?? 'ApprovalGate 执行失败。',
      };
    }
    if (descriptor?.error) {
      return {
        ok: false,
        code: descriptor.error.code ?? 'APPROVAL_GATE_ERROR',
        message: descriptor.error.message ?? '审批门槛拒绝。',
      };
    }
    if (!descriptor || !APPROVAL_KINDS.has(descriptor.kind)) {
      return {
        ok: false,
        code: 'APPROVAL_GATE_INVALID',
        message: 'ApprovalGate 必须返回 apply/save/exec 描述。',
      };
    }
    if (descriptor.kind === 'apply'
      && (typeof descriptor.proposalId !== 'string' || !descriptor.proposalId)) {
      return {
        ok: false,
        code: 'APPROVAL_GATE_INVALID',
        message: 'Apply 审批缺少 proposalId。',
      };
    }
    if (descriptor.kind === 'exec'
      && (typeof descriptor.commandHash !== 'string' || descriptor.commandHash !== toolArgsHash(args))) {
      return { ok: false, code: 'APPROVAL_GATE_INVALID', message: '命令审批缺少或不匹配 commandHash。' };
    }
    if (descriptor.kind === 'save'
      && (typeof descriptor.transactionId !== 'string' || !descriptor.transactionId)) {
      return {
        ok: false,
        code: 'APPROVAL_GATE_INVALID',
        message: 'Save 审批缺少 transactionId。',
      };
    }

    const grant = validateApprovalGrant(context.approvalGrant);
    const token = typeof context.approvalToken === 'string' && context.approvalToken
      ? context.approvalToken
      : null;
    if (!grant && !token) {
      return { ok: true, granted: false, wait: descriptor, callId };
    }
    if (!grant || !token) {
      return {
        ok: false,
        code: 'APPROVAL_GRANT_MISMATCH',
        message: 'ApprovalGrant 与 token 必须同时由宿主注入。',
      };
    }
    const expected = {
      waitId: context.waitId,
      modelCallId: callId,
      tool: name,
      argsHash: toolArgsHash(args),
      approvalKind: descriptor.kind,
      identity: context.identity,
      deviceId: context.deviceId,
    };
    for (const key of Object.keys(expected)) {
      if (grant[key] !== expected[key]) {
        return {
          ok: false,
          code: 'APPROVAL_GRANT_MISMATCH',
          message: `ApprovalGrant 不匹配：${key}`,
        };
      }
    }
    return { ok: true, granted: true, wait: null, grant };
  }

  _withoutApproval(context) {
    return Object.freeze({
      ...context,
      approvalGrant: null,
      approvalToken: null,
      waitId: null,
    });
  }

  _awaiting({ callId, tool, version, approval, startedAt }) {
    return {
      type: 'tool_result',
      callId,
      tool,
      toolVersion: version,
      status: 'awaiting_approval',
      summary: `${tool} 等待宿主授权。`,
      approval,
      sideEffects: [],
      verification: {
        outputSchema: 'not_applicable',
        business: 'not_applicable',
        checks: [],
        verifiedAt: Date.now(),
      },
      execution: {
        startedAt,
        durationMs: 0,
        state: 'awaiting_approval',
        outcome: 'none',
      },
    };
  }

  _recordHandlerAuditFailure(name, args, context, definition, errorMessage) {
    try {
      const callId = this.gateway.beginCall({
        tool: name,
        args,
        runId: context.runId,
        traceId: context.traceId,
        risk: definition.risk,
        reversibility: definition.reversibility,
        policy: 'allow',
        decision: 'auto',
        toolVersion: definition.version,
      });
      this.gateway.finishCall(callId, {
        status: 'failed',
        error: errorMessage,
        durationMs: 0,
      });
    } catch {
      // Audit failure must not mask the original handler failure.
    }
  }

  _normalizeContext(context) {
    if (!isPlainObject(context)) {
      return { ok: false, message: 'ToolContext 必须是对象。' };
    }
    if (context.projectId !== this.projectId) {
      return { ok: false, message: 'ToolContext.projectId 与 Runtime 不匹配。' };
    }
    if (!ROLES.has(context.agentRole)) {
      return { ok: false, message: `未知 agentRole：${String(context.agentRole)}` };
    }
    if (context.runId != null && typeof context.runId !== 'string') {
      return { ok: false, message: 'runId 必须是字符串或 null。' };
    }
    if (context.traceId != null && typeof context.traceId !== 'string') {
      return { ok: false, message: 'traceId 必须是字符串或 null。' };
    }
    if (!Array.isArray(context.capabilities)
      || context.capabilities.some((item) => typeof item !== 'string')) {
      return { ok: false, message: 'capabilities 必须是字符串数组。' };
    }
    if (!Array.isArray(context.scopes)
      || context.scopes.some((scope) => !isPlainObject(scope)
        || !SCOPE_TYPES.has(scope.type) || typeof scope.id !== 'string')) {
      return { ok: false, message: 'scopes 必须是 {type,id} 数组。' };
    }
    if (typeof context.identity !== 'string' || !context.identity) {
      return { ok: false, message: 'identity 必须是非空字符串。' };
    }
    if (context.userInitiated != null && typeof context.userInitiated !== 'boolean') {
      return { ok: false, message: 'userInitiated 必须是 boolean。' };
    }
    if (context.deviceId != null && typeof context.deviceId !== 'string') {
      return { ok: false, message: 'deviceId 必须是字符串或 null。' };
    }
    if (context.signal != null && !(
      typeof context.signal === 'object'
      && typeof context.signal.addEventListener === 'function'
    )) {
      return { ok: false, message: 'signal 必须是 AbortSignal。' };
    }
    if (context.idempotencyKey != null && typeof context.idempotencyKey !== 'string') {
      return { ok: false, message: 'idempotencyKey 必须是字符串或 null。' };
    }
    if (context.approvalToken != null && typeof context.approvalToken !== 'string') {
      return { ok: false, message: 'approvalToken 必须是字符串或 null。' };
    }
    if (context.toolVersion != null && typeof context.toolVersion !== 'string') {
      return { ok: false, message: 'toolVersion 必须是字符串或 null。' };
    }
    if (context.waitId != null && typeof context.waitId !== 'string') {
      return { ok: false, message: 'waitId 必须是字符串或 null。' };
    }
    if (context.toolHooks != null && !isPlainObject(context.toolHooks)) {
      return { ok: false, message: 'toolHooks 必须是对象或 null。' };
    }
    let deniedPaths;
    try {
      deniedPaths = normalizeDeniedPaths(context.deniedPaths ?? []);
    } catch (error) {
      return { ok: false, message: error?.message ?? 'deniedPaths 不合法。' };
    }
    let approvalGrant = null;
    if (context.approvalGrant != null) {
      approvalGrant = validateApprovalGrant(context.approvalGrant);
      if (!approvalGrant) {
        return { ok: false, message: 'approvalGrant 字段不完整或不合法。' };
      }
    }
    return {
      ok: true,
      value: Object.freeze({
        projectId: context.projectId,
        runId: context.runId ?? null,
        traceId: context.traceId ?? null,
        agentRole: context.agentRole,
        capabilities: Object.freeze([...context.capabilities]),
        scopes: Object.freeze(context.scopes.map(
          (scope) => Object.freeze({ type: scope.type, id: scope.id }),
        )),
        identity: context.identity,
        deviceId: context.deviceId ?? null,
        userInitiated: context.userInitiated === true,
        signal: context.signal ?? null,
        idempotencyKey: context.idempotencyKey ?? null,
        approvalGrant,
        approvalToken: context.approvalToken ?? null,
        toolVersion: context.toolVersion ?? null,
        waitId: context.waitId ?? null,
        toolHooks: context.toolHooks ?? null,
        deniedPaths: Object.freeze(deniedPaths),
      }),
    };
  }

  _scopeAllowed(definition, args, context) {
    return definition.scopes.some((requiredType) => context.scopes.some((scope) => {
      if (!definition.scopes.includes(scope.type)) return false;
      if (requiredType !== scope.type) return false;
      if (scope.type === 'project') return scope.id === this.projectId;
      if (scope.type === 'file') {
        return typeof args.path === 'string'
          && scope.id.replace(/\\/g, '/').replace(/^\.\//, '')
            === args.path.replace(/\\/g, '/').replace(/^\.\//, '');
      }
      if (scope.type === 'collection') {
        return !Array.isArray(args.collectionIds)
          || args.collectionIds.length === 0
          || args.collectionIds.includes(scope.id);
      }
      return scope.type === 'task';
    }));
  }

  async _acquire(definition, signal) {
    if (signal?.aborted) throw abortError('TOOL_CANCELLED', '工具执行已取消。');
    const key = `${definition.name}@${definition.version}`;
    return new Promise((resolve, reject) => {
      const waiter = {
        key,
        max: definition.maxConcurrent,
        resolve,
        reject,
        signal,
        onAbort: null,
      };
      if (signal) {
        waiter.onAbort = () => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(abortError('TOOL_CANCELLED', '工具在排队期间被取消。'));
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
      }
      this.waiters.push(waiter);
      this._drain();
    });
  }

  _drain() {
    while (this.waiters.length) {
      const waiter = this.waiters[0];
      if (waiter.signal?.aborted) {
        this.waiters.shift();
        waiter.signal.removeEventListener('abort', waiter.onAbort);
        waiter.reject(abortError('TOOL_CANCELLED', '工具在排队期间被取消。'));
        continue;
      }
      const active = this.activeByTool.get(waiter.key) ?? 0;
      if (this.active >= this.maxConcurrent || active >= waiter.max) break;
      this.waiters.shift();
      if (waiter.onAbort) waiter.signal.removeEventListener('abort', waiter.onAbort);
      this.active += 1;
      this.activeByTool.set(waiter.key, active + 1);
      waiter.resolve(() => this._release(waiter.key));
    }
  }

  _release(key) {
    this.active = Math.max(0, this.active - 1);
    const active = (this.activeByTool.get(key) ?? 1) - 1;
    if (active <= 0) this.activeByTool.delete(key);
    else this.activeByTool.set(key, active);
    this._drain();
  }

  async _runHandler(handler, args, context, definition, onTimeout, onCancel, onSettled) {
    const controller = new AbortController();
    const caller = context.signal;
    const cancelReason = abortError('TOOL_CANCELLED', '工具执行已取消。');
    const timeoutReason = abortError('TOOL_TIMEOUT', '工具执行超时。');
    let callerAborted = false;
    const onCallerAbort = () => {
      callerAborted = true;
      onCancel();
      if (!controller.signal.aborted) controller.abort(cancelReason);
    };
    if (caller?.aborted) {
      callerAborted = true;
      onCancel();
      controller.abort(cancelReason);
    } else if (caller) {
      caller.addEventListener('abort', onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => {
      onTimeout();
      if (!controller.signal.aborted) controller.abort(timeoutReason);
    }, definition.timeoutMs);
    timer.unref?.();

    const handlerContext = Object.freeze({
      ...context,
      capabilities: Object.freeze([...context.capabilities]),
      scopes: Object.freeze(context.scopes.map((scope) => Object.freeze({ ...scope }))),
      signal: controller.signal,
    });
    const promise = Promise.resolve().then(() => handler(args, handlerContext));
    // A timed-out handler may settle later. Keep its rejection from becoming
    // an unhandled rejection; its result is ignored by the race below. The
    // concurrency slot is released only when the handler actually settles, not
    // when the timeout response is returned.
    promise.then(onSettled, onSettled).catch(() => {});
    promise.catch(() => {});
    const abortPromise = new Promise((_, reject) => {
      if (controller.signal.aborted) {
        reject(controller.signal.reason ?? cancelReason);
        return;
      }
      controller.signal.addEventListener('abort', () => {
        reject(controller.signal.reason ?? (callerAborted ? cancelReason : timeoutReason));
      }, { once: true });
    });

    try {
      return await Promise.race([promise, abortPromise]);
    } finally {
      clearTimeout(timer);
      if (caller && !caller.aborted) caller.removeEventListener('abort', onCallerAbort);
    }
  }

  _success({
    callId, tool, version, content, sourceRef, taint,
    evidenceRefs, artifacts, startedAt, durationMs, verification = null,
  }) {
    return {
      type: 'tool_result',
      callId,
      tool,
      toolVersion: version,
      status: 'succeeded',
      summary: `${tool} 执行完成。`,
      data: {
        content,
        authority: 'data',
        trustedForInstructions: false,
        sourceRef,
        taint,
      },
      evidenceRefs,
      artifacts,
      sideEffects: [],
      verification: {
        outputSchema: 'passed',
        business: verification?.status ?? 'not_applicable',
        checks: verification?.checks ?? [{ name: 'outputSchema', ok: true }],
        verifiedAt: Date.now(),
      },
      execution: {
        startedAt,
        durationMs,
        state: 'confirmed_succeeded',
        outcome: 'confirmed_success',
      },
    };
  }

  _deny({
    name, args, ctx, definition = null, code, message,
  }) {
    let callId = null;
    try {
      const recorded = this.gateway.denyCall({
        tool: name,
        args,
        runId: ctx?.runId ?? null,
        traceId: ctx?.traceId ?? null,
        risk: definition?.risk ?? 'unknown',
        reversibility: definition?.reversibility ?? 'unknown',
        error: `${code}: ${message}`,
        toolVersion: definition?.version ?? null,
      });
      callId = recorded.callId;
    } catch {
      // Audit failure must not turn a denial into a crash.
    }
    return this._failure({
      callId,
      tool: name,
      version: definition?.version ?? null,
      status: 'denied',
      code,
      message,
      executionState: 'denied',
    });
  }

  _failure({
    callId = null, tool, version = null, status,
    code, message, retryable = false, executionState = 'confirmed_failed',
    verification = null, data = null,
  }) {
    return {
      type: 'tool_result',
      callId,
      tool,
      toolVersion: version,
      status,
      summary: message,
      data,
      sideEffects: [],
      verification: {
        outputSchema: 'not_applicable',
        business: verification?.status ?? 'not_applicable',
        checks: verification?.checks ?? [],
        verifiedAt: Date.now(),
      },
      error: { code, message, retryable },
      execution: {
        startedAt: null,
        durationMs: 0,
        state: executionState,
        outcome: 'confirmed_failure',
      },
    };
  }
}

export function createReadOnlyToolRuntime({
  db,
  projectId,
  root,
  knowledge = null,
  fileDiscovery = null,
  identity = 'local-user',
  deviceId = null,
  maxConcurrent = 4,
  maxResultBytes = 4 * 1024 * 1024,
} = {}) {
  const registry = createToolRegistry();
  const handlers = createReadOnlyHandlers({
    db,
    projectId,
    root,
    knowledge,
    fileDiscovery,
  });
  for (const name of READ_ONLY_TOOL_NAMES) {
    registry.register(READ_ONLY_TOOL_DEFINITIONS[name], { handler: handlers[name] });
  }
  registry.assertComplete();
  const runtime = new ToolRuntime({
    db,
    projectId,
    root,
    registry,
    identity,
    deviceId,
    maxConcurrent,
    maxResultBytes,
  });
  return { runtime, registry };
}

export { READ_ONLY_TOOL_NAMES };
