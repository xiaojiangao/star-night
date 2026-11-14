import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appInfo,
  isTrustedSender,
  normalizeFolderResult,
  selectionFromClipboard,
} from '../desktop/ipc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('全局划词：剪贴板文本归一化与长度上限', () => {
  assert.equal(selectionFromClipboard('  hello  '), 'hello');
  const crlf = 'a' + String.fromCharCode(13) + String.fromCharCode(10) + 'b';
  const lf = 'a' + String.fromCharCode(10) + 'b';
  assert.equal(selectionFromClipboard(crlf), lf);
  assert.equal(selectionFromClipboard('   '), null);
  assert.equal(selectionFromClipboard('x'.repeat(20), { maxChars: 10 }).length, 10);
});

test('Electron IPC 辅助：文件夹选择归一化与非法路径拒绝', () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'startnight-desktop-'));
  try {
    assert.equal(normalizeFolderResult({ canceled: true, filePaths: [] }), null);
    assert.equal(normalizeFolderResult({ canceled: false, filePaths: [] }), null);
    assert.equal(normalizeFolderResult(null), null);
    assert.equal(normalizeFolderResult({ canceled: false, filePaths: [temp] }), temp);
    assert.throws(
      () => normalizeFolderResult({ canceled: false, filePaths: [path.join(temp, 'missing')] }),
      /文件夹不存在/,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('Electron IPC 辅助：应用信息与来源校验', () => {
  const info = appInfo({
    appVersion: '0.1.0',
    electronVersion: '33.4.11',
    chromeVersion: '130.0.0.0',
    nodeVersion: '22.0.0',
    platform: 'win32',
  });
  assert.deepEqual(info, {
    name: 'StartNight',
    appVersion: '0.1.0',
    electronVersion: '33.4.11',
    chromeVersion: '130.0.0.0',
    nodeVersion: '22.0.0',
    platform: 'win32',
    isDesktop: true,
  });

  const origin = 'http://127.0.0.1:4173';
  assert.equal(isTrustedSender('http://127.0.0.1:4173/', origin), true);
  assert.equal(isTrustedSender('http://127.0.0.1:4174/', origin), false);
  assert.equal(isTrustedSender('https://example.com/', origin), false);
  assert.equal(isTrustedSender('', origin), false);
});

test('Electron 外壳具备隔离、最小 preload 与 typed IPC 声明', () => {
  const main = readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');
  const preload = readFileSync(path.join(root, 'desktop', 'preload.cjs'), 'utf8');
  const types = readFileSync(path.join(root, 'desktop', 'ipc.d.ts'), 'utf8');

  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /ipcMain\.handle\('app:info'/);
  assert.match(main, /ipcMain\.handle\('dialog:chooseFolder'/);
  assert.match(main, /ipcMain\.handle\('window:minimize'/);
  assert.match(main, /ipcMain\.handle\('window:toggleMaximize'/);
  assert.match(main, /ipcMain\.handle\('window:close'/);
  assert.match(main, /assertTrusted/);
  assert.match(main, /Menu\.setApplicationMenu/);
  assert.match(main, /requestSingleInstanceLock/);
  assert.match(main, /webContents\.send\('menu:action'/);
  assert.match(main, /globalShortcut\.register\('CommandOrControl\+Shift\+Space'/);
  assert.match(main, /global:selection/);

  assert.match(preload, /contextBridge\.exposeInMainWorld\('startnight'/);
  assert.match(preload, /ipcRenderer\.on\('menu:action'/);
  assert.match(preload, /ipcRenderer\.on\('global:selection'/);
  assert.match(preload, /chooseFolder: \(\) => ipcRenderer\.invoke\('dialog:chooseFolder'\)/);
  assert.match(preload, /minimize: \(\) => ipcRenderer\.invoke\('window:minimize'\)/);
  assert.doesNotMatch(preload, /require\('node:fs'\)/);
  assert.doesNotMatch(preload, /ipcRenderer\.on\(['"](?!menu:action|global:selection)/);

  assert.match(types, /interface StartNightBridge/);
  assert.match(types, /chooseFolder\(\): Promise<ChooseFolderResult>/);
  assert.match(types, /minimize\(\): Promise<boolean>/);
  assert.ok(existsSync(path.join(root, 'desktop', 'ipc.d.ts')));
});
