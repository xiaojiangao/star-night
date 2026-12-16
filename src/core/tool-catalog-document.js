/**
 * M5.3-B B1.1: trusted document tool definitions and schemas.
 *
 * This catalog deliberately contains definitions only. It does not create
 * handlers, runtimes, approvals, or file writes. B1.2+ attaches the runtime
 * and handlers.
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

function stringArray(extra = {}) {
  return arraySchema({ type: 'string' }, extra);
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
    category: 'document',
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
    audit: 'runtime',
    ...overrides,
  };
}

function writeDefinition(overrides) {
  return {
    version: '1.0.0',
    category: 'document',
    risk: 'medium',
    sideEffect: 'write',
    reversibility: 'reversible',
    approval: 'always',
    capabilities: {
      idempotency: 'call-id',
      reconciliation: 'state-query',
      compensation: 'restore-snapshot',
      exactlyOnce: false,
    },
    timeoutMs: 30000,
    maxConcurrent: 1,
    resultLimitBytes: 1024 * 1024,
    redact: [],
    enabledByDefault: true,
    verification: 'business-proof',
    audit: 'handler',
    ...overrides,
  };
}

const operationSchema = objectSchema({
  id: { type: 'string' },
  locator: { type: 'string' },
  before: { type: 'string' },
  after: { type: 'string' },
  reviewStatus: { type: 'string', enum: ['pending', 'accepted', 'rejected'] },
}, ['id', 'reviewStatus']);

export const DOCUMENT_TOOL_NAMES = Object.freeze([
  'document.open',
  'document.propose_edit',
  'document.get_proposal',
  'document.apply_edit',
  'document.verify_edit',
  'document.save',
]);

export const DOCUMENT_TOOL_DEFINITIONS = Object.freeze({
  'document.open': readDefinition({
    name: 'document.open',
    title: '打开文档',
    description: '打开项目内的文档会话，默认 mode=read。若后续要创建编辑提案或执行编辑，必须显式使用 mode=edit；read 会话不能提案、应用或保存。打开本身不写用户文件。',
    requiredCapabilities: ['document.read'],
    scopes: ['project', 'file'],
    sideEffect: 'session',
    approval: 'never',
    inputSchema: objectSchema({
      path: { type: 'string', minLength: 1, maxLength: 512 },
      mode: { type: 'string', enum: ['read', 'edit'], default: 'read' },
    }, ['path']),
    outputSchema: objectSchema({
      documentId: { type: 'string' },
      sessionId: { type: 'string' },
      versionId: { type: 'string' },
      versionNumber: { type: 'integer', minimum: 0 },
      contentHash: { type: 'string' },
      format: { type: 'string' },
      formatSupportsEdit: { type: 'boolean' },
      agentCanWrite: { type: 'boolean' },
    }, [
      'documentId', 'sessionId', 'versionId', 'versionNumber',
      'contentHash', 'format', 'formatSupportsEdit', 'agentCanWrite',
    ]),
  }),

  'document.propose_edit': readDefinition({
    name: 'document.propose_edit',
    title: '创建编辑提案',
    description: '仅基于 mode=edit 的文档会话创建单文件编辑提案；read 会话会被拒绝。服务端按 find/replace 定位，不写用户文件。',
    risk: 'medium',
    sideEffect: 'proposal',
    reversibility: 'reversible',
    approval: 'never',
    requiredCapabilities: ['document.propose'],
    scopes: ['project', 'file'],
    capabilities: {
      idempotency: 'content-equal',
      reconciliation: 'none',
      compensation: 'none',
      exactlyOnce: false,
    },
    timeoutMs: 30000,
    maxConcurrent: 1,
    verification: 'business-proof',
    proofKind: 'proposal-hash',
    audit: 'runtime',
    inputSchema: objectSchema({
      documentId: { type: 'string' },
      sessionId: { type: 'string' },
      baseVersionId: { type: 'string' },
      rationale: { type: 'string', maxLength: 4000 },
      selection: objectSchema({
        start: { type: 'integer', minimum: 0 },
        end: { type: 'integer', minimum: 0 },
      }, ['start', 'end']),
      edits: arraySchema(objectSchema({
        find: { type: 'string', minLength: 1, maxLength: 4000 },
        replace: { type: 'string', maxLength: 4000 },
      }, ['find']), { minItems: 1, maxItems: 50 }),
    }, ['documentId', 'sessionId', 'baseVersionId', 'edits']),
    outputSchema: objectSchema({
      proposalId: { type: 'string' },
      proposalHash: { type: 'string' },
      status: { type: 'string', enum: ['proposed'] },
      baseVersionId: { type: 'string' },
      rationale: { type: 'string' },
      operations: arraySchema(operationSchema),
      requiresReview: { type: 'boolean' },
      requiresExecutionApproval: { type: 'boolean' },
    }, [
      'proposalId', 'proposalHash', 'status', 'baseVersionId',
      'operations', 'requiresReview', 'requiresExecutionApproval',
    ]),
  }),

  'document.get_proposal': readDefinition({
    name: 'document.get_proposal',
    title: '读取编辑提案',
    description: '只读读取提案、逐项审阅状态与当前 Review Acceptance 投影。',
    requiredCapabilities: ['document.read'],
    scopes: ['project', 'file'],
    inputSchema: objectSchema({
      proposalId: { type: 'string' },
    }, ['proposalId']),
    outputSchema: objectSchema({
      proposalId: { type: 'string' },
      proposalHash: { type: 'string' },
      status: {
        type: 'string',
        enum: ['proposed', 'reviewing', 'rejected', 'applied', 'verified', 'verify_failed', 'saved'],
      },
      baseVersionId: { type: 'string' },
      operations: arraySchema(operationSchema),
      acceptedOperationIds: stringArray(),
      reviewAcceptanceId: { type: 'string' },
      transactionId: { type: 'string' },
    }, ['proposalId', 'proposalHash', 'status', 'baseVersionId', 'operations', 'acceptedOperationIds']),
  }),

  'document.apply_edit': writeDefinition({
    name: 'document.apply_edit',
    title: '应用编辑提案',
    description: '在 Review Acceptance 与 Apply Approval 同时有效时，把当前 Review Acceptance 中已接受的操作应用到工作副本；acceptedOperationIds 由服务端读取，模型不得自行构造或传入该 ID 列表；不写用户文件。',
    requiredCapabilities: ['document.apply'],
    scopes: ['project', 'file'],
    proofKind: 'working-hash',
    inputSchema: objectSchema({
      proposalId: { type: 'string' },
      proposalHash: { type: 'string' },
      acceptedOperationIds: stringArray({ minItems: 1 }),
      idempotencyKey: { type: 'string', maxLength: 128 },
    }, ['proposalId', 'proposalHash']),
    outputSchema: objectSchema({
      transactionId: { type: 'string' },
      status: { type: 'string', enum: ['applied'] },
      workingHash: { type: 'string' },
      documentId: { type: 'string' },
      reviewAcceptanceId: { type: 'string' },
      approvalId: { type: 'string' },
    }, [
      'transactionId', 'status', 'workingHash', 'documentId',
      'reviewAcceptanceId', 'approvalId',
    ]),
  }),

  'document.verify_edit': readDefinition({
    name: 'document.verify_edit',
    title: '验证编辑结果',
    description: '独立验证工作副本，记录验证明细；失败不能进入保存。',
    sideEffect: 'none',
    risk: 'low',
    requiredCapabilities: ['document.verify'],
    scopes: ['project', 'file'],
    capabilities: {
      idempotency: 'content-equal',
      reconciliation: 'state-query',
      compensation: 'none',
      exactlyOnce: false,
    },
    timeoutMs: 30000,
    maxConcurrent: 1,
    verification: 'business-proof',
    proofKind: 'verification-record',
    audit: 'runtime',
    inputSchema: objectSchema({
      transactionId: { type: 'string' },
      acceptanceId: { type: 'string' },
      proposalHash: { type: 'string' },
      workingHash: { type: 'string' },
    }, ['transactionId']),
    outputSchema: objectSchema({
      transactionId: { type: 'string' },
      status: { type: 'string', enum: ['verified', 'verification_failed', 'verification_incomplete'] },
      ok: { type: 'boolean' },
      verificationRecordId: { type: 'string' },
      checks: arraySchema(objectSchema({
        name: { type: 'string' },
        ok: { type: 'boolean' },
        detail: { type: 'string' },
      }, ['name', 'ok'])),
      evidenceRefs: stringArray(),
      evidence: objectSchema({
        transactionId: { type: 'string' },
        proposalId: { type: 'string' },
        documentId: { type: 'string' },
        reason: { type: 'string' },
        verificationStatus: { type: 'string' },
        basis: objectSchema({
          baseVersionId: { type: 'string' },
          baseContentHash: { type: 'string' },
          workingContentHash: { type: 'string' },
          baseIdentityHash: { type: 'string' },
        }, ['baseVersionId', 'baseContentHash', 'workingContentHash']),
        applyReceipt: objectSchema({
          toolCallId: { type: 'string' },
          status: { type: 'string' },
        }, []),
        backup: objectSchema({
          status: { type: 'string' },
        }, ['status']),
      }, ['transactionId', 'proposalId', 'documentId', 'basis', 'applyReceipt', 'backup']),
    }, ['transactionId', 'status', 'ok', 'verificationRecordId', 'checks', 'evidenceRefs']),
  }),

  'document.save': writeDefinition({
    name: 'document.save',
    title: '保存编辑结果',
    description: '在独立 Save Approval 有效且事务已验证时，通过 C3.1 安全链写入用户文件并产生 Version/Receipt。',
    requiredCapabilities: ['document.save'],
    scopes: ['project', 'file'],
    proofKind: 'version-record',
    timeoutMs: 60000,
    inputSchema: objectSchema({
      transactionId: { type: 'string' },
      expectedVersionId: { type: 'string' },
      contentHash: { type: 'string' },
      idempotencyKey: { type: 'string', maxLength: 128 },
    }, ['transactionId', 'expectedVersionId', 'contentHash']),
    outputSchema: objectSchema({
      versionId: { type: 'string' },
      versionNumber: { type: 'integer', minimum: 1 },
      contentHash: { type: 'string' },
      savedAt: { type: 'integer', minimum: 0 },
      saveReceiptId: { type: 'string' },
      approvalId: { type: 'string' },
    }, ['versionId', 'versionNumber', 'contentHash', 'savedAt', 'saveReceiptId', 'approvalId']),
  }),
});

export function getDocumentToolDefinition(name) {
  const definition = DOCUMENT_TOOL_DEFINITIONS[name];
  return definition ? structuredClone(definition) : null;
}
