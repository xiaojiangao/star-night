import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { TodoError, createTodoService } from '../src/core/todo-service.js';

test('CORE-06：待办增删改查、完成/重开、提醒到期聚合与确认', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-todos-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  try {
    const service = createTodoService({ db: project.db, projectId: project.projectId });
    const now = Date.now();
    const todo = service.create({
      title: '跟进支付回调',
      notes: '检查重试',
      priority: 2,
      dueAt: now + 60_000,
      reminderAt: now - 1000,
    });
    assert.equal(todo.status, 'open');
    assert.equal(service.list({ status: 'open' }).length, 1);
    assert.equal(service.update(todo.id, { title: '跟进支付回调（已更新）' }).title, '跟进支付回调（已更新）');

    const due = service.due(now);
    assert.equal(due.length, 1);
    assert.equal(due[0].title, '跟进支付回调');
    assert.equal(service.acknowledge([due[0].id]), 1);
    assert.equal(service.due(now).length, 0);
    assert.equal(service.reminders()[0].status, 'notified');

    assert.equal(service.complete(todo.id).status, 'done');
    assert.equal(service.reopen(todo.id).status, 'open');
    assert.equal(service.remove(todo.id).removed, todo.id);
    assert.equal(service.get(todo.id), null);
    assert.throws(
      () => service.create({ title: ' ' }),
      (err) => err instanceof TodoError && err.code === 'TODO_TITLE',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
