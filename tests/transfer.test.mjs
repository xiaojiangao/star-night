import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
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
import { createMemoryService } from '../src/core/memory-service.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';
import {
  EXPORT_SCHEMA_VERSION,
  exportProject,
  importProject,
} from '../src/core/transfer-service.js';

function makeSourceProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-transfer-src-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n',
  );
  mkdirSync(path.join(root, '.startnight'), { recursive: true });
  writeFileSync(
    path.join(root, '.startnight', 'rules.md'),
    '统一使用中文回答；支付结论必须引用 docs/auth.md。\n',
  );
  return root;
}

test('项目导出：规则、记忆、Run、文档清单；默认不含敏感记忆与绝对路径', async () => {
  const root = makeSourceProject();
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    const active = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(active.memory.id);
    memory.activate(memory.propose({
      content: '内部偏好：回答尽量简短。',
      type: 'preference',
      sensitivity: 'sensitive',
    }).memory.id);

    await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });

    const exported = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    assert.equal(exported.schemaVersion, EXPORT_SCHEMA_VERSION);
    assert.equal(exported.project.name, path.basename(root));
    assert.match(exported.rules, /统一使用中文回答/);
    assert.equal(exported.memories.length, 1);
    assert.equal(exported.sensitiveExcluded, 1);
    assert.equal(exported.runs.length, 1);
    assert.equal(exported.runs[0].steps.length, 4);
    assert.equal(exported.documents.length, 1);
    assert.equal(exported.documents[0].path, 'docs/auth.md');
    assert.doesNotMatch(JSON.stringify(exported), new RegExp(root.replace(/\\/g, '\\\\')));

    const withSensitive = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeSensitive: true,
      includeRuns: false,
    });
    assert.equal(withSensitive.memories.length, 2);
    assert.equal(withSensitive.runs.length, 0);

    // Import into a fresh project: rules and memories are restored, deduped on
    // a second import; runs/documents are not replayed.
    const target = mkdtempSync(path.join(os.tmpdir(), 'startnight-transfer-dst-'));
    const targetProject = openProject(target);
    try {
      const first = importProject({
        db: targetProject.db,
        projectId: targetProject.projectId,
        root: target,
        packageData: exported,
      });
      assert.equal(first.rulesWritten, true);
      assert.equal(first.memoriesImported, 1);
      assert.equal(first.memoriesActivated, 1);
      assert.equal(first.runsSkipped, 1);
      assert.equal(first.documentsSeen, 1);
      assert.match(
        readFileSync(path.join(target, '.startnight', 'rules.md'), 'utf8'),
        /统一使用中文回答/,
      );
      const targetMemory = createMemoryService({
        db: targetProject.db,
        projectId: targetProject.projectId,
      });
      assert.equal(targetMemory.list({ status: 'active' })[0].content, '支付回调统一使用 HMAC-SHA256。');

      const second = importProject({
        db: targetProject.db,
        projectId: targetProject.projectId,
        root: target,
        packageData: exported,
      });
      assert.equal(second.memoriesDuplicate, 1);
      assert.equal(second.memoriesImported, 1);
      assert.ok(existsSync(path.join(target, '.startnight', 'rules.md')));
    } finally {
      closeProject(targetProject);
      rmSync(target, { recursive: true, force: true });
    }
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});
