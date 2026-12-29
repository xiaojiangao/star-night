function objectSchema(properties, required = []) {
  return { type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) };
}
function arraySchema(items, extra = {}) { return { type: 'array', items, ...extra }; }

export const PROJECT_TOOL_DEFINITIONS = Object.freeze({
  'project.command': Object.freeze({
    name: 'project.command', version: '1.0.0', title: '运行项目命令',
    description: '在当前项目目录内运行用户明确发起的构建、测试、Lint 或诊断命令。仅工作台用户操作可调用；Agent 模型工具循环不可直接调用。命令不启用任意 Shell，执行结果包含退出码和有界输出。',
    category: 'project', risk: 'medium', sideEffect: 'exec', reversibility: 'unknown',
    approval: 'user-confirmed',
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
});
