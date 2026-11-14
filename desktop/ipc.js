import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Pure helpers behind the Electron IPC bridge. Keeping them free of Electron
 * imports lets them be unit-tested without launching a desktop app.
 */
export function normalizeFolderResult(result) {
  if (!result || result.canceled) return null;
  const first = Array.isArray(result.filePaths)
    ? result.filePaths.find(Boolean)
    : null;
  if (!first) return null;
  const resolved = path.resolve(first);
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error(`文件夹不存在：${resolved}`);
  }
  return resolved;
}

/**
 * Global selection is user-mediated: copy text in another app, then press the
 * shortcut. We bound the payload so a huge clipboard cannot flood the renderer.
 */
export function selectionFromClipboard(value, { maxChars = 8000 } = {}) {
  const text = String(value ?? '').split(String.fromCharCode(13)).join('').trim();
  if (!text) return null;
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

export function appInfo({
  appVersion = '0.1.0',
  electronVersion = 'unknown',
  chromeVersion = 'unknown',
  nodeVersion = process.versions.node,
  platform = process.platform,
} = {}) {
  return {
    name: 'StartNight',
    appVersion,
    electronVersion,
    chromeVersion,
    nodeVersion,
    platform,
    isDesktop: true,
  };
}

export function isTrustedSender(frameUrl, expectedOrigin) {
  if (!frameUrl || !expectedOrigin) return false;
  try {
    return new URL(frameUrl).origin === expectedOrigin;
  } catch {
    return false;
  }
}
