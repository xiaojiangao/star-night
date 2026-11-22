import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { indexProject } from '../src/core/indexer.js';
import { search } from '../src/core/retrieval.js';
import { parsePptx, PptxError } from '../src/core/pptx.js';
import { createServer } from '../src/server.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { makePptx } from './helpers/pptx-fixture.mjs';
import { zipStored } from './helpers/xlsx-fixture.mjs';

const deck = (extra = {}) => makePptx({
  slides: [
    {
      title: '项目汇报',
      body: 'Q4 目标与预算',
      table: [['项目', '金额'], ['Q4 预算', '156000'], ['模型调用', '60000']],
      notes: '备注：预算数字来自 Q4 计划。',
    },
    {
      title: '预算',
      body: 'Q4 预算 156000',
      image: true,
      chart: true,
    },
    {
      title: '隐藏页',
      body: '隐藏内容',
      hidden: true,
    },
  ],
  ...extra,
});

test('D3-1 parser：多页、标题、正文、表格、备注、隐藏页与图片/图表 warning', () => {
  const parsed = parsePptx(deck());
  assert.equal(parsed.status, 'partial');
  assert.equal(parsed.slideCount, 3);
  assert.equal(parsed.slides[0].title, '项目汇报');
  assert.equal(parsed.slides[0].anchor, 'pptx:s1');
  assert.equal(parsed.slides[0].shapes.find((shape) => shape.kind === 'title').anchor, 'pptx:s1:sh1');
  assert.equal(parsed.slides[0].notes[0].anchor, 'pptx:s1:notes');
  assert.ok(parsed.slides[0].shapes.some((shape) => shape.kind === 'table'
    && shape.table.rows[1].cells[1].anchor === 'pptx:s1:t3:r2:c2'
    && shape.table.rows[1].cells[1].text === '156000'));
  assert.equal(parsed.slides[2].hidden, true);
  assert.ok(parsed.warnings.some((warning) => warning.includes('图片')));
  assert.ok(parsed.warnings.some((warning) => warning.includes('图表')));
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'pptx:s1:sh1'));
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'pptx:s1:t3:r2'));
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'pptx:s1:notes'));
  assert.ok(parsed.chunks.some((chunk) => chunk.content.includes('备注：预算数字')));
  assert.equal(parsed.meta.hiddenSlideCount, 1);
});

