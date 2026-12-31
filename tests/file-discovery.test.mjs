import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { indexProject } from '../src/core/indexer.js';

test('P0-1：文件清单来自真实文件系统，未索引格式不消失', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 't.md'), '# T\n\nT-MARKER\n');
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\nA-MARKER\n');
  writeFileSync(path.join(root, 'test.txt'), 'TXT-MARKER\n');
  writeFileSync(path.join(root, 'test.docm'), 'DOCX-MARKER\n');
  writeFileSync(path.join(root, 'notes.xyz'), 'XYZ-MARKER\n');
  // Word owner/lock files must not become project entries or parse errors.
  writeFileSync(path.join(root, '~$system.doc'), '');
  const project = openProject(root);
  try {
    await indexProject({ db: project.db, projectId: project.projectId, root });
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });

    assert.equal(discovery.count(), 5);
    const all = discovery.inventory();
    assert.deepEqual(all.map((file) => file.path).sort(), [
      'docs/a.md', 'notes.xyz', 't.md', 'test.docm', 'test.txt',
    ]);
    assert.equal(all.find((file) => file.path === 't.md').status, 'CURRENT');
    const doc = all.find((file) => file.path === 'test.docm');
    assert.equal(doc.status, 'SKIPPED');
    assert.equal(doc.format, 'DOCM');
    assert.match(doc.reason, /不支持/);
    const xyz = all.find((file) => file.path === 'notes.xyz');
    assert.equal(xyz.status, 'SKIPPED');
    assert.match(xyz.reason, /不支持/);

    const md = discovery.inventory({ extensions: ['.md'] });
    assert.deepEqual(md.map((file) => file.path).sort(), ['docs/a.md', 't.md']);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('listPaths returns fresh in-scope paths without requiring an inventory snapshot', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-paths-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'first.md'), '# First');
  const project = openProject(root);
  try {
    writeFileSync(path.join(root, '.startnight', 'scope.json'), JSON.stringify({
      exclude: ['private'],
    }));
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });

    // Prime the heavier inventory, then create a file after its snapshot.
    discovery.snapshot();
    writeFileSync(path.join(root, 'docs', 'fresh.md'), '# Fresh');
    mkdirSync(path.join(root, 'private'), { recursive: true });
    writeFileSync(path.join(root, 'private', 'secret.md'), '# Secret\\n');

    assert.deepEqual(
      discovery.listPaths().map((file) => file.path).sort(),
      ['docs/first.md', 'docs/fresh.md'],
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('listPaths refuses incomplete scans instead of returning misleading partial search results', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-partial-paths-'));
  const project = openProject(root);
  try {
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
      scanner: () => ({
        files: [],
        errors: [{ path: 'locked', code: 'EACCES', message: 'access denied' }],
        scanComplete: false,
      }),
    });
    assert.throws(
      () => discovery.listPaths(),
      (error) => error.code === 'SCAN_INCOMPLETE',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-002：Scope 排除规则可见且不硬编码证据目录', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-scope-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'evidence'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'keep.md'), '# Keep\n');
  writeFileSync(path.join(root, 'evidence', 'skip.md'), '# Skip\n');
  const project = openProject(root);
  try {
    writeFileSync(path.join(root, '.startnight', 'scope.json'), JSON.stringify({
      exclude: ['evidence'],
    }));
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const scope = discovery.scope();
    assert.deepEqual(scope.excludes, ['evidence']);
    assert.deepEqual(discovery.inventory().map((file) => file.path), ['docs/keep.md']);
    assert.equal(discovery.get('evidence/skip.md'), null);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('ROUTER-003：扫描不完整时不得返回 NOT_FOUND', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-scan-'));
  const project = openProject(root);
  try {
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
      scanner: () => ({
        files: [],
        errors: [{ path: 'locked', code: 'EACCES', message: 'access denied' }],
        scanComplete: false,
      }),
    });
    const resolution = discovery.resolveCandidates('missing.md');
    assert.equal(resolution.status, 'scan_incomplete');
    assert.equal(resolution.scanComplete, false);
    assert.equal(discovery.snapshot().scanComplete, false);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('P0-3：修改与删除在 Discovery 中分别标记 MODIFIED / DELETED', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-state-'));
  writeFileSync(path.join(root, 't.md'), '# T\n\nOLD-MARKER\n');
  writeFileSync(path.join(root, 'gone.md'), '# Gone\n\nGONE-MARKER\n');
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    appendFileSync(path.join(root, 't.md'), '\nNEW-MARKER\n');
    rmSync(path.join(root, 'gone.md'));

    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    assert.equal(discovery.get('t.md').status, 'MODIFIED');
    assert.equal(discovery.get('gone.md').status, 'DELETED');
    assert.notEqual(discovery.get('t.md').status, 'CURRENT');
    assert.notEqual(discovery.get('gone.md').status, 'CURRENT');
    assert.equal(discovery.get('t.md').exists, true);
    assert.equal(discovery.get('gone.md').exists, false);
    assert.ok(discovery.inventory().every((file) => file.path !== 'gone.md'));
    assert.equal(discovery.get('missing.md'), null);

    // Rename is old-path DELETED + new-path NOT_INDEXED, never a silent CURRENT.
    const renamed = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    rmSync(path.join(root, 't.md'));
    writeFileSync(path.join(root, 'renamed.md'), '# T\n\nOLD-MARKER\n');
    assert.equal(renamed.get('t.md').status, 'DELETED');
    assert.equal(renamed.get('renamed.md').status, 'NOT_INDEXED');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('listPathsAsync scans fresh paths without per-file inventory metadata and applies Scope', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-async-paths-'));
  mkdirSync(path.join(root, 'src'), { recursive: true });
  mkdirSync(path.join(root, 'private'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'main.mjs'), 'export const ready = true;');
  writeFileSync(path.join(root, 'private', 'secret.mjs'), 'secret');
  const project = openProject(root);
  try {
    writeFileSync(path.join(root, '.startnight', 'scope.json'), JSON.stringify({ exclude: ['private'] }));
    const discovery = createFileDiscoveryService({ db: project.db, projectId: project.projectId, root });
    assert.deepEqual(await discovery.listPathsAsync(), [{ path: 'src/main.mjs' }]);
    writeFileSync(path.join(root, 'src', 'new.mjs'), 'export const fresh = true;');
    assert.deepEqual(
      (await discovery.listPathsAsync()).map((file) => file.path),
      ['src/main.mjs', 'src/new.mjs'],
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('listPathsAsync rejects incomplete asynchronous scans', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-async-partial-'));
  const project = openProject(root);
  try {
    const discovery = createFileDiscoveryService({
      db: project.db,
      projectId: project.projectId,
      root,
      pathScanner: async () => ({
        files: [{ relPath: 'partial.mjs' }],
        errors: [{ path: 'locked', code: 'EACCES', message: 'access denied' }],
        scanComplete: false,
      }),
    });
    await assert.rejects(
      discovery.listPathsAsync(),
      (error) => error.code === 'SCAN_INCOMPLETE',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('listPathsAsync yields while traversing a large directory', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-discovery-async-yield-'));
  const project = openProject(root);
  try {
    for (let index = 0; index < 600; index += 1) {
      writeFileSync(path.join(root, `file-${String(index).padStart(4, '0')}.mjs`), 'export {};');
    }
    const discovery = createFileDiscoveryService({ db: project.db, projectId: project.projectId, root });
    let eventLoopRan = false;
    setImmediate(() => { eventLoopRan = true; });
    const files = await discovery.listPathsAsync();
    assert.equal(files.length, 600);
    assert.equal(eventLoopRan, true);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
