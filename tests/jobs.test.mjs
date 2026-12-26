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
import { createJobService } from '../src/core/job-service.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-jobs-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return root;
}

test('ARCH-05：任务图依赖、失败/取消级联、超时、幂等与状态权威', () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });

    const a = jobs.create({ kind: 'test', payload: { name: 'A' } }).job;
    const b = jobs.create({ kind: 'test', payload: { name: 'B' }, deps: [a.id] }).job;
    const c = jobs.create({ kind: 'test', payload: { name: 'C' }, deps: [b.id] }).job;
    assert.deepEqual(jobs.ready().map((job) => job.id), [a.id]);

    // 幂等键：重复创建返回同一个 Job。
    const first = jobs.create({ kind: 'idem', idempotencyKey: 'same-key' });
    const second = jobs.create({ kind: 'idem', idempotencyKey: 'same-key' });
    assert.equal(second.duplicate, true);
    assert.equal(second.job.id, first.job.id);
    jobs.start(first.job.id);
    jobs.complete(first.job.id, {
      verification: { passed: true, checks: [{ name: 'ok', passed: true }] },
    });

    // 未开始的 queued Job 不能直接完成。
    assert.throws(
      () => jobs.complete(a.id, { result: {} }),
      /不能从 queued/,
    );

    jobs.start(a.id);
    assert.deepEqual(jobs.ready().map((job) => job.id), []);
    jobs.complete(a.id, {
      result: { ok: true },
      verification: { passed: true, checks: [{ name: 'ok', passed: true }] },
    });
    assert.deepEqual(jobs.ready().map((job) => job.id), [b.id]);

    jobs.start(b.id);
    jobs.fail(b.id, { error: 'B failed' });
    assert.equal(jobs.get(b.id).status, 'error');
    assert.equal(jobs.get(c.id).status, 'cancelled', '失败必须级联取消依赖任务');

    // 依赖不存在时拒绝创建。
    assert.throws(
      () => jobs.create({ kind: 'test', deps: ['missing'] }),
      /依赖的 Job 不存在/,
    );

    // 超时回收并级联取消依赖。
    const slow = jobs.create({
      kind: 'slow',
      status: 'running',
      timeoutMs: 5,
    }).job;
    const afterSlow = jobs.create({ kind: 'after', deps: [slow.id] }).job;
    const expired = jobs.reapTimeouts(Date.now() + 10);
    assert.deepEqual(expired, [slow.id]);
    assert.equal(jobs.get(slow.id).status, 'error');
    assert.equal(jobs.get(afterSlow.id).status, 'cancelled');

    // 取消级联。
    const d = jobs.create({ kind: 'd' }).job;
    const e = jobs.create({ kind: 'e', deps: [d.id] }).job;
    jobs.cancel(d.id);
    assert.equal(jobs.get(d.id).status, 'cancelled');
    assert.equal(jobs.get(e.id).status, 'cancelled');

    // 重启回收 running → interrupted。
    const running = jobs.create({ kind: 'running', status: 'running' }).job;
    assert.equal(jobs.markStale(), 1);
    assert.equal(jobs.get(running.id).status, 'interrupted');

    // VER-01: running 不能直接到 done；没有 verification 记录不能完成。
    const guarded = jobs.create({ kind: 'guarded' }).job;
    jobs.start(guarded.id);
    assert.throws(
      () => jobs.transition(guarded.id, 'done'),
      /不能从 running 转换到 done/,
    );
    assert.throws(
      () => jobs.complete(guarded.id),
      /VERIFICATION_REQUIRED/,
    );
    assert.equal(jobs.get(guarded.id).status, 'verifying');
    const done = jobs.finishVerification(guarded.id, {
      result: { ok: true },
      verification: {
        passed: true,
        checks: [{ name: 'citations', passed: true, evidence: 'trace-1' }],
      },
    });
    assert.equal(done.status, 'done');
    assert.equal(done.verification.passed, true);
    assert.equal(done.verification.checks[0].name, 'citations');

    // 验收失败只能 partial / failed，不能 done。
    const partial = jobs.create({ kind: 'partial' }).job;
    jobs.start(partial.id);
    jobs.beginVerification(partial.id);
    const settled = jobs.finishVerification(partial.id, {
      verification: {
        passed: false,
        outcome: 'partial',
        checks: [{ name: 'coverage', passed: false, detail: '80%' }],
      },
    });
    assert.equal(settled.status, 'partial');
    assert.equal(settled.verification.passed, false);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
});

test('CORE-05：任务入队、暂停、继续、重试与失败恢复', () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const queued = jobs.create({ kind: 'batch', lane: 'batch' }).job;
    assert.equal(queued.status, 'queued');
    assert.equal(jobs.pause(queued.id).status, 'paused');
    assert.equal(jobs.resume(queued.id).status, 'queued');
    jobs.start(queued.id);
    jobs.fail(queued.id, { error: 'boom' });
    const retried = jobs.retry(queued.id);
    assert.equal(retried.status, 'queued');
    assert.equal(retried.attempts, 2);
    assert.equal(retried.error, null);
    assert.equal(jobs.get(queued.id).status, 'queued');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('STATE-03：Job state_version 冲突拒绝写入', () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const job = jobs.create({ kind: 'batch' }).job;
    assert.equal(job.stateVersion, 1);
    const paused = jobs.pause(job.id, { expectedVersion: 1 });
    assert.equal(paused.stateVersion, 2);
    assert.throws(
      () => jobs.resume(job.id, { expectedVersion: 1 }),
      /VERSION_CONFLICT/,
    );
    assert.equal(jobs.resume(job.id, { expectedVersion: 2 }).status, 'queued');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});


test('JOB-CLAIM: only one competing worker can claim a queued job', () => {
  const root = makeProject();
  const project = openProject(root);
  try {
    const workerA = createJobService({ db: project.db, projectId: project.projectId });
    const workerB = createJobService({ db: project.db, projectId: project.projectId });
    const queued = workerA.create({ kind: 'experience.learn' }).job;

    const claimed = workerA.start(queued.id);
    assert.equal(claimed.status, 'running');
    assert.equal(claimed.stateVersion, queued.stateVersion + 1);

    const competingClaim = workerB.start(queued.id);
    assert.equal(competingClaim, null, 'a second worker must not acquire an already claimed job');
    assert.equal(workerA.get(queued.id).status, 'running');
    assert.equal(workerA.get(queued.id).stateVersion, queued.stateVersion + 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
