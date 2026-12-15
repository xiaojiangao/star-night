import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { createServer } from '../src/server.js';
import { detectChromium } from '../src/core/environment/page-inspector.js';
import {
  FixProposalError,
  buildMockFixProposal,
  validateFixProposal,
} from '../src/core/environment/fix-proposal.js';
import {
  applyCssFix,
  applyPageFix,
  rollbackPageFix,
} from '../src/core/environment/page-fixer.js';
import {
  applyAndVerifyFix,
  resolvePageTarget,
} from '../src/core/environment-service.js';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin:0; font-family:sans-serif; }
  #menu { position:fixed; top:0; left:0; right:0; height:120px; background:#333; z-index:999; }
  #target { margin-top:20px; padding:16px 24px; }
</style></head><body>
  <div id="menu">菜单栏</div><button id="target">被盖住的按钮</button>
</body></html>`;

const PICKED = {
  selector: '#target',
  tag: 'button',
  id: 'target',
  text: '被盖住的按钮',
  rect: { x: 0, y: 20, w: 150, h: 50 },
  viewport: { w: 1440, h: 900 },
  inViewport: true,
  style: { position: 'static', zIndex: null, display: 'block' },
  coveredBy: { label: 'div#menu', tag: 'div', position: 'fixed', zIndex: 999 },
};

function makeRoot(page = PAGE) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-fix-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  writeFileSync(path.join(root, 'web', 'page.html'), page);
  return root;
}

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

test('修复提案：只允许同一元素、白名单属性与安全值', () => {
  const ok = validateFixProposal(PICKED, {
    selector: '#target',
    declarations: { position: 'relative', 'z-index': '10000' },
    reason: '提高层叠优先级',
  });
  assert.deepEqual(ok.declarations, { position: 'relative', 'z-index': '10000' });

  const rejects = (proposal, code) => assert.throws(
    () => validateFixProposal(PICKED, proposal),
    (err) => err instanceof FixProposalError && err.code === code,
  );
  rejects({ selector: '#other', declarations: { 'z-index': '1' } }, 'SELECTOR_MISMATCH');
  rejects({ selector: '#target', declarations: { background: 'red' } }, 'PROPERTY_NOT_ALLOWED');
  rejects({ selector: '#target', declarations: { 'z-index': '1; background:url(x)' } }, 'BAD_VALUE');
  rejects({ selector: '#target', declarations: { 'z-index': 'auto' } }, 'BAD_VALUE');
  rejects({
    selector: '#target',
    declarations: {
      position: 'relative', 'z-index': '1', top: '0px', right: '0px',
      bottom: '0px', left: '0px', inset: '0px', margin: '0px',
      padding: '0px', width: '10px', height: '10px',
    },
  }, 'TOO_MANY_DECLARATIONS');
});

test('修复提案：Mock 只对遮挡给启发式，其他问题如实拒绝', () => {
  const proposal = buildMockFixProposal(PICKED);
  assert.equal(proposal.selector, '#target');
  assert.equal(proposal.declarations.position, 'relative');
  assert.equal(proposal.declarations['z-index'], '10000');

  assert.throws(
    () => buildMockFixProposal({ ...PICKED, coveredBy: null }),
    (err) => err instanceof FixProposalError && err.code === 'NO_MOCK_HEURISTIC',
  );
});

test('页面修复：插入带标记的 style，先备份，撤销后内容完全还原', () => {
  const root = makeRoot();
  const file = path.join(root, 'web', 'page.html');
  const original = readFileSync(file, 'utf8');
  try {
    const applied = applyPageFix({
      root,
      file,
      proposal: {
        selector: '#target',
        declarations: { position: 'relative', 'z-index': '10000' },
        reason: 'test',
      },
    });
    const patched = readFileSync(file, 'utf8');
    assert.match(patched, /data-sn-fix="sn-fix-/);
    assert.match(patched, /#target \{/);
    assert.match(patched, /z-index: 10000;/);
    assert.ok(existsSync(applied.backupPath), '备份必须存在');
    assert.equal(readFileSync(applied.backupPath, 'utf8'), original);

    const rolled = rollbackPageFix({ root, file, backupPath: applied.backupPath });
    assert.equal(rolled.restored, true);
    assert.equal(readFileSync(file, 'utf8'), original);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function trySymlink(t, target, link) {
  try {
    symlinkSync(target, link, 'file');
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
      t.skip(`当前环境不能创建符号链接：${error.code}`);
      return false;
    }
    throw error;
  }
}

function trySymlinkDir(t, target, link) {
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) {
      t.skip(`当前环境不能创建目录符号链接：${error.code}`);
      return false;
    }
    throw error;
  }
}

test('CSS 修复：项目内普通 CSS 允许修改，备份与回滚正常', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-normal-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const cssFile = path.join(root, 'web', 'style.css');
  const original = '#target {\n  color: red;\n}\n';
  writeFileSync(cssFile, original);
  try {
    const result = applyCssFix({
      root,
      cssFile,
      proposal: { selector: '#target', declarations: { 'z-index': '10000' } },
    });
    assert.equal(result.mode, 'merged');
    assert.equal(readFileSync(result.backupPath, 'utf8'), original);
    const patched = readFileSync(cssFile, 'utf8');
    assert.match(patched, /color:\s*red;/);
    assert.match(patched, /z-index:\s*10000;/);
    rollbackPageFix({ root, file: cssFile, backupPath: result.backupPath });
    assert.equal(readFileSync(cssFile, 'utf8'), original);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CSS 修复：拒绝指向项目外部的 CSS 符号链接', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-link-'));
  const outsideRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-outside-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const outside = path.join(outsideRoot, 'outside.css');
  writeFileSync(outside, '#target { color: blue; }\n');
  const link = path.join(root, 'web', 'link.css');
  try {
    if (!trySymlink(t, outside, link)) return;
    assert.throws(
      () => applyCssFix({
        root,
        cssFile: link,
        proposal: { selector: '#target', declarations: { 'z-index': '10000' } },
      }),
      (error) => error instanceof FixProposalError && error.code === 'OUTSIDE_PROJECT',
    );
    assert.equal(readFileSync(outside, 'utf8'), '#target { color: blue; }\n');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('页面修复：拒绝指向项目外部的 HTML 符号链接', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-html-link-'));
  const outsideRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-html-outside-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const outside = path.join(outsideRoot, 'page.html');
  const outsideHtml = PAGE;
  writeFileSync(outside, outsideHtml);
  const link = path.join(root, 'web', 'page.html');
  try {
    if (!trySymlink(t, outside, link)) return;
    assert.throws(
      () => applyPageFix({
        root,
        file: link,
        proposal: {
          selector: '#target',
          declarations: { position: 'relative', 'z-index': '10000' },
        },
      }),
      (error) => error instanceof FixProposalError && error.code === 'OUTSIDE_PROJECT',
    );
    assert.throws(
      () => resolvePageTarget(pathToFileURL(link).href, root),
      (error) => error.code === 'URL_OUTSIDE_PROJECT',
    );
    assert.equal(readFileSync(outside, 'utf8'), outsideHtml);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('回滚：拒绝指向项目外部的备份符号链接', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-backup-link-'));
  const outsideRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-backup-outside-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const page = path.join(root, 'web', 'page.html');
  writeFileSync(page, PAGE);
  const outside = path.join(outsideRoot, 'page.html');
  writeFileSync(outside, 'OUTSIDE');
  const backupDir = path.join(root, '.startnight', 'environment', 'backups', 'fake');
  mkdirSync(backupDir, { recursive: true });
  const backupLink = path.join(backupDir, 'page.html');
  try {
    if (!trySymlink(t, outside, backupLink)) return;
    assert.throws(
      () => rollbackPageFix({ root, file: page, backupPath: backupLink }),
      (error) => error instanceof FixProposalError && error.code === 'BAD_BACKUP',
    );
    assert.equal(readFileSync(page, 'utf8'), PAGE);
    assert.equal(readFileSync(outside, 'utf8'), 'OUTSIDE');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('回滚：拒绝 backups 目录符号链接指向项目外部', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-backups-dir-link-'));
  const outsideRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-backups-dir-outside-'));
  const page = path.join(root, 'web', 'page.html');
  mkdirSync(path.join(root, 'web'), { recursive: true });
  writeFileSync(page, PAGE);
  const outsideBackups = path.join(outsideRoot, 'backups');
  mkdirSync(outsideBackups, { recursive: true });
  const outsideBackupFile = path.join(outsideBackups, 'page.html');
  writeFileSync(outsideBackupFile, 'OUTSIDE BACKUP');
  const environmentDir = path.join(root, '.startnight', 'environment');
  mkdirSync(environmentDir, { recursive: true });
  const backupsLink = path.join(environmentDir, 'backups');
  try {
    if (!trySymlinkDir(t, outsideBackups, backupsLink)) return;
    const backupPath = path.join(backupsLink, 'page.html');
    assert.throws(
      () => rollbackPageFix({ root, file: page, backupPath }),
      (error) => error instanceof FixProposalError && error.code === 'BAD_BACKUP',
    );
    assert.equal(readFileSync(page, 'utf8'), PAGE);
    assert.equal(readFileSync(outsideBackupFile, 'utf8'), 'OUTSIDE BACKUP');
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(outsideRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CSS 修复：单行与压缩 CSS 合并声明并保留其他规则', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-min-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const cssFile = path.join(root, 'web', 'style.css');
  const original = '#menu{position:fixed;z-index:999}#target{margin:0;padding:1px;padding:2px !important}#other{color:green}';
  writeFileSync(cssFile, original);
  try {
    const result = applyCssFix({
      root,
      cssFile,
      proposal: {
        selector: '#target',
        declarations: { 'z-index': '10000', padding: '8px' },
      },
    });
    assert.equal(result.mode, 'merged');
    const patched = readFileSync(cssFile, 'utf8');
    assert.ok(patched.includes('#menu{position:fixed;z-index:999}'));
    assert.ok(patched.includes('#other{color:green}'));
    assert.match(patched, /#target\{[^}]*margin:0/);
    assert.match(patched, /#target\{[^}]*z-index:\s*10000/);
    assert.doesNotMatch(patched, /padding:\s*1px/);
    assert.doesNotMatch(patched, /padding:\s*2px/);
    assert.match(patched, /padding:\s*8px/);
    assert.match(patched, /padding:\s*8px\s*!important/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CSS 修复：多行 CSS 保留 !important 与已有声明', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-multi-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const cssFile = path.join(root, 'web', 'style.css');
  writeFileSync(cssFile, [
    '#target {',
    '  position: static;',
    '  z-index: 1 !important;',
    '  color: red;',
    '  z-index: 2;',
    '}',
    '',
  ].join('\n'));
  try {
    applyCssFix({
      root,
      cssFile,
      proposal: {
        selector: '#target',
        declarations: { position: 'relative', 'z-index': '10000' },
      },
    });
    const patched = readFileSync(cssFile, 'utf8');
    assert.match(patched, /position:\s*relative;/);
    assert.match(patched, /z-index:\s*10000\s*!important;/);
    assert.match(patched, /z-index:\s*10000;/);
    assert.match(patched, /color:\s*red;/);
    assert.doesNotMatch(patched, /z-index:\s*1\b/);
    assert.doesNotMatch(patched, /z-index:\s*2\b/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CSS 修复：不破坏注释、字符串和其他声明', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-comments-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const cssFile = path.join(root, 'web', 'style.css');
  const original = '/* keep } ; */ #target { content: "a;b}"; color: red; }';
  writeFileSync(cssFile, original);
  try {
    applyCssFix({
      root,
      cssFile,
      proposal: { selector: '#target', declarations: { 'z-index': '10000' } },
    });
    const patched = readFileSync(cssFile, 'utf8');
    assert.ok(patched.includes('/* keep } ; */'));
    assert.ok(patched.includes('content: "a;b}"'));
    assert.match(patched, /color:\s*red;/);
    assert.match(patched, /z-index:\s*10000/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CSS 修复：无法安全解析的 CSS 拒绝写入', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-bad-'));
  mkdirSync(path.join(root, 'web'), { recursive: true });
  const cssFile = path.join(root, 'web', 'style.css');
  const original = '#target { color: red;';
  writeFileSync(cssFile, original);
  try {
    assert.throws(
      () => applyCssFix({
        root,
        cssFile,
        proposal: { selector: '#target', declarations: { 'z-index': '10000' } },
      }),
      (error) => error instanceof FixProposalError && error.code === 'CSS_PARSE_FAILED',
    );
    assert.equal(readFileSync(cssFile, 'utf8'), original);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test(
  '页面修复闭环：应用后重新观察，判定 fixed，并可撤销',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = makeRoot();
    const file = path.join(root, 'web', 'page.html');
    const original = readFileSync(file, 'utf8');
    try {
      const result = await applyAndVerifyFix({
        root,
        url: pathToFileURL(file).href,
        before: PICKED,
        proposal: {
          selector: '#target',
          declarations: { position: 'relative', 'z-index': '10000' },
          reason: 'test',
        },
      });
      assert.equal(result.applied, true);
      assert.equal(result.verdict, 'fixed');
      assert.equal(result.after.found, true);
      assert.equal(result.after.coveredBy, null);
      assert.ok(existsSync(result.backupPath));

      rollbackPageFix({ root, file, backupPath: result.backupPath });
      assert.equal(readFileSync(file, 'utf8'), original);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  '页面修复：命中外部 CSS 时写回 CSS 文件，并保留原有声明',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-css-fix-'));
    mkdirSync(path.join(root, 'web'), { recursive: true });
    const pageFile = path.join(root, 'web', 'page.html');
    const cssFile = path.join(root, 'web', 'style.css');
    writeFileSync(pageFile, '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head>'
      + '<body><div id="menu">菜单栏</div><button id="target">被盖住的按钮</button></body></html>');
    writeFileSync(cssFile, [
      'body { margin: 0; }',
      '#menu { position: fixed; top: 0; left: 0; right: 0; height: 120px; background: #333; z-index: 999; }',
      '#target { margin-top: 20px; padding: 16px 24px; }',
      '',
    ].join('\n'));
    const cssOriginal = readFileSync(cssFile, 'utf8');
    const pageOriginal = readFileSync(pageFile, 'utf8');
    try {
      const result = await applyAndVerifyFix({
        root,
        url: pathToFileURL(pageFile).href,
        before: {
          ...PICKED,
          matchedStyles: {
            found: true,
            rules: [{
              selector: '#target',
              sourceURL: pathToFileURL(cssFile).href,
              properties: [{ name: 'padding', value: '16px 24px', important: false, disabled: false }],
            }],
          },
        },
        proposal: {
          selector: '#target',
          declarations: { position: 'relative', 'z-index': '10000' },
          reason: 'test css target',
        },
      });
      assert.equal(result.applyTarget.kind, 'css');
      assert.equal(result.verdict, 'fixed');
      const patched = readFileSync(cssFile, 'utf8');
      assert.match(patched, /z-index: 10000;/);
      assert.match(patched, /padding: 16px 24px;/, '原有声明必须保留');
      assert.equal(readFileSync(pageFile, 'utf8').includes('data-sn-fix='), false);

      rollbackPageFix({ root, file: cssFile, backupPath: result.backupPath });
      assert.equal(readFileSync(cssFile, 'utf8'), cssOriginal);
      assert.equal(readFileSync(pageFile, 'utf8'), pageOriginal);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);

test(
  '修复 API：提案、授权强制、应用验证与撤销',
  { skip: !existsSync(detectChromium()) && '无 Chromium' },
  async () => {
    const root = makeRoot();
    const file = path.join(root, 'web', 'page.html');
    const pageUrl = pathToFileURL(file).href;
    const original = readFileSync(file, 'utf8');
    const server = createServer();
    const port = await listen(server);
    const base = `http://127.0.0.1:${port}`;
    try {
      const proposed = await post(base, '/api/environment/propose', {
        provider: 'mock',
        picked: PICKED,
        instruction: '修一下遮挡',
      });
      assert.equal(proposed.response.status, 200);
      assert.equal(proposed.data.proposal.declarations['z-index'], '10000');

      const denied = await post(base, '/api/environment/apply', {
        root,
        url: pageUrl,
        before: PICKED,
        proposal: proposed.data.proposal,
      });
      assert.equal(denied.response.status, 403);
      assert.equal(readFileSync(file, 'utf8'), original, '未授权时不能写文件');

      const applied = await post(base, '/api/environment/apply', {
        root,
        url: pageUrl,
        before: PICKED,
        proposal: proposed.data.proposal,
        authorized: true,
      });
      assert.equal(applied.response.status, 200);
      assert.equal(applied.data.verdict, 'fixed');
      assert.match(readFileSync(file, 'utf8'), /data-sn-fix=/);

      const rolled = await post(base, '/api/environment/rollback', {
        root,
        file,
        backupPath: applied.data.backupPath,
      });
      assert.equal(rolled.response.status, 200);
      assert.equal(readFileSync(file, 'utf8'), original);
    } finally {
      await close(server);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  },
);
