import {
  app, BrowserWindow, Menu, clipboard, dialog, globalShortcut, ipcMain, safeStorage,
} from 'electron';
import {
  existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startServer } from '../src/server.js';
import { loadProjectHistory } from '../src/core/project-history.js';
import { createUpdateService } from '../src/core/update-service.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';
import {
  findPendingTransaction,
  findRecoveryRequiredTransaction,
} from '../src/updater.js';
import {
  installDownloadedUpdate,
  launchInterruptedRecovery,
  loadUpdateConfiguration,
  updaterPaths,
} from './update-controller.js';
import {
  appInfo,
  isTrustedSender,
  normalizeFolderResult,
  selectionFromClipboard,
} from './ipc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

let mainWindow = null;
let processInstanceId = null;
let serverInfo = null;
let trustedOrigin = null;
let installLockStore = null;
let installLockOwner = null;
let installLockDir = null;

function assertTrusted(event) {
  const frameUrl = event?.senderFrame?.url ?? '';
  if (!isTrustedSender(frameUrl, trustedOrigin)) {
    throw new Error('拒绝来自非本地工作台的 IPC 请求。');
  }
}

function createSafeStorageBackend() {
  return {
    id: 'electron-safe-storage',
    available() {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt(value) {
      if (!this.available()) {
        throw new Error('safeStorage 不可用，拒绝保存凭据。');
      }
      const encrypted = safeStorage.encryptString(String(value));
      return {
        v: 2,
        backend: 'electron-safe-storage',
        data: encrypted.toString('base64'),
      };
    },
    decrypt(encrypted) {
      if (!this.available()) {
        throw new Error('safeStorage 不可用，无法解密凭据。');
      }
      if (encrypted?.backend !== 'electron-safe-storage' || typeof encrypted.data !== 'string') {
        throw new Error('不支持的凭据密文格式。');
      }
      return safeStorage.decryptString(Buffer.from(encrypted.data, 'base64'));
    },
  };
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
          label: '检查更新…',
          click: () => { checkForUpdatesInteractive(); },
        },
        { type: 'separator' },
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
    serverInfo = await startServer({
      port: preferredPort,
      root: defaultRoot,
      processInstanceId,
      singleInstanceOwned: true,
      secretBackend: createSafeStorageBackend(),
      migrateLegacy: true,
    });
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err;
    serverInfo = await startServer({
      port: 0,
      root: defaultRoot,
      processInstanceId,
      singleInstanceOwned: true,
      secretBackend: createSafeStorageBackend(),
      migrateLegacy: true,
    });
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

function localAppDataDir() {
  return process.env.LOCALAPPDATA || app.getPath('appData');
}

function updaterInstallContext() {
  const installDir = path.dirname(app.getPath('exe'));
  const paths = updaterPaths({
    appDataDir: localAppDataDir(),
    installDir,
  });
  return {
    ...paths,
    runtimeSourceRoot: app.isPackaged
      ? path.join(process.resourcesPath, 'app')
      : path.resolve(__dirname, '..'),
    configFile: process.env.STARTNIGHT_UPDATE_CONFIG
      || path.join(app.getPath('userData'), 'update-config.json'),
  };
}

function updateProjectRoots() {
  const history = loadProjectHistory();
  const candidates = [
    process.env.STARTNIGHT_PROJECT_ROOT,
    history.lastRoot,
    path.join(app.getPath('documents'), 'StartNight'),
  ].filter(Boolean);
  return [...new Set(candidates.map((root) => path.resolve(root)).filter((root) => existsSync(root)))];
}

function createConfiguredUpdateService(context) {
  const config = loadUpdateConfiguration({ configFile: context.configFile });
  if (!config) return null;
  return createUpdateService({
    currentVersion: pkg.version,
    ...config,
    stateFile: path.join(context.updaterDir, 'update-state.json'),
    downloadDir: path.join(context.updaterDir, 'downloads'),
  });
}

function acquireMainInstallLock() {
  const context = updaterInstallContext();
  const owner = `main-${process.pid}`;
  const store = createUpdateTransactionStore({ baseDir: context.updaterDir });
  try {
    store.acquireInstallLock(context.installDir, owner);
  } catch (error) {
    return { ok: false, error, updaterDir: context.updaterDir };
  }
  installLockStore = store;
  installLockOwner = owner;
  installLockDir = context.installDir;
  return { ok: true };
}

function releaseMainInstallLock() {
  if (!installLockStore || !installLockOwner) return;
  try {
    installLockStore.releaseInstallLock(installLockDir, installLockOwner);
  } catch {
    // The updater will treat a dead PID's lock as stale.
  }
  installLockStore = null;
  installLockOwner = null;
  installLockDir = null;
}

async function showUpdaterResultOnce() {
  const context = updaterInstallContext();
  const resultFile = path.join(context.updaterDir, 'updater-result.json');
  if (!existsSync(resultFile)) return;
  let result;
  try {
    result = JSON.parse(readFileSync(resultFile, 'utf8'));
  } catch {
    return;
  }
  const marker = path.join(app.getPath('userData'), 'updater-result-shown.json');
  let shownAt = 0;
  try {
    shownAt = Number(JSON.parse(readFileSync(marker, 'utf8')).finishedAt || 0);
  } catch {
    shownAt = 0;
  }
  if (Number(result.finishedAt || 0) <= shownAt) return;
  const details = result.committed
    ? `已更新到 ${result.toVersion ?? '新版本'}。`
    : result.rolledBack
      ? `更新失败，已恢复到 ${result.fromVersion ?? '原版本'}。`
      : result.recoveryRequired
        ? '更新未能完成且无法自动恢复。备份与日志已保留，请人工处理。'
        : `更新未完成：${result.error?.message ?? 'unknown'}`;
  await dialog.showMessageBox(mainWindow, {
    type: result.committed ? 'info' : 'warning',
    title: 'StartNight 更新结果',
    message: details,
    detail: result.transactionId ? `事务：${result.transactionId}` : '',
  });
  mkdirSync(path.dirname(marker), { recursive: true });
  writeFileSync(marker, `${JSON.stringify({ finishedAt: result.finishedAt })}\n`);
}

async function recoverInterruptedUpdateIfNeeded() {
  const context = updaterInstallContext();
  if (!existsSync(context.updaterDir)) return false;
  let pending;
  let recoveryBlocked;
  try {
    pending = findPendingTransaction(context.updaterDir);
    recoveryBlocked = findRecoveryRequiredTransaction(context.updaterDir);
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'StartNight 更新状态异常',
      message: '检测到无法读取的更新事务，已停止自动更新。',
      detail: error.message,
    });
    return false;
  }
  if (recoveryBlocked) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'StartNight 需要人工恢复',
      message: '上次更新处于 RECOVERY_REQUIRED，备份与日志已保留。',
      detail: `事务：${recoveryBlocked.id}\n目录：${recoveryBlocked._dir}`,
    });
    return false;
  }
  if (!pending) return false;
  const answer = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['退出并恢复', '稍后'],
    defaultId: 0,
    cancelId: 1,
    title: 'StartNight 更新未完成',
    message: '检测到未完成的更新事务。',
    detail: '选择“退出并恢复”后，StartNight 会退出并由独立 Updater 继续回滚或完成更新。',
  });
  if (answer.response !== 0) return false;
  try {
    const launched = await launchInterruptedRecovery({
      updaterDir: context.updaterDir,
      runtimeSourceRoot: context.runtimeSourceRoot,
      execPath: process.execPath,
      mainPid: process.pid,
    });
    console.log(`Updater 恢复进程已启动：${launched.pid}`);
    setTimeout(() => app.quit(), 300);
    return true;
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: '无法启动 Updater',
      message: '恢复流程未启动。',
      detail: error.message,
    });
    return false;
  }
}

