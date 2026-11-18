import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CircuitBreaker,
  MockTransactionStore,
  MockTurnRecordStore,
  MockWorker,
  recoveryDecision,
  runRecordedCase,
} from './harness.mjs';

const META_BASE = {
  verification_level: 'mock',
  claim_scope: 'mock_behavior',
  mock_state_model: 'CircuitBreaker in-memory probe lease',
  mock_transaction_model: 'none',
  limitations: 'Mock 状态机；不验证真实并发、真实计时器、真实进程或数据库；不证明 Provider 请求、ToolCall 或持久化记录的端到端幂等。',
};

function snapshot(breaker) {
  return {
    state: breaker.state,
    failures: [...breaker.failures],
    generation: breaker.generation,
    probe: breaker.probe ? { ...breaker.probe } : null,
    cooldownUntil: breaker.cooldownUntil,
  };
}

test('P2-R-03 expired probe results are rejected without cleanup', async () => runRecordedCase(
  'P2-R-03',
  {
    ...META_BASE,
    name: 'expired probe results are rejected without cleanup',
    preconditions: '可控时钟；CircuitBreaker 为 test-only Mock 状态机；threshold=1、cooldownMs=100、probeTtlMs=100',
    steps: '按 t=0 open、t=100 获取 probe A、t=250/251 在未清理时提交迟到成功/失败、t=252 清理、t=352 获取 probe B、t=353 旧 token 与新 token 提交',
    expected: '过期未清理的迟到成功与失败均返回 applied=false / probe_expired 且状态不变；清理后旧 token 不可用；新 generation 不被旧结果污染',
  },
  () => {
    const breaker = new CircuitBreaker({
      threshold: 1,
      windowMs: 60000,
      cooldownMs: 100,
      probeTtlMs: 100,
    });

    breaker.recordFailure(0);
    assert.equal(breaker.state, 'open');

    const probeA = breaker.acquireProbe('a', 100);
    assert.ok(probeA?.token);
    assert.equal(probeA.expiresAt, 200);
    assert.equal(breaker.state, 'half-open');
    assert.equal(breaker.acquireProbe('b', 100), null);

    const beforeExpired = snapshot(breaker);

    const lateSuccess = breaker.completeProbe(probeA.token, true, 250);
    assert.deepEqual(lateSuccess, { applied: false, reason: 'probe_expired' });
    assert.deepEqual(snapshot(breaker), beforeExpired);

    const lateFailure = breaker.completeProbe(probeA.token, false, 251);
    assert.deepEqual(lateFailure, { applied: false, reason: 'probe_expired' });
    assert.deepEqual(snapshot(breaker), beforeExpired);
    assert.equal(breaker.acquireProbe('c', 251), null);

    assert.equal(breaker.expireProbe(252), true);
    assert.equal(breaker.state, 'open');
    assert.equal(breaker.probe, null);
    assert.equal(breaker.generation, 3);
    assert.equal(breaker.cooldownUntil, 352);

    assert.deepEqual(breaker.completeProbe(probeA.token, true, 253), { applied: false });
    assert.equal(breaker.acquireProbe('b', 351), null);

    const probeB = breaker.acquireProbe('b', 352);
    assert.ok(probeB?.token);
    assert.equal(probeB.generation, 4);
    assert.equal(probeB.expiresAt, 452);
    assert.notEqual(probeB.token, probeA.token);

    assert.deepEqual(breaker.completeProbe(probeA.token, true, 353), { applied: false });
    assert.equal(breaker.state, 'half-open');
    assert.equal(breaker.generation, 4);

    const appliedB = breaker.completeProbe(probeB.token, true, 353);
    assert.deepEqual(appliedB, { applied: true, state: 'closed' });
    assert.equal(breaker.state, 'closed');
    assert.deepEqual(breaker.failures, []);
    assert.equal(breaker.generation, 5);
    assert.equal(breaker.probe, null);

    assert.deepEqual(breaker.completeProbe(probeA.token, false, 354), { applied: false });
    assert.equal(breaker.state, 'closed');
    assert.deepEqual(breaker.failures, []);
    assert.equal(breaker.generation, 5);

    assert.deepEqual(breaker.completeProbe(probeB.token, true, 355), { applied: false });
    assert.equal(breaker.state, 'closed');
    assert.equal(breaker.generation, 5);
  },
));

const R5_META_BASE = {
  ...META_BASE,
  mock_state_model: 'two independent workers + persisted prepared/requested record + CAS reference model',
};

