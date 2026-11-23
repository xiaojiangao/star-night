import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject, listIndexedFiles } from '../src/core/indexer.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { search } from '../src/core/retrieval.js';
import { parseLegacyDoc } from '../src/core/legacy-doc.js';
import { readFileSync } from 'node:fs';
import { createServer } from '../src/server.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'legacy-doc-sample.doc');

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-legacy-doc-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  copyFileSync(FIXTURE, path.join(root, 'docs', 'legacy-sample.doc'));
  writeFileSync(path.join(root, 'docs', 'readme.md'), '# 说明\n\n普通 Markdown 内容。\n');
  writeFileSync(
    path.join(root, 'docs', 'unsupported.rtf'),
    '{\\rtf1\\ansi 不支持格式 RTF}',
  );
  return root;
}

test('旧版 Word：解析、索引、检索与纯文本预览', async () => {
  const root = setup();
  const project = openProject(root);
  try {
    const parsed = await parseLegacyDoc(readFileSync(FIXTURE));
    assert.match(parsed.text, /LEGACY_DOC_MARKER/);
    assert.ok(parsed.warnings.some((warning) => warning.includes('纯文本')));

    const stats = await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.equal(stats.files, 3);
    assert.equal(stats.indexed, 2);
    assert.equal(stats.skipped, 1);
    assert.equal(stats.errors, 0);

    const files = listIndexedFiles(project.db, project.projectId);
    const doc = files.find((file) => file.rel_path === 'docs/legacy-sample.doc');
    const rtf = files.find((file) => file.rel_path === 'docs/unsupported.rtf');
    assert.ok(doc);
    assert.equal(doc.index_status, 'ready');
    assert.ok(doc.chunk_count > 0);
    assert.ok(rtf);
    assert.equal(rtf.index_status, 'skipped');
    assert.match(rtf.index_error, /不支持 \.rtf/);

    const hits = search(project.db, {
      query: 'LEGACY_DOC_MARKER',
      projectId: project.projectId,
      limit: 5,
    });
    assert.ok(hits.some((hit) => hit.file === 'docs/legacy-sample.doc'));

    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const docFile = discovery.get('docs/legacy-sample.doc');
    const rtfFile = discovery.get('docs/unsupported.rtf');
    assert.equal(docFile.indexable, true);
    assert.equal(docFile.status, 'CURRENT');
    assert.equal(rtfFile.indexable, false);
    assert.equal(rtfFile.indexed, false);
    assert.equal(rtfFile.status, 'SKIPPED');
    assert.match(rtfFile.reason, /不支持 \.rtf/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('旧版 Word：/api/file 返回提取文本，项目状态包含未支持文件', async () => {
  const root = setup();
  const oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = path.join(root, '.startnight-home');
  const project = openProject(root);
  await indexProject({ db: project.db, projectId: project.projectId, root });
  closeProject(project);
  const server = createServer({ watch: false });
  try {
    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    const base = `http://127.0.0.1:${port}`;

    const fileResponse = await fetch(
      `${base}/api/file?root=${encodeURIComponent(root)}&file=${encodeURIComponent('docs/legacy-sample.doc')}`,
    );
    assert.equal(fileResponse.status, 200);
    const file = await fileResponse.json();
    assert.equal(file.type, 'text');
    assert.equal(file.legacyDoc, true);
    assert.match(file.content, /LEGACY_DOC_MARKER/);
    assert.ok(file.warnings.some((warning) => warning.includes('纯文本')));

    const docHash = createHash('sha256')
      .update(readFileSync(path.join(root, 'docs', 'legacy-sample.doc')))
      .digest('hex');
    const quoteAsk = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        question: 'LEGACY_DOC_MARKER 是什么？',
        provider: 'mock',
        quote: {
          file: 'docs/legacy-sample.doc',
          text: 'LEGACY_DOC_MARKER',
          hash: docHash,
          mtime: file.mtime,
          size: file.size,
        },
      }),
    });
    assert.equal(quoteAsk.status, 200, 'legacy DOC selection must pass freshness check');

    const staleAsk = await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        question: 'stale quote',
        provider: 'mock',
        quote: {
          file: 'docs/legacy-sample.doc',
          text: 'NOT_IN_THE_DOCUMENT',
          hash: docHash,
        },
      }),
    });
    assert.equal(staleAsk.status, 409);

    const statusResponse = await fetch(`${base}/api/status?root=${encodeURIComponent(root)}`);
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json();
    assert.equal(status.counts.files, 3);
    assert.equal(status.counts.ready, 2);
    const rtf = status.files.find((entry) => entry.rel_path === 'docs/unsupported.rtf');
    assert.ok(rtf);
    assert.equal(rtf.index_status, 'skipped');
    assert.match(rtf.index_error, /不支持 \.rtf/);
  } finally {
    await server.shutdown();
    if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = oldHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
