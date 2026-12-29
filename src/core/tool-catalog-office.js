/** Production ToolRuntime definitions for read-only Office adapters. */
const objectSchema = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties,
  ...(required.length ? { required } : {}),
});
const arraySchema = (items, extra = {}) => ({ type: 'array', items, ...extra });

export const OFFICE_TOOL_DEFINITIONS = Object.freeze({
  'table.read_range': Object.freeze({
    name: 'table.read_range',
    version: '1.0.0',
    title: '读取 Excel 工作表',
    description: '只读读取当前项目内 XLSX 工作簿的工作表、表头、数据行和公式位置。',
    category: 'document',
    risk: 'low',
    sideEffect: 'read',
    reversibility: 'read-only',
    approval: 'never',
    requiredCapabilities: ['workspace.read'],
    scopes: ['project', 'file'],
    capabilities: { idempotency: 'read-only', reconciliation: 'none', compensation: 'none', exactlyOnce: false },
    timeoutMs: 15000,
    maxConcurrent: 3,
    resultLimitBytes: 2 * 1024 * 1024,
    redact: [],
    enabledByDefault: true,
    verification: 'schema-only',
    audit: 'runtime',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      sheet: { type: 'string', minLength: 1, maxLength: 128 },
      maxRows: { type: 'integer', minimum: 1, maximum: 1000, default: 200 },
      maxCols: { type: 'integer', minimum: 1, maximum: 100, default: 100 },
    }, ['path']),
    outputSchema: objectSchema({
      path: { type: 'string' },
      sheets: arraySchema({ type: 'string' }, { maxItems: 100 }),
      activeSheet: { type: 'string' },
      headers: arraySchema({ type: 'string' }, { maxItems: 100 }),
      rows: arraySchema(arraySchema({ type: 'string' }, { maxItems: 100 }), { maxItems: 1000 }),
      totalRows: { type: 'integer', minimum: 0 },
      formulaCells: arraySchema(objectSchema({
        cell: { type: 'string' },
        formula: { type: 'string' },
      }, ['cell', 'formula']), { maxItems: 10000 }),
      warnings: arraySchema({ type: 'string' }, { maxItems: 200 }),
      truncated: { type: 'boolean' },
      contentHash: { type: 'string' },
    }, ['path', 'sheets', 'activeSheet', 'headers', 'rows', 'totalRows', 'formulaCells', 'warnings', 'truncated', 'contentHash']),
  }),
});
