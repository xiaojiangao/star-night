import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDefaultContextManager } from '../src/core/context-manager.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { isIndexable } from '../src/core/indexer.js';
import { parseDocx, DocxError } from '../src/core/docx.js';
import { search } from '../src/core/retrieval.js';
import { verifyAnswer } from '../src/core/verifier.js';
import { makeDocx, paragraph, runs, table } from './helpers/docx-fixture.mjs';

test('DOCX parser：标题、段落、多文本节点、空段落、表格顺序与 anchor', () => {
  const xml = [
    paragraph('一级标题', { style: 'Heading1' }),
    paragraph('二级标题', { style: 'Heading2' }),
    runs('中文', '段落'),
    '<w:p></w:p>',
    table([
      ['姓名', '角色'],
      ['张三', '管理员'],
    ]),
    paragraph('A &amp; B &lt; C'),
  ].join('');
  const parsed = parseDocx(makeDocx(xml));

  assert.equal(parsed.status, 'ready');
  assert.deepEqual(parsed.blocks.map((block) => block.block_kind), [
    'heading', 'heading', 'paragraph', 'table', 'paragraph',
  ]);
  assert.deepEqual(parsed.blocks.map((block) => block.anchor), [
    'docx:p1', 'docx:p2', 'docx:p3', 'docx:t1', 'docx:p5',
  ]);
  assert.equal(parsed.blocks[1].level, 2);
  assert.deepEqual(parsed.blocks[2].heading_path, ['一级标题', '二级标题']);
  assert.equal(parsed.blocks[2].text, '中文段落');
  assert.equal(parsed.blocks[3].table.rows[1].cells[0].anchor, 'docx:t1:r2:c1');
  assert.equal(parsed.blocks[3].table.rows[1].cells[0].text, '张三');
  assert.equal(parsed.blocks[4].text, 'A & B < C');
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'docx:p3' && chunk.blockKind === 'paragraph'));
  assert.ok(parsed.chunks.some((chunk) => chunk.anchor === 'docx:t1:r2' && chunk.blockKind === 'table'));
  assert.ok(parsed.chunks.some((chunk) => chunk.headingPath === '一级标题 > 二级标题'));
});

test('DOCX parser：不支持结构产生 partial + warnings', () => {
  const xml = `${paragraph('正文仍然可索引')}<w:p><w:r><w:drawing/></w:r></w:p>`;
  const parsed = parseDocx(makeDocx(xml, {
    extraEntries: [{ name: 'word/media/image1.png', content: 'not-a-real-png' }],
  }));
  assert.equal(parsed.status, 'partial');
  assert.ok(parsed.warnings.some((warning) => warning.includes('图片')));
  assert.ok(parsed.blocks.some((block) => block.text.includes('正文仍然可索引')));
});

test('DOCX parser：无正文返回 unsupported，不伪造内容', () => {
  const parsed = parseDocx(makeDocx('<w:p></w:p>'));
  assert.equal(parsed.status, 'unsupported');
  assert.equal(parsed.blocks.length, 0);
  assert.ok(parsed.warnings.some((warning) => warning.includes('没有可索引')));
});

test('DOCX parser：损坏 ZIP 与缺失 document.xml 明确失败', () => {
  assert.throws(
    () => parseDocx(Buffer.from('not a zip')),
    (error) => error instanceof DocxError && error.code === 'DOCX_ZIP_INVALID',
  );
  assert.throws(
    () => parseDocx(makeDocx('', { includeDocument: false })),
    (error) => error instanceof DocxError && error.code === 'DOCX_DOCUMENT_MISSING',
  );
});

test('DOCX parser：ZIP 条目限制生效', () => {
  const buffer = makeDocx(paragraph('正文'), {
    extraEntries: [{ name: 'word/media/a.bin', content: 'a' }],
  });
  assert.throws(
    () => parseDocx(buffer, { limits: { maxEntries: 1 } }),
    (error) => error instanceof DocxError && error.code === 'DOCX_ZIP_INVALID',
  );
});

