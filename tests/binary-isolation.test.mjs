import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import { createServer } from '../src/server.js';
import { unsupportedOfficeBinary } from '../src/core/binary.js';
import { zipStored } from './helpers/xlsx-fixture.mjs';

test('F-03：unsupportedOfficeBinary 同时接受路径与扩展名', () => {
  // Legacy .doc is now parsed by the pure-JS extractor and is not blocked.
  assert.equal(unsupportedOfficeBinary('.doc'), null);
  assert.equal(unsupportedOfficeBinary('C:\\work\\legacy.DOC'), null);
  assert.equal(unsupportedOfficeBinary('.docm'), '.docm');
  assert.equal(unsupportedOfficeBinary('docs/book.xlsb'), '.xlsb');
  assert.equal(unsupportedOfficeBinary('.pptm'), '.pptm');
  assert.equal(unsupportedOfficeBinary('.docx'), null);
  assert.equal(unsupportedOfficeBinary('.xlsx'), null);
  assert.equal(unsupportedOfficeBinary('no-extension'), null);
});

test('F-03：Runtime file-open/file-content 阻断未支持 Office 与未知 ZIP', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-binary-isolation-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs/legacy.docm'), 'LEGACY-DOC-TEXT\n');
  writeFileSync(path.join(root, 'docs/legacy.xls'), 'LEGACY-XLS-TEXT\n');
  writeFileSync(path.join(root, 'docs/deck.pptm'), zipStored({ 'ppt/presentation.xml': '<p:presentation/>' }));
  writeFileSync(path.join(root, 'docs/book.xlsb'), zipStored({ 'x.txt': 'x' }));
  writeFileSync(path.join(root, 'docs/archive.bin'), zipStored({ 'x.txt': 'x' }));

  const project = openProject(root);
  try {
    const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({
      db: project.db, projectId: project.projectId, root, gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db, projectId: project.projectId, root,
    });
    const common = {
      db: project.db,
      projectId: project.projectId,
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      fileDiscovery,
      memoryService: null,
    };
    for (const name of ['legacy.docm', 'legacy.xls', 'deck.pptm', 'book.xlsb', 'archive.bin']) {
      const open = await ask({ ...common, question: `打开 docs/${name}` });
      const content = await ask({ ...common, question: `docs/${name} 写了什么？` });
      assert.equal(open.verification.status, 'partial', `${name} file-open`);
      assert.equal(content.verification.status, 'partial', `${name} file-content`);
      assert.equal(open.answer.includes('LEGACY-'), false);
      assert.equal(content.answer.includes('LEGACY-'), false);
      assert.equal(content.answer.includes('PK\u0003\u0004'), false);
      assert.equal(content.answer.includes('ppt/presentation.xml'), false);
    }
  } finally {
    closeProject(project);
  }

  const server = createServer({ watch: false });
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    for (const name of ['legacy.docm', 'legacy.xls', 'deck.pptm', 'book.xlsb', 'archive.bin']) {
      const response = await fetch(`http://127.0.0.1:${port}/api/file?root=${encodeURIComponent(root)}&file=docs%2F${encodeURIComponent(name)}`);
      assert.equal(response.status, 415, `${name} API`);
      const body = await response.json();
      assert.match(body.error, /UNSUPPORTED_FORMAT|二进制/);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
