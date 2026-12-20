/**
 * StarNight Preload API Bridge (Draft Scaffolding)
 *
 * Expose a minimal, explicit `contextBridge` API to the renderer without
 * enabling `nodeIntegration`. Call `exposeStarNightToolsApi(contextBridge, ipcRenderer)`
 * from your existing Electron `preload.js`.
 */

import { TOOLS_IPC_CHANNELS } from './tools-ipc-bridge.js';

export function createStarNightToolsPreloadApi(ipcRenderer) {
  return Object.freeze({
    listToolSchemas: () => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.LIST_SCHEMAS),
    invokeTool: (toolName, args = {}, executionMode = 'auto') =>
      ipcRenderer.invoke(TOOLS_IPC_CHANNELS.INVOKE, { toolName, args, executionMode }),
    restoreBackup: (backupPath) =>
      ipcRenderer.invoke(TOOLS_IPC_CHANNELS.RESTORE_BACKUP, backupPath),
    browser: Object.freeze({
      openUrl: (url) => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.BROWSER_OPEN, url),
      screenshot: () => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.BROWSER_SCREENSHOT),
      clickAt: (x, y) => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.BROWSER_CLICK_AT, { x, y }),
      getTakeoverState: () => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.BROWSER_TAKEOVER_STATE),
    }),
    mcp: Object.freeze({
      list: () => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.MCP_LIST),
      save: (configs) => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.MCP_SAVE, configs),
    }),
    steering: Object.freeze({
      pause: (reason) => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.STEERING_PAUSE, reason),
      resume: () => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.STEERING_RESUME),
      cancel: (reason) => ipcRenderer.invoke(TOOLS_IPC_CHANNELS.STEERING_CANCEL, reason),
    }),
    updates: Object.freeze({
      check: () => ipcRenderer.invoke('starnight:update:check'),
      download: () => ipcRenderer.invoke('starnight:update:download'),
      installAndRestart: () => ipcRenderer.invoke('starnight:update:install'),
      onStatus: (handler) => {
        const listener = (_event, payload) => handler(payload);
        ipcRenderer.on('starnight:update:status', listener);
        return () => ipcRenderer.removeListener('starnight:update:status', listener);
      },
    }),
  });
}

export function exposeStarNightToolsApi(contextBridge, ipcRenderer) {
  contextBridge.exposeInMainWorld('starNightTools', createStarNightToolsPreloadApi(ipcRenderer));
}
