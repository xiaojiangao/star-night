/**
 * StarNight Auto-Updater Scaffold
 *
 * Uses lazy dynamic import of `electron-updater` so importing this file never
 * crashes before the dependency is installed. Disabled safely when no update
 * feed / signing configuration is present.
 *
 * Default policy: explicit user confirmation before download and install.
 */

export function registerAutoUpdaterIpc({
  ipcMain,
  getMainWindow,
  enabled = Boolean(process.env.STARNIGHT_AUTO_UPDATE_URL || process.env.GH_TOKEN),
}) {
  let updaterInstance = null;
  let initialized = false;

  const emitStatus = (payload) => {
    const win = getMainWindow?.();
    win?.webContents?.send?.('starnight:update:status', payload);
  };

  async function ensureUpdater() {
    if (!enabled) {
      return { ok: false, reason: 'disabled_no_update_feed' };
    }
    if (updaterInstance && initialized) {
      return { ok: true, updater: updaterInstance };
    }
    try {
      const mod = await import('electron-updater');
      updaterInstance = mod.autoUpdater ?? mod.default?.autoUpdater;
      if (!updaterInstance) {
        return { ok: false, reason: 'electron_updater_export_missing' };
      }

      updaterInstance.autoDownload = false;
      updaterInstance.autoInstallOnAppQuit = false;

      if (!initialized) {
        updaterInstance.on('checking-for-update', () => emitStatus({ state: 'checking' }));
        updaterInstance.on('update-available', (info) =>
          emitStatus({ state: 'available', version: info?.version }),
        );
        updaterInstance.on('update-not-available', (info) =>
          emitStatus({ state: 'up-to-date', version: info?.version }),
        );
        updaterInstance.on('download-progress', (progress) =>
          emitStatus({ state: 'downloading', percent: progress?.percent }),
        );
        updaterInstance.on('update-downloaded', (info) =>
          emitStatus({ state: 'downloaded', version: info?.version }),
        );
        updaterInstance.on('error', (err) =>
          emitStatus({ state: 'error', message: err?.message }),
        );
        initialized = true;
      }

      return { ok: true, updater: updaterInstance };
    } catch (err) {
      return { ok: false, reason: 'electron_updater_not_installed', message: err?.message };
    }
  }

  ipcMain.handle('starnight:update:check', async () => {
    const res = await ensureUpdater();
    if (!res.ok) return res;
    const result = await res.updater.checkForUpdates();
    return { ok: true, version: result?.updateInfo?.version };
  });

  ipcMain.handle('starnight:update:download', async () => {
    const res = await ensureUpdater();
    if (!res.ok) return res;
    await res.updater.downloadUpdate();
    return { ok: true };
  });

  ipcMain.handle('starnight:update:install', async () => {
    const res = await ensureUpdater();
    if (!res.ok) return res;
    res.updater.quitAndInstall(false, true);
    return { ok: true };
  });

  return {
    enabled,
    dispose() {
      ipcMain.removeHandler?.('starnight:update:check');
      ipcMain.removeHandler?.('starnight:update:download');
      ipcMain.removeHandler?.('starnight:update:install');
    },
  };
}
