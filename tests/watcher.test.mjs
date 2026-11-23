import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isIgnoredRelPath } from '../src/core/indexer.js';
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function waitFor(fn, timeout = 15000, interval = 100) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('等待超时');
}

test('文件监听路径过滤：忽略隐藏目录、依赖目录与编辑器临时文件', () => {
  assert.equal(isIgnoredRelPath('.startnight/startnight.db'), true);
  assert.equal(isIgnoredRelPath('.git/config'), true);
  assert.equal(isIgnoredRelPath('node_modules/pkg/index.js'), true);
  assert.equal(isIgnoredRelPath('docs/a.md.swp'), true);
  assert.equal(isIgnoredRelPath('docs/a.md~'), true);
  assert.equal(isIgnoredRelPath('docs/guide.md'), false);
  assert.equal(isIgnoredRelPath('src/main.js'), false);
});

test('文件改动自动触发后台增量索引，忽略无关文件', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-watch-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'base.md'), '# 基础\n\nBASE_TOKEN 初始内容。\n');

  const server = createServer({ watch: true, watchDebounceMs: 150 });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const qs = `root=${encodeURIComponent(root)}`;

  try {
    // First status opens the project and starts the watcher.
    const status = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(status.response.status, 200);
    assert.equal(status.data.counts.files, 0);
    await new Promise((resolve) => setTimeout(resolve, 400));

    writeFileSync(
      path.join(root, 'docs', 'new.md'),
      '# 新文件\n\nUNIQUE_WATCH_TOKEN 只在这个文件里。\n',
    );

    const job = await waitFor(async () => {
      const { data } = await requestJson(`${base}/api/index/status?${qs}`);
      return data.job?.state === 'done' ? data.job : null;
    }, 15000, 150);

    assert.equal(job.state, 'done');
    assert.equal(job.stats.files, 2);
    assert.equal(job.stats.errors, 0);

    const after = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(after.data.counts.files, 2);
    assert.equal(after.data.latestJob.state, 'done');

    const asked = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: 'UNIQUE_WATCH_TOKEN 出现在哪里？',
        provider: 'mock',
      }),
    });
    assert.equal(asked.response.status, 200);
    assert.equal(asked.data.verification.status, 'verified');
    assert.match(asked.data.answer, /docs\/new\.md/);

    // Tooling noise must not trigger another job.
    const beforeNoise = after.data.latestJob.id;
    mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules', 'ignored.js'), 'IGNORED_TOKEN');
    writeFileSync(path.join(root, '.hidden.md'), 'HIDDEN_TOKEN');
    await new Promise((resolve) => setTimeout(resolve, 700));

    const noise = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(noise.data.latestJob.id, beforeNoise);
    assert.equal(noise.data.counts.files, 2);

    // Unsupported files are visible; adding one must trigger an index pass
    // that creates a skipped row with a reason.
    writeFileSync(path.join(root, 'docs', 'unsupported.rtf'), '{\\rtf1\\ansi RTF}');
    const watched = await waitFor(async () => {
      const { data } = await requestJson(`${base}/api/status?${qs}`);
      return data.latestJob?.id !== beforeNoise && data.latestJob?.state === 'done'
        ? data
        : null;
    }, 15000, 150);
    assert.equal(watched.counts.files, 3);
    const skipped = (watched.files || []).find((file) => file.rel_path === 'docs/unsupported.rtf');
    assert.ok(skipped);
    assert.equal(skipped.index_status, 'skipped');
    assert.match(skipped.index_error, /不支持 \.rtf/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});
