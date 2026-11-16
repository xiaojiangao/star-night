import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createDocumentService } from '../src/core/document-service.js';
import { createDocumentToolRuntime } from '../src/core/document-tool-runtime.js';

let root = '';
let outside = '';
let project = null;
let runtime = null;
let context = null;

before(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'startnight-document-open-'));
  outside = path.join(path.dirname(root), `outside-${path.basename(root)}`);
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET\n');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  writeFileSync(path.join(root, 'README.md'), '# Docs\n');
  writeFileSync(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  writeFileSync(path.join(root, 'secret.key'), 'SHOULD-NOT-OPEN\n');
  project = openProject(root);
  const documentService = createDocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const built = createDocumentToolRuntime({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService,
  });
  runtime = built.runtime;
  context = runtime.createContext({
    runId: 'run-doc-open',
    traceId: 'trace-doc-open',
    capabilities: ['workspace.read', 'workspace.search', 'project.metadata', 'document.read'],
    scopes: [{ type: 'project', id: project.projectId }],
    identity: 'local-user',
  });
});

after(() => {
  if (project) closeProject(project);
  if (root) rmSync(root, { recursive: true, force: true });
  if (outside) rmSync(outside, { recursive: true, force: true });
});

async function open(relPath) {
  return runtime.execute('document.open', { path: relPath }, { context });
}

test('B1.3-01：document.open 打开代码文件并返回只读会话，不修改用户文件', async () => {
  const file = path.join(root, 'src', 'A.java');
  const before = readFileSync(file);
  const result = await open('src/A.java');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.tool, 'document.open');
  assert.ok(result.data.content.documentId);
  assert.ok(result.data.content.sessionId);
  assert.ok(result.data.content.versionId);
  assert.equal(result.data.content.format, 'code');
  assert.equal(result.data.content.formatSupportsEdit, true);
  assert.equal(result.data.content.agentCanWrite, false);
  assert.ok(result.data.content.versionNumber >= 1);
  assert.ok(result.data.content.contentHash);
  assert.equal(result.data.authority, 'data');
  assert.equal(result.data.trustedForInstructions, false);

  const session = project.db.prepare(
    'SELECT * FROM document_sessions WHERE id = ?',
  ).get(result.data.content.sessionId);
  assert.equal(session.mode, 'read');
  assert.equal(session.document_id, result.data.content.documentId);
  assert.equal(readFileSync(file).equals(before), true);

  const row = project.db.prepare(
    'SELECT status FROM tool_calls WHERE run_id = ? AND tool = ?',
  ).get(context.runId, 'document.open');
  assert.equal(row.status, 'succeeded');
});

test('B1.3-02：二进制文件可打开但 formatSupportsEdit=false', async () => {
  const result = await open('image.bin');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.data.content.format, 'other');
  assert.equal(result.data.content.formatSupportsEdit, false);
  assert.equal(result.data.content.agentCanWrite, false);
});

test('B1.3-03：内部目录、敏感文件、越界路径与绝对路径被拒绝', async () => {
  for (const relPath of [
    '.startnight/startnight.db',
    'secret.key',
    '../outside.txt',
    path.join(root, 'src', 'A.java'),
  ]) {
    const result = await open(relPath);
    assert.notEqual(result.status, 'succeeded', relPath);
    assert.equal(result.error.code, 'TOOL_SCOPE_DENIED', relPath);
  }
});

test('B1.3-04：不存在的文件明确失败，不伪造会话', async () => {
  const result = await open('missing.txt');
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_DOCUMENT_NOT_FOUND');
});

test('B1.3-05：B1.3/B1.4 运行时未注册 Apply/Verify/Save，写工具不可执行', async () => {
  for (const name of ['document.apply_edit', 'document.verify_edit', 'document.save']) {
    const result = await runtime.execute(name, {}, { context });
    assert.equal(result.status, 'denied', name);
    assert.equal(result.error.code, 'TOOL_NOT_FOUND', name);
  }
});

test('B1.3-06：符号链接文件被拒绝（lstat + realpath）', async (t) => {
  const link = path.join(root, 'outside-link.txt');
  try {
    symlinkSync(path.join(outside, 'secret.txt'), link);
  } catch {
    t.skip('当前环境不允许创建文件符号链接');
    return;
  }
  const result = await open('outside-link.txt');
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_SCOPE_DENIED');
});

test('B1.3-07：目录链接/junction 指向外部时被 realpath 拒绝', async (t) => {
  const link = path.join(root, 'outside-dir');
  try {
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    t.skip('当前环境不允许创建目录链接/junction');
    return;
  }
  const result = await open('outside-dir/secret.txt');
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'TOOL_SCOPE_DENIED');
});
