import test from 'node:test';
import assert from 'node:assert/strict';

import { createServer } from '../src/server.js';
import {
  buildElementIntentPrompt,
  summarizePickedForMock,
} from '../src/core/environment/intent-prompt.js';

const PICKED = {
  selector: '#target',
  tag: 'button',
  id: 'target',
  className: 'primary',
  text: '这个按钮被菜单栏盖住',
  role: null,
  href: null,
  eventAttributes: { onclick: 'save()' },
  rect: { x: 10, y: 20, w: 120, h: 32 },
  viewport: { w: 1440, h: 900 },
  inViewport: true,
  style: { position: 'static', zIndex: null, display: 'block' },
  ancestors: [{ label: 'body', position: 'static', zIndex: null, display: 'block' }],
  coveredBy: { label: 'div#menu', tag: 'div', position: 'fixed', zIndex: 999 },
  outerHTML: '<button id="target" class="primary">这个按钮被菜单栏盖住</button>',
  pageUrl: 'file:///C:/project/web/page.html',
};

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function post(base, pathname, payload) {
  const response = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

test('U1 元素意图：Prompt 只包含元素事实，并标明不可信内容', () => {
  const prompt = buildElementIntentPrompt(PICKED, '这块 logo 位置不对，为什么？');
  assert.match(prompt.system, /不可信数据/);
  assert.match(prompt.system, /不要声称已经修改页面/);
  assert.match(prompt.user, /#target/);
  assert.match(prompt.user, /div#menu/);
  assert.match(prompt.user, /这块 logo 位置不对/);
  assert.match(prompt.user, /outerHTML/);
});

test('U1 元素意图：离线 Mock 只做事实摘要', () => {
  const text = summarizePickedForMock(PICKED);
  assert.match(text, /\[Mock\]/);
  assert.match(text, /#target/);
  assert.match(text, /div#menu/);
  assert.match(text, /只做事实摘要/);
});

test('U1 元素意图 API：Mock 返回摘要，缺参返回 400', async () => {
  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ok = await post(base, '/api/environment/intent', {
      provider: 'mock',
      picked: PICKED,
      instruction: '这是干什么的？',
    });
    assert.equal(ok.response.status, 200);
    assert.equal(ok.data.provider, 'mock');
    assert.equal(ok.data.degraded, true);
    assert.match(ok.data.answer, /#target/);
    assert.match(ok.data.answer, /div#menu/);

    const noInstruction = await post(base, '/api/environment/intent', {
      provider: 'mock',
      picked: PICKED,
    });
    assert.equal(noInstruction.response.status, 400);

    const noPicked = await post(base, '/api/environment/intent', {
      provider: 'mock',
      instruction: '这是干什么的？',
    });
    assert.equal(noPicked.response.status, 400);
  } finally {
    await close(server);
  }
});
