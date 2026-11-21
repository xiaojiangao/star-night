import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { makeDocx, paragraph, table } from './helpers/docx-fixture.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('DOCX API：/api/file 返回结构化 blocks，非法 DOCX 不返回文本兜底', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-docx-api-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'scope.docx'),
    makeDocx([
      paragraph('项目说明', { style: 'Heading1' }),
      paragraph('这是 DOCX 中的中文检索目标。'),
      table([['字段', '值'], ['环境', '生产']]),
    ].join('')),
  );
  writeFileSync(path.join(root, 'docs', 'bad.docx'), 'not a zip');
  writeFileSync(path.join(root, 'docs', 'empty.docx'), makeDocx('<w:p></w:p>'));
  writeFileSync(
    path.join(root, 'docs', 'partial.docx'),
    makeDocx(
      `${paragraph('正文可读')}<w:p><w:r><w:drawing/></w:r></w:p>`,
      { extraEntries: [{ name: 'word/media/image1.png', content: 'image' }] },
    ),
  );

  const project = openProject(root);
  indexProject({ db: project.db, projectId: project.projectId, root });
  closeProject(project);

  const server = createServer();
  try {
    const port = await listen(server);
    const response = await fetch(
      `http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}`
        + `&file=${encodeURIComponent('docs/scope.docx')}`,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.type, 'docx');
    assert.equal(body.status, 'ready');
    assert.ok(Array.isArray(body.blocks));
    assert.ok(body.blocks.some((block) => block.anchor === 'docx:p2'
      && block.text.includes('中文检索目标')));
    assert.ok(body.blocks.some((block) => block.anchor === 'docx:t1'
      && block.table.rows[1].cells[1].anchor === 'docx:t1:r2:c2'));
    assert.ok(Array.isArray(body.warnings));

    const invalid = await fetch(
      `http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}`
        + `&file=${encodeURIComponent('docs/bad.docx')}`,
    );
    assert.equal(invalid.status, 400);
    const invalidBody = await invalid.json();
    assert.match(invalidBody.error, /DOCX 解析失败/);

    const empty = await fetch(
      `http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}`
        + `&file=${encodeURIComponent('docs/empty.docx')}`,
    );
    assert.equal(empty.status, 200);
    const emptyBody = await empty.json();
    assert.equal(emptyBody.status, 'unsupported');
    assert.equal(emptyBody.blocks.length, 0);
    assert.ok(emptyBody.warnings.some((warning) => warning.includes('没有可索引')));

    const partial = await fetch(
      `http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}`
        + `&file=${encodeURIComponent('docs/partial.docx')}`,
    );
    assert.equal(partial.status, 200);
    const partialBody = await partial.json();
    assert.equal(partialBody.status, 'partial');
    assert.ok(partialBody.warnings.some((warning) => warning.includes('图片')));
    assert.ok(partialBody.blocks.some((block) => block.text.includes('正文可读')));
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
