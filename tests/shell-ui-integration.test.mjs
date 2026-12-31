import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync(new URL('../renderer/src/App.tsx', import.meta.url), 'utf8');
const entry = fs.readFileSync(new URL('../renderer/src/main.tsx', import.meta.url), 'utf8');
const shellCss = fs.readFileSync(new URL('../renderer/src/styles/shell-v1.css', import.meta.url), 'utf8');

test('Shell v1 is wired into the existing workbench DOM', () => {
  assert.match(entry, /\.\/styles\/shell-v1\.css/);
  assert.match(app, /localStorage\.getItem\('startnight\.theme'\) \|\| 'light'/);
  assert.match(app, /<div className="app sn-v1">/);
  assert.match(app, /<main className="center sn-main-col"/);
  assert.match(app, /<section className="sn-canvas-card"/);
});

test('assistant composer is docked inside the main column, not the workspace side rail', () => {
  assert.match(app, /className=\{`sn-capsule-dock/);
  assert.match(app, /is-chat-stage/);
  assert.match(app, /is-home/);
  assert.match(app, /chat-panel sn-capsule/);
  assert.match(app, /<div className="sn-action-bar">/);
  assert.match(shellCss, /\.app\.sn-v1 \.center\.sn-main-col > \.sn-capsule-dock/);
  assert.match(shellCss, /\.app\.sn-v1 \.chat-panel\.sn-capsule/);
  assert.match(shellCss, /max-height: min\(38vh, 360px\)/);
});

test('legacy composer controls remain present and responsive shell styles are applied', () => {
  assert.match(app, /id="composerInput"/);
  assert.match(app, /id="sendBtn"/);
  assert.match(app, /setDrawerOpen\(true\)/);
  assert.match(shellCss, /\.sn-capsule \.composer textarea/);
  assert.match(shellCss, /\.app\.sn-v1 \.statusbar/);
});
