const { contextBridge, ipcRenderer } = require('electron');

/**
 * Typed IPC surface. The renderer never gets Node or Electron objects; it can
 * only call these explicitly named channels. Type definitions live in
 * desktop/ipc.d.ts.
 */
const api = Object.freeze({
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('app:info'),
  chooseFolder: () => ipcRenderer.invoke('dialog:chooseFolder'),
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  close: () => ipcRenderer.invoke('window:close'),
});

contextBridge.exposeInMainWorld('startnight', api);
