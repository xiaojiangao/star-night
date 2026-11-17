import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeProject, openProject } from '../src/core/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [];

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-2-kill-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  return root;
}

function runChild(root) {
  const childPath = path.join(here, 'helpers', 'int-f04-2-kill-child.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', childPath], {
      env: { ...process.env, INT_F04_ROOT: root },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('INT-F04.2-SIGKILL：生产 Save Intent 后真实 SIGKILL，恢复不重跑 Save', async () => {
  const root = setupRoot();
  const child = await runChild(root);
  assert.ok(
    child.signal === 'SIGKILL' || child.code !== 0,
    `child did not crash: ${child.stderr}`,
  );

  const project = openProject(root, {
    processInstanceId: 'proc-int-f04-2-parent',
    singleInstanceOwned: true,
  });
  try {
    assert.equal(project.startup.status, 'ok', JSON.stringify(project.startup.failures));

    const transaction = project.db.prepare(
      'SELECT * FROM edit_transactions ORDER BY created_at DESC LIMIT 1',
    ).get();
    assert.ok(transaction);
    assert.equal(transaction.status, 'saving');

    const claim = project.db.prepare(`
      SELECT status, error FROM agent_run_executions
      WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1
    `).get(project.projectId);
    assert.equal(claim.status, 'recovery_required');
    assert.equal(claim.error, 'TRANSACTION_SAVING');

    const toolRun = project.db.prepare(`
      SELECT status, transaction_id FROM agent_tool_runs
      WHERE project_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(project.projectId);
    assert.equal(toolRun.status, 'recovery_required');
    assert.equal(toolRun.transaction_id, transaction.id);

    const operation = project.db.prepare(`
      SELECT status, error FROM agent_tool_operations
      WHERE project_id = ? AND operation = 'agent-tool-approve'
      ORDER BY created_at DESC LIMIT 1
    `).get(project.projectId);
    assert.equal(operation.status, 'recovery_required');
    assert.equal(operation.error, 'TRANSACTION_SAVING');

    // No re-issued Save Approval and no second Claim.
    const saveApprovals = project.db.prepare(`
      SELECT id, used_at FROM execution_approvals
      WHERE project_id = ? AND kind = 'save'
    `).all(project.projectId);
    assert.equal(saveApprovals.length, 1);
    assert.ok(saveApprovals[0].used_at > 0);
    const claims = project.db.prepare(`
      SELECT COUNT(*) AS count FROM agent_run_executions WHERE project_id = ?
    `).get(project.projectId).count;
    assert.equal(claims, 1);

    // Save Handler was not called a second time; the original tool call is unknown.
    const saveCalls = project.db.prepare(`
      SELECT status FROM tool_calls
      WHERE project_id = ? AND tool = 'document.save'
      ORDER BY created_at DESC
    `).all(project.projectId);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].status, 'unknown');

    // No second file write, Version or Receipt.
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), 'class A { void x() {} }\n');
    const versions = project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions',
    ).get().count;
    assert.equal(versions, 1); // document.open base version only
    const receipts = project.db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(transaction.id).count;
    assert.equal(receipts, 0);
  } finally {
    closeProject(project);
  }
});
