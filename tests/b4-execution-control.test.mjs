import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { closeProject, openProject } from '../src/core/db.js';
import {
  ExecutionApprovalError,
  createExecutionApprovalService,
} from '../src/core/execution-approval-service.js';
import {
  ExecutionControlError,
  createExecutionControlService,
} from '../src/core/execution-control-service.js';
import { runInTransaction } from '../src/core/transaction.js';

const roots = [];

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-b4-control-'));
  roots.push(root);
  const project = openProject(root);
  const approvals = createExecutionApprovalService({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: {},
  });
  const control = createExecutionControlService({
    db: project.db,
    projectId: project.projectId,
    approvalService: approvals,
  });
  return { root, project, approvals, control };
}

let sequence = 0;

function insertApproval(db, projectId, {
  usedAt = null,
  revokedAt = null,
  token = null,
  expiresAt = Date.now() + 60_000,
} = {}) {
  const id = `approval-${++sequence}`;
  db.prepare(`
    INSERT INTO execution_approvals
      (id, project_id, kind, tool_name, proposal_id, transaction_id,
       review_acceptance_id, proposal_hash, accepted_operations_hash,
       expected_version_id, content_hash, identity, device_id, token_hash,
       issued_at, expires_at, used_at, used_call_id, revoked_at)
    VALUES (?, ?, 'apply', 'document.apply_edit', 'proposal-1', NULL,
            'acceptance-1', 'proposal-hash', 'accepted-hash',
            'version-1', NULL, 'alice', NULL, ?,
            ?, ?, ?, NULL, ?)
  `).run(
    id,
    projectId,
    hash(token ?? `token-${id}`),
    Date.now() - 1_000,
    expiresAt,
    usedAt,
    revokedAt,
  );
  return { id, token: token ?? `token-${id}` };
}

function row(project, approvalId) {
  return project.db.prepare(
    'SELECT * FROM execution_approvals WHERE id = ?',
  ).get(approvalId);
}

function assertControlCode(fn, code) {
  assert.throws(fn, (error) => error instanceof ExecutionControlError && error.code === code);
}

function assertApprovalCode(fn, code) {
  assert.throws(fn, (error) => error instanceof ExecutionApprovalError && error.code === code);
}

function acceptanceStub() {
  return {
    assertCurrent() {
      return {
        proposal: {
          status: 'open',
          proposalHash: 'proposal-hash',
          baseVersionId: 'version-1',
          baseIdentity: null,
        },
        acceptance: { acceptedOperationsHash: 'accepted-hash' },
      };
    },
  };
}

function consumeArgs(approval) {
  return {
    approvalId: approval.id,
    token: approval.token,
    kind: 'apply',
    identity: 'alice',
    proposalId: 'proposal-1',
  };
}

test.after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // best effort
    }
  }
});

