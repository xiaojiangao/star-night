/** Production ToolRuntime definition for read-only CSV/TSV access. */
const objectSchema = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties,
  ...(required.length ? { required } : {}),
});
const arraySchema = (items, extra = {}) => ({ type: 'array', items, ...extra });

export const CSV_TOOL_DEFINITIONS = Object.freeze({
  'csv.read': Object.freeze({
    name: 'csv.read', version: '1.0.0', title: '读取 CSV 表格',
    description: '只读读取当前项目内的 CSV/TSV 文件，返回表头、数据行、截断状态和内容哈希。',
    category: 'document', risk: 'low', sideEffect: 'read', reversibility: 'read-only',
    approval: 'never', requiredCapabilities: ['workspace.read'], scopes: ['project', 'file'],
    capabilities: { idempotency: 'read-only', reconciliation: 'none', compensation: 'none', exactlyOnce: false },
    timeoutMs: 10000, maxConcurrent: 4, resultLimitBytes: 2 * 1024 * 1024,
    redact: [], enabledByDefault: true, verification: 'schema-only', audit: 'runtime',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      delimiter: { type: 'string', minLength: 1, maxLength: 1 },
      maxRows: { type: 'integer', minimum: 1, maximum: 5000, default: 500 },
    }, ['path']),
    outputSchema: objectSchema({
      path: { type: 'string' },
      headers: arraySchema({ type: 'string' }, { maxItems: 256 }),
      rows: arraySchema(arraySchema({ type: 'string' }, { maxItems: 256 }), { maxItems: 5000 }),
      totalRows: { type: 'integer', minimum: 0 },
      truncated: { type: 'boolean' },
      contentHash: { type: 'string' },
    }, ['path', 'headers', 'rows', 'totalRows', 'truncated', 'contentHash']),
  }),
});
