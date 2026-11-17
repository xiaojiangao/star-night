import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { MockToolProvider } from '../src/core/provider.js';
import { startServer } from '../src/server.js';

const roots = [];
let sequence = 0;

function setupRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-int-f04-2-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');
  return root;
}

function cleanup(root) {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort
  }
}

async function jsonRequest(base, method, pathname, body = null) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function waitFor(check, { timeout = 6000, interval = 40 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('等待超时');
}

function provider(script) {
  return new MockToolProvider({ script });
}

async function prepareTransaction(base, root, { verify }) {
  const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
    root,
    file: 'src/A.java',
    mode: 'edit',
  });
  assert.equal(opened.status, 200);
  const proposed = await jsonRequest(base, 'POST', '/api/documents/proposals', {
    root,
    sessionId: opened.body.session.sessionId,
    rationale: 'INT-F04.2 save',
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 7,
      before: 'class A',
      after: 'class B',
    }],
  });
  assert.equal(proposed.status, 200);
  const proposal = proposed.body.proposal;
  const operationId = proposal.operations[0].id;
  const reviewed = await jsonRequest(base, 'POST', '/api/documents/proposals/review', {
    root,
    proposalId: proposal.proposalId,
    decisions: [{ operationId, decision: 'accept' }],
  });
  assert.equal(reviewed.status, 200);
  const applyApproval = await jsonRequest(base, 'POST', '/api/documents/proposals/apply-approval', {
    root,
    proposalId: proposal.proposalId,
  });
  assert.equal(applyApproval.status, 200);
  const applied = await jsonRequest(base, 'POST', '/api/documents/proposals/apply', {
    root,
    proposalId: proposal.proposalId,
    approvalId: applyApproval.body.approvalId,
    approvalToken: applyApproval.body.approvalToken,
  });
  assert.equal(applied.status, 200);
  const transactionId = applied.body.transaction.transactionId;
  if (verify) {
    const verified = await jsonRequest(base, 'POST', '/api/documents/edit-transactions/verify', {
      root,
      transactionId,
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.ok, true);
  }
  const transaction = await jsonRequest(
    base,
    'GET',
    `/api/documents/edit-transactions?root=${encodeURIComponent(root)}&transactionId=${transactionId}`,
  );
  assert.equal(transaction.status, 200);
  return {
    sessionId: opened.body.session.sessionId,
    proposal,
    transaction: transaction.body.transaction,
    applyApprovalId: applyApproval.body.approvalId,
    transactionId,
  };
}

async function startSaveRun(base, root, prepared, nextProvider) {
  nextProvider.provider = provider([
    {
      toolCalls: [{
        callId: `save-${++sequence}`,
        name: 'document.save',
        arguments: {
          transactionId: prepared.transactionId,
          expectedVersionId: prepared.transaction.base_version_id,
          contentHash: prepared.transaction.working_content_hash,
        },
      }],
    },
    { text: 'save requested' },
  ]);
  const created = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
    root,
    question: 'save the verified transaction',
    idempotencyKey: `save-run-${++sequence}`,
    provider: 'mock',
    model: 'mock',
    originRunId: 'origin-run-int-f04',
    proposalId: prepared.proposal.proposalId,
    transactionId: prepared.transactionId,
  });
  assert.equal(created.status, 202);
  const waiting = await waitFor(async () => {
    const current = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${created.body.runId}`,
    );
    return current.body.wait ? current.body : null;
  });
  return { created: created.body, waiting };
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

test('INT-F04.2：独立 Save Wait/Approval → B3 Save Handler → ResultVerifier', async () => {
  const root = setupRoot();
  const nextProvider = { provider: null };
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-save',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider.provider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let db = null;
  try {
    const prepared = await prepareTransaction(base, root, { verify: true });
    const { created, waiting } = await startSaveRun(base, root, prepared, nextProvider);
    assert.equal(waiting.wait.approvalKind, 'save');
    assert.equal(created.transactionId, prepared.transactionId);
    assert.equal(created.proposalId, prepared.proposal.proposalId);
    assert.equal(created.originRunId, 'origin-run-int-f04');

    const invalidAcceptance = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: `save-bad-acceptance-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.runId,
      acceptanceId: 'not-applicable-to-save',
    });
    assert.equal(invalidAcceptance.status, 409);
    assert.equal(invalidAcceptance.body.code, 'AGENT_TOOL_SAVE_ACCEPTANCE_NOT_APPLICABLE');

    const approveKey = `save-approve-${++sequence}`;
    const approved = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: approveKey,
      waitId: waiting.wait.waitId,
      runId: created.runId,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'done');
    assert.ok(approved.body.toolResult.versionId);
    assert.ok(approved.body.toolResult.saveReceiptId);
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), 'class B { void x() {} }\n');

    const replay = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: approveKey,
      waitId: waiting.wait.waitId,
      runId: created.runId,
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotentReplay, true);

    db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const projectId = db.prepare('SELECT id FROM projects WHERE root = ?').get(root).id;
    const wait = db.prepare(
      'SELECT approval_id FROM agent_run_waits WHERE id = ?',
    ).get(waiting.wait.waitId);
    const saveApproval = db.prepare(
      'SELECT kind, used_at FROM execution_approvals WHERE id = ?',
    ).get(wait.approval_id);
    assert.equal(saveApproval.kind, 'save');
    assert.ok(saveApproval.used_at > 0);
    assert.notEqual(wait.approval_id, prepared.applyApprovalId);
    const receipts = db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ? AND status = ?',
    ).get(prepared.transactionId, 'saved').count;
    assert.equal(receipts, 1);
    const versions = db.prepare(
      'SELECT COUNT(*) AS count FROM document_versions WHERE document_id = ?',
    ).get(db.prepare('SELECT document_id FROM edit_transactions WHERE id = ?')
      .get(prepared.transactionId).document_id).count;
    assert.ok(versions >= 2);
    const toolCall = db.prepare(`
      SELECT status FROM tool_calls
      WHERE project_id = ? AND tool = 'document.save'
      ORDER BY created_at DESC LIMIT 1
    `).get(projectId);
    assert.equal(toolCall.status, 'succeeded');
  } finally {
    if (db) db.close();
    await info.shutdown();
  }
});

