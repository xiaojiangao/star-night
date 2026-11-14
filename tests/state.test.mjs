import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { assertTransition, StateError } from '../src/core/state-machine.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-state-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\ncontent\n');
  return root;
}

test('STATE-01：状态转换表拒绝非法转换', () => {
  assert.equal(assertTransition('run', 'running', 'completed'), true);
  assert.equal(assertTransition('tool_call', 'awaiting_approval', 'approved'), true);
  assert.throws(
    () => assertTransition('run', 'completed', 'running'),
    (err) => err instanceof StateError && err.code === 'INVALID_TRANSITION',
  );
  assert.throws(
    () => assertTransition('memory', 'archived', 'active'),
    (err) => err instanceof StateError,
  );
});

test('STATE-01：ToolGateway 审批状态不可重复转换', async () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const args = { path: 'out.txt', content: 'hello' };
    let approval;
    await assert.rejects(
      () => gateway.execute('file.write', args),
      (err) => {
        approval = err;
        return err.code === 'APPROVAL_REQUIRED';
      },
    );
    gateway.approve(approval.approvalId, approval.token);
    assert.throws(
      () => gateway.approve(approval.approvalId, approval.token),
      (err) => err.code === 'INVALID_TRANSITION',
    );
    assert.throws(
      () => gateway.deny(approval.approvalId),
      (err) => err.code === 'INVALID_TRANSITION',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});

test('STATE-01：MemoryService 拒绝非法状态转换', () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const memory = createMemoryService({
      db: project.db,
      projectId: project.projectId,
    });
    const created = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
    });
    memory.activate(created.memory.id);
    assert.throws(
      () => memory.reject(created.memory.id),
      (err) => err.code === 'INVALID_TRANSITION',
    );
    memory.forget(created.memory.id);
    assert.throws(
      () => memory.activate(created.memory.id),
      (err) => err.code === 'INVALID_TRANSITION',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});
