/**
 * M5.2 Batch B: trusted definitions for read-only tools only.
 *
 * No document edit, save, shell, or network tool is allowed to be registered
 * by this catalog. Writes belong to Batch C.
 */

function objectSchema(properties, required = []) {
  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
  };
}

function arraySchema(items, extra = {}) {
  return { type: 'array', items, ...extra };
}

const READ_CAPABILITIES = {
  idempotency: 'read-only',
  reconciliation: 'none',
  compensation: 'none',
  exactlyOnce: false,
};

function readDefinition(overrides) {
  return {
    version: '1.0.0',
    category: 'workspace',
    risk: 'low',
    sideEffect: 'read',
    reversibility: 'read-only',
    approval: 'never',
    capabilities: READ_CAPABILITIES,
    timeoutMs: 10000,
    maxConcurrent: 4,
    resultLimitBytes: 1024 * 1024,
    redact: [],
    enabledByDefault: true,
    verification: 'schema-only',
    ...overrides,
  };
}

export const READ_ONLY_TOOL_NAMES = Object.freeze([
  'workspace.list',
  'file.stat',
  'file.read',
  'file.search',
  'knowledge.search',
  'project.status',
]);

const entrySchema = objectSchema({
  path: { type: 'string' },
  type: { type: 'string', enum: ['file', 'dir'] },
  size: { type: 'integer', minimum: 0 },
  mtime: { type: 'integer', minimum: 0 },
  indexed: { type: 'boolean' },
});

const hitSchema = objectSchema({
  path: { type: 'string' },
  line: { type: 'integer', minimum: 0 },
  preview: { type: 'string' },
  locator: { type: 'string' },
  contentHash: { type: 'string' },
});

const evidenceSchema = objectSchema({
  sourceId: { type: 'string' },
  path: { type: 'string' },
  locator: { type: 'string' },
  quote: { type: 'string' },
  score: { type: 'number' },
  authority: { type: 'string', enum: ['data'] },
});

export const READ_ONLY_TOOL_DEFINITIONS = Object.freeze({
  'workspace.list': readDefinition({
    name: 'workspace.list',
    title: '列出工作区',
    description: '只读列出项目内的文件与目录；默认排除内部目录和隐藏目录。',
    requiredCapabilities: ['workspace.read'],
    scopes: ['project'],
    inputSchema: objectSchema({
      path: { type: 'string', maxLength: 512 },
      depth: { type: 'integer', minimum: 1, maximum: 3, default: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 200 },
      cursor: { type: 'string', maxLength: 256 },
    }),
    outputSchema: objectSchema({
      entries: arraySchema(entrySchema),
      nextCursor: { type: 'string' },
      truncated: { type: 'boolean' },
    }, ['entries', 'truncated']),
  }),
  'file.stat': readDefinition({
    name: 'file.stat',
    title: '文件元数据',
    description: '只读读取文件或目录的元数据、hash 与文档版本信息。',
    requiredCapabilities: ['workspace.read'],
    scopes: ['project', 'file'],
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
    }, ['path']),
    outputSchema: objectSchema({
      path: { type: 'string' },
      exists: { type: 'boolean' },
      type: { type: 'string', enum: ['file', 'dir'] },
      size: { type: 'integer', minimum: 0 },
      mtime: { type: 'integer', minimum: 0 },
      contentHash: { type: 'string' },
      documentId: { type: 'string' },
      versionId: { type: 'string' },
      versionNumber: { type: 'integer', minimum: 0 },
    }, ['path', 'exists']),
  }),
  'file.read': readDefinition({
    name: 'file.read',
    title: '读取文件',
    description: '只读读取文本/代码文件或行区间，不跟随可疑符号链接。',
    requiredCapabilities: ['workspace.read'],
    scopes: ['project', 'file'],
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      lineStart: { type: 'integer', minimum: 1 },
      lineEnd: { type: 'integer', minimum: 1 },
      maxBytes: { type: 'integer', minimum: 1, maximum: 1048576, default: 262144 },
    }, ['path']),
    outputSchema: objectSchema({
      path: { type: 'string' },
      text: { type: 'string' },
      encoding: { type: 'string' },
      lineCount: { type: 'integer', minimum: 0 },
      contentHash: { type: 'string' },
      versionId: { type: 'string' },
      truncated: { type: 'boolean' },
      authority: { type: 'string', enum: ['data'] },
    }, ['path', 'text', 'encoding', 'lineCount', 'truncated']),
  }),
  'file.search': readDefinition({
    name: 'file.search',
    title: '搜索文件',
    description: '只读按文件名、内容或 JS/TS 语法树符号定义搜索项目文件，返回 locator 与预览。',
    requiredCapabilities: ['workspace.search'],
    scopes: ['project'],
    inputSchema: objectSchema({
      query: { type: 'string', minLength: 1, maxLength: 256 },
      kind: { type: 'string', enum: ['content', 'name', 'symbol'], default: 'content' },
      glob: { type: 'string', maxLength: 256 },
      maxResults: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
    }, ['query']),
    outputSchema: objectSchema({
      hits: arraySchema(hitSchema),
      total: { type: 'integer', minimum: 0 },
      truncated: { type: 'boolean' },
    }, ['hits', 'total', 'truncated']),
  }),
  'knowledge.search': readDefinition({
    name: 'knowledge.search',
    title: '检索知识库',
    description: '只读检索项目/已选集合，返回证据片段与来源。',
    requiredCapabilities: ['workspace.search'],
    scopes: ['project', 'collection'],
    inputSchema: objectSchema({
      query: { type: 'string', minLength: 1, maxLength: 512 },
      collectionIds: arraySchema({ type: 'string' }, { maxItems: 20 }),
      maxResults: { type: 'integer', minimum: 1, maximum: 20, default: 8 },
    }, ['query']),
    outputSchema: objectSchema({
      evidence: arraySchema(evidenceSchema),
      notFound: { type: 'boolean' },
    }, ['evidence', 'notFound']),
  }),
  'project.status': readDefinition({
    name: 'project.status',
    title: '项目状态',
    description: '只读读取项目索引、任务与文档会话状态。',
    requiredCapabilities: ['project.metadata'],
    scopes: ['project'],
    inputSchema: objectSchema({
      include: arraySchema(
        { type: 'string', enum: ['index', 'jobs', 'documents'] },
        { maxItems: 3 },
      ),
    }),
    outputSchema: objectSchema({
      projectId: { type: 'string' },
      root: { type: 'string' },
      index: objectSchema({
        state: { type: 'string' },
        files: { type: 'integer', minimum: 0 },
        failed: { type: 'integer', minimum: 0 },
      }),
      jobs: objectSchema({
        running: { type: 'integer', minimum: 0 },
        paused: { type: 'integer', minimum: 0 },
      }),
      documents: objectSchema({
        open: { type: 'integer', minimum: 0 },
        dirty: { type: 'integer', minimum: 0 },
      }),
    }, ['projectId', 'root']),
    category: 'project',
  }),
});

export function getReadOnlyToolDefinition(name) {
  const definition = READ_ONLY_TOOL_DEFINITIONS[name];
  return definition ? structuredClone(definition) : null;
}