test('INT-F04.2：Verify 未通过拒绝 Save；验证后可重新审批', async () => {
  const root = setupRoot();
  const nextProvider = { provider: null };
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-save-verify',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider.provider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  try {
    const prepared = await prepareTransaction(base, root, { verify: false });
    const { created, waiting } = await startSaveRun(base, root, prepared, nextProvider);
    const original = readFileSync(path.join(root, 'src', 'A.java'), 'utf8');
    const rejected = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: `save-unverified-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.runId,
    });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, 'TRANSACTION_NOT_VERIFIED');
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), original);

    const raw = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    try {
      const wait = raw.prepare(
        'SELECT status, approval_id FROM agent_run_waits WHERE id = ?',
      ).get(waiting.wait.waitId);
      assert.equal(wait.status, 'pending');
      assert.equal(wait.approval_id, null);
      const approvals = raw.prepare(
        "SELECT COUNT(*) AS count FROM execution_approvals WHERE kind = 'save'",
      ).get().count;
      assert.equal(approvals, 0);
      const claims = raw.prepare(
        'SELECT COUNT(*) AS count FROM agent_run_executions',
      ).get().count;
      assert.equal(claims, 0);
      const saveCalls = raw.prepare(
        "SELECT COUNT(*) AS count FROM tool_calls WHERE tool = 'document.save'",
      ).get().count;
      assert.equal(saveCalls, 0);
    } finally {
      raw.close();
    }

    const verified = await jsonRequest(base, 'POST', '/api/documents/edit-transactions/verify', {
      root,
      transactionId: prepared.transactionId,
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.ok, true);

    const approved = await jsonRequest(base, 'POST', '/api/agent-tools/wait/approve', {
      root,
      idempotencyKey: `save-verified-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.runId,
    });
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, 'done');
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), 'class B { void x() {} }\n');
  } finally {
    await info.shutdown();
  }
});

test('INT-F04.2：拒绝 Save 后文件/Version/Receipt/Handler 均不变', async () => {
  const root = setupRoot();
  const nextProvider = { provider: null };
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-save-deny',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider.provider,
  });
  const base = `http://127.0.0.1:${info.port}`;
  let db = null;
  try {
    const prepared = await prepareTransaction(base, root, { verify: true });
    const before = readFileSync(path.join(root, 'src', 'A.java'), 'utf8');
    const { created, waiting } = await startSaveRun(base, root, prepared, nextProvider);
    const denied = await jsonRequest(base, 'POST', '/api/agent-tools/wait/deny', {
      root,
      idempotencyKey: `save-deny-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: created.runId,
      reason: 'user rejected save',
    });
    assert.equal(denied.status, 200);
    assert.equal(denied.body.status, 'denied');
    assert.equal(readFileSync(path.join(root, 'src', 'A.java'), 'utf8'), before);

    db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
    const wait = db.prepare(
      'SELECT status FROM agent_run_waits WHERE id = ?',
    ).get(waiting.wait.waitId);
    assert.equal(wait.status, 'denied');
    const transaction = db.prepare(
      'SELECT status FROM edit_transactions WHERE id = ?',
    ).get(prepared.transactionId);
    assert.equal(transaction.status, 'verified');
    const receipts = db.prepare(
      'SELECT COUNT(*) AS count FROM document_save_receipts WHERE transaction_id = ?',
    ).get(prepared.transactionId).count;
    assert.equal(receipts, 0);
    const saveCalls = db.prepare(
      "SELECT COUNT(*) AS count FROM tool_calls WHERE tool = 'document.save'",
    ).get().count;
    assert.equal(saveCalls, 0);
  } finally {
    if (db) db.close();
    await info.shutdown();
  }
});
