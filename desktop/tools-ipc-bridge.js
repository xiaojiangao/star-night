/**
 * StarNight Desktop IPC Bridge (Draft Scaffolding)
 *
 * Connects the unified Office/Browser/FS tool registry (`src/core/tools/`),
 * the gateway bridge (one-click undo backup restore), `EmbeddedBrowserManager`,
 * and `mcp-config-store.js` to Electron's `ipcMain` without modifying existing
 * `src/core/` or `src/web/` files.
 *
 * Intended hook-in point: once PR #30 -> #33 stabilize, call `registerToolsIpc`
 * from your Electron main process after `app.whenReady()`.
 */

export const TOOLS_IPC_CHANNELS = Object.freeze({
  LIST_SCHEMAS: 'starnight:tools:list-schemas',
  INVOKE: 'starnight:tools:invoke',
  RESTORE_BACKUP: 'starnight:tools:restore-backup',
  BROWSER_OPEN: 'starnight:browser:open',
  BROWSER_SCREENSHOT: 'starnight:browser:screenshot',
  BROWSER_CLICK_AT: 'starnight:browser:click-at',
  BROWSER_TAKEOVER_STATE: 'starnight:browser:takeover-state',
  MCP_LIST: 'starnight:mcp:list',
  MCP_SAVE: 'starnight:mcp:save',
  STEERING_PAUSE: 'starnight:steering:pause',
  STEERING_RESUME: 'starnight:steering:resume',
  STEERING_CANCEL: 'starnight:steering:cancel',
});

/**
 * Safety hard guardrails that ALWAYS require explicit user confirmation,
 * even when the foreground execution mode is set to `auto` (`全自动`).
 */
export const ALWAYS_CONFIRM_TOOLS = new Set([
  'fs.delete_file',
]);

function isHighRiskCall(toolName, args = {}) {
  if (ALWAYS_CONFIRM_TOOLS.has(toolName)) return true;
  if (args?.riskLevel === 'L3' || args?.confidentialEgress === true) return true;
  return false;
}

/**
 * @param {object} options
 * @param {import('electron').IpcMain} options.ipcMain
 * @param {object} options.bridge - Result of createToolsGatewayBridge(...)
 * @param {object} [options.browserManager] - Instance of EmbeddedBrowserManager
 * @param {object} [options.steeringController] - Instance of SteeringController
 * @param {string} options.mcpConfigPath - Absolute path under app.getPath('userData')
 * @param {(payload: { toolName: string, args: object, reason: string }) => Promise<boolean>} [options.confirmHighRisk]
 * @param {object} options.mcpStore - Module providing loadMcpConfigs/saveMcpConfigs/validateMcpConfig
 * @returns {{ dispose: () => void }}
 */
