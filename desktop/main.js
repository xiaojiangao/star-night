import {
  app, BrowserWindow, Menu, clipboard, dialog, globalShortcut, ipcMain,
} from 'electron';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startServer } from '../src/server.js';
import { loadProjectHistory } from '../src/core/project-history.js';
import {
  appInfo,
  isTrustedSender,
  normalizeFolderResult,
  selectionFromClipboard,
} from './ipc.js';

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

function sendMenuAction(action) {
  mainWindow?.webContents.send('menu:action', action);
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开项目…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('open-project'),
        },
        {
          label: '更新索引',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => sendMenuAction('update-index'),
        },
        { type: 'separator' },
        { role: 'reload', label: '重新加载' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '命令面板', accelerator: 'CmdOrCtrl+K', click: () => sendMenuAction('open-palette') },
        { label: '新会话', accelerator: 'CmdOrCtrl+N', click: () => sendMenuAction('new-chat') },
        { label: '切换主题', accelerator: 'CmdOrCtrl+Shift+L', click: () => sendMenuAction('toggle-theme') },
        { label: '任务队列', accelerator: 'CmdOrCtrl+Shift+T', click: () => sendMenuAction('open-drawer') },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 StartNight',
          click: () => dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'StartNight',
            message: `StartNight ${pkg.version}`,
            detail: `Electron ${process.versions.electron} · Node ${process.versions.node}\n本地优先、证据优先的 AI 工作台`,
          }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  // Never use the install directory (process.cwd()) as the default project:
  // scanning the packaged app would hash hundreds of MB of binaries on first
  // launch. Use a dedicated empty workspace until the user opens a project.
  const history = loadProjectHistory();
  const defaultRoot = process.env.STARTNIGHT_PROJECT_ROOT
    || history.lastRoot
    || path.join(app.getPath('documents'), 'StartNight');
  mkdirSync(defaultRoot, { recursive: true });
  // A stable origin keeps localStorage (theme/provider/recent UI state) across
  // launches. Fall back to an ephemeral port only if the port is occupied.
  const preferredPort = Number(process.env.STARTNIGHT_DESKTOP_PORT) || 43117;
  try {
    serverInfo = await startServer({ port: preferredPort, root: defaultRoot });
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err;
    serverInfo = await startServer({ port: 0, root: defaultRoot });
  }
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
  buildMenu();

  await mainWindow.loadURL(`${trustedOrigin}/`);

  // Global selection: after copying text in any application, this shortcut
  // brings StartNight forward with the clipboard as the selection. It never
  // reads the screen or injects into other apps; the OS clipboard is the
  // explicit hand-off point.
  const shortcutOk = globalShortcut.register('CommandOrControl+Shift+Space', () => {
    const selection = selectionFromClipboard(clipboard.readText());
    if (!selection) {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('global:selection', {
          text: '',
          error: '剪贴板没有可用的文本。先在其他应用复制选中内容。',
        });
      }
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send('global:selection', { text: selection });
    }
  });
  if (!shortcutOk) {
    console.warn('全局划词快捷键注册失败（可能被其他应用占用）。');
  }
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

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
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  globalShortcut.unregisterAll();
  try {
    serverInfo?.server?.close();
  } catch {
    // already closed
  }
});
