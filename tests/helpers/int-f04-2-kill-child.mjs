import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MockToolProvider } from '../../src/core/provider.js';
import { startServer } from '../../src/server.js';

const root = process.env.INT_F04_ROOT;
if (!root) {
  console.error('missing INT_F04_ROOT');
  process.exit(2);
}

mkdirSync(path.join(root, 'src'), { recursive: true });
writeFileSync(path.join(root, 'src', 'A.java'), 'class A { void x() {} }\n');

let nextProvider = null;
let sequence = 0;

function provider(script) {
  return new MockToolProvider({ script });
}

async function jsonRequest(base, method, pathname, body = null) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: response.status, body: parsed };
}

async function waitFor(check, { timeout = 8000, interval = 40 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error('等待超时');
}

try {
  const info = await startServer({
    port: 0,
    root,
    watch: false,
    processInstanceId: 'proc-int-f04-2-child',
    singleInstanceOwned: true,
    agentToolProviderFactory: () => nextProvider,
    agentToolHooksFactory: ({ wait }) => {
      if (wait?.approvalKind !== 'save') return null;
      return {
        onIntentCommitted() {
          process.kill(process.pid, 'SIGKILL');
        },
      };
    },
  });
  const base = `http://127.0.0.1:${info.port}`;

  const opened = await jsonRequest(base, 'POST', '/api/documents/open', {
    root,
    file: 'src/A.java',
    mode: 'edit',
  });
  if (opened.status !== 200) throw new Error(`open failed: ${JSON.stringify(opened.body)}`);

  const proposed = await jsonRequest(base, 'POST', '/api/documents/proposals', {
    root,
    sessionId: opened.body.session.sessionId,
    rationale: 'INT-F04.2 SIGKILL save',
    operations: [{
      op: 'replace_text',
      start: 0,
      end: 7,
      before: 'class A',
      after: 'class B',
    }],
  });
  if (proposed.status !== 200) throw new Error(`propose failed: ${JSON.stringify(proposed.body)}`);
  const proposal = proposed.body.proposal;
  const operationId = proposal.operations[0].id;

  const reviewed = await jsonRequest(base, 'POST', '/api/documents/proposals/review', {
    root,
    proposalId: proposal.proposalId,
    decisions: [{ operationId, decision: 'accept' }],
  });
  if (reviewed.status !== 200) throw new Error(`review failed: ${JSON.stringify(reviewed.body)}`);

  const applyApproval = await jsonRequest(base, 'POST', '/api/documents/proposals/apply-approval', {
    root,
    proposalId: proposal.proposalId,
  });
  if (applyApproval.status !== 200) throw new Error(`apply approval failed: ${JSON.stringify(applyApproval.body)}`);

  const applied = await jsonRequest(base, 'POST', '/api/documents/proposals/apply', {
    root,
    proposalId: proposal.proposalId,
    approvalId: applyApproval.body.approvalId,
    approvalToken: applyApproval.body.approvalToken,
  });
  if (applied.status !== 200) throw new Error(`apply failed: ${JSON.stringify(applied.body)}`);
  const transactionId = applied.body.transaction.transactionId;

  const verified = await jsonRequest(base, 'POST', '/api/documents/edit-transactions/verify', {
    root,
    transactionId,
  });
  if (verified.status !== 200 || verified.body.ok !== true) {
    throw new Error(`verify failed: ${JSON.stringify(verified.body)}`);
  }
  const transaction = await jsonRequest(
    base,
    'GET',
    `/api/documents/edit-transactions?root=${encodeURIComponent(root)}&transactionId=${transactionId}`,
  );
  if (transaction.status !== 200) throw new Error(`transaction query failed: ${JSON.stringify(transaction.body)}`);

  nextProvider = provider([
    {
      toolCalls: [{
        callId: `save-kill-${++sequence}`,
        name: 'document.save',
        arguments: {
          transactionId,
          expectedVersionId: transaction.body.transaction.base_version_id,
          contentHash: transaction.body.transaction.working_content_hash,
        },
      }],
    },
    { text: 'save requested' },
  ]);

  const saveRun = await jsonRequest(base, 'POST', '/api/agent-tools/run', {
    root,
    question: 'save crash',
    idempotencyKey: `save-kill-run-${++sequence}`,
    provider: 'mock',
    model: 'mock',
    proposalId: proposal.proposalId,
    transactionId,
    originRunId: 'origin-save-kill',
  });
  if (saveRun.status !== 202) throw new Error(`save run failed: ${JSON.stringify(saveRun.body)}`);

  const waiting = await waitFor(async () => {
    const current = await jsonRequest(
      base,
      'GET',
      `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${saveRun.body.runId}`,
    );
    return current.body.wait ? current.body : null;
  });

  fetch(`${base}/api/agent-tools/wait/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      root,
      idempotencyKey: `save-kill-approve-${++sequence}`,
      waitId: waiting.wait.waitId,
      runId: saveRun.body.runId,
    }),
  }).catch(() => {});

  setTimeout(() => process.kill(process.pid, 'SIGKILL'), 8000);
} catch (error) {
  console.error(error?.stack ?? String(error));
  process.exit(2);
}
