import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DOCUMENT_TOOL_DEFINITIONS,
  DOCUMENT_TOOL_NAMES,
  getDocumentToolDefinition,
} from '../src/core/tool-catalog-document.js';
import { validateToolDefinition, createToolRegistry } from '../src/core/tool-registry.js';
import { validateValue } from '../src/core/tool-schema.js';
import { createDocumentHandlers } from '../src/core/tool-handlers/document.js';

const defs = DOCUMENT_TOOL_NAMES.map((name) => DOCUMENT_TOOL_DEFINITIONS[name]);

function valid(schema, value) {
  const result = validateValue(schema, value);
  assert.equal(result.valid, true, JSON.stringify(result.errors));
}

function invalid(schema, value) {
  const result = validateValue(schema, value);
  assert.equal(result.valid, false);
}

test('B1.1-01：六个 Document 工具定义与 Schema 均通过 Registry 校验', () => {
  assert.deepEqual([...DOCUMENT_TOOL_NAMES], [
    'document.open',
    'document.propose_edit',
    'document.get_proposal',
    'document.apply_edit',
    'document.verify_edit',
    'document.save',
  ]);
  assert.deepEqual(Object.keys(DOCUMENT_TOOL_DEFINITIONS), [...DOCUMENT_TOOL_NAMES]);
  assert.match(DOCUMENT_TOOL_DEFINITIONS['document.open'].description, /mode=edit/);
  assert.match(DOCUMENT_TOOL_DEFINITIONS['document.propose_edit'].description, /mode=edit/);
  for (const definition of defs) {
    const normalized = validateToolDefinition(definition);
    assert.equal(normalized.name, definition.name);
    assert.equal(normalized.version, '1.0.0');
    assert.equal(normalized.category, 'document');
  }
});

test('B1.1-02：写工具满足 approval=always / business-proof / proofKind / audit=handler', () => {
  for (const name of ['document.apply_edit', 'document.save']) {
    const definition = validateToolDefinition(DOCUMENT_TOOL_DEFINITIONS[name]);
    assert.equal(definition.sideEffect, 'write');
    assert.equal(definition.approval, 'always');
    assert.equal(definition.verification, 'business-proof');
    assert.ok(definition.proofKind);
    assert.equal(definition.audit, 'handler');
    assert.equal(definition.reversibility, 'reversible');
  }
});

test('B1.1-03：只读/提案/验证工具保持 audit=runtime，且不获得写权限', () => {
  for (const name of [
    'document.open', 'document.propose_edit', 'document.get_proposal', 'document.verify_edit',
  ]) {
    const definition = validateToolDefinition(DOCUMENT_TOOL_DEFINITIONS[name]);
    assert.equal(definition.audit, 'runtime');
    assert.notEqual(definition.sideEffect, 'write');
    assert.equal(definition.approval, 'never');
  }
});

test('B1.1-04：audit 默认 runtime；非法 audit 与 read 工具 handler 审计被拒绝', () => {
  const read = validateToolDefinition({
    ...DOCUMENT_TOOL_DEFINITIONS['document.get_proposal'],
    audit: undefined,
  });
  assert.equal(read.audit, 'runtime');

  assert.throws(
    () => validateToolDefinition({
      ...DOCUMENT_TOOL_DEFINITIONS['document.get_proposal'],
      audit: 'model',
    }),
    (error) => error.code === 'TOOL_DEFINITION_INVALID',
  );
  assert.throws(
    () => validateToolDefinition({
      ...DOCUMENT_TOOL_DEFINITIONS['document.get_proposal'],
      audit: 'handler',
    }),
    (error) => error.code === 'TOOL_DEFINITION_INVALID',
  );
});

test('B1.1-05：Registry 可以只注册 Document 元数据，不要求 Handler', () => {
  const registry = createToolRegistry();
  for (const definition of defs) registry.register(definition);
  assert.equal(registry.list().length, 6);
  assert.equal(registry.has('document.apply_edit'), true);
  assert.equal(registry.get('document.save').audit, 'handler');
});

