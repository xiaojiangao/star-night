/** Production ToolRuntime definitions for read-only Office adapters. */
const objectSchema = (properties, required = []) => ({
  type: 'object', additionalProperties: false, properties,
  ...(required.length ? { required } : {}),
});
const arraySchema = (items, extra = {}) => ({ type: 'array', items, ...extra });

export const OFFICE_TOOL_DEFINITIONS = Object.freeze({
  'doc.read_sections': Object.freeze({
    name: 'doc.read_sections', version: '1.0.0', title: '读取 Word 文档正文',
    description: '只读提取当前项目内 DOCX 文档的段落、标题和表格文本；不修改文档。',
    category: 'document', risk: 'low', sideEffect: 'read', reversibility: 'read-only',
    approval: 'never', requiredCapabilities: ['workspace.read'], scopes: ['project', 'file'],
    capabilities: { idempotency: 'read-only', reconciliation: 'none', compensation: 'none', exactlyOnce: false },
    timeoutMs: 15000, maxConcurrent: 3, resultLimitBytes: 2 * 1024 * 1024,
    redact: [], enabledByDefault: true, verification: 'schema-only', audit: 'runtime',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      maxChars: { type: 'integer', minimum: 1, maximum: 100000, default: 12000 },
    }, ['path']),
    outputSchema: objectSchema({
      path: { type: 'string' },
      sections: arraySchema(objectSchema({
        id: { type: 'string' }, kind: { type: 'string' }, text: { type: 'string' },
      }, ['id', 'kind', 'text']), { maxItems: 1000 }),
      charCount: { type: 'integer', minimum: 0 },
      warnings: arraySchema({ type: 'string' }, { maxItems: 200 }),
      truncated: { type: 'boolean' },
      contentHash: { type: 'string' },
    }, ['path', 'sections', 'charCount', 'warnings', 'truncated', 'contentHash']),
  }),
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