test('D3-1 indexer/API：PPTX 进入 files/chunks/检索，API 返回结构化 slides 且无二进制', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  const file = path.join(root, 'docs/deck.pptx');
  writeFileSync(file, deck());
  const before = createHash('sha256').update(readFileSync(file)).digest('hex');
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const registry = project.db.prepare(
      'SELECT index_status, index_warnings FROM files WHERE project_id = ? AND rel_path = ?',
    ).get(project.projectId, 'docs/deck.pptx');
    assert.equal(registry.index_status, 'ready');
    assert.ok(String(registry.index_warnings).includes('图片'));
    const chunks = project.db.prepare(`
      SELECT anchor, block_kind, heading_path, content FROM chunks c
      JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND f.rel_path = 'docs/deck.pptx'
      ORDER BY c.ordinal
    `).all(project.projectId);
    assert.ok(chunks.some((chunk) => chunk.anchor === 'pptx:s1:sh1'));
    assert.ok(chunks.some((chunk) => chunk.anchor === 'pptx:s1:t3:r2'
      && chunk.content.includes('156000')));
    const hits = search(project.db, {
      query: 'Q4 预算',
      projectId: project.projectId,
      limit: 8,
      collectionIds: [project.projectId],
    });
    assert.ok(hits.some((hit) => hit.file === 'docs/deck.pptx'
      && String(hit.locator).startsWith('pptx:s1')));
  } finally {
    closeProject(project);
  }

  const server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const statusResponse = await fetch(`http://127.0.0.1:${port}/api/status?root=${encodeURIComponent(root)}`);
    const status = await statusResponse.json();
    const pptxFile = status.files.find((item) => item.rel_path === 'docs/deck.pptx');
    assert.ok(pptxFile);
    assert.equal(pptxFile.partial, true);
    assert.ok(pptxFile.indexWarnings.some((warning) => warning.includes('图片')));

    const response = await fetch(`http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}&file=docs%2Fdeck.pptx`);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.type, 'pptx');
    assert.equal(data.status, 'partial');
    assert.equal(data.slides.length, 3);
    assert.equal(data.slides[0].title, '项目汇报');
    assert.equal(data.slides[0].notes[0].anchor, 'pptx:s1:notes');
    assert.equal(data.slides[0].shapes.find((shape) => shape.kind === 'table').table.rows[1].cells[1].anchor, 'pptx:s1:t3:r2:c2');
    const serialized = JSON.stringify(data);
    assert.equal(serialized.includes('PK\u0003\u0004'), false);
    assert.equal(serialized.includes('ppt/presentation.xml'), false);
    assert.ok(data.warnings.some((warning) => warning.includes('图片')));
    assert.equal(data.warnings.some((warning) => /^幻灯片 \d+：幻灯片 \d+/.test(warning)), false);
    assert.equal(data.warnings.some((warning) => /^幻灯片 \d+：幻灯片 \d+/.test(warning)), false);

    const after = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(after, before);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D3-1 二进制隔离：未支持 Office 容器不返回 UTF-8 文本', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-binary-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/deck.pptm'), zipStored({
    'ppt/presentation.xml': '<p:presentation/>',
  }));
  const server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}&file=docs%2Fdeck.pptm`);
    assert.equal(response.status, 415);
    const body = await response.json();
    assert.match(body.error, /UNSUPPORTED_FORMAT|二进制/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D3-1 二进制隔离：Runtime 不把 PPTX/PPTM 字节当文本证据', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-pptx-runtime-binary-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/deck.pptx'), deck());
  writeFileSync(path.join(root, 'docs/deck.pptm'), zipStored({
    'ppt/presentation.xml': '<p:presentation/>',
  }));
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({
      db: project.db, projectId: project.projectId, root, gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db, projectId: project.projectId, root,
    });
    for (const file of ['docs/deck.pptx', 'docs/deck.pptm']) {
      const result = await ask({
        db: project.db,
        projectId: project.projectId,
        question: `${file} 写了什么？`,
        provider: new MockProvider(),
        model: 'mock',
        knowledge,
        fileDiscovery,
        memoryService: null,
      });
      if (file.endsWith('.pptx')) {
        assert.ok(['verified', 'partial'].includes(result.verification.status));
        assert.match(result.answer, /项目汇报|预算/);
      } else {
        assert.equal(result.verification.status, 'partial');
        assert.ok(result.answer.includes('不支持') || result.answer.includes('二进制'));
      }
      assert.equal(result.answer.includes('PK'), false);
      assert.equal(result.answer.includes('ppt/presentation.xml'), false);
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('D3-1 安全边界：损坏 ZIP、缺 presentation、条目/加密/路径限制', () => {
  assert.throws(
    () => parsePptx(Buffer.from('not a zip')),
    (error) => error instanceof PptxError && error.code === 'PPTX_ZIP_INVALID',
  );
  assert.throws(
    () => parsePptx(zipStored({ 'x.txt': 'x' })),
    (error) => error instanceof PptxError && error.code === 'PPTX_PRESENTATION_MISSING',
  );
  assert.throws(
    () => parsePptx(deck(), { limits: { maxEntries: 1 } }),
    (error) => error instanceof PptxError && error.code === 'PPTX_ZIP_INVALID',
  );
  assert.throws(
    () => parsePptx(deck(), { limits: { maxEntryBytes: 10 } }),
    (error) => error instanceof PptxError && error.code === 'PPTX_ZIP_INVALID',
  );
  assert.throws(
    () => parsePptx(zipStored({ '../evil.xml': 'x' })),
    (error) => error instanceof PptxError && error.code === 'PPTX_ZIP_INVALID',
  );
  assert.throws(
    () => parsePptx(zipStored({
      'ppt/presentation.xml': '<p:presentation/>',
    }, { encryptedNames: ['ppt/presentation.xml'] })),
    (error) => error instanceof PptxError && error.code === 'PPTX_ZIP_INVALID',
  );
});
