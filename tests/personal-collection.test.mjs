import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createServer } from '../src/server.js';

test('v0.1 隐私：个人集合显示但不参与默认检索/导出，文件可预览', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-personal-ui-'));
  const personalRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-personal-src-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(personalRoot, 'notes'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'auth.md'), '# 鉴权\n\n项目资料：支付回调验签。\n');
  writeFileSync(path.join(personalRoot, 'notes', 'secret.md'), '# 个人笔记\n\n火星氧气配额 3 升。\n');
  const project = openProject(root);
  const server = createServer();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({ db: project.db, projectId: project.projectId, root });
    const personal = knowledge.createCollection({
      name: '个人资料',
      kind: 'personal',
      root: personalRoot,
    });
    knowledge.indexCollection(personal.id);

    const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
    const base = `http://127.0.0.1:${port}`;
    const qs = `root=${encodeURIComponent(root)}`;
    const status = await (await fetch(`${base}/api/status?${qs}`)).json();
    assert.equal(status.counts.files, 1);
    assert.equal(status.counts.personalFiles, 1);
    assert.equal(status.files.length, 1);
    assert.equal(status.personalFiles.length, 1);
    assert.equal(status.personalFiles[0].display_path, 'notes/secret.md');
    assert.equal(status.personalFiles[0].collection_name, '个人资料');

    // 点击个人文件允许预览，但不自动加入检索上下文。
    const preview = await fetch(
      `${base}/api/file?${qs}&file=notes/secret.md&collectionId=${encodeURIComponent(personal.id)}`,
    );
    assert.equal(preview.status, 200);
    assert.match((await preview.json()).content, /3 升/);

    const ask = await (await fetch(`${base}/api/ask`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, question: '火星氧气配额是多少？', provider: 'mock' }),
    })).json();
    assert.equal(ask.verification.status, 'not_found', '个人集合默认不参与项目问答');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(personalRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
