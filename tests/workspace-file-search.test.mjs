import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWorkspaceHandlers } from '../src/core/tool-handlers/workspace.js';

function withWorkspace(files, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-workspace-search-'));
  const fileDiscovery = {
    invalidate() {},
    listPaths: () => Object.keys(files).map((filePath) => ({ path: filePath })),
    // Search must not materialize the full indexed inventory.
    list() {
      throw new Error('file.search should use listPaths()');
    },
  };
  for (const [filePath, content] of Object.entries(files)) {
    const absolute = path.join(root, filePath);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }
  const handlers = createWorkspaceHandlers({
    db: null,
    projectId: 'workspace-search-test',
    root,
    fileDiscovery,
  });
  return Promise.resolve()
    .then(() => run(handlers))
    .finally(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
}

test('file.search distinguishes filename search from content search', async () => {
  await withWorkspace({
    'docs/current-report.md': '# Weekly report\n汇总: 125\n',
  }, async (handlers) => {
    const filenameResult = await handlers['file.search']({
      query: 'current-report.md',
      kind: 'name',
      glob: 'docs/*.md',
    });
    assert.equal(filenameResult.content.total, 1);
    assert.equal(filenameResult.content.hits[0].path, 'docs/current-report.md');
    assert.equal(filenameResult.content.hits[0].locator, 'name');

    const contentResult = await handlers['file.search']({
      query: 'current-report.md',
      glob: 'docs/*.md',
    });
    assert.equal(contentResult.content.total, 0);

    const actualContentResult = await handlers['file.search']({
      query: '汇总: 125',
      glob: 'docs/*.md',
    });
    assert.equal(actualContentResult.content.total, 1);
    assert.equal(actualContentResult.content.hits[0].path, 'docs/current-report.md');
  });
});

test('file.search kind=symbol locates JS/TS definitions without comment, string or usage false positives', async () => {
  const fixture = {
    'src/core.ts': [
      '// targetSymbol appears in a comment',
      'const text = "targetSymbol";',
      'export function targetSymbol(value: number): number {',
      '  function nestedSymbol() {',
      '    return value;',
      '  }',
      '  return nestedSymbol();',
      '}',
      'export class Service {',
      '  runTask() {',
      '    const helper = () => targetSymbol(1);',
      '    return helper();',
      '  }',
      '}',
      'export interface UserProfile {',
      '  displayName(value: string): void;',
      '}',
      'export type ProfileId = string;',
      'export enum Status { Ready, Busy }',
      '',
    ].join('\n'),
    'src/usage.js': 'import { targetSymbol } from "./core.ts";\ntargetSymbol(1);\n',
  };

  await withWorkspace(fixture, async (handlers) => {
    const definition = await handlers['file.search']({ query: 'targetSymbol', kind: 'symbol' });
    assert.equal(definition.content.total, 1);
    assert.equal(definition.content.hits.length, 1);
    assert.equal(definition.content.hits[0].path, 'src/core.ts');
    assert.equal(definition.content.hits[0].line, 3);
    assert.equal(definition.content.hits[0].locator, 'L3');
    assert.match(definition.content.hits[0].preview, /function targetSymbol/);
    assert.match(definition.content.hits[0].contentHash, /^sha256:/);

    const contentSearch = await handlers['file.search']({ query: 'targetSymbol', kind: 'content' });
    assert.ok(contentSearch.content.total > definition.content.total);
    assert.ok(contentSearch.content.hits.some((hit) => hit.path === 'src/core.ts' && hit.line === 1));

    const nested = await handlers['file.search']({ query: 'nestedSymbol', kind: 'symbol' });
    assert.equal(nested.content.total, 1);
    assert.equal(nested.content.hits[0].line, 4);

    const method = await handlers['file.search']({ query: 'Service.runTask', kind: 'symbol' });
    assert.equal(method.content.total, 1);
    assert.equal(method.content.hits[0].line, 10);

    const methodByName = await handlers['file.search']({ query: 'runTask', kind: 'symbol' });
    assert.equal(methodByName.content.total, 1);
    assert.equal(methodByName.content.hits[0].line, 10);

    const interfaceMethod = await handlers['file.search']({ query: 'displayName', kind: 'symbol' });
    assert.equal(interfaceMethod.content.total, 1);
    assert.equal(interfaceMethod.content.hits[0].line, 16);

    const typeAlias = await handlers['file.search']({ query: 'ProfileId', kind: 'symbol' });
    assert.equal(typeAlias.content.total, 1);
    assert.equal(typeAlias.content.hits[0].line, 18);

    const enumMember = await handlers['file.search']({ query: 'Status.Ready', kind: 'symbol' });
    assert.equal(enumMember.content.total, 1);
    assert.equal(enumMember.content.hits[0].line, 19);
  });
});

test('file.search kind=symbol ignores comments, strings and skips syntax-error files', async () => {
  await withWorkspace({
    'src/no-definitions.js': [
      '// ghostSymbol()',
      'const text = "ghostSymbol";',
      'const template = `ghostSymbol`;',
      '',
    ].join('\n'),
    'src/broken.ts': 'export function brokenSymbol( {\n',
    'src/valid.tsx': 'export function validSymbol() {\n  return <div />;\n}\n',
  }, async (handlers) => {
    const ghost = await handlers['file.search']({ query: 'ghostSymbol', kind: 'symbol' });
    assert.equal(ghost.content.total, 0);
    assert.deepEqual(ghost.content.hits, []);

    const broken = await handlers['file.search']({ query: 'brokenSymbol', kind: 'symbol' });
    assert.equal(broken.content.total, 0);

    const valid = await handlers['file.search']({ query: 'validSymbol', kind: 'symbol' });
    assert.equal(valid.content.total, 1);
    assert.equal(valid.content.hits[0].path, 'src/valid.tsx');
    assert.equal(valid.content.hits[0].line, 1);
  });
});

test('file.search kind=symbol respects task permissions, sensitive paths and file size limits', async () => {
  const largeSource = `const padding = "${'a'.repeat(1024 * 1024)}";\n`
    + 'export function largeSymbol() {}\n';
  await withWorkspace({
    'src/allowed.js': 'export function hiddenSymbol() {}\n',
    'src/denied.js': 'export function hiddenSymbol() {}\n',
    '.env.js': 'export function hiddenSymbol() {}\n',
    'src/large.js': largeSource,
  }, async (handlers) => {
    const allowed = await handlers['file.search'](
      { query: 'hiddenSymbol', kind: 'symbol' },
      { deniedPaths: ['src/denied.js'] },
    );
    assert.equal(allowed.content.total, 1);
    assert.equal(allowed.content.hits[0].path, 'src/allowed.js');

    const limited = await handlers['file.search']({ query: 'largeSymbol', kind: 'symbol' });
    assert.equal(limited.content.total, 0);
    assert.deepEqual(limited.content.hits, []);
  });
});


test('file.search prefers the asynchronous path-only scanner when available', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-workspace-async-search-'));
  writeFileSync(path.join(root, 'fresh.mjs'), 'export const searchable = true;');
  let asyncCalls = 0;
  const handlers = createWorkspaceHandlers({
    db: null,
    projectId: 'workspace-async-search-test',
    root,
    fileDiscovery: {
      invalidate() {},
      async listPathsAsync() {
        asyncCalls += 1;
        return [{ path: 'fresh.mjs' }];
      },
      listPaths() { throw new Error('sync scanner must not be used'); },
      list() { throw new Error('inventory must not be used'); },
    },
  });
  try {
    const result = await handlers['file.search']({ query: 'searchable', kind: 'name' });
    assert.equal(asyncCalls, 1);
    assert.equal(result.content.total, 1);
    assert.equal(result.content.hits[0].path, 'fresh.mjs');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
