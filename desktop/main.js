import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startServer } from '../src/server.js';
import { appInfo, isTrustedSender, normalizeFolderResult } from './ipc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

let mainWindow = null;
let serverInfo = null;
let trustedOrigin = null;

function assertTrusted(event) {
  const frameUrl = event?.senderFrame?.url ?? '';
  if (!isTrustedSender(frameUrl, trustedOrigin)) {
    throw new Error('拒绝来自非本地工作台的 IPC 请求。');
  }
}

function registerIpc() {
  ipcMain.handle('app:info', (event) => {
    assertTrusted(event);
    return appInfo({
      appVersion: pkg.version,
      electronVersion: process.versions.electron,
      chromeVersion: process.versions.chrome,
      nodeVersion: process.versions.node,
      platform: process.platform,
    });
  });

  ipcMain.handle('dialog:chooseFolder', async (event) => {
    assertTrusted(event);
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开 StartNight 项目文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return {
      canceled: result.canceled || !result.filePaths.length,
      path: normalizeFolderResult(result),
    };
  });

  ipcMain.handle('window:minimize', (event) => {
    assertTrusted(event);
    mainWindow?.minimize();
    return true;
  });

  ipcMain.handle('window:toggleMaximize', (event) => {
    assertTrusted(event);
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });

  ipcMain.handle('window:close', (event) => {
    assertTrusted(event);
    mainWindow?.close();
    return true;
  });
}

async function createWindow() {
  serverInfo = await startServer({ port: 0 });
  trustedOrigin = `http://127.0.0.1:${serverInfo.port}`;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    title: 'StartNight',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  await mainWindow.loadURL(`${trustedOrigin}/`);
}

app.whenReady().then(async () => {
  registerIpc();
  await createWindow();

  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) await createWindow();
  });
}).catch((err) => {
  console.error(`StartNight 桌面端启动失败：${err.message}`);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  try {
    serverInfo?.server?.close();
  } catch {
    // already closed
  }
});