function initialRecord() {
  return {
    recordId: 'rec-1',
    state: 'prepared',
    requestId: 'req-1',
    turnId: 'turn-1',
    generation: 1,
    version: 7,
    lastWorker: null,
  };
}

test('P2-R-04A prepared record has exactly one CAS takeover winner', async () => runRecordedCase(
  'P2-R-04A',
  {
    ...R5_META_BASE,
    name: 'prepared record has exactly one CAS takeover winner',
    preconditions: '初始 prepared 记录 version=7；两个独立 worker 读取同一 version；worker-A 在 CAS 前退出（不执行 CAS）',
    steps: 'R1/R2 以相同 expectedVersion/expectedState 竞争 prepared→requested CAS；胜出者消费一次发送资格；失败者尝试重读、重试与新身份',
    expected: '恰好一个 CAS 胜出；记录 version=8、state=requested；失败者零发送/零 Claim/零 Handler、零新身份；胜出者使用原 request_id/turn_id',
  },
  () => {
    const identity = { requestId: 'req-1', turnId: 'turn-1' };
    const store = new MockTurnRecordStore(initialRecord());
    const workerA = new MockWorker('worker-a');
    const recovery1 = new MockWorker('recovery-1');
    const recovery2 = new MockWorker('recovery-2');

    const workerAView = store.read();
    assert.equal(workerAView.state, 'prepared');
    assert.equal(workerAView.version, 7);
    assert.equal(store.read().state, 'prepared');
    assert.equal(store.read().version, 7);
    assert.equal(workerA.sendCalls, 0);

    const view1 = store.read();
    const view2 = store.read();
    assert.deepEqual(view1, view2);
    assert.equal(view1.version, 7);
    assert.equal(view2.version, 7);

    const cas1 = store.compareAndSet({
      expectedVersion: view1.version,
      expectedState: view1.state,
      nextState: 'requested',
      worker: recovery1,
      identity,
    });
    const cas2 = store.compareAndSet({
      expectedVersion: view2.version,
      expectedState: view2.state,
      nextState: 'requested',
      worker: recovery2,
      identity,
    });

    assert.equal(cas1.won, true);
    assert.equal(cas2.won, false);
    assert.equal(cas2.reason, 'version_mismatch');
    assert.equal(store.writes.length, 1);

    const record = store.read();
    assert.equal(record.state, 'requested');
    assert.equal(record.version, 8);
    assert.equal(record.lastWorker, 'recovery-1');
    assert.equal(record.requestId, 'req-1');
    assert.equal(record.turnId, 'turn-1');

    const winner = cas1.won ? recovery1 : recovery2;
    const loser = cas1.won ? recovery2 : recovery1;

    assert.deepEqual(winner.send(store, cas1.grant, identity), {
      sent: true,
      requestId: 'req-1',
      turnId: 'turn-1',
    });
    assert.equal(winner.sendCalls, 1);
    assert.equal(winner.usedRequestId, 'req-1');
    assert.equal(winner.usedTurnId, 'turn-1');
    assert.deepEqual(winner.send(store, cas1.grant, identity), {
      sent: false,
      reason: 'grant_consumed',
    });
    assert.equal(winner.sendCalls, 1);
    assert.deepEqual(winner.claim(store, cas1.grant, identity), { claimed: true });
    assert.deepEqual(winner.handle(store, cas1.grant, identity), { handled: true });
    assert.equal(winner.claimCalls, 1);
    assert.equal(winner.handlerCalls, 1);

    assert.deepEqual(loser.send(store, null, identity), {
      sent: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(loser.claim(store, null, identity), {
      claimed: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(loser.handle(store, null, identity), {
      handled: false,
      reason: 'grant_not_issued',
    });
    assert.equal(loser.sendCalls, 0);
    assert.equal(loser.claimCalls, 0);
    assert.equal(loser.handlerCalls, 0);
    assert.equal(loser.usedRequestId, null);
    assert.equal(loser.usedTurnId, null);

    const forgedGrant = {
      granted: true,
      workerId: 'recovery-1',
      requestId: 'req-1',
      turnId: 'turn-1',
      remaining: 1,
    };
    assert.deepEqual(loser.send(store, forgedGrant, identity), {
      sent: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(loser.claim(store, forgedGrant, identity), {
      claimed: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(loser.handle(store, forgedGrant, identity), {
      handled: false,
      reason: 'grant_not_issued',
    });

    assert.deepEqual(loser.send(store, cas1.grant, identity), {
      sent: false,
      reason: 'grant_worker_mismatch',
    });
    assert.deepEqual(loser.claim(store, cas1.grant, identity), {
      claimed: false,
      reason: 'grant_worker_mismatch',
    });
    assert.deepEqual(loser.handle(store, cas1.grant, identity), {
      handled: false,
      reason: 'grant_worker_mismatch',
    });

    const sameIdWorker = new MockWorker('recovery-1');
    assert.deepEqual(sameIdWorker.send(store, cas1.grant, identity), {
      sent: false,
      reason: 'grant_worker_mismatch',
    });
    assert.deepEqual(sameIdWorker.claim(store, cas1.grant, identity), {
      claimed: false,
      reason: 'grant_worker_mismatch',
    });
    assert.deepEqual(sameIdWorker.handle(store, cas1.grant, identity), {
      handled: false,
      reason: 'grant_worker_mismatch',
    });
    assert.equal(sameIdWorker.sendCalls, 0);
    assert.equal(sameIdWorker.claimCalls, 0);
    assert.equal(sameIdWorker.handlerCalls, 0);

    const retry = store.compareAndSet({
      expectedVersion: store.read().version,
      expectedState: store.read().state,
      nextState: 'requested',
      worker: recovery2,
      identity,
    });
    assert.equal(retry.won, false);
    assert.equal(retry.reason, 'invalid_transition');
    assert.equal(retry.grant, null);

    const newIdentityAttempt = store.compareAndSet({
      expectedVersion: store.read().version,
      expectedState: 'requested',
      nextState: 'requested',
      worker: recovery2,
      identity: { requestId: 'req-2', turnId: 'turn-2' },
    });
    assert.equal(newIdentityAttempt.won, false);
    assert.equal(newIdentityAttempt.reason, 'identity_mismatch');
    assert.equal(newIdentityAttempt.grant, null);

    assert.equal(loser.sendCalls, 0);
    assert.equal(loser.claimCalls, 0);
    assert.equal(loser.handlerCalls, 0);
    assert.deepEqual(store.read(), {
      recordId: 'rec-1',
      state: 'requested',
      requestId: 'req-1',
      turnId: 'turn-1',
      generation: 1,
      version: 8,
      lastWorker: 'recovery-1',
    });
  },
));

test('P2-R-04B requested record never re-acquires send right and stops at unknown', async () => runRecordedCase(
  'P2-R-04B',
  {
    ...R5_META_BASE,
    name: 'requested record never re-acquires send right and stops at unknown',
    preconditions: 'worker-A 成功 prepared→requested CAS 后退出；记录 state=requested、version=8；未调用发送',
    steps: '恢复决策读取 requested 记录；R1/R2 尝试重新获取发送资格、退回 prepared、生成新身份；随后按安全规则进入 unknown',
    expected: 'requested 不得回退或重新授予发送资格；恢复者零发送/零 Claim/零 Handler；unknown 为安全停止，不重试、不生成新身份',
  },
  () => {
    const identity = { requestId: 'req-1', turnId: 'turn-1' };
    const store = new MockTurnRecordStore(initialRecord());
    const recovery1 = new MockWorker('recovery-1');
    const recovery2 = new MockWorker('recovery-2');

    const view = store.read();
    const cas = store.compareAndSet({
      expectedVersion: view.version,
      expectedState: view.state,
      nextState: 'requested',
      worker: recovery1,
      identity,
    });
    assert.equal(cas.won, true);
    assert.equal(cas.grant.granted, true);
    assert.equal(store.read().state, 'requested');
    assert.equal(store.read().version, 8);

    const requested = store.read();
    assert.deepEqual(recoveryDecision(requested), {
      action: 'unknown',
      reason: 'requested_without_send_proof',
      retry: false,
    });

    const reacquire = store.compareAndSet({
      expectedVersion: requested.version,
      expectedState: 'requested',
      nextState: 'requested',
      worker: recovery2,
      identity,
    });
    assert.equal(reacquire.won, false);
    assert.equal(reacquire.reason, 'invalid_transition');
    assert.equal(reacquire.grant, null);

    const backToPrepared = store.compareAndSet({
      expectedVersion: requested.version,
      expectedState: 'requested',
      nextState: 'prepared',
      worker: recovery2,
      identity,
    });
    assert.equal(backToPrepared.won, false);
    assert.equal(backToPrepared.reason, 'invalid_transition');
    assert.equal(backToPrepared.grant, null);

    const newIdentity = store.compareAndSet({
      expectedVersion: requested.version,
      expectedState: 'requested',
      nextState: 'requested',
      worker: recovery2,
      identity: { requestId: 'req-2', turnId: 'turn-2' },
    });
    assert.equal(newIdentity.won, false);
    assert.equal(newIdentity.reason, 'identity_mismatch');
    assert.equal(newIdentity.grant, null);

    assert.deepEqual(recovery1.send(store, null, identity), {
      sent: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(recovery2.send(store, null, identity), {
      sent: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(recovery2.claim(store, null, identity), {
      claimed: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(recovery2.handle(store, null, identity), {
      handled: false,
      reason: 'grant_not_issued',
    });
    assert.deepEqual(recovery2.send(store, cas.grant, identity), {
      sent: false,
      reason: 'grant_worker_mismatch',
    });
    assert.equal(recovery1.sendCalls + recovery2.sendCalls, 0);
    assert.equal(recovery1.claimCalls + recovery2.claimCalls, 0);
    assert.equal(recovery1.handlerCalls + recovery2.handlerCalls, 0);

    const unknown = store.markUnknown({ expectedVersion: requested.version, worker: recovery2 });
    assert.equal(unknown.won, true);
    assert.equal(unknown.grant, null);
    const after = store.read();
    assert.equal(after.state, 'unknown');
    assert.equal(after.version, 9);
    assert.equal(after.requestId, 'req-1');
    assert.equal(after.turnId, 'turn-1');
    assert.equal(after.lastWorker, 'recovery-2');
    assert.equal(store.writes.length, 2);

    assert.deepEqual(recoveryDecision(after), {
      action: 'unknown',
      reason: 'safe_stop',
      retry: false,
    });

    assert.deepEqual(recovery1.send(store, cas.grant, identity), {
      sent: false,
      reason: 'grant_record_invalid',
    });
    assert.deepEqual(recovery1.claim(store, cas.grant, identity), {
      claimed: false,
      reason: 'grant_record_invalid',
    });
    assert.deepEqual(recovery1.handle(store, cas.grant, identity), {
      handled: false,
      reason: 'grant_record_invalid',
    });
    assert.equal(recovery1.sendCalls, 0);
    assert.equal(recovery1.claimCalls, 0);
    assert.equal(recovery1.handlerCalls, 0);

    const afterUnknown = store.compareAndSet({
      expectedVersion: after.version,
      expectedState: 'unknown',
      nextState: 'requested',
      worker: recovery2,
      identity,
    });
    assert.equal(afterUnknown.won, false);
    assert.equal(afterUnknown.reason, 'invalid_transition');
    assert.equal(afterUnknown.grant, null);
    assert.equal(recovery2.sendCalls, 0);
    assert.equal(recovery2.claimCalls, 0);
    assert.equal(recovery2.handlerCalls, 0);
  },
));

const R6_META_BASE = {
  ...META_BASE,
  mock_state_model: 'TurnState response_persisted -> toolcalls_persisted in-memory model',
  mock_transaction_model: 'explicit begin/insert/mark/commit/rollback/snapshot reference transaction model',
  limitations: 'Mock 事务；不验证真实 SQLite、WAL、锁竞争、进程崩溃或断电恢复；不提供 dispatch/settlement 计数器，不声称“不重复派发”已验证；只证明不产生第二套持久化记录与不重复结算事务状态。',
};

function toolCalls(prefix, count) {
  return Array.from({ length: count }, (_, index) => ({
    toolCallId: `${prefix}-call-${index + 1}`,
    receiptId: `${prefix}-receipt-${index + 1}`,
  }));
}

test('P2-R-05 mock transaction commits ToolCall receipts and state atomically', async () => runRecordedCase(
  'P2-R-05',
  {
    ...R6_META_BASE,
    name: 'mock transaction commits ToolCall receipts and state atomically',
    preconditions: '初始 response_persisted，无已提交 batch；失败注入点 insert:2 / mark_persisted / commit',
    steps: '正常提交 3 个 ToolCall；分别注入 insert/mark/commit 失败并比较提交前后快照；重复提交、同 batch 不同 receipt 集合、receipt 重绑定、冒号/竖线字段碰撞、事务内重复 receiptId、rollback 后快照',
    expected: '成功提交同时可见 3 个 ToolCall、3 个 receipt 与 toolcalls_persisted；所有失败点提交快照逐字段不变；同 batch+receipt 集合为 duplicate；不同集合/重绑定/碰撞被拒绝；事务内重复 receiptId 为 invalid_staging；rollback 不删除已提交记录',
  },
  () => {
    const calls = toolCalls('batch-1', 3);

    // 1. normal commit
    const store = new MockTransactionStore();
    const beforeCommit = store.snapshot();
    assert.deepEqual(beforeCommit, {
      state: 'response_persisted',
      toolCalls: [],
      receipts: [],
      batchId: null,
      committed: false,
    });

    assert.deepEqual(store.begin({ batchId: 'batch-1' }), { ok: true });
    for (const call of calls) assert.deepEqual(store.insertToolCall(call), { ok: true });
    assert.deepEqual(store.markToolCallsPersisted(), { ok: true });

    const committed = store.commit();
    assert.deepEqual(committed, {
      ok: true,
      duplicate: false,
      changed: true,
      receiptIds: ['batch-1-receipt-1', 'batch-1-receipt-2', 'batch-1-receipt-3'],
    });

    const after = store.snapshot();
    assert.deepEqual(after, {
      state: 'toolcalls_persisted',
      toolCalls: calls.map((call) => ({ toolCallId: call.toolCallId })),
      receipts: calls.map((call) => ({ receiptId: call.receiptId, toolCallId: call.toolCallId })),
      batchId: 'batch-1',
      committed: true,
    });
    assert.equal(store.hasReceipt('batch-1-receipt-1'), true);
    assert.equal(store.hasReceipt('batch-1-receipt-2'), true);
    assert.equal(store.hasReceipt('unknown-receipt'), false);

    // 2. insert failure
    const insertStore = new MockTransactionStore();
    const insertBefore = insertStore.snapshot();
    insertStore.begin({ batchId: 'batch-insert', failAt: 'insert:2' });
    assert.deepEqual(
      insertStore.insertToolCall({ toolCallId: 'i-call-1', receiptId: 'i-receipt-1' }),
      { ok: true },
    );
    const insertFailure = insertStore.insertToolCall({ toolCallId: 'i-call-2', receiptId: 'i-receipt-2' });
    assert.deepEqual(insertFailure, {
      ok: false,
      stage: 'insert:2',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.equal(Object.hasOwn(insertFailure, 'recording_status'), false);
    insertStore.rollback();
    assert.deepEqual(insertStore.snapshot(), insertBefore);
    assert.equal(insertStore.hasReceipt('i-receipt-1'), false);

    // 3. mark failure
    const markStore = new MockTransactionStore();
    const markBefore = markStore.snapshot();
    markStore.begin({ batchId: 'batch-mark', failAt: 'mark_persisted' });
    for (const call of toolCalls('mark', 2)) markStore.insertToolCall(call);
    const markFailure = markStore.markToolCallsPersisted();
    assert.deepEqual(markFailure, {
      ok: false,
      stage: 'mark_persisted',
      rolledBack: true,
      failureKind: 'transaction',
    });
    markStore.rollback();
    assert.deepEqual(markStore.snapshot(), markBefore);

    // 4. commit failure
    const commitStore = new MockTransactionStore();
    const commitBefore = commitStore.snapshot();
    commitStore.begin({ batchId: 'batch-commit', failAt: 'commit' });
    for (const call of toolCalls('commit', 2)) commitStore.insertToolCall(call);
    commitStore.markToolCallsPersisted();
    const commitFailure = commitStore.commit();
    assert.deepEqual(commitFailure, {
      ok: false,
      stage: 'commit',
      rolledBack: true,
      failureKind: 'transaction',
    });
    commitStore.rollback();
    assert.deepEqual(commitStore.snapshot(), commitBefore);

    // 5. rollback never deletes committed records
    store.rollback();
    assert.deepEqual(store.snapshot(), after);
    store.begin({ batchId: 'batch-1-rollback' });
    store.insertToolCall({ toolCallId: 'rb-call', receiptId: 'rb-receipt' });
    store.rollback();
    assert.deepEqual(store.snapshot(), after);

    // 6. duplicate commit
    store.begin({ batchId: 'batch-1' });
    for (const call of calls) store.insertToolCall(call);
    store.markToolCallsPersisted();
    const duplicate = store.commit();
    assert.deepEqual(duplicate, {
      ok: true,
      duplicate: true,
      changed: false,
      receiptIds: ['batch-1-receipt-1', 'batch-1-receipt-2', 'batch-1-receipt-3'],
    });
    assert.deepEqual(store.snapshot(), after);

    // 7. same batch, different receipt set
    store.begin({ batchId: 'batch-1' });
    store.insertToolCall({ toolCallId: 'batch-1-call-1', receiptId: 'batch-1-receipt-1x' });
    store.insertToolCall({ toolCallId: 'batch-1-call-2', receiptId: 'batch-1-receipt-2' });
    store.insertToolCall({ toolCallId: 'batch-1-call-3', receiptId: 'batch-1-receipt-3' });
    store.markToolCallsPersisted();
    const identityConflict = store.commit();
    assert.deepEqual(identityConflict, {
      ok: false,
      stage: 'identity_conflict',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.deepEqual(store.snapshot(), after);

    // 8. receipt rebinding
    store.begin({ batchId: 'batch-1' });
    store.insertToolCall({ toolCallId: 'rebound-call', receiptId: 'batch-1-receipt-1' });
    store.insertToolCall({ toolCallId: 'batch-1-call-2', receiptId: 'batch-1-receipt-2' });
    store.insertToolCall({ toolCallId: 'batch-1-call-3', receiptId: 'batch-1-receipt-3' });
    store.markToolCallsPersisted();
    const rebound = store.commit();
    assert.deepEqual(rebound, {
      ok: false,
      stage: 'receipt_rebound',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.deepEqual(store.snapshot(), after);

    // 9. different batch
    store.begin({ batchId: 'batch-2' });
    store.insertToolCall({ toolCallId: 'batch-2-call-1', receiptId: 'batch-2-receipt-1' });
    store.markToolCallsPersisted();
    const batchConflict = store.commit();
    assert.deepEqual(batchConflict, {
      ok: false,
      stage: 'batch_conflict',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.deepEqual(store.snapshot(), after);

    // 10. colon-delimiter collision must not be duplicate
    const collisionStore = new MockTransactionStore();
    collisionStore.begin({ batchId: 'collision-batch' });
    collisionStore.insertToolCall({ toolCallId: 'c', receiptId: 'a:b' });
    collisionStore.markToolCallsPersisted();
    assert.equal(collisionStore.commit().ok, true);
    const collisionBefore = collisionStore.snapshot();
    collisionStore.begin({ batchId: 'collision-batch' });
    collisionStore.insertToolCall({ toolCallId: 'b:c', receiptId: 'a' });
    collisionStore.markToolCallsPersisted();
    const collision = collisionStore.commit();
    assert.deepEqual(collision, {
      ok: false,
      stage: 'identity_conflict',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.notEqual(collision.duplicate, true);
    assert.deepEqual(collisionStore.snapshot(), collisionBefore);

    // 11. pipe-containing fields must not be misjudged as duplicate
    const pipeStore = new MockTransactionStore();
    pipeStore.begin({ batchId: 'pipe-batch' });
    pipeStore.insertToolCall({ toolCallId: 'c', receiptId: 'a|b' });
    pipeStore.markToolCallsPersisted();
    assert.equal(pipeStore.commit().ok, true);
    const pipeBefore = pipeStore.snapshot();
    pipeStore.begin({ batchId: 'pipe-batch' });
    pipeStore.insertToolCall({ toolCallId: 'b|c', receiptId: 'a' });
    pipeStore.markToolCallsPersisted();
    const pipe = pipeStore.commit();
    assert.deepEqual(pipe, {
      ok: false,
      stage: 'identity_conflict',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.notEqual(pipe.duplicate, true);
    assert.deepEqual(pipeStore.snapshot(), pipeBefore);

    // 12. duplicate receiptId within one transaction
    const duplicateReceiptStore = new MockTransactionStore();
    const duplicateReceiptBefore = duplicateReceiptStore.snapshot();
    duplicateReceiptStore.begin({ batchId: 'dup-receipt-batch' });
    duplicateReceiptStore.insertToolCall({ toolCallId: 'd-call-1', receiptId: 'same-receipt' });
    duplicateReceiptStore.insertToolCall({ toolCallId: 'd-call-2', receiptId: 'same-receipt' });
    duplicateReceiptStore.markToolCallsPersisted();
    const duplicateReceipt = duplicateReceiptStore.commit();
    assert.deepEqual(duplicateReceipt, {
      ok: false,
      stage: 'invalid_staging',
      rolledBack: true,
      failureKind: 'transaction',
    });
    assert.deepEqual(duplicateReceiptStore.snapshot(), duplicateReceiptBefore);
  },
));
