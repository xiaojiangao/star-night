import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { DockError, createDockingService } from '../src/core/docking-service.js';
import { createMemoryService } from '../src/core/memory-service.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-dock-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return { root, project: openProject(root) };
}

function card(overrides = {}) {
  return {
    name: 'echo',
    version: '1.0.0',
    description: '回显',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object', required: ['answer'] },
    risk: 'medium',
    dataClassification: 'L2',
    approval: 'per_call',
    idempotency: 'key',
    reconciliation: 'query',
    compensation: 'none',
    ...overrides,
  };
}

test('DOCK-01/02/03/04：生命周期、能力卡与最小授权', async () => {
  const { root, project } = makeProject();
  try {
    const dock = createDockingService({
      db: project.db,
      projectId: project.projectId,
      invokeHandler: async () => ({ answer: 'ok' }),
    });
    const session = dock.register({
      kind: 'tool',
      name: '外部回显',
      endpoint: 'https://dock.local/echo',
      identity: 'dock-key-1',
      trust: 'verified',
      capabilities: [card()],
      contract: { ownership: 'caller' },
    });
    assert.equal(session.status, 'discovered');
    assert.equal(session.capabilities[0].risk, 'medium');
    assert.equal(session.capabilities[0].reconciliation, 'query');

    assert.throws(() => dock.authorize(session.id), /不能从 discovered/);
    dock.verify(session.id);
    assert.throws(
      () => dock.negotiate(session.id, { scopes: ['missing'] }),
      /没有能力/,
    );
    dock.negotiate(session.id, { scopes: ['echo'] });
    const authorized = dock.authorize(session.id, { scopes: ['echo'], ttlMs: 60_000 });
    assert.equal(authorized.dock.status, 'active');
    assert.ok(authorized.token);
    assert.deepEqual(dock.capabilities(session.id).scopes, ['echo']);
    assert.equal(dock.capabilities(session.id).contract.ownership, 'caller');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('DOCK-05/06/08/09：外发经 EgressPolicy，外部结果是 data，失败可降级', async () => {
  const { root, project } = makeProject();
  try {
    let calls = 0;
    const dock = createDockingService({
      db: project.db,
      projectId: project.projectId,
      invokeHandler: async ({ args }) => {
        calls += 1;
        if (args.fail) throw new Error('remote 503');
        return { answer: 'ok' };
      },
    });
    const l2 = dock.register({
      kind: 'tool', name: 'L2 工具', endpoint: 'https://dock.local/x', identity: 'k',
      trust: 'verified', capabilities: [card()],
    });
    dock.verify(l2.id);
    dock.negotiate(l2.id, { scopes: ['echo'] });
    dock.authorize(l2.id, { scopes: ['echo'], ttlMs: 60_000 });
    await assert.rejects(
      () => dock.invoke(l2.id, { capability: 'echo', args: {} }),
      /需要逐次确认/,
    );
    await assert.rejects(
      () => dock.invoke(l2.id, {
        capability: 'echo', args: {}, approvedEgress: true,
      }),
      /需要逐次审批/,
    );
    const result = await dock.invoke(l2.id, {
      capability: 'echo',
      args: {},
      approvalId: 'a1',
      approvedEgress: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.authority, 'data');
    assert.equal(result.taint, 'untrusted');
    assert.equal(result.provenance.classification, 'L2');
    assert.equal(calls, 1);

    await assert.rejects(
      () => dock.invoke(l2.id, {
        capability: 'echo',
        args: { fail: true },
        approvalId: 'a2',
        approvedEgress: true,
      }),
      /503/,
    );
    assert.equal(dock.get(l2.id).status, 'degraded');
    assert.match(dock.get(l2.id).lastError, /503/);

    const l3 = dock.register({
      kind: 'tool', name: 'L3 工具', endpoint: 'https://dock.local/y', identity: 'k',
      trust: 'verified',
      capabilities: [card({ name: 'secret', dataClassification: 'L3', approval: 'none' })],
    });
    dock.verify(l3.id);
    dock.negotiate(l3.id, { scopes: ['secret'] });
    dock.authorize(l3.id, { scopes: ['secret'], ttlMs: 60_000 });
    await assert.rejects(
      () => dock.invoke(l3.id, { capability: 'secret', args: {} }),
      /L3/,
    );
    const logs = project.db.prepare(
      "SELECT * FROM egress_log WHERE project_id = ? AND tool LIKE 'dock:%' ORDER BY id",
    ).all(project.projectId);
    assert.ok(logs.some((row) => row.rule === 'l2-needs-confirmation' && row.allowed === 0));
    assert.ok(logs.some((row) => row.rule === 'l3-no-egress' && row.allowed === 0));
    assert.ok(logs.some((row) => row.rule === 'dock-allowed' && row.allowed === 1));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('DOCK-07/10/11/12：隐式交接拒绝、撤销失效、工作区只同步/交接、记忆候选', async () => {
  const { root, project } = makeProject();
  try {
    const dock = createDockingService({
      db: project.db,
      projectId: project.projectId,
      invokeHandler: async () => ({ answer: 'ok' }),
    });
    const tool = dock.register({
      kind: 'tool', name: '接管工具', identity: 'k', trust: 'verified',
      capabilities: [
        card({ name: 'handoff-task', approval: 'none', dataClassification: 'L1' }),
      ],
    });
    dock.verify(tool.id);
    dock.negotiate(tool.id, { scopes: ['handoff-task'] });
    dock.authorize(tool.id, { scopes: ['handoff-task'], ttlMs: 60_000 });
    await assert.rejects(
      () => dock.invoke(tool.id, { capability: 'handoff-task', args: {} }),
      /Handoff/,
    );

    const workspace = dock.register({
      kind: 'workspace', name: '另一台工作区', identity: 'device-b', trust: 'verified',
      capabilities: [card({ name: 'sync', approval: 'none', dataClassification: 'L1' })],
      contract: { workspaceMode: 'sync' },
    });
    dock.verify(workspace.id);
    dock.negotiate(workspace.id, { scopes: ['sync'] });
    dock.authorize(workspace.id, { scopes: ['sync'], ttlMs: 60_000 });
    await assert.rejects(
      () => dock.invoke(workspace.id, { capability: 'sync', args: {} }),
      /工作区对接不直接调用/,
    );
    assert.equal(dock.get(workspace.id).contract.workspaceMode, 'sync');

    const candidate = dock.externalMemoryCandidate({
      id: tool.id,
      content: '外部建议：把重试间隔改成 10 秒。',
    });
    assert.equal(candidate.memory.status, 'proposed');
    assert.equal(candidate.memory.taint, 'untrusted');
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    assert.equal(memory.list({ status: 'active' }).length, 0);

    dock.revoke(tool.id);
    assert.equal(dock.get(tool.id).status, 'revoked');
    await assert.rejects(
      () => dock.invoke(tool.id, { capability: 'handoff-task', args: {} }),
      /未激活/,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('OWN-03：DockingService 在配置 ownership 时拒绝旧 fencing token', async () => {
  const { root, project } = makeProject();
  try {
    const dock = createDockingService({
      db: project.db,
      projectId: project.projectId,
      invokeHandler: async () => ({ answer: 'ok' }),
      ownership: {
        assertFencing({ deviceId, token }) {
          if (deviceId !== 'device-a' || Number(token) !== 2) {
            throw new Error('fencing token 已失效。');
          }
        },
      },
      deviceId: 'device-b',
      fencingToken: 2,
    });
    const session = dock.register({
      kind: 'tool', name: '外部工具', identity: 'k', trust: 'verified',
      capabilities: [card({ name: 'echo', dataClassification: 'L1', approval: 'none' })],
    });
    dock.verify(session.id);
    dock.negotiate(session.id, { scopes: ['echo'] });
    dock.authorize(session.id, { scopes: ['echo'], ttlMs: 60_000 });
    await assert.rejects(
      () => dock.invoke(session.id, { capability: 'echo', args: {} }),
      /所有权校验失败/,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
