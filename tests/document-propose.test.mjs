import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';

let root = '';
let project = null;
let built = null;
let runtime = null;
let context = null;

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-document-propose-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  writeFileSync(path.join(root, 'src', 'Dup.java'), 'LegacyClient LegacyClient\n');
  writeFileSync(path.join(root, 'src', 'Stale.java'), 'class Stale {}\n');
  writeFileSync(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 0, 255]));
  project = openProject(root);
  built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  runtime = built.runtime;
  context = runtime.createContext({
    runId: 'run-doc-propose',
    traceId: 'trace-doc-propose',
    capabilities: [
      'workspace.read', 'workspace.search', 'project.metadata',
      'document.read', 'document.propose',
    ],
    scopes: [{ type: 'project', id: project.projectId }],
    identity: 'local-user',
  });
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
});

async function open(relPath, mode = 'edit') {
  const result = await runtime.execute('document.open', { path: relPath, mode }, { context });
  assert.equal(result.status, 'succeeded', result.error?.message);
  return result.data.content;
}

async function propose(opened, overrides = {}) {
  return runtime.execute('document.propose_edit', {
    documentId: opened.documentId,
    sessionId: opened.sessionId,
    baseVersionId: opened.versionId,
    rationale: '测试提案',
    edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
    ...overrides,
  }, { context });
}

test('只读模式会话不能创建编辑提案', async () => {
  const opened = await open('src/A.java', 'read');
  const before = project.db.prepare('SELECT COUNT(*) AS n FROM edit_proposals').get().n;
  const result = await propose(opened);
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_DOCUMENT_READ_ONLY');
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_proposals').get().n, before);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
});

test('B1.4-01：propose_edit 只创建提案，不写用户文件、不创建编辑事务', async () => {
  const file = path.join(root, 'src', 'A.java');
  const before = readFileSync(file);
  const opened = await open('src/A.java');
  const result = await propose(opened);
  assert.equal(result.status, 'succeeded', result.error?.message);
  const content = result.data.content;
  assert.ok(content.proposalId);
  assert.ok(content.proposalHash);
  assert.equal(content.status, 'proposed');
  assert.equal(content.baseVersionId, opened.versionId);
  assert.equal(content.operations.length, 1);
  assert.equal(content.operations[0].reviewStatus, 'pending');
  assert.equal(content.requiresReview, true);
  assert.equal(content.requiresExecutionApproval, true);

  assert.equal(readFileSync(file).equals(before), true);
  const row = project.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(content.proposalId);
  assert.equal(row.created_by, 'agent');
  assert.equal(row.run_id, context.runId);
  assert.equal(row.status, 'proposed');
  assert.equal(row.base_version_id, opened.versionId);
  assert.ok(row.base_content_hash);
  assert.ok(row.base_identity_hash);
  assert.ok(row.identity_support);
  assert.equal(project.db.prepare('SELECT COUNT(*) AS n FROM edit_transactions').get().n, 0);
});

test('B1.4-02：get_proposal 只读投影，接受审阅后返回 Acceptance；不能伪造 accepted', async () => {
  const opened = await open('src/A.java');
  const proposed = await propose(opened);
  const proposalId = proposed.data.content.proposalId;

  const before = await runtime.execute('document.get_proposal', { proposalId }, { context });
  assert.equal(before.status, 'succeeded');
  assert.equal(before.data.content.status, 'proposed');
  assert.deepEqual(before.data.content.acceptedOperationIds, []);
  assert.equal(before.data.content.reviewAcceptanceId, undefined);

  const operationId = before.data.content.operations[0].id;
  built.editService.review(proposalId, {
    decisions: [{ operationId, decision: 'accept' }],
    reviewer: 'local-user',
  });
  const acceptance = built.reviewAcceptanceService.capture({
    proposalId,
    reviewerIdentity: 'local-user',
    deviceId: 'dev-1',
  });

  const after = await runtime.execute('document.get_proposal', { proposalId }, { context });
  assert.equal(after.status, 'succeeded');
  assert.deepEqual(after.data.content.acceptedOperationIds, [operationId]);
  assert.equal(after.data.content.reviewAcceptanceId, acceptance.id);

  const forged = await runtime.execute('document.get_proposal', {
    proposalId,
    acceptedOperationIds: ['fake'],
  }, { context });
  assert.equal(forged.status, 'denied');
  assert.equal(forged.error.code, 'TOOL_ARGS_INVALID');
});

test('B1.4-03：find 不存在或多处匹配时拒绝，不猜测位置', async () => {
  const a = await open('src/A.java');
  const missing = await propose(a, {
    edits: [{ find: 'not-present', replace: 'x' }],
  });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.error.code, 'TOOL_MODEL_UPDATE_NOT_FOUND');

  const dup = await open('src/Dup.java');
  const ambiguous = await runtime.execute('document.propose_edit', {
    documentId: dup.documentId,
    sessionId: dup.sessionId,
    baseVersionId: dup.versionId,
    rationale: '歧义',
    edits: [{ find: 'LegacyClient', replace: 'NewClient' }],
  }, { context });
  assert.equal(ambiguous.status, 'failed');
  assert.equal(ambiguous.error.code, 'TOOL_MODEL_UPDATE_AMBIGUOUS');
});

test('B1.4-04：documentId / baseVersionId 声明不一致时拒绝', async () => {
  const opened = await open('src/A.java');
  for (const overrides of [
    { documentId: 'other-document' },
    { baseVersionId: 'other-version' },
  ]) {
    const result = await runtime.execute('document.propose_edit', {
      documentId: opened.documentId,
      sessionId: opened.sessionId,
      baseVersionId: opened.versionId,
      rationale: '声明不一致',
      edits: [{ find: 'class A { void x() {} }', replace: 'class A { void y() {} }' }],
      ...overrides,
    }, { context });
    assert.equal(result.status, 'failed');
    assert.equal(result.error.code, 'TOOL_DECLARATION_MISMATCH');
  }
});

test('B1.4-05：二进制文件不能创建编辑提案', async () => {
  const opened = await open('image.bin');
  const result = await runtime.execute('document.propose_edit', {
    documentId: opened.documentId,
    sessionId: opened.sessionId,
    baseVersionId: opened.versionId,
    rationale: '二进制',
    edits: [{ find: 'x', replace: 'y' }],
  }, { context });
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_UNSUPPORTED_FORMAT');
});

test('B1.4-06：打开后文件被外部修改，提案拒绝 stale 会话', async () => {
  const file = path.join(root, 'src', 'Stale.java');
  const opened = await open('src/Stale.java');
  writeFileSync(file, 'class Stale { int changed; }\n');
  const result = await runtime.execute('document.propose_edit', {
    documentId: opened.documentId,
    sessionId: opened.sessionId,
    baseVersionId: opened.versionId,
    rationale: '外部修改后',
    edits: [{ find: 'class Stale {}', replace: 'class Stale { int y; }' }],
  }, { context });
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_SESSION_STALE');
});
