import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  FileRegistryStore,
  LocalRegistryStore,
  TaskCoordinator,
  createCoordinatorServer,
  createWorkerClient,
} from '../src/core/registry/index.js';

async function withTempDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'starnight-reg-persist-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('FileRegistryStore persists nodes, trust, tags, and dataKeys across restarts', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'registry.json');
    const store1 = new FileRegistryStore({ filePath });
    await store1.load();

    store1.register({
      id: 'node-alpha',
      kind: 'worker-node',
      tags: ['os:mac', 'ocr'],
      dataKeys: ['q4-pdfs'],
    });
    store1.setTrust('node-alpha', 'verified', { verifiedBy: 'probe' });
    await store1.flush();

    const store2 = new FileRegistryStore({ filePath });
    const loaded = await store2.load();
    assert.equal(loaded.loaded, 1);
    const entry = store2.get('node-alpha');
    assert.equal(entry.trust, 'verified');
    assert.deepEqual(entry.tags, ['os:mac', 'ocr']);
    assert.deepEqual(entry.dataKeys, ['q4-pdfs']);
  });
});

test('FileRegistryStore backs up corrupt state file and recovers cleanly', async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, 'registry.json');
    await fs.writeFile(filePath, '{not-valid-json', 'utf8');

    const store = new FileRegistryStore({ filePath });
    const res = await store.load();
    assert.equal(res.recoveredFromCorrupt, true);
    assert.equal(res.loaded, 0);

    const files = await fs.readdir(dir);
    assert.ok(files.some((f) => f.includes('.corrupt.')));
  });
});

test('createCoordinatorServer with artifactDir persists CAS artifacts across server restarts', async () => {
  await withTempDir(async (dir) => {
    const artifactDir = path.join(dir, 'artifacts');
    const payload = 'PERSISTED_ARTIFACT_PAYLOAD\n';

    // Server instance 1 uploads artifact
    const reg1 = new LocalRegistryStore();
    const coord1 = new TaskCoordinator({ registry: reg1 });
    const s1 = createCoordinatorServer({ registry: reg1, coordinator: coord1, artifactDir });
    const info1 = await s1.listen(0, '127.0.0.1');
    let ref;
    try {
      const client1 = createWorkerClient({ baseUrl: info1.baseUrl, workerId: 'w1' });
      const uploaded = await client1.uploadArtifact(payload, { mediaType: 'text/plain' });
      assert.equal(uploaded.status, 201);
      ref = uploaded.data.artifactRef;
    } finally {
      await s1.close();
    }

    // Server instance 2 (fresh in-memory store) serves the same artifact from disk
    const reg2 = new LocalRegistryStore();
    const coord2 = new TaskCoordinator({ registry: reg2 });
    const s2 = createCoordinatorServer({ registry: reg2, coordinator: coord2, artifactDir });
    const info2 = await s2.listen(0, '127.0.0.1');
    try {
      const client2 = createWorkerClient({ baseUrl: info2.baseUrl, workerId: 'w2' });
      const downloaded = await client2.downloadArtifact(ref);
      assert.equal(downloaded.ok, true);
      assert.equal(downloaded.content.toString('utf8'), payload);
    } finally {
      await s2.close();
    }
  });
});
