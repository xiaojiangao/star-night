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
