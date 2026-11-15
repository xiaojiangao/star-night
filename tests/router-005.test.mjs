import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function close(server) {
  if (typeof server.shutdown === 'function') {
    await server.shutdown();
    return;
  }
  await new Promise((resolve) => server.close(resolve));
}

async function ask(base, root, question, sessionId = 'router-005') {
  const response = await fetch(`${base}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ root, question, provider: 'mock', sessionId }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('ROUTER-005：打开动作支持真实文件名与动作目标，不误吞“打开”', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-005-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 't.md'), '# T\n\nT-MARKER\n');
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\nA-MARKER\n');
  writeFileSync(path.join(root, 'test.docx'), 'DOCX-MARKER\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const openT = await ask(base, root, '打开t.md');
    assert.equal(openT.intent, 'file-open');
    assert.equal(openT.verification.status, 'verified');
    assert.equal(openT.action.type, 'open-file');
    assert.equal(openT.action.path, 't.md');
    assert.equal(openT.verification.dimensions.targetBinding.status, 'valid');

    const openPath = await ask(base, root, '请打开 docs/a.md');
    assert.equal(openPath.intent, 'file-open');
    assert.equal(openPath.action.path, 'docs/a.md');

    const missing = await ask(base, root, '打开不存在的.md');
    assert.equal(missing.verification.status, 'not_found');

    const unsupported = await ask(base, root, '打开 test.docx');
    assert.equal(unsupported.verification.status, 'partial');
    assert.match(unsupported.answer, /UNSUPPORTED_FORMAT/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-005：真实存在名为“打开t.md”的文件时按字面文件名解析', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-005-literal-'));
  writeFileSync(path.join(root, '打开t.md'), '# Literal\n\nLITERAL-MARKER\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const result = await ask(base, root, '打开t.md');
    assert.equal(result.intent, 'file-open');
    assert.equal(result.verification.status, 'verified');
    assert.equal(result.action.path, '打开t.md');
    assert.equal(result.verification.dimensions.targetBinding.status, 'valid');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-005：文件筛选按文件名/内容匹配，不落回 RAG', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-005-search-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'design.md'), '# 设计\n\n这是系统设计文档。\n');
  writeFileSync(path.join(root, 'docs', 'other.md'), '# 其他\n\n运维记录。\n');
  writeFileSync(path.join(root, 'test.docx'), 'DOCX-UNPARSED\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const found = await ask(base, root, '哪个md是设计文档');
    assert.equal(found.intent, 'file-search');
    assert.equal(found.verification.status, 'verified');
    assert.match(found.answer, /docs\/design\.md/);
    assert.doesNotMatch(found.answer, /docs\/other\.md/);

    const unsupported = await ask(base, root, '哪个doc是设计文档');
    assert.equal(unsupported.intent, 'file-search');
    assert.equal(unsupported.verification.status, 'partial');
    assert.match(unsupported.answer, /test\.docx/);
    assert.match(unsupported.answer, /不支持内容解析/);

    const missing = await ask(base, root, '哪个md是架构文档');
    assert.equal(missing.verification.status, 'not_found');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-005：字面文件与动作目标同时存在时返回歧义，不擅自打开', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-router-005-both-'));
  writeFileSync(path.join(root, 't.md'), '# T\n\nT-MARKER\n');
  writeFileSync(path.join(root, '打开t.md'), '# Literal\n\nLITERAL-MARKER\n');
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const result = await ask(base, root, '打开t.md');
    assert.equal(result.verification.status, 'ambiguous');
    assert.equal(result.action, null);
    assert.deepEqual(result.candidates.sort(), ['t.md', '打开t.md']);
    assert.equal(result.pendingDisambiguation.candidates[0].path, 't.md');

    const picked = await ask(base, root, '打开第一个');
    assert.equal(picked.verification.status, 'verified');
    assert.equal(picked.action.path, 't.md');

    await ask(base, root, '打开t.md');
    const second = await ask(base, root, '打开第二个');
    assert.equal(second.verification.status, 'verified');
    assert.equal(second.action.path, '打开t.md');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
