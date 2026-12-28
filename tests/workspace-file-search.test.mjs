import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createWorkspaceHandlers } from '../src/core/tool-handlers/workspace.js';

test('file.search distinguishes filename search from content search', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-workspace-search-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'current-report.md'), '# Weekly report\\n汇总: 125\\n');
  const file = { path: 'docs/current-report.md' };
  const fileDiscovery = {
    invalidate() {},
    list: () => [file],
  };
  try {
    const handlers = createWorkspaceHandlers({
      db: null,
      projectId: 'workspace-search-test',
      root,
      fileDiscovery,
    });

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
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
