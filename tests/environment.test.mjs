import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { PageInspector, detectChromium } from '../src/core/environment/page-inspector.js';
import {
  EnvironmentError,
  injectPicker,
  observePage,
  pickElement,
  readPick,
  resolvePageTarget,
} from '../src/core/environment-service.js';

const OCCLUDED_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin:0; font-family:sans-serif; }
  #menu { position:fixed; top:0; left:0; right:0; height:120px; background:#333; z-index:999; }
  #target { margin-top:20px; padding:16px 24px; font-size:16px; }
</style></head><body>
  <div id="menu">菜单栏</div>
  <button id="target">这个按钮被菜单栏盖住</button>
</body></html>`;

function makeRoot(pageHtml = OCCLUDED_PAGE) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-env-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  writeFileSync(path.join(root, 'web', 'page.html'), pageHtml);
  return root;
}

function assertCode(fn, code) {
  assert.throws(fn, (err) => err instanceof EnvironmentError && err.code === code);
}

test('U1 环境感知：只允许项目内文件与本机页面', () => {
  const root = makeRoot();
  try {
    const inside = resolvePageTarget(pathToFileURL(path.join(root, 'web', 'page.html')).href, root);
    assert.equal(inside.kind, 'file');
    assert.match(inside.url, /^file:/);

    assertCode(
      () => resolvePageTarget(pathToFileURL(path.join(root, '..', 'outside.html')).href, root),
      'URL_OUTSIDE_PROJECT',
    );
    assert.equal(resolvePageTarget('http://localhost:4173/', root).kind, 'http');
    assert.equal(resolvePageTarget('http://127.0.0.1:8080/x', root).kind, 'http');
    assertCode(() => resolvePageTarget('https://example.com/', root), 'URL_NOT_LOCAL');
    assertCode(() => resolvePageTarget('https://user:pass@localhost/', root), 'URL_CREDENTIALS');
    assertCode(() => resolvePageTarget('ftp://localhost/x', root), 'URL_SCHEME');
    assertCode(() => resolvePageTarget('', root), 'URL_REQUIRED');
    assertCode(() => resolvePageTarget('not a url', root), 'URL_INVALID');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test(
  'U1 环境感知：真实页面审计能抓出遮挡，且用完关闭浏览器',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = makeRoot();
    try {
      const result = await observePage({
        root,
        url: pathToFileURL(path.join(root, 'web', 'page.html')).href,
      });
      assert.ok(result.viewport.w > 0 && result.viewport.h > 0);
      assert.ok(result.counts.elements > 0);
      assert.ok(result.occlusions.length >= 1, '应检出菜单栏遮挡按钮');
      const hit = result.occlusions[0];
      assert.match(hit.blocker, /#menu/);
      assert.match(hit.target, /#target/);
      assert.equal(hit.actuallyBlocked, true);
      assert.match(result.source, /DOM/);
      assert.ok(result.durationMs >= 0);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  'U1 元素指认：右键返回身份、几何、祖先链和被谁盖住',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = makeRoot();
    const inspector = new PageInspector({ headless: true });
    try {
      await inspector.launch();
      await inspector.goto(pathToFileURL(path.join(root, 'web', 'page.html')).href);
      assert.ok(['ready', 'already'].includes(await injectPicker(inspector)));

      await inspector.evaluate(`(() => {
        const el = document.querySelector('#target');
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5,
        }));
        return true;
      })()`);

      let picked = null;
      // 并行跑测试时浏览器启动会变慢，给足 15s。
      for (let i = 0; i < 150 && !picked; i += 1) {
        picked = await readPick(inspector);
        if (!picked) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(picked, '应在超时前拿到指认结果');
      assert.equal(picked.tag, 'button');
      assert.match(picked.selector, /#target/);
      assert.equal(picked.inViewport, true);
      assert.ok(picked.coveredBy, '应识别出遮挡者');
      assert.match(picked.coveredBy.label, /#menu/);
      assert.ok(picked.ancestors.some((item) => /body/.test(item.label)));
      assert.equal(typeof picked.outerHTML, 'string');
    } finally {
      await inspector.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  'U1 元素指认：能定位元素命中的外部 CSS 规则与源文件',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-'));
    mkdirSync(path.join(root, 'web'), { recursive: true });
    writeFileSync(path.join(root, 'web', 'page.html'), `<!doctype html><html><head>
<link rel="stylesheet" href="style.css">
</head><body><button id="target">按钮</button></body></html>`);
    writeFileSync(path.join(root, 'web', 'style.css'), '#target { padding: 4px; color: red; }\n');
    const inspector = new PageInspector({ headless: true });
    try {
      await inspector.launch();
      await inspector.goto(pathToFileURL(path.join(root, 'web', 'page.html')).href);
      const matched = await inspector.matchedStyles('#target');
      assert.equal(matched.found, true);
      const rule = matched.rules.find((item) => /style\.css$/.test(item.sourceURL || ''));
      assert.ok(rule, '应返回 style.css 的源地址');
      assert.match(rule.selector, /#target/);
      assert.ok(rule.properties.some((item) => item.name === 'padding' && item.value === '4px'));

      const missing = await inspector.matchedStyles('#missing');
      assert.equal(missing.found, false);
    } finally {
      await inspector.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test('U1 元素指认：外部地址在启动浏览器前就被拒绝', async () => {
  const root = makeRoot();
  try {
    await assert.rejects(
      () => pickElement({ root, url: 'https://example.com/' }),
      (err) => err instanceof EnvironmentError && err.code === 'URL_NOT_LOCAL',
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
