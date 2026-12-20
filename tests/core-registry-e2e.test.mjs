import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LocalRegistryStore,
  TaskCoordinator,
  TASK_STATES,
  ContractSessionManager,
  CONTRACT_STATES,
  createCoordinatorServer,
  createWorkerClient,
  runContractSuite,
  validateAgainstSchema,
} from '../src/core/registry/index.js';

test('E2E Scenario 2: Coordinator + 2 HTTP Worker nodes with auth, data locality, and SHA-256 artifact check', async () => {
  const registry = new LocalRegistryStore();
  const coordinator = new TaskCoordinator({ registry });
  const server = createCoordinatorServer({
    registry,
    coordinator,
    authToken: 'lan-secret-token',
  });

  const { baseUrl } = await server.listen(0, '127.0.0.1');
  try {
    // Unauthorized request is rejected
    const unauth = createWorkerClient({ baseUrl, workerId: 'rogue' });
    const unauthRes = await unauth.register();
    assert.equal(unauthRes.status, 401);

    // Two workers register over HTTP (both default to trust: 'unverified')
    const workerA = createWorkerClient({
      baseUrl,
      workerId: 'mac-office',
      tags: ['ocr', 'os:mac'],
      dataKeys: ['q4-pdfs'],
      authToken: 'lan-secret-token',
    });
    const workerB = createWorkerClient({
      baseUrl,
      workerId: 'win-home',
      tags: ['ocr', 'os:win'],
      dataKeys: [],
      authToken: 'lan-secret-token',
    });

    const regA = await workerA.register();
    const regB = await workerB.register();
    assert.equal(regA.status, 200);
    assert.equal(regB.status, 200);
    assert.equal(regA.data.entry.trust, 'unverified');

    await workerA.sendHeartbeat({ latencyMs: 14, activeTaskCount: 0 });
    await workerB.sendHeartbeat({ latencyMs: 8, activeTaskCount: 0 });

    // Submit task with data locality preference -> routed to workerA despite higher latency
    const submitted = coordinator.submitTask({
      requiredTags: ['ocr'],
      preferredDataKeys: ['q4-pdfs'],
      resourceKey: 'batch:q4-pdfs',
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.task.assignedWorkerId, 'mac-office');

    const claimed = await workerA.claimTask();
    assert.equal(claimed.status, 200);
    assert.equal(claimed.data.task.taskId, submitted.task.taskId);

    // Tampered artifact upload must be rejected with 422
    const tampered = await workerA.uploadArtifact('corrupted-bytes', {
      declaredHash: '0'.repeat(64),
    });
    assert.equal(tampered.status, 422);
    assert.equal(tampered.data.error, 'sha256_mismatch');

    // Valid immutable artifact upload succeeds and passes download verification
    const payload = 'OCR_RESULT: total=42000\n';
    const uploaded = await workerA.uploadArtifact(payload, { mediaType: 'text/plain' });
    assert.equal(uploaded.status, 201);
    const ref = uploaded.data.artifactRef;
    assert.equal(ref.immutable, true);

    const downloaded = await workerB.downloadArtifact(ref);
    assert.equal(downloaded.ok, true);
    assert.equal(downloaded.content.toString('utf8'), payload);

    // Worker completes task with artifact reference -> terminal immutable
    const done = await workerA.completeTask(submitted.task.taskId, { artifacts: [ref] });
    assert.equal(done.status, 200);
    assert.equal(done.data.task.state, TASK_STATES.COMPLETED);
    assert.equal(done.data.task.artifacts.length, 1);

    const reopen = await workerA.completeTask(submitted.task.taskId, { error: 'late-fail' });
    assert.equal(reopen.status, 409);
    assert.equal(reopen.data.reason, 'terminal_task_immutable');
  } finally {
    await server.close();
  }
});

test('E2E Scenario 1: Two independent agent handlers self-fix against frozen contract until 100% green', async () => {
  const mgr = new ContractSessionManager();
  const orderSchema = {
    type: 'object',
    required: ['orderId', 'amount', 'currency'],
    properties: {
      orderId: { type: 'string', minLength: 3 },
      amount: { type: 'number', minimum: 0 },
      currency: { type: 'string', enum: ['CNY', 'USD', 'TWD'] },
    },
  };

  const session = mgr.createSession({
    id: 'pair-erp-crm',
    localSystem: 'erp',
    peerAgentId: 'crm-agent',
    contractSchema: orderSchema,
    maxRounds: 4,
  });
  const frozen = mgr.freezeContract(session.id);

  // Simulated isolated repos: neither side can mutate the other's code.
  let localImpl = () => ({ status: 200, body: { amount: 120, currency: 'CNY' } }); // missing orderId
  let peerImpl = () => ({ status: 200, body: { orderId: 'ORD-9', amount: '120', currency: 'CNY' } }); // wrong type

  const cases = [
    { name: 'local-order', endpoint: 'POST /orders', owner: 'local', expectedStatus: 200, expectedSchema: orderSchema },
    { name: 'peer-order', endpoint: 'POST /orders', owner: 'peer', expectedStatus: 200, expectedSchema: orderSchema },
  ];

  // Round 1: fails and routes structured diagnostics to each owner
  const round1 = await runContractSuite({
    sessionManager: mgr,
    sessionId: session.id,
    contractDigest: frozen.contractDigest,
    testCases: cases,
    invokeTarget: async (tc) => (tc.owner === 'local' ? localImpl() : peerImpl()),
  });

  assert.equal(round1.passed, false);
  assert.equal(round1.session.state, CONTRACT_STATES.FIXING_LOCAL);
  assert.ok(round1.issues.some((i) => i.owner === 'local' && i.code === 'MISSING_FIELD'));
  assert.ok(round1.issues.some((i) => i.owner === 'peer' && i.code === 'INVALID_TYPE'));

  // Each side fixes ONLY its own implementation
  localImpl = () => ({ status: 200, body: { orderId: 'ORD-1', amount: 120, currency: 'CNY' } });
  peerImpl = () => ({ status: 200, body: { orderId: 'ORD-9', amount: 120, currency: 'CNY' } });
  mgr.markSelfFixReady(session.id, { actor: 'local', patchRef: 'local-commit:1' });

  // Round 2: re-test passes 100%
  const round2 = await runContractSuite({
    sessionManager: mgr,
    sessionId: session.id,
    contractDigest: frozen.contractDigest,
    testCases: cases,
    invokeTarget: async (tc) => (tc.owner === 'local' ? localImpl() : peerImpl()),
  });

  assert.equal(round2.passed, true);
  assert.equal(round2.passedCount, 2);
  assert.equal(round2.session.state, CONTRACT_STATES.PASSED);
});

test('validateAgainstSchema checks enum, minimum, and array items cleanly', () => {
  const issues = validateAgainstSchema(
    { tags: ['ok', 123], score: -1, env: 'staging' },
    {
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string' } },
        score: { type: 'number', minimum: 0 },
        env: { type: 'string', enum: ['dev', 'prod'] },
      },
    },
    { owner: 'peer' },
  );
  assert.equal(issues.length, 3);
  assert.ok(issues.every((i) => i.owner === 'peer'));
});