test('B4-01：block 原子撤销未使用 Approval，已消费/已撤销保持不变', () => {
  const { project, control, approvals } = setup();
  try {
    const unused = insertApproval(project.db, project.projectId, { token: 'unused-token' });
    const consumedUsedAt = Date.now();
    const consumed = insertApproval(project.db, project.projectId, { usedAt: consumedUsedAt });
    const revoked = insertApproval(project.db, project.projectId, { revokedAt: Date.now() });
    const expiredButUnused = insertApproval(project.db, project.projectId, {
      expiresAt: Date.now() - 1,
    });

    const result = control.block({ reason: 'user panic', updatedBy: 'alice' });

    assert.equal(result.blocked, true);
    assert.equal(result.alreadyBlocked, false);
    assert.equal(result.previousGeneration, 0);
    assert.equal(result.generation, 1);
    assert.equal(result.revokedApprovals, 2);
    assert.deepEqual(
      new Set(result.revokedApprovalIds),
      new Set([unused.id, expiredButUnused.id]),
    );
    assert.equal(result.alreadyConsumed, 1);
    assert.ok(result.killStartedAt > 0);
    assert.equal(result.killCompletedAt, null);

    assert.equal(row(project, consumed.id).used_at, consumedUsedAt);
    assert.equal(row(project, consumed.id).revoked_at, null);
    assert.notEqual(row(project, revoked.id).revoked_at, null);
    assert.notEqual(row(project, unused.id).revoked_at, null);

    const state = control.get();
    assert.equal(state.blocked, true);
    assert.equal(state.generation, 1);
    assert.equal(state.reason, 'user panic');
    assert.equal(state.killCompletedAt, null);
    assert.equal(state.changedBy, 'alice');

    const audit = project.db.prepare(
      "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'document.approval.revoked-all'",
    ).get(project.projectId);
    const payload = JSON.parse(audit.payload).payload;
    assert.equal(payload.revokedCount, 2);
    assert.equal(payload.alreadyConsumed, 1);
    assert.ok(!JSON.stringify(payload).toLowerCase().includes('token'));

    // Consuming the revoked approval after Kill must fail before binding work.
    assertApprovalCode(() => approvals.consume({
      approvalId: unused.id,
      token: unused.token,
      kind: 'apply',
      identity: 'alice',
      proposalId: 'proposal-1',
    }), 'APPROVAL_REVOKED');
  } finally {
    closeProject(project);
  }
});

test('B4-08：consume 先提交，Kill 如实报告已消费且不得改写为撤销', () => {
  const { project, approvals, control } = setup();
  try {
    const approval = insertApproval(project.db, project.projectId, { token: 'consume-first' });
    const consumer = createExecutionApprovalService({
      db: project.db,
      projectId: project.projectId,
      reviewAcceptanceService: acceptanceStub(),
    });
    const consumed = consumer.consume(consumeArgs(approval));
    assert.ok(consumed.usedAt > 0);

    const kill = control.block({ updatedBy: 'alice', reason: 'after consume' });
    assert.equal(kill.revokedApprovals, 0);
    assert.equal(kill.alreadyConsumed, 1);
    assert.deepEqual(kill.revokedApprovalIds, []);

    const stored = row(project, approval.id);
    assert.equal(stored.used_at, consumed.usedAt);
    assert.equal(stored.revoked_at, null);
    assertApprovalCode(() => consumer.consume(consumeArgs(approval)), 'APPROVAL_USED');

    // The control service still sees the approval ledger directly.
    assert.equal(approvals.get(approval.id).usedAt, consumed.usedAt);
  } finally {
    closeProject(project);
  }
});

test('B4-13：Kill 事务提交前并发的 consume 不能提交；提交后只能得到 APPROVAL_REVOKED', () => {
  const { root, project, control } = setup();
  let second = null;
  try {
    const approval = insertApproval(project.db, project.projectId, { token: 'race-token' });
    const dbPath = path.join(root, '.startnight', 'startnight.db');
    second = new DatabaseSync(dbPath);
    second.exec('PRAGMA busy_timeout = 10;');
    const consumer = createExecutionApprovalService({
      db: second,
      projectId: project.projectId,
      reviewAcceptanceService: acceptanceStub(),
    });

    project.db.exec('BEGIN IMMEDIATE');
    let kill;
    try {
      // runInTransaction joins this open transaction, so blocked/generation/
      // revoke are visible to this connection but not yet committed.
      kill = control.block({ updatedBy: 'alice', reason: 'concurrent kill' });
      assert.equal(kill.revokedApprovals, 1);
      assert.equal(control.get().blocked, true);
      assert.equal(control.get().generation, 1);

      assert.throws(
        () => consumer.consume(consumeArgs(approval)),
        (error) => /busy|locked/i.test(String(error.message)),
      );
      project.db.exec('COMMIT');
    } catch (error) {
      try { project.db.exec('ROLLBACK'); } catch { /* already committed */ }
      throw error;
    }

    assertApprovalCode(
      () => consumer.consume(consumeArgs(approval)),
      'APPROVAL_REVOKED',
    );
    assert.equal(control.get().blocked, true);
    assert.equal(control.get().generation, 1);
  } finally {
    if (second) {
      try { second.close(); } catch { /* already closed */ }
    }
    closeProject(project);
  }
});

