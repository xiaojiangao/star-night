import { randomUUID } from 'node:crypto';

import { assertTransition } from './state-machine.js';

function parseJson(value, fallback) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function rowToJob(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    lane: row.lane,
    status: row.status,
    payload: parseJson(row.payload, {}),
    deps: parseJson(row.deps, []),
    timeoutMs: row.timeout_ms,
    idempotencyKey: row.idempotency_key,
    progress: parseJson(row.progress, null),
    result: parseJson(row.result, null),
    verification: parseJson(row.verification, null),
    verifySpec: parseJson(row.verify_spec, null),
    error: row.error,
    attempts: row.attempts,
    stateVersion: row.state_version,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

const TERMINAL = new Set(['done', 'partial', 'failed', 'error', 'cancelled', 'interrupted']);

const VERIFY_SPECS = {
  index: {
    kind: 'index-coverage',
    checks: ['coverage', 'parse-errors'],
    requireEvidence: true,
  },
  export: {
    kind: 'artifact-readable',
    checks: ['opens', 'hash'],
    requireEvidence: true,
  },
  batch: {
    kind: 'batch-result',
    checks: ['result-present'],
    requireEvidence: false,
  },
  'experience.learn': {
    kind: 'generic',
    checks: ['result-present'],
    requireEvidence: false,
  },
  default: {
    kind: 'generic',
    checks: ['result-present'],
    requireEvidence: false,
  },
};

function defaultVerifySpec(kind) {
  return { ...(VERIFY_SPECS[kind] ?? VERIFY_SPECS.default) };
}

/**
 * Task graph / job lifecycle contract. Indexing is the first real user; the
 * same service supports dependencies, timeouts, cancellation cascades and
 * idempotency keys for future background work.
 */
export class JobService {
  constructor({ db, projectId }) {
    if (!db) throw new Error('JobService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
  }

  create({
    kind,
    lane = 'default',
    payload = {},
    deps = [],
    timeoutMs = null,
    idempotencyKey = null,
    verifySpec = null,
    status = 'queued',
  } = {}) {
    if (!kind) throw new Error('Job 需要 kind。');
    if (!['queued', 'running'].includes(status)) {
      throw new Error(`Job 初始状态只能是 queued / running，收到 ${status}`);
    }

    if (idempotencyKey) {
      const existing = this.db.prepare(`
        SELECT * FROM jobs
        WHERE project_id = ? AND idempotency_key = ?
      `).get(this.projectId, idempotencyKey);
      if (existing) return { job: rowToJob(existing), duplicate: true };
    }

    for (const dep of deps) {
      const row = this.db.prepare(
        'SELECT id FROM jobs WHERE id = ? AND project_id = ?',
      ).get(dep, this.projectId);
      if (!row) throw new Error(`依赖的 Job 不存在：${dep}`);
    }

    const id = randomUUID();
    const now = Date.now();
    const resolvedSpec = verifySpec ?? defaultVerifySpec(kind);
    this.db.prepare(`
      INSERT INTO jobs
        (id, project_id, kind, lane, status, payload, deps, timeout_ms,
         idempotency_key, verify_spec, attempts, created_at, started_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      kind,
      lane,
      status,
      JSON.stringify(payload),
      JSON.stringify(deps),
      timeoutMs,
      idempotencyKey,
      JSON.stringify(resolvedSpec),
      now,
      status === 'running' ? now : null,
      now,
    );
    return { job: this.get(id), duplicate: false };
  }

  get(id) {
    const row = this.db.prepare(
      'SELECT * FROM jobs WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return rowToJob(row);
  }

  list({ status = null, limit = 200 } = {}) {
    const rows = status
      ? this.db.prepare(`
          SELECT * FROM jobs WHERE project_id = ? AND status = ?
          ORDER BY created_at ASC LIMIT ?
        `).all(this.projectId, status, limit)
      : this.db.prepare(`
          SELECT * FROM jobs WHERE project_id = ?
          ORDER BY created_at ASC LIMIT ?
        `).all(this.projectId, limit);
    return rows.map(rowToJob);
  }

  ready() {
    const all = this.list({ limit: 1000 });
    const byId = new Map(all.map((job) => [job.id, job]));
    return all.filter((job) => (
      job.status === 'queued'
      && job.deps.every((dep) => byId.get(dep)?.status === 'done')
    ));
  }

  start(id) {
    const job = this.get(id);
    if (!job) throw new Error(`找不到 Job：${id}`);
    // Claim is a single compare-and-set write. Multiple processes may have
    // observed the same queued row, but only one can move its version forward.
    if (job.status !== 'queued') return null;
    assertTransition('job', job.status, 'running');
    const now = Date.now();
    const result = this.db.prepare(`
      UPDATE jobs
      SET status = 'running', started_at = ?, finished_at = NULL,
          error = NULL, updated_at = ?, state_version = state_version + 1
      WHERE id = ? AND project_id = ? AND status = 'queued' AND state_version = ?
    `).run(now, now, id, this.projectId, job.stateVersion);
    return Number(result.changes) === 1 ? this.get(id) : null;
  }

  /** running → verifying. No job may go from running straight to done. */
  beginVerification(id) {
    return this.transition(id, 'verifying');
  }

  /**
   * VER-01/02: finish verification with an explicit record. `passed` decides
   * done vs partial/failed; a missing record is always rejected. Verification
   * must be produced by an independent step, never by the model's self-report.
   */
  finishVerification(id, { verification = null, result = null } = {}) {
    if (
      !verification
      || typeof verification !== 'object'
      || typeof verification.passed !== 'boolean'
      || !Array.isArray(verification.checks)
    ) {
      throw new Error('VERIFICATION_REQUIRED：任务完成必须附带 verification 记录。');
    }
    const job = this.get(id);
    const spec = job?.verifySpec;
    if (spec?.kind && verification.kind && verification.kind !== spec.kind) {
      throw new Error(`VERIFICATION_KIND：期望 ${spec.kind}，收到 ${verification.kind}。`);
    }
    const status = verification.passed
      ? 'done'
      : (verification.outcome === 'partial' ? 'partial' : 'failed');
    return this.transition(id, status, {
      result: JSON.stringify(result),
      verification: JSON.stringify(verification),
    });
  }

  /**
   * VER-04: failed verification can go back to running for a bounded repair
   * attempt instead of settling immediately. Attempts are persisted.
   */
  requestRepair(id, { error = '验收未通过，进入修复' } = {}) {
    const job = this.get(id);
    if (!job) throw new Error(`找不到 Job：${id}`);
    if (job.status !== 'verifying') {
      throw new Error(`只有 verifying 状态可以请求修复，当前是 ${job.status}。`);
    }
    assertTransition('job', job.status, 'running');
    this.db.prepare(`
      UPDATE jobs
      SET status = 'running', attempts = attempts + 1, error = ?,
          finished_at = NULL, updated_at = ?
      WHERE id = ? AND project_id = ? AND status = 'verifying'
    `).run(error, Date.now(), id, this.projectId);
    return this.get(id);
  }

  complete(id, { result = null, verification = null } = {}) {
    this.beginVerification(id);
    return this.finishVerification(id, { result, verification });
  }

  fail(id, { error = '任务失败' } = {}) {
    const job = this.transition(id, 'error', { error });
    this.cancelDependents(id, error);
    return job;
  }

  pause(id, options = {}) {
    return this.transition(id, 'paused', {}, options);
  }

  resume(id, options = {}) {
    return this.transition(id, 'queued', {}, options);
  }

  /**
   * CORE-05: retry puts a failed/cancelled/interrupted job back in the queue
   * with a new attempt; it never replays side effects itself.
   */
  retry(id, { expectedVersion = null } = {}) {
    const job = this.get(id);
    if (!job) throw new Error(`找不到 Job：${id}`);
    if (expectedVersion != null && Number(expectedVersion) !== Number(job.stateVersion)) {
      throw new Error(
        `VERSION_CONFLICT：Job ${id} 期望版本 ${expectedVersion}，当前 ${job.stateVersion}。`,
      );
    }
    assertTransition('job', job.status, 'queued');
    this.db.prepare(`
      UPDATE jobs
      SET status = 'queued', attempts = attempts + 1, error = NULL,
          finished_at = NULL, updated_at = ?, state_version = state_version + 1
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), id, this.projectId);
    return this.get(id);
  }

  cancel(id, { error = '任务已取消' } = {}) {
    const job = this.get(id);
    if (!job) throw new Error(`找不到 Job：${id}`);
    let updated = job;
    if (!TERMINAL.has(job.status)) {
      updated = this.transition(id, 'cancelled', { error });
    }
    this.cancelDependents(id, error);
    return updated;
  }

  cancelDependents(id, reason = '依赖任务未完成') {
    const all = this.list({ limit: 1000 });
    for (const job of all) {
      if (!job.deps.includes(id) || TERMINAL.has(job.status)) continue;
      const updated = this.transition(job.id, 'cancelled', { error: reason });
      this.cancelDependents(updated.id, reason);
    }
  }

  /** Reap running jobs whose declared timeout has elapsed. */
  reapTimeouts(now = Date.now()) {
    const expired = [];
    const running = this.list({ status: 'running', limit: 1000 });
    for (const job of running) {
      if (!job.timeoutMs || !job.startedAt) continue;
      if (job.startedAt + job.timeoutMs > now) continue;
      this.transition(job.id, 'error', { error: `任务超时（${job.timeoutMs}ms）` });
      this.cancelDependents(job.id, '依赖任务超时');
      expired.push(job.id);
    }
    return expired;
  }

  markStale({ error = '服务重启，任务未完成', excludeIds = [] } = {}) {
    const excluded = new Set(excludeIds);
    const running = this.list({ status: 'running', limit: 1000 })
      .filter((job) => !excluded.has(job.id));
    const verifying = this.list({ status: 'verifying', limit: 1000 })
      .filter((job) => !excluded.has(job.id));
    for (const job of [...running, ...verifying]) {
      this.transition(job.id, 'interrupted', { error });
    }
    return running.length + verifying.length;
  }

  transition(id, status, fields = {}, { expectedVersion = null } = {}) {
    const job = this.get(id);
    if (!job) throw new Error(`找不到 Job：${id}`);
    if (expectedVersion != null && Number(expectedVersion) !== Number(job.stateVersion)) {
      throw new Error(
        `VERSION_CONFLICT：Job ${id} 期望版本 ${expectedVersion}，当前 ${job.stateVersion}。`,
      );
    }
    assertTransition('job', job.status, status);

    const terminal = TERMINAL.has(status);
    this.db.prepare(`
      UPDATE jobs
      SET status = ?,
          progress = COALESCE(?, progress),
          result = COALESCE(?, result),
          verification = COALESCE(?, verification),
          error = ?,
          started_at = COALESCE(?, started_at),
          finished_at = ?,
          updated_at = ?,
          state_version = state_version + 1
      WHERE id = ? AND project_id = ? AND status = ?
    `).run(
      status,
      fields.progress ?? null,
      fields.result ?? null,
      fields.verification ?? null,
      fields.error ?? null,
      fields.startedAt ?? null,
      terminal ? Date.now() : null,
      Date.now(),
      id,
      this.projectId,
      job.status,
    );
    return this.get(id);
  }
}

export function createJobService(options) {
  return new JobService(options);
}
