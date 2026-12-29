import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { RISK_LEVELS, okResult } from '../src/core/tools/contract.js';
import { createToolRegistry } from '../src/core/tools/registry.js';
import { createToolsGatewayBridge } from '../src/core/tools/gateway-bridge.js';

test('gateway bridge lists schemas and supports backup + one-click undo', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-bridge-'));
  try {
    const targetFile = path.join(tmpDir, 'report.txt');
    await fs.writeFile(targetFile, 'original-content', 'utf8');

    const registry = createToolRegistry();
    registry.register({
      capability: 'doc.replace_placeholders',
      riskLevel: RISK_LEVELS.L1,
      description: 'mock replace',
      async run(input, ctx) {
        const bak = await ctx.backupFn(input.absPath);
        await fs.writeFile(input.absPath, 'updated-content', 'utf8');
        return okResult({
          capability: 'doc.replace_placeholders',
          backupId: bak?.backupId,
          changedFiles: [{ path: 'report.txt', summary: 'updated' }],
        });
      },
    });

    const bridge = createToolsGatewayBridge(registry, {
      backupDir: path.join(tmpDir, '.backups'),
    });

    const schemas = bridge.listToolSchemas();
    assert.equal(schemas.length, 1);
    assert.equal(schemas[0].name, 'doc_replace_placeholders');

    const res = await bridge.invoke('doc.replace_placeholders', { absPath: targetFile });
    assert.equal(res.ok, true);
    assert.ok(res.backupId);
    assert.equal(await fs.readFile(targetFile, 'utf8'), 'updated-content');

    const undone = await bridge.restoreBackup(res.backupId);
    assert.equal(undone.ok, true);
    assert.equal(await fs.readFile(targetFile, 'utf8'), 'original-content');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