async function checkForUpdatesInteractive() {
  if (!app.isPackaged) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '检查更新',
      message: '开发模式不执行自动更新。',
      detail: '请使用打包后的 StartNight 安装版本验证更新流程。',
    });
    return;
  }
  const context = updaterInstallContext();
  let service;
  try {
    service = createConfiguredUpdateService(context);
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: '更新配置无效',
      message: error.message,
      detail: `配置文件：${context.configFile}`,
    });
    return;
  }
  if (!service) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '未配置更新服务器',
      message: '当前版本没有配置自动更新。',
      detail: `配置位置：${context.configFile}`,
    });
    return;
  }
  try {
    const pending = existsSync(context.updaterDir)
      ? findPendingTransaction(context.updaterDir)
      : null;
    const blocked = existsSync(context.updaterDir)
      ? findRecoveryRequiredTransaction(context.updaterDir)
      : null;
    if (pending || blocked) {
      await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '更新事务未结束',
        message: blocked
          ? '存在 RECOVERY_REQUIRED 事务，必须先人工恢复。'
          : '存在未完成事务，请先退出并恢复。',
        detail: `事务：${(blocked ?? pending).id}`,
      });
      return;
    }
    const checked = await service.check();
    if (checked.state === 'UP_TO_DATE') {
      await dialog.showMessageBox(mainWindow, {
        type: 'info',
        title: '检查更新',
        message: `已是最新版本 ${pkg.version}。`,
      });
      return;
    }
    if (checked.state !== 'UPDATE_AVAILABLE') {
      await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: '检查更新',
        message: `更新状态异常：${checked.state}`,
      });
      return;
    }
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      buttons: ['下载并安装', '取消'],
      defaultId: 0,
      cancelId: 1,
      title: '发现新版本',
      message: `StartNight ${checked.latestVersion} 可用。`,
      detail: '安装包会先下载并校验签名；安装前应用将退出。',
    });
    if (confirm.response !== 0) return;
    const ready = await service.download();
    if (ready.state !== 'READY') return;
    const install = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['立即安装并退出', '稍后'],
      defaultId: 0,
      cancelId: 1,
      title: '准备安装',
      message: `StartNight ${ready.latestVersion} 已下载并通过校验。`,
      detail: '点击“立即安装并退出”后，应用会关闭，由独立 Updater 安装、启动健康检查并在失败时回滚应用版本。用户项目数据不会被回滚。',
    });
    if (install.response !== 0) return;
    const roots = updateProjectRoots();
    if (!roots.length) {
      throw new Error('没有可检查的项目目录，拒绝更新。');
    }
    const launched = await installDownloadedUpdate({
      service,
      currentVersion: pkg.version,
      installDir: context.installDir,
      updaterDir: context.updaterDir,
      runtimeSourceRoot: context.runtimeSourceRoot,
      execPath: process.execPath,
      projectRoots: roots,
      trustedThumbprints: service.trustedThumbprints,
      mainPid: process.pid,
    });
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Updater 已启动',
      message: 'StartNight 现在将退出。',
      detail: `Updater PID：${launched.pid}\n状态与日志：${context.updaterDir}`,
    });
    app.quit();
  } catch (error) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: '更新失败',
      message: error.message,
      detail: error.code ? `代码：${error.code}` : '',
    });
  }
}

