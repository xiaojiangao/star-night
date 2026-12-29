import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createOfficeBrowserToolRegistry } from '../src/core/tools/index.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-tools-test-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('registry exposes fs, shell, csv, and ppt capabilities', () => {
  const registry = createOfficeBrowserToolRegistry();
  const names = new Set(registry.list().map((item) => item.capability));

  for (const name of [
    'fs.list_dir',
    'fs.read_text',
    'fs.write_text',
    'fs.search_text',
    'fs.move_copy',
    'fs.delete_file',
    'shell.run_command',
    'csv.read',
    'csv.upsert_rows',
    'ppt.create_deck',
  ]) {
    assert.ok(names.has(name), `Expected registry to contain ${name}`);
  }
});

test('fs write/read/list/search operations work inside an explicitly scoped workspace', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const filePath = 'notes.txt';

    const writeRes = await registry.invoke('fs.write_text', {
      file: filePath,
      content: 'alpha\nbeta needle\ngamma\n',
    }, { workspaceRoot: dir });
    assert.equal(writeRes.ok, true);

    const readRes = await registry.invoke('fs.read_text', { file: filePath }, { workspaceRoot: dir });
    assert.equal(readRes.ok, true);
    assert.match(String(readRes.data?.content ?? ''), /beta needle/);

    const listRes = await registry.invoke('fs.list_dir', { dir: '.' }, { workspaceRoot: dir });
    assert.equal(listRes.ok, true);
    assert.match(JSON.stringify(listRes.data ?? {}), /notes\.txt/);

    const searchRes = await registry.invoke('fs.search_text', {
      dir: '.',
      query: 'needle',
    }, { workspaceRoot: dir });
    assert.equal(searchRes.ok, true);
    assert.match(JSON.stringify(searchRes.data ?? {}), /needle/);
  });
});

test('fs.move_copy copies a file without deleting the source', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    await fs.writeFile(path.join(dir, 'source.txt'), 'preserve me', 'utf8');

    const res = await registry.invoke('fs.move_copy', {
      from: 'source.txt',
      to: 'copy.txt',
      mode: 'copy',
    }, { workspaceRoot: dir });
    assert.equal(res.ok, true);
    assert.equal(await fs.readFile(path.join(dir, 'source.txt'), 'utf8'), 'preserve me');
    assert.equal(await fs.readFile(path.join(dir, 'copy.txt'), 'utf8'), 'preserve me');
  });
});

test('fs.delete_file is marked L3 and cannot run without explicit confirmation', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const meta = registry.list().find((item) => item.capability === 'fs.delete_file');
  assert.ok(meta, 'fs.delete_file metadata must exist');
  assert.equal(meta.riskLevel, 'L3');

  await withTempDir(async (dir) => {
    await fs.writeFile(path.join(dir, 'delete-me.txt'), 'protected', 'utf8');
    const blocked = await registry.invoke('fs.delete_file', { file: 'delete-me.txt' }, {
      workspaceRoot: dir,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, 'E_CONFIRM_REQUIRED');
    assert.equal(await fs.readFile(path.join(dir, 'delete-me.txt'), 'utf8'), 'protected');
  });
});

test('csv.read and csv.upsert_rows support keyed updates without losing existing rows', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const csvPath = path.join(dir, 'data.csv');
    await fs.writeFile(csvPath, 'id,name,status\n1,Alice,open\n2,Bob,done\n', 'utf8');

    const readRes = await registry.invoke('csv.read', { file: 'data.csv' }, { workspaceRoot: dir });
    assert.equal(readRes.ok, true);
    assert.match(JSON.stringify(readRes.data ?? {}), /Alice/);

    const upsertRes = await registry.invoke('csv.upsert_rows', {
      file: 'data.csv',
      keyColumn: 'id',
      rows: [
        { id: '2', name: 'Bob', status: 'archived' },
        { id: '3', name: 'Carol', status: 'open' },
      ],
    }, { workspaceRoot: dir });
    assert.equal(upsertRes.ok, true);

    const updated = await fs.readFile(csvPath, 'utf8');
    assert.match(updated, /Alice/);
    assert.match(updated, /archived/);
    assert.match(updated, /Carol/);
  });
});

test('shell.run_command executes a benign command in the scoped workspace', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const meta = registry.list().find((item) => item.capability === 'shell.run_command');
  assert.ok(meta, 'shell.run_command metadata must exist');
  assert.equal(meta.riskLevel, 'L2');

  const res = await registry.invoke('shell.run_command', {
    command: 'node -e "console.log(42)"',
  }, { workspaceRoot: process.cwd() });
  assert.equal(res.ok, true);
  assert.match(JSON.stringify(res.data ?? {}), /42/);
});

test('ppt.create_deck fails gracefully with clear structured ToolResult when pptxgenjs is absent', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const res = await registry.invoke('ppt.create_deck', {
      outputPath: path.join(dir, 'deck.pptx'),
      title: 'Test Deck',
      slides: [{ title: 'Slide 1', bullets: ['Point A'] }],
    }, { workspaceRoot: dir });
    assert.equal(typeof res.ok, 'boolean');
    if (!res.ok) {
      assert.ok(res.error, 'Failure must include structured error');
      assert.match(JSON.stringify(res.error), /pptxgenjs|install|missing|dependency/i);
    }
  });
});