test('B4.1-01：block 失败时 generation 与撤销同事务回滚', () => {
  const { project, control } = setup();
  try {
    const unused = insertApproval(project.db, project.projectId);
    const failing = {
      revokeAllForProject() {
        throw new Error('injected revoke failure');
      },
    };
    const failingControl = createExecutionControlService({
      db: project.db,
      projectId: project.projectId,
      approvalService: failing,
    });

    assert.throws(
      () => failingControl.block({ updatedBy: 'alice', reason: 'rollback' }),
      /injected revoke failure/,
    );
    const rowCount = project.db.prepare(
      'SELECT COUNT(*) AS count FROM project_execution_controls WHERE project_id = ?',
    ).get(project.projectId).count;
    assert.equal(rowCount, 0);
    assert.equal(control.get().generation, 0);
    assert.equal(row(project, unused.id).revoked_at, null);
  } finally {
    closeProject(project);
  }
});

test('B4.1-02：revokeAllForProject 加入调用方事务，外层回滚不留下撤销事实', () => {
  const { project, approvals } = setup();
  try {
    const unused = insertApproval(project.db, project.projectId);
    assert.throws(() => {
      runInTransaction(project.db, () => {
        const result = approvals.revokeAllForProject({ reason: 'outer rollback' });
        assert.equal(result.revoked, 1);
        throw new Error('rollback outer');
      });
    }, /rollback outer/);
    assert.equal(row(project, unused.id).revoked_at, null);
    const auditCount = project.db.prepare(
      "SELECT COUNT(*) AS count FROM audit_log WHERE project_id = ? AND action = 'document.approval.revoked-all'",
    ).get(project.projectId).count;
    assert.equal(auditCount, 0);
  } finally {
    closeProject(project);
  }
});

test('B4-05：重复 Kill 幂等，继续撤销新出现的未使用 Approval，不重复递增 generation', () => {
  const { project, control } = setup();
  try {
    const first = insertApproval(project.db, project.projectId);
    const one = control.block({ updatedBy: 'alice', reason: 'first' });
    assert.equal(one.generation, 1);
    assert.equal(one.revokedApprovals, 1);

    const late = insertApproval(project.db, project.projectId);
    const two = control.block({ updatedBy: 'alice', reason: 'repeat' });
    assert.equal(two.alreadyBlocked, true);
    assert.equal(two.generation, 1);
    assert.equal(two.revokedApprovals, 1);
    assert.deepEqual(two.revokedApprovalIds, [late.id]);
    assert.notEqual(row(project, first.id).revoked_at, null);
    assert.notEqual(row(project, late.id).revoked_at, null);

    const completed = control.completeKill({ updatedBy: 'alice' });
    assert.equal(completed.completed, true);
    const three = control.block({ updatedBy: 'alice', reason: 'repeat after complete' });
    assert.equal(three.generation, 1);
    assert.equal(three.revokedApprovals, 0);
    assert.ok(three.killCompletedAt > 0);
    assert.equal(three.reopened, false);

    // A not-yet-gated legacy entry point could still write a new approval.
    const discovered = insertApproval(project.db, project.projectId);
    const four = control.block({ updatedBy: 'alice', reason: 'repeat discovers work' });
    assert.equal(four.generation, 1);
    assert.equal(four.revokedApprovals, 1);
    assert.equal(four.reopened, true);
    assert.equal(four.killCompletedAt, null);
    assert.equal(control.get().killCompletedAt, null);
    assert.notEqual(row(project, discovered.id).revoked_at, null);
    assert.equal(control.completeKill({ updatedBy: 'alice' }).completed, true);
  } finally {
    closeProject(project);
  }
});

