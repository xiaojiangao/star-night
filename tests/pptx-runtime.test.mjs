import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDefaultContextManager } from '../src/core/context-manager.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { getTrace } from '../src/core/trace.js';
import { expandEvidenceMarkers } from '../src/core/citations.js';
import { makePptx } from './helpers/pptx-fixture.mjs';

function makeRuntime(root) {
  const project = openProject(root);
  const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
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

function deck() {
  return makePptx({
    slides: [
      {
        title: '项目汇报',
        body: 'Q4 目标与预算',
        table: [['项目', '金额'], ['Q4 预算', '156000'], ['模型调用', '60000']],
        notes: '备注：预算来自 Q4 计划。',
      },
      {
        title: '预算',
        body: 'Q4 预算 156000',
        image: true,
        chart: true,
      },
    ],
  });
}

test('D3-2：Runtime 可打开 PPTX，file-content 产生 pptx evidence', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-runtime-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/deck.pptx'), deck());
    const opened = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '打开 docs/deck.pptx',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(opened.intent, 'file-open');
    assert.equal(opened.verification.status, 'verified');
    assert.equal(opened.action?.type, 'open-file');
    assert.doesNotMatch(opened.answer, /UNSUPPORTED_FORMAT/);

    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'docs/deck.pptx 写了什么？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.intent, 'file-content');
    const evidence = result.evidence.find((item) => String(item.anchor).startsWith('pptx:s1'));
    assert.ok(evidence);
    assert.ok(result.evidence.some((item) => item.anchor === 'pptx:s1:t3:r2'));
    assert.equal(result.verification.status, 'partial');
    assert.equal(result.verification.dimensions.sourceCompleteness.status, 'partial');
    const trace = getTrace(project.db, result.runId);
    assert.ok((trace?.citations || []).length > 0);
    assert.ok(trace.citations.every((item) => String(item.locator).startsWith('pptx:')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D3-2：知识检索命中 PPTX 行/形状证据并保留 locator', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-runtime-knowledge-'));
  const { project, knowledge, fileDiscovery } = makeRuntime(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(path.join(root, 'docs/deck.pptx'), deck());
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: 'Q4 预算是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    });
    assert.equal(result.intent, 'knowledge');
    assert.ok(result.evidence.some((item) => String(item.anchor).startsWith('pptx:s1')));
    assert.ok(result.evidence.some((item) => item.anchor === 'pptx:s1:t3:r2'));
    assert.ok(result.verification.status === 'partial');
    const trace = getTrace(project.db, result.runId);
    assert.ok(trace.citations.every((item) => String(item.locator).startsWith('pptx:')));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D3-2：Context 显示 PPTX locator，直接引用保留 locator', () => {
  const manager = createDefaultContextManager();
  const assembled = manager.assemble({
    question: 'Q4 预算是多少？',
    evidence: [{
      evidenceId: 'E1',
      file: 'docs/deck.pptx',
      ext: '.pptx',
      kind: 'pptx',
      anchor: 'pptx:s1:t3:r2:c2',
      content: 'Q4 预算 | 156000',
      indexWarnings: ['幻灯片 2 包含图片，未提取'],
    }],
  });
  assert.match(assembled.user, /幻灯片 1 表 3 第 2 行第 2 列/);
  assert.match(assembled.user, /索引不完整/);

  const expanded = expandEvidenceMarkers(
    '预算是 156000。[docs/deck.pptx:pptx:s1:t3:r2:c2]',
    [{
      evidenceId: 'E1',
      chunkId: 'chunk-pptx',
      file: 'docs/deck.pptx',
      locator: 'pptx:s1:t3:r2:c2',
      quote: 'Q4 预算 | 156000',
    }],
  );
  assert.equal(expanded.citations.length, 1);
  assert.equal(expanded.citations[0].locator, 'pptx:s1:t3:r2:c2');
});
