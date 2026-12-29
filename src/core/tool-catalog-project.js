function objectSchema(properties, required = []) {
  return { type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) };
}
function arraySchema(items, extra = {}) { return { type: 'array', items, ...extra }; }

export const PROJECT_TOOL_DEFINITIONS = Object.freeze({
  'project.inspect': Object.freeze({
    name: 'project.inspect', version: '1.0.0', title: '识别项目类型与开发命令',
    description: '只读取项目根目录的有限清单文件，识别技术栈并建议构建、测试和检查命令；不会执行任何命令。',
    category: 'project', risk: 'low', sideEffect: 'read', reversibility: 'read-only',
    approval: 'never',
    capabilities: { idempotency: 'read-only', reconciliation: 'none', compensation: 'none', exactlyOnce: false },
    requiredCapabilities: ['workspace.read'], scopes: ['project'],
    timeoutMs: 10000, maxConcurrent: 2, resultLimitBytes: 65536,
    redact: [], enabledByDefault: true, verification: 'schema-only', audit: 'runtime',
    inputSchema: objectSchema({}),
    outputSchema: objectSchema({
      projectTypes: arraySchema({ type: 'string' }),
      manifests: arraySchema({ type: 'string' }),
      suggestedCommands: arraySchema(objectSchema({
        label: { type: 'string' }, command: { type: 'string' },
        args: arraySchema({ type: 'string' }), cwd: { type: 'string' }, source: { type: 'string' },
      }, ['label', 'command', 'args', 'cwd', 'source'])),
      executed: { type: 'boolean' }, note: { type: 'string' },
    }, ['projectTypes', 'manifests', 'suggestedCommands', 'executed', 'note']),
  }),

  'project.command': Object.freeze({
    name: 'project.command', version: '1.0.0', title: '运行项目命令',
    description: '在当前项目目录内提出构建、测试、Lint 或诊断命令；Agent 必须经过 Wait 审批，工作台用户直接发起时按用户明确操作执行。命令不启用任意 Shell，执行结果包含退出码和有界输出。',
    category: 'project', risk: 'medium', sideEffect: 'exec', reversibility: 'unknown',
    approval: 'always',
    capabilities: { idempotency: 'call-id', reconciliation: 'manual', compensation: 'manual', exactlyOnce: false },
    requiredCapabilities: ['project.execute'], scopes: ['project'],
    timeoutMs: 600000, maxConcurrent: 1, resultLimitBytes: 3 * 1024 * 1024,
    redact: [], enabledByDefault: true, verification: 'business-proof',
    proofKind: 'process-exit', audit: 'runtime',
    inputSchema: objectSchema({
      command: { type: 'string', minLength: 1, maxLength: 512 },
      args: arraySchema({ type: 'string', maxLength: 16384 }, { maxItems: 128 }),
      cwd: { type: 'string', maxLength: 512 },
      timeoutMs: { type: 'integer', minimum: 1, maximum: 600000 },
      maxOutputBytes: { type: 'integer', minimum: 1, maximum: 1048576 },
    }, ['command']),
    outputSchema: objectSchema({
      command: { type: 'string' }, args: arraySchema({ type: 'string' }), cwd: { type: 'string' },
      exitCode: { type: 'integer', minimum: -1 }, signal: { type: 'string' },
      durationMs: { type: 'integer', minimum: 0 }, stdout: { type: 'string' }, stderr: { type: 'string' },
      stdoutBytes: { type: 'integer', minimum: 0 }, stderrBytes: { type: 'integer', minimum: 0 },
      stdoutTruncated: { type: 'boolean' }, stderrTruncated: { type: 'boolean' }, success: { type: 'boolean' },
    }, ['command', 'args', 'cwd', 'exitCode', 'signal', 'durationMs', 'stdout', 'stderr',
      'stdoutBytes', 'stderrBytes', 'stdoutTruncated', 'stderrTruncated', 'success']),
  }),

  'project.file_create': Object.freeze({
    name: 'project.file_create', version: '1.0.0', title: '创建项目文件',
    description: '在当前项目内创建一个新文本或代码文件；不会覆盖已存在文件。完整审批预览上限 16 KiB，超限拒绝并要求拆分。Agent 调用必须经过 Wait 审批，批准后才写入。',
    category: 'project', risk: 'medium', sideEffect: 'exec', reversibility: 'reversible',
    approval: 'always',
    capabilities: { idempotency: 'call-id', reconciliation: 'state-query', compensation: 'none', exactlyOnce: false },
    requiredCapabilities: ['project.execute'], scopes: ['project', 'file'],
    timeoutMs: 15000, maxConcurrent: 1, resultLimitBytes: 65536,
    redact: ['content'], enabledByDefault: true, verification: 'business-proof',
    proofKind: 'tool-success', audit: 'runtime',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      content: { type: 'string', maxLength: 524288 },
    }, ['path', 'content']),
    outputSchema: objectSchema({
      success: { type: 'boolean' }, created: { type: 'boolean' },
      path: { type: 'string' }, sizeBytes: { type: 'integer', minimum: 0 },
      contentHash: { type: 'string' },
    }, ['success', 'created', 'path', 'sizeBytes', 'contentHash']),
  }),

  'project.files_update': Object.freeze({
    name: 'project.files_update', version: '1.0.0', title: '批量修改项目文件',
    description: '在一次 Wait 审批中修改 1 到 20 个项目内现有文本或代码文件。所有文件先进行路径与 SHA-256 预检；执行中失败时尝试按原内容回滚。单文件完整 Diff 预览上限 16 KiB，批次总预览上限 64 KiB，超限拒绝并要求拆分。Agent 调用必须经过 Wait 审批。',
    category: 'project', risk: 'medium', sideEffect: 'exec', reversibility: 'reversible',
    approval: 'always',
    capabilities: { idempotency: 'call-id', reconciliation: 'state-query', compensation: 'restore-snapshot', exactlyOnce: false },
    requiredCapabilities: ['project.execute'], scopes: ['project', 'file'],
    timeoutMs: 120000, maxConcurrent: 1, resultLimitBytes: 65536,
    redact: ['files'], enabledByDefault: true, verification: 'business-proof',
    proofKind: 'tool-success', audit: 'runtime',
    inputSchema: objectSchema({
      files: arraySchema(objectSchema({
        path: { type: 'string', minLength: 1, maxLength: 512 },
        content: { type: 'string', maxLength: 524288 },
        expectedContentHash: { type: 'string', minLength: 64, maxLength: 71 },
      }, ['path', 'content', 'expectedContentHash']), { minItems: 1, maxItems: 20 }),
    }, ['files']),
    outputSchema: objectSchema({
      success: { type: 'boolean' }, count: { type: 'integer', minimum: 1 },
      totalBytes: { type: 'integer', minimum: 0 },
      updated: arraySchema(objectSchema({
        path: { type: 'string' }, previousContentHash: { type: 'string' },
        contentHash: { type: 'string' }, sizeBytes: { type: 'integer', minimum: 0 },
        changed: { type: 'boolean' },
      }, ['path', 'previousContentHash', 'contentHash', 'sizeBytes', 'changed'])),
    }, ['success', 'count', 'totalBytes', 'updated']),
  }),
  'project.file_update': Object.freeze({
    name: 'project.file_update', version: '1.0.0', title: '修改项目代码文件',
    description: '按读取时的 SHA-256 前置条件更新项目内现有文本或代码文件；文件变化时拒绝覆盖。完整 Diff 审批预览上限 16 KiB，超限拒绝并要求拆分。Agent 调用必须经过 Wait 审批。',
    category: 'project', risk: 'medium', sideEffect: 'exec', reversibility: 'reversible',
    approval: 'always',
    capabilities: { idempotency: 'call-id', reconciliation: 'state-query', compensation: 'manual', exactlyOnce: false },
    requiredCapabilities: ['project.execute'], scopes: ['project', 'file'],
    timeoutMs: 30000, maxConcurrent: 1, resultLimitBytes: 65536,
    redact: ['content'], enabledByDefault: true, verification: 'business-proof',
    proofKind: 'tool-success', audit: 'runtime',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      content: { type: 'string', maxLength: 524288 },
      expectedContentHash: { type: 'string', minLength: 64, maxLength: 71 },
    }, ['path', 'content', 'expectedContentHash']),
    outputSchema: objectSchema({
      success: { type: 'boolean' }, path: { type: 'string' }, previousContentHash: { type: 'string' },
      contentHash: { type: 'string' }, sizeBytes: { type: 'integer', minimum: 0 },
      changed: { type: 'boolean' },
    }, ['success', 'path', 'previousContentHash', 'contentHash', 'sizeBytes', 'changed']),
  }),
});
