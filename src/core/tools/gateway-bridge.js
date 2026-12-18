/**
 * Bridge connecting `createOfficeBrowserToolRegistry()` to:
 *   1. ToolGateway / LLM tool-calling schema lists (`listToolSchemas`)
 *   2. One-click Undo (`restoreBackup`) using the backup registry
 *   3. Experience Runtime capability binding metadata
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { ERROR_CODES, errResult, okResult } from './contract.js';
import { createFileBackup } from './atomic-io.js';

export function createToolsGatewayBridge(registry, { backupDir } = {}) {
  const backups = new Map();

  async function recordBackup(absPath) {
    const bak = await createFileBackup(absPath, backupDir);
    if (bak) {
      backups.set(bak.backupId, { absPath, backupPath: bak.backupPath, createdAt: Date.now() });
    }
    return bak;
  }

  function listToolSchemas() {
    return registry.list().map((meta) => ({
      name: meta.capability.replace(/\./g, '_'),
      capability: meta.capability,
      description: meta.description,
      riskLevel: meta.riskLevel,
      inputSchema: meta.inputSchema || { type: 'object', additionalProperties: true },
    }));
  }

  async function invoke(capability, input = {}, ctx = {}) {
    return registry.invoke(capability, input, {
      ...ctx,
      backupDir: ctx.backupDir || backupDir,
      backupFn: ctx.backupFn || recordBackup,
    });
  }

  async function restoreBackup(backupId) {
    const entry = backups.get(backupId);
    if (!entry) {
      return errResult({
        capability: 'workspace.undo_backup',
        code: ERROR_CODES.E_INVALID_INPUT,
        message: `未找到快照：${backupId}`,
      });
    }

    await fs.mkdir(path.dirname(entry.absPath), { recursive: true });
    await fs.copyFile(entry.backupPath, entry.absPath);
    backups.delete(backupId);

    return okResult({
      capability: 'workspace.undo_backup',
      data: { restoredPath: entry.absPath, backupId },
    });
  }

  return {
    listToolSchemas,
    invoke,
    restoreBackup,
    listBackups: () => [...backups.keys()],
  };
}
