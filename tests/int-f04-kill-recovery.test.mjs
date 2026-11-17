import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { closeProject, openProject } from '../src/core/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const roots = [];

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-kill-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  return root;
}

function runChild(root, scenario) {
  const childPath = path.join(here, 'helpers', 'int-f04-kill-child.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', childPath], {
      env: {
        ...process.env,
        INT_F04_ROOT: root,
        INT_F04_SCENARIO: scenario,
      },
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

test('INT-F04-19：真实 SIGKILL 后 in_progress reconciliation 不重跑 Handler', async () => {
  const scenarios = [
    {
      name: 'before-claim',
      runStatus: 'expired',
      operationStatus: 'failed',
      operationError: 'WAIT_EXPIRED',
      execution: null,
    },
    {
      name: 'claimed-not-started',
      runStatus: 'unknown',
      operationStatus: 'unknown',
      operationError: 'PROCESS_EXITED_BEFORE_START',
      execution: {
        status: 'unknown',
        error: 'PROCESS_EXITED_BEFORE_START',
      },
    },
    {
      name: 'handler-started',
      runStatus: 'recovery_required',
      operationStatus: 'recovery_required',
      operationError: 'INTENT_PREPARING',
      execution: {
        status: 'recovery_required',
        error: 'INTENT_PREPARING',
      },
    },
  ];

  for (const scenario of scenarios) {
    const root = setupRoot();
    const child = await runChild(root, scenario.name);
    assert.ok(
      child.signal === 'SIGKILL' || child.code !== 0,
      `${scenario.name} child did not crash: ${child.stderr}`,
    );

    const project = openProject(root, {
      processInstanceId: 'proc-int-f04-parent',
      singleInstanceOwned: true,
    });
    try {
      assert.equal(project.startup.status, 'ok', JSON.stringify(project.startup.failures));
      const toolRun = project.db.prepare(
        'SELECT status FROM agent_tool_runs WHERE id = ?',
      ).get(`tool-run-${scenario.name}`);
      assert.equal(toolRun.status, scenario.runStatus);

      const operation = project.db.prepare(`
        SELECT status, error FROM agent_tool_operations
        WHERE project_id = ? AND request_id = ?
      `).get(project.projectId, `request-${scenario.name}`);
      assert.equal(operation.status, scenario.operationStatus);
      assert.equal(operation.error, scenario.operationError);

      if (scenario.execution) {
        const execution = project.db.prepare(
          'SELECT status, error FROM agent_run_executions WHERE id = ?',
        ).get(`execution-${scenario.name}`);
        assert.equal(execution.status, scenario.execution.status);
        assert.equal(execution.error, scenario.execution.error);
      } else {
        const count = project.db.prepare(
          'SELECT COUNT(*) AS count FROM agent_run_executions WHERE id = ?',
        ).get(`execution-${scenario.name}`).count;
        assert.equal(count, 0);
      }

      // No re-issued approval, no duplicate claim, no Handler execution.
      const approvals = project.db.prepare(
        'SELECT COUNT(*) AS count FROM execution_approvals WHERE project_id = ?',
      ).get(project.projectId).count;
      assert.equal(approvals, 1);
      const used = project.db.prepare(
        'SELECT used_at FROM execution_approvals WHERE id = ?',
      ).get(`approval-${scenario.name}`);
      assert.equal(used.used_at, null);
      const handlerCalls = project.db.prepare(`
        SELECT COUNT(*) AS count FROM tool_calls
        WHERE project_id = ? AND tool IN ('document.apply_edit','document.save')
      `).get(project.projectId).count;
      assert.equal(handlerCalls, 0);
    } finally {
      closeProject(project);
    }
  }
});
