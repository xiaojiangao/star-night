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
import { buildExecutionView } from '../src/core/execution-view.js';
import { indexProject } from '../src/core/indexer.js';
import { MessageBus } from '../src/core/message-bus.js';
import { enqueueOutboxEvent } from '../src/core/outbox.js';
import { MockProvider } from '../src/core/provider.js';
import { ask } from '../src/core/runtime.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-view-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签。\n',
  );
  return { root, project: openProject(root) };
}

test('VIEW-01/02：ExecutionView 检测事件缺口与待收敛，重放后版本前进', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const bus = new MessageBus({ db: project.db, projectId: project.projectId });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      messageBus: bus,
    });


    const complete = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId: result.runId,
      messageBus: bus,
    });
    assert.equal(complete.projection.status, 'complete');
    assert.equal(complete.projection.acceptedButPending, false);
    assert.deepEqual(complete.projection.gaps, []);
    assert.ok(complete.version > 0);

    // 删掉一条 step 事件：投影不能静默覆盖缺口。
    const stepEvent = project.db.prepare(`
      SELECT id FROM bus_events
      WHERE run_id = ? AND type = 'step.completed'
      ORDER BY id LIMIT 1
    `).get(result.runId);
    assert.ok(stepEvent);
    project.db.prepare('DELETE FROM bus_events WHERE id = ?').run(stepEvent.id);
    const gapped = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId: result.runId,
      messageBus: bus,
      refresh: false,
    });
    assert.equal(gapped.projection.status, 'stale');
    assert.ok(gapped.projection.gaps.some((gap) => gap.startsWith('steps:')));
    assert.equal(gapped.replayable, true);

    // 关键操作已受理但尚未投递：显示 pending，重放后收敛。
    enqueueOutboxEvent(project.db, {
      projectId: project.projectId,
      topic: 'run.note',
      payload: { runId: result.runId, note: 'pending-note' },
    });
    const pending = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId: result.runId,
      refresh: false,
    });
    assert.equal(pending.projection.acceptedButPending, true);
    assert.ok(pending.projection.pending.some((item) => item.topic === 'run.note'));

    const refreshed = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId: result.runId,
      messageBus: bus,
    });
    assert.equal(refreshed.projection.acceptedButPending, false);
    assert.ok(refreshed.version >= pending.version, '重放不应降低投影版本');
    assert.equal(
      project.db.prepare(
        "SELECT COUNT(*) AS count FROM outbox_events WHERE project_id = ? AND status = 'pending'",
      ).get(project.projectId).count,
      0,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('STATE-02：审批等待时 Run 投影显示 waiting_approval，不显示矛盾状态', () => {
  const { root, project } = makeProject();
  try {
    const now = Date.now();
    project.db.prepare(`
      INSERT INTO runs (id, project_id, question, status, started_at)
      VALUES ('run-approval', ?, '需要审批的问题', 'running', ?)
    `).run(project.projectId, now);
    project.db.prepare(`
      INSERT INTO tool_calls
        (id, project_id, run_id, tool, status, policy, risk, created_at)
      VALUES ('call-1', ?, 'run-approval', 'file.write', 'awaiting_approval', 'ask', 'medium', ?)
    `).run(project.projectId, now);
    const view = buildExecutionView({
      db: project.db,
      projectId: project.projectId,
      runId: 'run-approval',
      refresh: false,
    });
    assert.equal(view.runStatus, 'waiting_approval');
    assert.equal(view.storedRunStatus, 'running');
    assert.equal(view.approval.waiting, true);
    assert.equal(view.approval.consistent, true);
    assert.equal(view.approval.effectiveStatus, 'waiting_approval');
    assert.equal(view.approval.pending[0].tool, 'file.write');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
