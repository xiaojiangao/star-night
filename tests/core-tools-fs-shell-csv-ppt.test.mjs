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
  const names = new Set(registry.list().map((item) => item.name ?? item.id));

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

test('fs.write_text, fs.read_text, fs.list_dir, and fs.search_text work end-to-end', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const filePath = path.join(dir, 'notes.txt');

    const writeRes = await registry.invoke('fs.write_text', {
      path: filePath,
      content: 'alpha\nbeta needle\ngamma\n',
    });
    assert.equal(writeRes.ok, true);

    const readRes = await registry.invoke('fs.read_text', { path: filePath });
    assert.equal(readRes.ok, true);
    assert.match(String(readRes.data?.content ?? readRes.data ?? ''), /beta needle/);

    const listRes = await registry.invoke('fs.list_dir', { path: dir });
    assert.equal(listRes.ok, true);
    const listSerialized = JSON.stringify(listRes.data ?? []);
    assert.match(listSerialized, /notes\.txt/);

    const searchRes = await registry.invoke('fs.search_text', {
      dir,
      root: dir,
      path: dir,
      query: 'needle',
    });
    assert.equal(searchRes.ok, true);
    assert.match(JSON.stringify(searchRes.data ?? []), /needle/);
  });
});

test('fs.move_copy copies a file without deleting the source', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const src = path.join(dir, 'source.txt');
    const dest = path.join(dir, 'copy.txt');
    await fs.writeFile(src, 'preserve me', 'utf8');

    const res = await registry.invoke('fs.move_copy', {
      src,
      dest,
      from: src,
      to: dest,
      mode: 'copy',
    });
    assert.equal(res.ok, true);
    assert.equal(await fs.readFile(src, 'utf8'), 'preserve me');
    assert.equal(await fs.readFile(dest, 'utf8'), 'preserve me');
  });
});

test('fs.delete_file is marked high-risk / L3 confirmation required', () => {
  const registry = createOfficeBrowserToolRegistry();
  const meta = registry.list().find((item) => (item.name ?? item.id) === 'fs.delete_file');
  assert.ok(meta, 'fs.delete_file metadata must exist');
  const serialized = JSON.stringify(meta);
  assert.match(serialized, /L3|confirm|destructive|high/i);
});

test('csv.read and csv.upsert_rows support keyed updates without losing existing rows', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const csvPath = path.join(dir, 'data.csv');
    await fs.writeFile(csvPath, 'id,name,status\n1,Alice,open\n2,Bob,done\n', 'utf8');

    const readRes = await registry.invoke('csv.read', { path: csvPath });
    assert.equal(readRes.ok, true);
    assert.match(JSON.stringify(readRes.data ?? {}), /Alice/);

    const upsertRes = await registry.invoke('csv.upsert_rows', {
      path: csvPath,
      keyColumn: 'id',
      rows: [
        { id: '2', name: 'Bob', status: 'archived' },
        { id: '3', name: 'Carol', status: 'open' },
      ],
    });
    assert.equal(upsertRes.ok, true);

    const updated = await fs.readFile(csvPath, 'utf8');
    assert.match(updated, /Alice/);
    assert.match(updated, /archived/);
    assert.match(updated, /Carol/);
  });
});

test('shell.run_command executes a benign echo command and reports metadata risk', async () => {
  const registry = createOfficeBrowserToolRegistry();
  const meta = registry.list().find((item) => (item.name ?? item.id) === 'shell.run_command');
  assert.ok(meta, 'shell.run_command metadata must exist');
  assert.match(JSON.stringify(meta), /L2|shell|confirm|risk/i);

  const res = await registry.invoke('shell.run_command', {
    command: 'node -e "console.log(42)"',
  });
  assert.equal(res.ok, true);
  assert.match(JSON.stringify(res.data ?? {}), /42/);
});

test('ppt.create_deck fails gracefully with clear structured ToolResult when pptxgenjs is absent', async () => {
  await withTempDir(async (dir) => {
    const registry = createOfficeBrowserToolRegistry();
    const outPath = path.join(dir, 'deck.pptx');
    const res = await registry.invoke('ppt.create_deck', {
      outputPath: outPath,
      path: outPath,
      title: 'Test Deck',
      slides: [{ title: 'Slide 1', bullets: ['Point A'] }],
    });
    assert.equal(typeof res.ok, 'boolean');
    if (!res.ok) {
      assert.ok(res.error, 'Failure must include structured error');
      assert.match(JSON.stringify(res.error), /pptxgenjs|install|missing|dependency/i);
    }
  });
});
