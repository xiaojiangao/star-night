import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createServer } from '../src/server.js';
import { makeDocx, paragraph } from './helpers/docx-fixture.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

async function waitForIndex(base, root) {
  const qs = `root=${encodeURIComponent(root)}`;
  for (let i = 0; i < 100; i += 1) {
    const { data } = await requestJson(`${base}/api/index/status?${qs}`);
    if (data.job && data.job.state !== 'running') return data.job;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error('索引超时');
}

function writePdf(file, text) {
  const content = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(file, body, 'latin1');
}

async function ask(base, root, question, extra = {}) {
  const { response, data } = await requestJson(`${base}/api/ask`, {
    method: 'POST',
    body: JSON.stringify({ root, question, provider: 'mock', ...extra }),
  });
  assert.equal(response.status, 200);
  return data;
}

test('P0-1/2/3/4 API：文件枚举、元数据、直接读取与过期证据不再 verified', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-intent-api-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'sub'), { recursive: true });
  writeFileSync(path.join(root, 't.md'), '# T\n\n唯一标记：T-MD-MARKER-7F3A\n');
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\n唯一标记：A-MD-MARKER\n');
  writeFileSync(path.join(root, 'docs', 'b.md'), '# B\n\n唯一标记：B-MD-MARKER\n');
  writeFileSync(path.join(root, 'sub', 'readme.md'), '# R\n\n唯一标记：README-MARKER\n');
  writeFileSync(path.join(root, 'test.txt'), 'TXT-MARKER\n');
  writeFileSync(path.join(root, 'test.json'), '{"marker":"JSON-MARKER"}\n');
  writePdf(path.join(root, 'test.pdf'), 'PDF-MARKER-9C1D');
  copyFileSync(
    path.join(import.meta.dirname, 'fixtures', 'legacy-doc-sample.doc'),
    path.join(root, 'test.doc'),
  );
  writeFileSync(
    path.join(root, 'test.docx'),
    makeDocx(paragraph('DOCX-MARKER')),
  );
  writeFileSync(path.join(root, 'notes.xyz'), 'XYZ-MARKER\n');

  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    // File discovery and direct read do not require an index.
    const unindexedList = await ask(base, root, '项目中有哪些 md 文件？');
    assert.match(unindexedList.answer, /t\.md/);
    assert.match(unindexedList.answer, /NOT_INDEXED/);
    const unindexedContent = await ask(base, root, 't.md里 T-MD-MARKER-7F3A 写了什么？');
    assert.match(unindexedContent.answer, /T-MD-MARKER-7F3A/);
    const unindexedNoSpace = await ask(base, root, 't.md写了什么？');
    assert.equal(unindexedNoSpace.intent, 'file-content');
    assert.deepEqual(unindexedNoSpace.evidence.map((item) => item.file), ['t.md']);

    await requestJson(`${base}/api/index`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    await waitForIndex(base, root);

    const md = await ask(base, root, '项目中有哪些 md 文件？');
    assert.equal(md.intent, 'file-enumeration');
    for (const file of ['t.md', 'docs/a.md', 'docs/b.md', 'sub/readme.md']) {
      assert.match(md.answer, new RegExp(file.replace('.', '\\.')));
    }
    assert.doesNotMatch(md.answer, /test\.docx/);
    assert.ok(md.claimSummary.confirmed > 0, '文件清单应计为已确认');
    assert.equal(md.claimSummary.inferred, 0);
    assert.equal(md.scope.root, root);

    const word = await ask(base, root, '列出所有 Word 文档。');
    assert.match(word.answer, /test\.doc（DOC；已索引/);
    assert.match(word.answer, /test\.docx/);
    assert.doesNotMatch(word.answer, /t\.md/);

    const all = await ask(base, root, '列出全部文件。');
    assert.match(all.answer, /10 个文件/);
    assert.match(all.answer, /notes\.xyz/);

    const count = await ask(base, root, '项目一共有多少文件？');
    assert.match(count.answer, /10 个文件/);
    assert.match(count.answer, /未索引或不支持 1 个/);

    const metadata = await ask(base, root, 't.md 是否已经索引？');
    assert.equal(metadata.intent, 'file-metadata');
    assert.match(metadata.answer, /索引状态：CURRENT/);
    assert.match(metadata.answer, /Chunk：1/);

    // Change the file after indexing: direct read sees the new content, while
    // the index registry reports MODIFIED.
    appendFileSync(path.join(root, 't.md'), '\n新增标记：T-MD-NEW-MARKER-8E2B\n');
    const directNoSpace = await ask(base, root, 't.md里 T-MD-NEW-MARKER-8E2B 写了什么？');
    assert.equal(directNoSpace.intent, 'file-content');
    assert.match(directNoSpace.answer, /T-MD-NEW-MARKER-8E2B/);

    const direct = await ask(base, root, 't.md 里 T-MD-NEW-MARKER-8E2B 写了什么？');
    assert.equal(direct.intent, 'file-content');
    assert.match(direct.answer, /T-MD-NEW-MARKER-8E2B/);
    assert.equal(direct.verification.dimensions.sourceValidity.status, 'valid');

    const staleMeta = await ask(base, root, 't.md 是否已经索引？');
    assert.match(staleMeta.answer, /索引状态：MODIFIED/);
    assert.equal(staleMeta.verification.status, 'partial');

    const docxContent = await ask(base, root, 'test.docx 写了什么？');
    assert.equal(docxContent.intent, 'file-content');
    assert.doesNotMatch(docxContent.answer, /UNSUPPORTED_FORMAT/);
    assert.ok(docxContent.evidence.some((item) => item.file === 'test.docx'
      && item.anchor === 'docx:p1'));

    const identity = await ask(base, root, '你是什么模型？');
    assert.equal(identity.intent, 'runtime-metadata');
    assert.match(identity.answer, /当前模型：mock/);
    assert.ok(identity.claimSummary.confirmed >= 1);
    assert.equal(identity.claimSummary.inferred, 0);
    assert.equal(identity.runtimeMetadata.source, 'runtime_metadata');
    assert.equal(identity.runtimeMetadata.configuredModelId, 'mock');
    assert.equal(identity.runtimeMetadata.serverReportedModel, null);

    // Delete an indexed file without reindexing: the old chunk must not be
    // returned as current evidence.
    rmSync(path.join(root, 'docs', 'a.md'));
    const deleted = await ask(base, root, 'A-MD-MARKER 是什么？');
    assert.equal(deleted.verification.status, 'not_found');
    assert.match(deleted.answer, /A-MD-MARKER/);
    assert.notEqual(deleted.verification.status, 'verified');
    assert.equal(deleted.verification.dimensions.sourceValidity.status, 'invalid');

    const afterDelete = await ask(base, root, '项目中有哪些 md 文件？');
    assert.doesNotMatch(afterDelete.answer, /docs\/a\.md/);
    assert.match(afterDelete.answer, /3 个 Markdown 文件/);
  } finally {
    await close(server);
    const project = openProject(root);
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