test('B1.1-06：document.open / propose_edit 输入 Schema 校验', () => {
  const open = DOCUMENT_TOOL_DEFINITIONS['document.open'];
  valid(open.inputSchema, { path: 'src/A.java' });
  valid(open.inputSchema, { path: 'src/A.java', mode: 'read' });
  invalid(open.inputSchema, {});
  invalid(open.inputSchema, { path: 'src/A.java', mode: 'write' });
  invalid(open.inputSchema, { path: 'src/A.java', extra: true });

  const propose = DOCUMENT_TOOL_DEFINITIONS['document.propose_edit'];
  assert.match(DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'].description, /由服务端读取/);
  valid(propose.inputSchema, {
    documentId: 'doc_1',
    sessionId: 'sess_1',
    baseVersionId: 'ver_1',
    rationale: '迁移接口',
    edits: [{ find: 'LegacyClient.call()', replace: 'NewClient.call()' }],
  });
  invalid(propose.inputSchema, {
    documentId: 'doc_1',
    sessionId: 'sess_1',
    baseVersionId: 'ver_1',
    edits: [],
  });
  invalid(propose.inputSchema, {
    documentId: 'doc_1',
    sessionId: 'sess_1',
    baseVersionId: 'ver_1',
    edits: [{ replace: 'x' }],
  });
  invalid(propose.inputSchema, {
    documentId: 'doc_1',
    sessionId: 'sess_1',
    baseVersionId: 'ver_1',
    edits: [{ find: 'a', replace: 'b' }],
    offset: 1,
  });
});

test('B1.1-07：apply / verify / save 输入 Schema 校验', () => {
  const apply = DOCUMENT_TOOL_DEFINITIONS['document.apply_edit'];
  valid(apply.inputSchema, {
    proposalId: 'prop_1',
    proposalHash: 'sha256:x',
  });
  valid(apply.inputSchema, {
    proposalId: 'prop_1',
    proposalHash: 'sha256:x',
    acceptedOperationIds: ['op_1'],
  });
  invalid(apply.inputSchema, {
    proposalId: 'prop_1',
    proposalHash: 'sha256:x',
    acceptedOperationIds: [],
  });
  invalid(apply.inputSchema, {
    proposalId: 'prop_1',
    proposalHash: 'sha256:x',
    acceptedOperationIds: ['op_1'],
    approvalToken: 'leak',
  });

  const verify = DOCUMENT_TOOL_DEFINITIONS['document.verify_edit'];
  valid(verify.inputSchema, { transactionId: 'tx_1' });
  invalid(verify.inputSchema, {});
  invalid(verify.inputSchema, { transactionId: 'tx_1', ok: true });

  const save = DOCUMENT_TOOL_DEFINITIONS['document.save'];
  valid(save.inputSchema, {
    transactionId: 'tx_1',
    expectedVersionId: 'ver_1',
    contentHash: 'sha256:x',
  });
  invalid(save.inputSchema, { transactionId: 'tx_1' });
  invalid(save.inputSchema, {
    transactionId: 'tx_1',
    expectedVersionId: 'ver_1',
    contentHash: 'sha256:x',
    approvalToken: 'leak',
  });
});

test('B1.1-08：输出 Schema 覆盖成功结果的必要字段', () => {
  const open = DOCUMENT_TOOL_DEFINITIONS['document.open'];
  valid(open.outputSchema, {
    documentId: 'doc_1',
    sessionId: 'sess_1',
    versionId: 'ver_1',
    versionNumber: 1,
    contentHash: 'sha256:x',
    format: 'text',
    formatSupportsEdit: true,
    agentCanWrite: false,
  });

  const propose = DOCUMENT_TOOL_DEFINITIONS['document.propose_edit'];
  valid(propose.outputSchema, {
    proposalId: 'prop_1',
    proposalHash: 'sha256:x',
    status: 'proposed',
    baseVersionId: 'ver_1',
    operations: [{
      id: 'op_1',
      locator: 'L1',
      before: 'a',
      after: 'b',
      reviewStatus: 'pending',
    }],
    requiresReview: true,
    requiresExecutionApproval: true,
  });

  const save = DOCUMENT_TOOL_DEFINITIONS['document.save'];
  valid(save.outputSchema, {
    versionId: 'ver_2',
    versionNumber: 2,
    contentHash: 'sha256:y',
    savedAt: 1,
    saveReceiptId: 'receipt_1',
    approvalId: 'approval_1',
  });
});

test('B1.1-09：getDocumentToolDefinition 返回副本，不暴露可篡改引用', () => {
  const first = getDocumentToolDefinition('document.save');
  const second = getDocumentToolDefinition('document.save');
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  first.title = 'changed';
  assert.notEqual(DOCUMENT_TOOL_DEFINITIONS['document.save'].title, 'changed');
  assert.equal(getDocumentToolDefinition('document.missing'), null);
});


test('Apply derives accepted operation IDs from the host-owned Review Acceptance', async () => {
  let applyOptions = null;
  const handlers = createDocumentHandlers({
    documentService: {
      read() {
        return { session: { mode: 'edit' } };
      },
    },
    editService: {
      getProposal() {
        return {
          proposalId: 'proposal-1',
          proposalHash: 'sha256:proposal',
          sessionId: 'session-1',
        };
      },
      applyWithApproval(_proposalId, options) {
        applyOptions = options;
        return {
          transaction: {
            transactionId: 'transaction-1',
            status: 'applied',
            workingContentHash: 'sha256:working',
            documentId: 'document-1',
          },
        };
      },
    },
    reviewAcceptanceService: {
      getCurrent() {
        return {
          id: 'acceptance-1',
          acceptedOperationIds: ['host-owned-operation-id'],
        };
      },
    },
  });
  const result = await handlers['document.apply_edit']({
    proposalId: 'proposal-1',
    proposalHash: 'sha256:proposal',
  }, {
    approvalGrant: { approvalKind: 'apply', approvalId: 'approval-1' },
    approvalToken: 'one-time-token',
    identity: 'local-user',
    deviceId: 'device-1',
  });
  assert.equal(result.content.status, 'applied');
  assert.equal(result.content.transactionId, 'transaction-1');
  assert.equal(applyOptions.approvalId, 'approval-1');
});

test('document.save forwards the resumed Agent Run and trace IDs into the durable save audit', async () => {
  let saveOptions = null;
  const transaction = {
    status: 'saved',
    savedAt: 1234,
    savedVersionId: 'version-2',
    workingContentHash: 'sha256:working',
  };
  const editService = {
    db: {
      prepare() {
        return {
          get() {
            return {
              id: 'transaction-1',
              base_version_id: 'version-1',
              working_content_hash: 'sha256:working',
              status: 'verified',
            };
          },
        };
      },
    },
    saveWithApproval(_transactionId, options) {
      saveOptions = options;
      return {
        transaction,
        save: {
          version: {
            id: 'version-2',
            version_number: 2,
            content_hash: 'sha256:saved',
          },
          receiptId: 'receipt-1',
        },
      };
    },
  };
  const handlers = createDocumentHandlers({
    documentService: {},
    editService,
  });
  const result = await handlers['document.save']({
    transactionId: 'transaction-1',
    expectedVersionId: 'version-1',
    contentHash: 'sha256:working',
  }, {
    approvalGrant: { approvalKind: 'save', approvalId: 'approval-1' },
    approvalToken: 'one-time-token',
    identity: 'local-user',
    deviceId: 'device-1',
    runId: 'agent-run-save',
    traceId: 'trace-save',
  });

  assert.equal(saveOptions.runId, 'agent-run-save');
  assert.equal(saveOptions.traceId, 'trace-save');
  assert.equal(result.content.versionId, 'version-2');
  assert.equal(result.content.saveReceiptId, 'receipt-1');
});