test('DOCX partial warnings 与 DOCX locator 进入 Context', () => {
  const manager = createDefaultContextManager();
  const assembled = manager.assemble({
    question: '合同中关于违约责任的所有约定是什么？',
    evidence: [{
      evidenceId: 'E1',
      file: 'docs/contract.docx',
      ext: '.docx',
      kind: 'docx',
      anchor: 'docx:t2:r3:c4',
      content: '合同正文包含违约责任条款。',
      indexWarnings: ['图片未索引'],
    }],
  });
  assert.match(assembled.user, /表 2 第 3 行第 4 列/);
  assert.match(assembled.user, /索引不完整：图片未索引/);
});

test('DOCX partial 索引 warnings 进入检索与 Verifier', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-docx-partial-'));
  let project = null;
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    writeFileSync(
      path.join(root, 'docs', 'contract.docx'),
      makeDocx(
        `${paragraph('合同正文包含违约责任条款。')}<w:p><w:r><w:drawing/></w:r></w:p>`,
        { extraEntries: [{ name: 'word/media/image1.png', content: 'image' }] },
      ),
    );
    project = openProject(root);
    indexProject({ db: project.db, projectId: project.projectId, root });
    const file = project.db.prepare(
      'SELECT index_warnings FROM files WHERE project_id = ? AND rel_path = ?',
    ).get(project.projectId, 'docs/contract.docx');
    assert.ok(String(file.index_warnings).includes('图片'));

    const hits = search(project.db, {
      query: '违约责任',
      projectId: project.projectId,
      limit: 8,
      collectionIds: [project.projectId],
    });
    const hit = hits.find((item) => item.file === 'docs/contract.docx');
    assert.ok(hit);
    assert.ok(Array.isArray(hit.indexWarnings) && hit.indexWarnings.length > 0);

    const result = verifyAnswer({
      answer: '合同正文包含违约责任条款。[E1]',
      evidence: [hit],
      citations: [{ evidenceId: hit.evidenceId, chunkId: hit.chunkId, quote: hit.quote }],
      question: '合同中关于违约责任的所有约定是什么？',
    });
    assert.equal(result.status, 'partial');
    assert.equal(result.dimensions.sourceCompleteness.status, 'partial');
  } finally {
    if (project) closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('DOCX 可索引并可中文检索，原文件不变', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-docx-index-'));
  let project = null;
  try {
    assert.equal(isIndexable('.docx'), true);
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    const file = path.join(root, 'docs', 'scope.docx');
    writeFileSync(file, makeDocx([
      paragraph('项目说明', { style: 'Heading1' }),
      paragraph('这是 DOCX 中的中文检索目标。'),
      table([['字段', '值'], ['环境', '生产']]),
    ].join('')));
    const before = createHash('sha256').update(readFileSync(file)).digest('hex');

    project = openProject(root);
    indexProject({ db: project.db, projectId: project.projectId, root });

    const row = project.db.prepare(`
      SELECT c.anchor, c.block_kind, c.heading_path, c.content
      FROM chunks c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND f.rel_path = 'docs/scope.docx'
      ORDER BY c.ordinal
    `).all(project.projectId);
    assert.ok(row.some((item) => item.anchor === 'docx:p2' && item.block_kind === 'paragraph'));
    assert.ok(row.some((item) => String(item.heading_path).includes('项目说明')));
    assert.ok(row.some((item) => item.anchor === 'docx:t1:r2' && item.content.includes('生产')));

    const hits = search(project.db, {
      query: '中文检索目标',
      projectId: project.projectId,
      limit: 8,
      collectionIds: [project.projectId],
    });
    assert.ok(hits.some((hit) => hit.file === 'docs/scope.docx'
      && hit.locator === 'docx:p2'
      && hit.content.includes('中文检索目标')));

    const after = createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(after, before);
  } finally {
    if (project) closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
