import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createServer } from '../src/server.js';
import { detectChromium } from '../src/core/environment/page-inspector.js';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin:0; }
  #menu { position:fixed; top:0; left:0; right:0; height:120px; background:#333; z-index:999; }
  #target { margin-top:20px; padding:16px 24px; }
</style></head><body>
  <div id="menu">菜单栏</div><button id="target">被盖住的按钮</button>
</body></html>`;

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function request(base, pathname, options = {}) {
  const response = await fetch(base + pathname, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-env-api-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  writeFileSync(path.join(root, 'web', 'page.html'), PAGE);
  return root;
}

test('U1 环境 API：能力、地址限制与真实观察', async (t) => {
  const root = makeRoot();
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const pageUrl = pathToFileURL(path.join(root, 'web', 'page.html')).href;
  const body = (extra) => JSON.stringify({ root, ...extra });

  try {
    const caps = await request(base, '/api/environment/capabilities');
    assert.equal(caps.response.status, 200);
    assert.equal(typeof caps.data.chromium.path, 'string');
    assert.equal(typeof caps.data.chromium.found, 'boolean');

    const external = await request(base, '/api/environment/observe', {
      method: 'POST',
      body: body({ url: 'https://example.com/' }),
    });
    assert.equal(external.response.status, 400);

    const outside = await request(base, '/api/environment/observe', {
      method: 'POST',
      body: body({ url: pathToFileURL(path.join(root, '..', 'nope.html')).href }),
    });
    assert.equal(outside.response.status, 400);

    const missing = await request(base, '/api/environment/observe', {
      method: 'POST',
      body: body({}),
    });
    assert.equal(missing.response.status, 400);

    if (!existsSync(detectChromium())) {
      t.diagnostic('无 Chromium，跳过真实观察');
      return;
    }
    const observed = await request(base, '/api/environment/observe', {
      method: 'POST',
      body: body({ url: pageUrl }),
    });
    assert.equal(observed.response.status, 200);
    assert.ok(observed.data.viewport.w > 0);
    assert.ok(observed.data.occlusions.length >= 1);
    assert.equal(observed.data.occlusions[0].actuallyBlocked, true);
    assert.match(observed.data.url, /^file:/);
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
