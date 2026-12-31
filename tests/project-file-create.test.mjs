import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createProjectFileOnDisk } from '../src/core/document-tool-runtime.js';

async function withWorkspace(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-file-create-'));
  try {
    await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test('project.file_create creates nested UTF-8 source files without overwriting', async () => {
  await withWorkspace(async (root) => {
    const content = 'export const answer = "星晚";\n';
    const result = await createProjectFileOnDisk({
      path: 'src/generated/answer.mjs',
      content,
    }, { workspaceRoot: root });
    assert.equal(result.path, 'src/generated/answer.mjs');
    assert.equal(result.sizeBytes, Buffer.byteLength(content, 'utf8'));
    assert.match(result.contentHash, /^[a-f0-9]{64}$/);
    assert.equal(await fs.readFile(path.join(root, result.path), 'utf8'), content);
    await assert.rejects(
      createProjectFileOnDisk({ path: result.path, content: 'overwrite' }, { workspaceRoot: root }),
      (error) => error.code === 'FILE_EXISTS',
    );
    assert.equal(await fs.readFile(path.join(root, result.path), 'utf8'), content);
  });
});

test('project.file_create rejects paths outside the project and oversized content', async () => {
  await withWorkspace(async (root) => {
    await assert.rejects(
      createProjectFileOnDisk({ path: '../outside.mjs', content: 'x' }, { workspaceRoot: root }),
      (error) => ['PATH_OUTSIDE_WORKSPACE', 'TOOL_SCOPE_DENIED'].includes(error.code),
    );
    await assert.rejects(
      createProjectFileOnDisk({ path: 'too-large.txt', content: 'x'.repeat(512 * 1024 + 1) }, { workspaceRoot: root }),
      (error) => error.code === 'FILE_TOO_LARGE',
    );
  });
});