test('B4-16：解除 blocked 必须显式操作、清理完成且递增 generation', () => {
  const { project, control } = setup();
  try {
    control.block({ updatedBy: 'alice', reason: 'panic' });
    assertControlCode(
      () => control.unblock({ updatedBy: 'alice' }),
      'PROJECT_KILL_INCOMPLETE',
    );

    const incomplete = control.completeKill({
      updatedBy: 'alice',
      failures: ['session close failed'],
    });
    assert.equal(incomplete.completed, false);
    assert.equal(control.get().killCompletedAt, null);
    assertControlCode(
      () => control.unblock({ updatedBy: 'alice' }),
      'PROJECT_KILL_INCOMPLETE',
    );

    assert.equal(control.completeKill({ updatedBy: 'alice' }).completed, true);
    const unblocked = control.unblock({
      updatedBy: 'alice',
      reason: 'user reviewed',
    });
    assert.equal(unblocked.blocked, false);
    assert.equal(unblocked.previousGeneration, 1);
    assert.equal(unblocked.generation, 2);
    assert.equal(control.get().blocked, false);
    assert.equal(control.get().generation, 2);

    assertControlCode(
      () => control.assertExecutionAllowed({ generation: 1 }),
      'STALE_EXECUTION_GENERATION',
    );
    assert.equal(control.assertExecutionAllowed({ generation: 2 }).generation, 2);

    const audit = project.db.prepare(
      "SELECT payload FROM audit_log WHERE project_id = ? AND action = 'execution.unblocked'",
    ).get(project.projectId);
    const payload = JSON.parse(audit.payload).payload;
    assert.equal(payload.previousGeneration, 1);
    assert.equal(payload.generation, 2);

    assertControlCode(
      () => control.unblock({ updatedBy: 'alice' }),
      'PROJECT_NOT_BLOCKED',
    );
  } finally {
    closeProject(project);
  }
});

test('B4.1-05：已完成的 Kill 发现新失败时重新进入未完成', () => {
  const { project, control } = setup();
  try {
    control.block({ updatedBy: 'alice' });
    assert.equal(control.completeKill({ updatedBy: 'alice' }).completed, true);
    const failed = control.completeKill({
      updatedBy: 'alice',
      failures: ['session close failed'],
    });
    assert.equal(failed.completed, false);
    assert.equal(control.get().killCompletedAt, null);
    assertControlCode(
      () => control.unblock({ updatedBy: 'alice' }),
      'PROJECT_KILL_INCOMPLETE',
    );
  } finally {
    closeProject(project);
  }
});

test('B4.1-03：blocked 阻断执行，解除后旧 generation 仍被拒绝', () => {
  const { project, control } = setup();
  try {
    assert.equal(control.assertExecutionAllowed().generation, 0);
    control.block({ updatedBy: 'alice' });
    assertControlCode(
      () => control.assertExecutionAllowed(),
      'PROJECT_EXECUTION_BLOCKED',
    );
    control.completeKill({ updatedBy: 'alice' });
    control.unblock({ updatedBy: 'alice', reason: 'resume' });
    assertControlCode(
      () => control.assertExecutionAllowed({ generation: 0 }),
      'STALE_EXECUTION_GENERATION',
    );
    assert.ok(control.assertExecutionAllowed({ generation: 2 }));
  } finally {
    closeProject(project);
  }
});

test('B4.1-04：B4 迁移具备 kill_started_at / kill_completed_at', () => {
  const { project } = setup();
  try {
    const columns = project.db.prepare(
      "PRAGMA table_info('project_execution_controls')",
    ).all().map((column) => column.name);
    assert.ok(columns.includes('kill_started_at'));
    assert.ok(columns.includes('kill_completed_at'));
  } finally {
    closeProject(project);
  }
});
