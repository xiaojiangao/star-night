import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { getTrace } from '../src/core/trace.js';
import { verifyAnswer } from '../src/core/verifier.js';
import { makeDocx, paragraph } from './helpers/docx-fixture.mjs';

function makeRuntime(root) {
  const project = openProject(root);
  const gateway = createToolGateway({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const knowledge = createKnowledgeService({
    db: project.db,
    projectId: project.projectId,
    root,
    gateway,
  });
  const fileDiscovery = createFileDiscoveryService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  return { project, knowledge, fileDiscovery };
}

test('D1-2：Runtime 可打开 DOCX，不再返回 UNSUPPORTED_FORMAT', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-docx-runtime-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(
      path.join(root, 'docs/scope.docx'),
      makeDocx(paragraph('项目说明')),
    );
    const opened = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '打开 docs/scope.docx',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(opened.intent, 'file-open');
    assert.doesNotMatch(opened.answer, /UNSUPPORTED_FORMAT/);
    assert.equal(opened.action?.type, 'open-file');
    assert.equal(opened.action?.path, 'docs/scope.docx');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D1-2：Runtime 直接读取 DOCX 产生 anchor 证据', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-docx-content-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(
      path.join(root, 'docs/scope.docx'),
      makeDocx([
        paragraph('项目说明', { style: 'Heading1' }),
        paragraph('DOCX-TARGET-MARKER'),
      ].join('')),
    );
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'docs/scope.docx 里 DOCX-TARGET-MARKER 写了什么？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.intent, 'file-content');
    assert.doesNotMatch(result.answer, /UNSUPPORTED_FORMAT/);
    const docxEvidence = result.evidence.find((item) => item.anchor === 'docx:p2');
    assert.ok(docxEvidence);
    assert.match(docxEvidence.quote, /DOCX-TARGET-MARKER/);

    const trace = getTrace(project.db, result.runId);
    const docxCitations = (trace?.citations || [])
      .filter((item) => item.file_path === 'docs/scope.docx');
    assert.ok(docxCitations.length > 0);
    assert.ok(docxCitations.every((item) => String(item.locator).startsWith('docx:')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D1-2：partial DOCX 引用使 Verifier 返回 partial', () => {
  const content = '合同正文包含违约责任条款。';
  const evidence = [{
    evidenceId: 'E1',
    chunkId: 'chunk-docx',
    file: 'contract.docx',
    ext: '.docx',
    kind: 'docx',
    anchor: 'docx:p2',
    content,
    quote: content,
    indexWarnings: ['图片未索引', '批注未索引'],
  }];
  const result = verifyAnswer({
    answer: '合同正文包含违约责任条款。[E1]',
    evidence,
    citations: [{
      evidenceId: 'E1',
      chunkId: 'chunk-docx',
      quote: content,
    }],
    question: '合同中关于违约责任的所有约定是什么？',
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.dimensions.sourceCompleteness.status, 'partial');
  assert.ok(result.dimensions.sourceCompleteness.warnings.includes('图片未索引'));
});
