import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  loadProjectHistory,
  recordProjectOpen,
  removeRecentProject,
} from '../src/core/project-history.js';
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let body = {};
  try { body = await response.json(); } catch { /* no body */ }
  return { response, body };
}

test('项目历史：记录 lastRoot、最近项目顺序与移除，重启后可读', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-history-'));
  const first = path.join(dir, 'first');
  const second = path.join(dir, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const file = path.join(dir, 'projects.json');
  try {
    recordProjectOpen(first, 'First', file);
    recordProjectOpen(second, 'Second', file);
    const history = loadProjectHistory(file);
    assert.equal(history.lastRoot, second);
    assert.deepEqual(history.recent.map((item) => item.name), ['Second', 'First']);

    recordProjectOpen(first, 'First', file);
    const reordered = loadProjectHistory(file);
    assert.equal(reordered.lastRoot, first);
    assert.deepEqual(reordered.recent.map((item) => item.name), ['First', 'Second']);

    removeRecentProject(first, file);
    const afterRemove = loadProjectHistory(file);
    assert.equal(afterRemove.lastRoot, second);
    assert.deepEqual(afterRemove.recent.map((item) => item.name), ['Second']);

    assert.throws(
      () => recordProjectOpen(path.join(dir, 'missing'), 'Missing', file),
      /项目目录不存在/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('项目历史 API：可读取、记录、移除最近项目', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'startnight-history-home-'));
  const root = path.join(home, 'project');
  mkdirSync(root);
  const oldHome = process.env.STARTNIGHT_HOME;
  process.env.STARTNIGHT_HOME = home;
  const server = createServer({ watch: false });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const recorded = await requestJson(`${base}/api/projects/recent`, {
      method: 'POST',
      body: JSON.stringify({ root, name: 'My Project' }),
    });
    assert.equal(recorded.response.status, 200);
    assert.equal(recorded.body.lastRoot, root);
    assert.equal(recorded.body.recent[0].name, 'My Project');

    const listed = await requestJson(`${base}/api/projects/recent`);
    assert.equal(listed.response.status, 200);
    assert.equal(listed.body.lastRoot, root);
    assert.equal(listed.body.recent[0].root, root);

    const removed = await requestJson(`${base}/api/projects/recent`, {
      method: 'POST',
      body: JSON.stringify({ action: 'remove', root }),
    });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.body.lastRoot, null);
    assert.deepEqual(removed.body.recent, []);
  } finally {
    await close(server);
    if (oldHome === undefined) delete process.env.STARTNIGHT_HOME;
    else process.env.STARTNIGHT_HOME = oldHome;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