const healthCheckMode = process.argv.includes('--health-check');

function argumentValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

async function runHealthCheckMode() {
  const portFile = argumentValue('--port-file');
  const root = path.resolve(argumentValue('--root') || process.cwd());
  if (!portFile) {
    throw new Error('健康检查模式缺少 --port-file。');
  }
  mkdirSync(root, { recursive: true });
  // Health-check mode never owns the project database. It only proves that the
  // host process and HTTP listener can start.
  const info = await startServer({ port: 0, root, watch: false });
  serverInfo = info;
  const record = {
    port: info.port,
    version: pkg.version,
    pid: process.pid,
    startedAt: Date.now(),
  };
  const temp = `${portFile}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(temp, portFile);

  // A health-check instance must never become a long-lived second copy.
  const stop = () => {
    Promise.resolve(info.shutdown?.()).catch(() => {}).finally(() => app.exit(0));
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  setTimeout(stop, 120_000).unref();
}

const gotLock = healthCheckMode ? true : app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else if (healthCheckMode) {
  app.whenReady().then(runHealthCheckMode).catch((err) => {
    console.error(`StartNight 健康检查启动失败：${err.message}`);
    app.exit(1);
  });
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  processInstanceId = randomUUID();
  app.whenReady().then(async () => {
    registerIpc();
    const lock = acquireMainInstallLock();
    if (!lock.ok) {
      await dialog.showMessageBox({
        type: 'warning',
        title: 'StartNight 正在更新',
        message: '更新程序当前占用应用目录。',
        detail: `${lock.error.message}\n请等待更新完成后重新启动。`,
      });
      app.quit();
      return;
    }
    await createWindow();
    await showUpdaterResultOnce();
    await recoverInterruptedUpdateIfNeeded();

    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length === 0) await createWindow();
    });
  }).catch((err) => {
    console.error(`StartNight 桌面端启动失败：${err.message}`);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (healthCheckMode) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  releaseMainInstallLock();
  globalShortcut.unregisterAll();
  try {
    serverInfo?.server?.close();
  } catch {
    // already closed
  }
});
