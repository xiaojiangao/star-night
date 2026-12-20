/**
 * StarNight Desktop Crash Recovery Scaffold
 *
 * Captures main-process exceptions and renderer `render-process-gone` events,
 * appends structured JSONL crash entries with basic log rotation, and applies
 * reload throttling to avoid infinite crash loops.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_LOG_BYTES = 512 * 1024;
const RELOAD_WINDOW_MS = 60_000;
const MAX_RELOADS_PER_WINDOW = 2;

async function appendCrashRecord(logPath, record) {
  try {
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    try {
      const stat = await fs.stat(logPath);
      if (stat.size >= MAX_LOG_BYTES) {
        await fs.rename(logPath, `${logPath}.1`);
      }
    } catch {
      // Log file does not exist yet.
    }
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...record })}\n`;
    await fs.appendFile(logPath, line, 'utf8');
  } catch {
    // Never throw inside a crash handler.
  }
}

/**
 * @param {object} options
 * @param {import('electron').App} options.app
 * @param {string} options.userDataDir - app.getPath('userData')
 * @param {() => Promise<void> | void} [options.onBeforeCrash] - Optional snapshot hook (e.g. flush active task state)
 * @param {(win: object, details: object) => void} [options.onRendererGone]
 */
export function installCrashRecovery({ app, userDataDir, onBeforeCrash, onRendererGone }) {
  const logPath = path.join(userDataDir, 'logs', 'crash-recovery.jsonl');
  const reloadTimestamps = new Map();

  const onUncaughtException = async (err) => {
    await appendCrashRecord(logPath, {
      kind: 'uncaughtException',
      name: err?.name,
      message: err?.message,
      stack: err?.stack,
    });
    try {
      await onBeforeCrash?.();
    } catch {
      // Best-effort snapshot only.
    }
  };

  const onUnhandledRejection = async (reason) => {
    await appendCrashRecord(logPath, {
      kind: 'unhandledRejection',
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  };

  const onRenderProcessGone = async (_event, webContents, details) => {
    await appendCrashRecord(logPath, {
      kind: 'render-process-gone',
      reason: details?.reason,
      exitCode: details?.exitCode,
      url: typeof webContents?.getURL === 'function' ? webContents.getURL() : undefined,
    });

    if (typeof onRendererGone === 'function') {
      onRendererGone(webContents, details);
      return;
    }

    if (details?.reason === 'clean-exit') return;
    const key = webContents?.id ?? 'default';
    const now = Date.now();
    const history = (reloadTimestamps.get(key) ?? []).filter((ts) => now - ts < RELOAD_WINDOW_MS);
    if (history.length < MAX_RELOADS_PER_WINDOW && typeof webContents?.reload === 'function') {
      history.push(now);
      reloadTimestamps.set(key, history);
      webContents.reload();
    }
  };

  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);
  app?.on?.('render-process-gone', onRenderProcessGone);

  return {
    logPath,
    dispose() {
      process.off('uncaughtException', onUncaughtException);
      process.off('unhandledRejection', onUnhandledRejection);
      app?.off?.('render-process-gone', onRenderProcessGone);
    },
  };
}
