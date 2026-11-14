import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createEmbedder } from '../src/core/embedding.js';
import { indexProject } from '../src/core/indexer.js';
import { searchAsync } from '../src/core/retrieval.js';

test('M1：Ollama embedding Provider 请求格式与归一化', async () => {
  let captured = null;
  const embedder = createEmbedder({
    provider: 'ollama',
    model: 'bge-m3',
    baseUrl: 'http://127.0.0.1:11434/',
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        embeddings: [[3, 4], [0, 2]],
      }), { status: 200 });
    },
  });
  const vectors = await embedder.embedMany(['支付回调', '重试']);
  assert.equal(captured.url, 'http://127.0.0.1:11434/api/embed');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.model, 'bge-m3');
  assert.deepEqual(body.input, ['支付回调', '重试']);
  assert.equal(embedder.model, 'ollama:bge-m3');
  assert.ok(Math.abs(vectors[0][0] - 0.6) < 1e-6);
  assert.ok(Math.abs(vectors[0][1] - 0.8) < 1e-6);
});

test('M1：启用向量模型后，无 FTS 命中也能按语义召回', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-semantic-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'apple.md'), '# 苹果\n\n苹果是一种水果，适合做甜点。\n');
  writeFileSync(path.join(root, 'docs', 'banana.md'), '# 香蕉\n\n香蕉是一种水果，适合运动后吃。\n');
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const embedder = {
      provider: 'test',
      model: 'test-v1',
      dim: 2,
      batchSize: 8,
      async embedMany(texts) {
        return texts.map((text) => {
          if (String(text).includes('下午茶')) return [1, 0];
          if (String(text).includes('苹果')) return [1, 0];
          if (String(text).includes('香蕉')) return [0, 1];
          return [0.5, 0.5];
        });
      },
    };
    const evidence = await searchAsync(project.db, {
      query: '下午茶',
      projectId: project.projectId,
      embedder,
      limit: 3,
    });
    assert.ok(evidence.length >= 1);
    assert.equal(evidence[0].file, 'docs/apple.md');
    assert.ok(evidence[0].vectorScore > 0.9);
    assert.equal(
      project.db.prepare(
        "SELECT COUNT(*) AS count FROM chunk_vectors WHERE model = 'test-v1'",
      ).get().count > 0,
      true,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
