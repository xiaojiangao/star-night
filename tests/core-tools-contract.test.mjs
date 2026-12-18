import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  ERROR_CODES,
  EXECUTION_MODES,
  RISK_LEVELS,
  okResult,
  resolvePermissionDecision,
} from '../src/core/tools/contract.js';
import { createToolRegistry } from '../src/core/tools/registry.js';
import {
  createFileBackup,
  resolveWorkspacePath,
  writeFileAtomic,
} from '../src/core/tools/atomic-io.js';
import {
  assessExcelPreserveRisk,
  checkFormulaIntegrity,
  checkMergedCellIntegrity,
  findLeftoverPlaceholders,
} from '../src/core/tools/template-audit.js';

test('permission hard guardrails always block L3 egress and irreversible deletes in auto mode', () => {
  const egress = resolvePermissionDecision({
    riskLevel: RISK_LEVELS.L1,
    executionMode: EXECUTION_MODES.AUTO,
    hasL3Egress: true,
  });
  assert.equal(egress.allowed, false);
  assert.equal(egress.hardGuardrail, true);

  const hardDelete = resolvePermissionDecision({
    riskLevel: RISK_LEVELS.L1,
    executionMode: EXECUTION_MODES.AUTO,
    isIrreversibleDelete: true,
  });
  assert.equal(hardDelete.allowed, false);
  assert.equal(hardDelete.hardGuardrail, true);

  const normalWrite = resolvePermissionDecision({
    riskLevel: RISK_LEVELS.L1,
    executionMode: EXECUTION_MODES.AUTO,
  });
  assert.equal(normalWrite.allowed, true);
});

test('registry enforces confirmation and formats unknown capabilities cleanly', async () => {
  const registry = createToolRegistry();
  registry.register({
    capability: 'table.write_cells',
    riskLevel: RISK_LEVELS.L1,
    async run(input) {
      return okResult({ capability: 'table.write_cells', data: { count: input.updates.length } });
    },
  });

  const missing = await registry.invoke('nope.missing', {});
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, ERROR_CODES.E_TOOL_NOT_FOUND);

  const blocked = await registry.invoke(
    'table.write_cells',
    { updates: [1] },
    { executionMode: EXECUTION_MODES.STEP_REVIEW },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error.code, ERROR_CODES.E_CONFIRM_REQUIRED);

  const allowed = await registry.invoke(
    'table.write_cells',
    { updates: [1, 2] },
    { executionMode: EXECUTION_MODES.AUTO },
  );
  assert.equal(allowed.ok, true);
  assert.equal(allowed.data.count, 2);
});

test('workspace path guard rejects traversal and atomic-io creates backup', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-tools-'));
  try {
    assert.throws(
      () => resolveWorkspacePath(tmpDir, '../outside.xlsx'),
      (err) => err.code === ERROR_CODES.E_PATH_DENIED,
    );

    const { absPath } = resolveWorkspacePath(tmpDir, 'reports/q4.txt');
    await writeFileAtomic(absPath, 'v1');
    const bak = await createFileBackup(absPath, path.join(tmpDir, '.backups'));
    assert.ok(bak?.backupId);
    assert.equal(await fs.readFile(bak.backupPath, 'utf8'), 'v1');

    await writeFileAtomic(absPath, 'v2');
    assert.equal(await fs.readFile(absPath, 'utf8'), 'v2');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('template fidelity helpers catch leftover placeholders, macro risk, and formula loss', () => {
  assert.deepEqual(
    findLeftoverPlaceholders('Hello {{client_name}}, total={{ total }} and {{client_name}}'),
    ['{{client_name}}', '{{ total }}'],
  );

  const risk = assessExcelPreserveRisk({ filePath: 'budget.xlsm', hasPivotTables: true });
  assert.equal(risk.preserveRisk, 'high');
  assert.equal(risk.warnings.length, 2);

  assert.equal(checkFormulaIntegrity(10, 8, false).ok, false);
  assert.equal(checkFormulaIntegrity(10, 8, true).ok, true);
  assert.equal(checkMergedCellIntegrity(4, 3).ok, false);
});
