import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('ordinary chat streams directly through the selected provider without a project or retrieval', async () => {
  let capturedPrompt = null;
  const modelRouter = {
    route: () => ({ provider: 'deepseek', model: 'fixture-model' }),
    create: () => ({
      model: 'fixture-model',
      client: {
        async *generateStream(options) {
          capturedPrompt = options.prompt;
          yield { delta: '你好' };
          yield { delta: '，世界！' };
          yield { delta: '', usage: { inputTokens: 8, outputTokens: 4 } };
        },
      },
    }),
  };
  const server = createServer({ providerServices: { providerConfig: {}, modelRouter } });
  const port = await listen(server);
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/chat/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'hello', provider: 'deepseek', model: 'fixture-model',
        history: [{ role: 'user', content: '之前我们在聊 StarNight。' }] }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
    const stream = await response.text();
    const done = [...stream.matchAll(/event: done\ndata: (.+)\n\n/g)].pop();
    assert.ok(done);
    const result = JSON.parse(done[1]);
    assert.equal(result.chat, true);
    assert.equal(result.answer, '你好，世界！');
    assert.equal(result.model, 'fixture-model');
    assert.deepEqual(result.citations, []);
    assert.deepEqual(result.evidence, []);
    assert.equal(result.scope, undefined);
    assert.match(capturedPrompt.user, /hello/);
    assert.match(capturedPrompt.user, /之前我们在聊 StarNight/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('ordinary chat defaults to conversational UI with a centered, non-overlapping auto-growing composer', () => {
  const app = readFileSync(new URL('../renderer/src/App.tsx', import.meta.url), 'utf8');
  const styles = readFileSync(new URL('../renderer/src/styles/shell-v1.css', import.meta.url), 'utf8');
  assert.match(app, /useState<'chat' \| 'auto' \| 'file'>\('chat'\)/);
  assert.match(app, /requestChatStream\(payload/);
  assert.match(app, /mode === 'chat' \|\| !root \|\| quoteArg \? null : parseRemember\(text\)/);
  assert.match(app, /if \(root\) localStorage\.setItem\(\x60startnight\.since:/);
  assert.match(app, /<strong>StarNight<\/strong>/);
  assert.doesNotMatch(app, /<strong>StartNight<\/strong>/);
  assert.match(app, /is-chat-stage/);
  assert.match(app, /messages\.length === 0 && aiView === 'chat' \? ' is-home'/);
  assert.match(app, /input\.style\.height = 'auto'/);
  assert.match(styles, /center\.sn-main-col > \.sn-capsule-dock \{\s*position: relative/);
  assert.match(styles, /width: min\(920px, 100%\)/);
  assert.match(styles, /max-height: 220px/);
  assert.match(styles, /\.sn-capsule-dock\.is-home::before/);
  assert.match(styles, /\.center\.sn-main-col:has\(> \.sn-capsule-dock\.is-chat-stage\) > \.sn-canvas-card \{\s*display: none/s);
  assert.match(styles, /\.app\.sn-v1 \.drawer \{\s*z-index: 70/);
  assert.match(styles, /:has\(\.drawer\.open\).*sn-capsule-dock \{\s*visibility: hidden/s);
  assert.doesNotMatch(styles, /sn-capsule-dock \{\s*position: fixed/);
});
