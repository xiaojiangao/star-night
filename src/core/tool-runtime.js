/**
 * M5.2 Batch B: read-only Tool Runtime.
 *
 * This is an execution boundary, not an Agent loop:
 *   Registry definition → context/permission/scope/schema checks → handler
 *   → timeout/abort/concurrency → output schema + size checks → ToolResult
 *
 * All calls are audited through the existing ToolGateway/tool_calls ledger.
 * No provider tool-calling, Agent multi-turn loop, or write tool is implemented
 * here. Write tools belong to Batch C.
 */
import { createHash } from 'node:crypto';

import {
  READ_ONLY_TOOL_DEFINITIONS,
  READ_ONLY_TOOL_NAMES,
} from './tool-catalog.js';
import { createToolGateway, resolveWorkspacePath } from './tool-gateway.js';
import { validateValue } from './tool-schema.js';
import { createToolRegistry } from './tool-registry.js';
import { createReadOnlyHandlers } from './tool-handlers/index.js';

const ROLES = new Set(['query', 'researcher', 'operator', 'reviewer', 'supervisor']);
const SCOPE_TYPES = new Set(['project', 'collection', 'file', 'task']);
const HANDLER_CODES = new Set([
  'FILE_TOO_LARGE',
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
      'SYMLINK_OUTSIDE_WORKSPACE'].includes(error.code);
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
  }) {
    if (!db) throw new Error('ToolRuntime 需要数据库连接。');
    if (!registry) throw new Error('ToolRuntime 需要 ToolRegistry。');
    this.db = db;
    this.projectId = projectId;
    this.root = root;
    this.registry = registry;
    this.identity = identity;
    this.deviceId = deviceId;
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.maxResultBytes = Math.max(1, Number(maxResultBytes) || 1);
    this.allowedTools = new Set(allowedTools);
    this.gateway = gateway ?? createToolGateway({
      db,
      projectId,
      root,
      allowedTools: [],
      allowWrite: false,
      allowNetwork: false,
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
      ...overrides,
    };
  }

  async execute(name, args = {}, { context = null, version = null } = {}) {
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

    if (!this.allowedTools.has(name)) {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_NOT_ALLOWED',
        message: `Batch B 只允许只读工具：${name}`,
      });
    }
    if (definition.sideEffect !== 'read' || definition.verification !== 'schema-only') {
      return this._deny({
        name,
        args,
        ctx: ctx.value,
        definition,
        code: 'TOOL_NOT_ALLOWED',
        message: 'Batch B 不允许写操作或以业务副作用核验的工具。',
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

    if (typeof args.path === 'string' && ['workspace.list', 'file.stat', 'file.read'].includes(name)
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

    let callId;
    try {
      callId = this.gateway.beginCall({
        tool: name,
        args,
        runId: ctx.value.runId,
        traceId: ctx.value.traceId,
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

    const startedAt = Date.now();
    let release;
    try {
      release = await this._acquire(definition, ctx.value.signal);
    } catch (error) {
      this.gateway.finishCall(callId, {
        status: 'failed',
        error: 'TOOL_CANCELLED: 工具在排队期间被取消。',
        durationMs: Date.now() - startedAt,
      });
      return this._failure({
        callId,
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
        ctx.value,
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

      const taint = Array.isArray(output?.taint) ? output.taint.map(String) : [];
      const durationMs = Date.now() - startedAt;
      this.gateway.finishCall(callId, {
        status: 'succeeded',
        resultHash: resultHash(content),
        durationMs,
        taint: taint.join(',') || null,
      });
      return this._success({
        callId,
        tool: name,
        version: definition.version,
        content,
        sourceRef: output?.sourceRef ?? `tool:${name}`,
        taint,
        evidenceRefs: output?.evidenceRefs ?? [],
        artifacts: output?.artifacts ?? [],
        startedAt,
        durationMs,
      });
    } catch (error) {
      const mapped = mapHandlerError(error, { timedOut, cancelled });
      this.gateway.finishCall(callId, {
        status: 'failed',
        error: `${mapped.code}: ${mapped.message}`,
        durationMs: Date.now() - startedAt,
      });
      return this._failure({
        callId,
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
        signal: context.signal ?? null,
        idempotencyKey: context.idempotencyKey ?? null,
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
    evidenceRefs, artifacts, startedAt, durationMs,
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
        business: 'not_applicable',
        checks: [{ name: 'outputSchema', ok: true }],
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
  }) {
    return {
      type: 'tool_result',
      callId,
      tool,
      toolVersion: version,
      status,
      summary: message,
      sideEffects: [],
      verification: {
        outputSchema: 'not_applicable',
        business: 'not_applicable',
        checks: [],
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
