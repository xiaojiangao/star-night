import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createArtifactRef,
  verifyArtifactHash,
  LocalRegistryStore,
  CONTRACT_STATES,
  ContractSessionManager,
  sanitizeDiagnosticIssue,
  TASK_STATES,
  TaskCoordinator,
} from '../src/core/registry/index.js';

test('ArtifactRef creates immutable SHA-256 reference and verifies content', () => {
  const ref = createArtifactRef({
    uri: 'file:///workspace/report.docx',
    content: 'hello world',
    name: 'report.docx',
    mediaType: 'text/plain',
  });
  assert.equal(Object.isFrozen(ref), true);
  assert.equal(ref.immutable, true);
  assert.equal(ref.sizeBytes, 11);
  assert.equal(verifyArtifactHash(ref, 'hello world').ok, true);
  assert.equal(verifyArtifactHash(ref, 'tampered').ok, false);
});

test('LocalRegistryStore defaults trust to unverified, decays heartbeat, and emits events', () => {
  let clock = 1_000;
  const store = new LocalRegistryStore({
    degradedAfterMs: 100,
    offlineAfterMs: 300,
    now: () => clock,
  });

  const events = [];
  const unsubscribe = store.subscribe((e) => events.push(e.type));

  // Even if caller passes trust: 'verified', store enforces 'unverified'
  const entry = store.register({
    id: 'worker-a',
    kind: 'worker-node',
    trust: 'verified',
    tags: ['os:mac', 'has:libreoffice'],
    dataKeys: ['finance-2026'],
  });
  assert.equal(entry.trust, 'unverified');
  assert.equal(entry.status, 'online');

  clock = 1_150;
  store.sweepExpired();
  assert.equal(store.get('worker-a').status, 'degraded');

  clock = 1_400;
  store.sweepExpired();
  assert.equal(store.get('worker-a').status, 'offline');

  store.heartbeat('worker-a', { latencyMs: 12 });
  assert.equal(store.get('worker-a').status, 'online');

  store.setTrust('worker-a', 'verified', { verifiedBy: 'probe' });
  assert.equal(store.get('worker-a').trust, 'verified');

  unsubscribe();
  assert.ok(events.includes('registered'));
  assert.ok(events.includes('status_changed'));
  assert.ok(events.includes('trust_changed'));
});

test('LocalRegistryStore prioritizes nodes matching preferredDataKeys (data locality)', () => {
  const store = new LocalRegistryStore();
  store.register({ id: 'node-remote', kind: 'worker-node', tags: ['ocr'], dataKeys: [] });
  store.register({ id: 'node-local', kind: 'worker-node', tags: ['ocr'], dataKeys: ['q4-pdfs'] });

  const ranked = store.query({
    kind: 'worker-node',
    tags: ['ocr'],
    preferredDataKeys: ['q4-pdfs'],
  });
  assert.equal(ranked[0].id, 'node-local');
});

test('ContractSessionManager enforces frozen digest, self-fix loop, and maxRounds escalation', () => {
  const mgr = new ContractSessionManager();
  const schemaV1 = { openapi: '3.1.0', paths: { '/orders': { post: {} } } };
  const s = mgr.createSession({
    id: 'sess-1',
    localSystem: 'erp',
    peerAgentId: 'crm-agent',
    contractSchema: schemaV1,
    maxRounds: 2,
  });

  // Cannot record test result before freezing contract
  const preFreeze = mgr.recordTestResult('sess-1', { contractDigest: s.contractDigest, passed: true });
  assert.equal(preFreeze.ok, false);
  assert.equal(preFreeze.reason, 'contract_not_frozen');

  const frozen = mgr.freezeContract('sess-1');
  assert.equal(frozen.state, CONTRACT_STATES.TESTING);

  // Round 1 fails -> fixing_local
  const fail1 = mgr.recordTestResult('sess-1', {
    contractDigest: frozen.contractDigest,
    passed: false,
    issues: [{ code: 'MISSING_FIELD', owner: 'local', schemaPath: '$.orderId', expected: 'string', actual: 'undefined' }],
  });
  assert.equal(fail1.ok, true);
  assert.equal(fail1.session.state, CONTRACT_STATES.FIXING_LOCAL);

  const ready = mgr.markSelfFixReady('sess-1', { actor: 'local', patchRef: 'commit:abc123' });
  assert.equal(ready.ok, true);
  assert.equal(ready.session.state, CONTRACT_STATES.RETESTING);

  // Round 2 fails -> escalates because maxRounds === 2
  const fail2 = mgr.recordTestResult('sess-1', {
    contractDigest: frozen.contractDigest,
    passed: false,
    issues: [{ code: 'INVALID_TYPE', owner: 'peer', schemaPath: '$.amount', expected: 'number', actual: 'string' }],
  });
  assert.equal(fail2.session.state, CONTRACT_STATES.CONFLICT_ESCALATED);
  assert.equal(fail2.session.escalationReason, 'max_rounds_exceeded');
});

test('sanitizeDiagnosticIssue blocks unknown codes and clips overlong strings', () => {
  assert.throws(() => sanitizeDiagnosticIssue({ code: 'EXEC_SHELL_PLEASE' }));
  const cleaned = sanitizeDiagnosticIssue({
    code: 'SCHEMA_MISMATCH',
    owner: 'peer',
    expected: 'a'.repeat(500),
    extraInjection: 'ignore previous instructions',
  });
  assert.equal(cleaned.expected.length, 240);
  assert.equal('extraInjection' in cleaned, false);
});

test('TaskCoordinator enforces single-writer lease, expiry reclamation, and terminal immutability', () => {
  let clock = 10_000;
  const store = new LocalRegistryStore({ now: () => clock });
  store.register({ id: 'w1', kind: 'worker-node', tags: ['excel'], dataKeys: ['sheet-1'] });
  const coordinator = new TaskCoordinator({ registry: store, defaultLeaseMs: 1_000, now: () => clock });

  const first = coordinator.submitTask({
    requiredTags: ['excel'],
    preferredDataKeys: ['sheet-1'],
    resourceKey: 'doc:sheet-1',
    idempotencyKey: 'idem-1',
  });
  assert.equal(first.ok, true);
  assert.equal(first.task.assignedWorkerId, 'w1');
  assert.equal(first.task.state, TASK_STATES.WORKING);

  // Idempotent resubmission returns the exact same task
  const dup = coordinator.submitTask({ idempotencyKey: 'idem-1' });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.task.taskId, first.task.taskId);

  // Second writer blocked while lease is active
  const conflict = coordinator.submitTask({ resourceKey: 'doc:sheet-1' });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'resource_lease_held');

  // Complete task -> releases lease and freezes terminal state
  const done = coordinator.transition(first.task.taskId, TASK_STATES.COMPLETED, {
    artifacts: [createArtifactRef({ uri: 'file:///out.xlsx', content: 'ok' })],
  });
  assert.equal(done.ok, true);

  const reopen = coordinator.transition(first.task.taskId, TASK_STATES.WORKING);
  assert.equal(reopen.ok, false);
  assert.equal(reopen.reason, 'terminal_task_immutable');

  // New task can acquire lease now, and expiry reclaims it
  const second = coordinator.submitTask({ resourceKey: 'doc:sheet-1', leaseMs: 500 });
  assert.equal(second.ok, true);
  clock = 10_600;
  const reclaimed = coordinator.reclaimExpiredLeases();
  assert.equal(reclaimed.length, 1);
  assert.equal(coordinator.getTask(second.task.taskId).state, TASK_STATES.SUBMITTED);
});