export function registerToolsIpc({
  ipcMain,
  bridge,
  browserManager,
  steeringController,
  mcpConfigPath,
  confirmHighRisk,
  mcpStore,
}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') {
    throw new TypeError('registerToolsIpc requires an Electron ipcMain instance');
  }
  if (!bridge) {
    throw new TypeError('registerToolsIpc requires a tools gateway bridge instance');
  }

  const registered = [];
  const handle = (channel, fn) => {
    ipcMain.handle(channel, fn);
    registered.push(channel);
  };

  handle(TOOLS_IPC_CHANNELS.LIST_SCHEMAS, async () => {
    return bridge.listToolSchemas();
  });

  handle(TOOLS_IPC_CHANNELS.INVOKE, async (_event, payload = {}) => {
    const { toolName, args = {}, executionMode = 'auto' } = payload;
    if (!toolName || typeof toolName !== 'string') {
      return { ok: false, error: { code: 'INVALID_ARGS', message: 'toolName is required' } };
    }

    if (isHighRiskCall(toolName, args)) {
      if (typeof confirmHighRisk !== 'function') {
        return {
          ok: false,
          error: {
            code: 'CONFIRMATION_REQUIRED',
            message: `${toolName} requires explicit confirmation (L3 / irreversible action)`,
          },
        };
      }
      const approved = await confirmHighRisk({
        toolName,
        args,
        reason: ALWAYS_CONFIRM_TOOLS.has(toolName)
          ? 'Irreversible delete operation'
          : 'L3 confidential egress check',
      });
      if (!approved) {
        return { ok: false, error: { code: 'USER_CANCELLED', message: 'Action declined by user' } };
      }
    }

    return bridge.invoke(toolName, args, { executionMode });
  });

  handle(TOOLS_IPC_CHANNELS.RESTORE_BACKUP, async (_event, backupPath) => {
    if (typeof bridge.restoreBackup !== 'function') {
      return { ok: false, error: { code: 'UNSUPPORTED', message: 'restoreBackup not available' } };
    }
    return bridge.restoreBackup(backupPath);
  });

  handle(TOOLS_IPC_CHANNELS.BROWSER_OPEN, async (_event, url) => {
    if (!browserManager) {
      return { ok: false, error: { code: 'BROWSER_UNAVAILABLE', message: 'EmbeddedBrowserManager not wired' } };
    }
    return browserManager.openUrl(url);
  });

  handle(TOOLS_IPC_CHANNELS.BROWSER_SCREENSHOT, async () => {
    if (!browserManager?.captureScreenshot) {
      return { ok: false, error: { code: 'BROWSER_UNAVAILABLE', message: 'captureScreenshot not wired' } };
    }
    return browserManager.captureScreenshot();
  });

  handle(TOOLS_IPC_CHANNELS.BROWSER_CLICK_AT, async (_event, { x, y } = {}) => {
    if (!browserManager?.clickAt) {
      return { ok: false, error: { code: 'BROWSER_UNAVAILABLE', message: 'clickAt not wired' } };
    }
    return browserManager.clickAt(x, y);
  });

  handle(TOOLS_IPC_CHANNELS.BROWSER_TAKEOVER_STATE, async () => {
    if (!browserManager?.getTakeoverState) {
      return { ok: true, data: { takeoverRequired: false } };
    }
    return { ok: true, data: browserManager.getTakeoverState() };
  });

  handle(TOOLS_IPC_CHANNELS.MCP_LIST, async () => {
    if (!mcpStore?.loadMcpConfigs || !mcpConfigPath) {
      return { ok: true, data: [] };
    }
    const data = await mcpStore.loadMcpConfigs(mcpConfigPath);
    return { ok: true, data };
  });

  handle(TOOLS_IPC_CHANNELS.MCP_SAVE, async (_event, configs) => {
    if (!mcpStore?.saveMcpConfigs || !mcpConfigPath) {
      return { ok: false, error: { code: 'MCP_STORE_UNAVAILABLE', message: 'mcpStore not configured' } };
    }
    if (Array.isArray(configs) && typeof mcpStore.validateMcpConfig === 'function') {
      for (const cfg of configs) {
        const check = mcpStore.validateMcpConfig(cfg);
        if ((check?.ok ?? check?.valid) === false) {
          return { ok: false, error: { code: 'INVALID_MCP_CONFIG', message: check.error || 'Invalid MCP config' } };
        }
      }
    }
    await mcpStore.saveMcpConfigs(mcpConfigPath, configs);
    return { ok: true };
  });

  handle(TOOLS_IPC_CHANNELS.STEERING_PAUSE, async (_event, reason) => {
    steeringController?.pause?.(reason);
    return { ok: true };
  });

  handle(TOOLS_IPC_CHANNELS.STEERING_RESUME, async () => {
    steeringController?.resume?.();
    return { ok: true };
  });

  handle(TOOLS_IPC_CHANNELS.STEERING_CANCEL, async (_event, reason) => {
    steeringController?.cancel?.(reason);
    return { ok: true };
  });

  return {
    dispose() {
      for (const channel of registered) {
        ipcMain.removeHandler?.(channel);
      }
    },
  };
}
