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
import { createServer } from '../src/server.js';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    // no body
  }
  return { response, data };
}

async function waitForJob(base, qs, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const { response, data } = await requestJson(`${base}/api/index/status?${qs}`);
    assert.equal(response.status, 200);
    if (data.job && data.job.state !== 'running') return data.job;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('索引任务超时');
}

test('M0-A HTTP API：索引、提问、Trace、原文回跳与路径限制', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-api-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    [
      '# 鉴权',
      '',
      '支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。',
      '回调失败后按 1s、5s、30s 退避重试。',
      '',
    ].join('\n'),
  );

  const server = createServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const qs = `root=${encodeURIComponent(root)}`;

  try {
    const initial = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(initial.response.status, 200);
    assert.equal(initial.data.counts.files, 0);
    assert.equal(initial.data.counts.chunks, 0);

    // Asking before the index exists starts a background job (HTTP 202)
    // instead of blocking the request thread.
    const pending = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '支付回调怎么验签？',
        provider: 'mock',
      }),
    });
    assert.equal(pending.response.status, 202);
    assert.equal(pending.data.pending, true);
    assert.equal(pending.data.job.state, 'running');

    const autoJob = await waitForJob(base, qs);
    assert.equal(autoJob.state, 'done');
    assert.ok(autoJob.stats.indexed >= 1);

    const indexed = await requestJson(`${base}/api/index`, {
      method: 'POST',
      body: JSON.stringify({ root }),
    });
    assert.equal(indexed.response.status, 202);
    const explicitJob = await waitForJob(base, qs);
    assert.equal(explicitJob.state, 'done');
    assert.equal(explicitJob.stats.files, 1);
    assert.ok(explicitJob.stats.skipped >= 1);

    const afterIndex = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(afterIndex.data.counts.files, 1);
    assert.ok(afterIndex.data.counts.chunks >= 1);
    assert.equal(afterIndex.data.latestJob.state, 'done');
    assert.equal(afterIndex.data.latestJob.stats.files, 1);

    const search = await requestJson(
      `${base}/api/search?${qs}&q=${encodeURIComponent('支付回调')}`,
    );
    assert.equal(search.response.status, 200);
    assert.ok(search.data.results.some((hit) => hit.file === 'docs/auth.md'));
    assert.ok(search.data.results.every((hit) => hit.locator && hit.quote));

    const shortSearch = await requestJson(`${base}/api/search?${qs}&q=${encodeURIComponent('支')}`);
    assert.equal(shortSearch.response.status, 400);

    const asked = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '支付回调怎么验签？',
        provider: 'mock',
      }),
    });
    assert.equal(asked.response.status, 200);
    assert.equal(asked.data.verification.status, 'verified');
    assert.match(asked.data.answer, /\[docs\/auth\.md:\d+-\d+\]/);
    assert.ok(asked.data.citations.some((citation) => citation.supported));
    assert.ok(asked.data.runId);
    assert.ok(asked.data.agentRunId, '提问应记录 agent_runs');

    const streamResponse = await fetch(`${base}/api/ask/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        question: '支付回调怎么验签？',
        provider: 'mock',
      }),
    });
    assert.equal(streamResponse.status, 200);
    assert.match(streamResponse.headers.get('content-type') || '', /text\/event-stream/);
    const streamText = await streamResponse.text();
    assert.match(streamText, /event: token/);
    const doneMatch = [...streamText.matchAll(/event: done\ndata: (.+)\n\n/g)].pop();
    assert.ok(doneMatch, '流式响应应包含 done 事件');
    const streamed = JSON.parse(doneMatch[1]);
    assert.equal(streamed.verification.status, 'verified');
    assert.match(streamed.answer, /支付回调/);

    const historyResponse = await fetch(`${base}/api/ask/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        question: '那重试呢？',
        provider: 'mock',
        history: [{ role: 'user', content: '上一轮问题：支付回调怎么验签？' }],
      }),
    });
    const historyText = await historyResponse.text();
    const historyDone = [...historyText.matchAll(/event: done\ndata: (.+)\n\n/g)].pop();
    assert.ok(historyDone);
    const historyRun = JSON.parse(historyDone[1]);
    const historyTrace = await requestJson(
      `${base}/api/trace?${qs}&runId=${encodeURIComponent(historyRun.runId)}`,
    );
    const promptStep = historyTrace.data.steps.find((step) => step.kind === 'prompt');
    assert.ok(promptStep);
    assert.match(promptStep.output.user, /上一轮问题/);

    const rulesWrite = await requestJson(`${base}/api/rules`, {
      method: 'POST',
      body: JSON.stringify({ root, content: '统一使用中文回答；支付结论必须引用 docs/auth.md。' }),
    });
    assert.equal(rulesWrite.response.status, 200);
    assert.ok(rulesWrite.data.bytes > 0);

    const rulesRead = await requestJson(`${base}/api/rules?${qs}`);
    assert.equal(rulesRead.response.status, 200);
    assert.equal(rulesRead.data.exists, true);
    assert.match(rulesRead.data.content, /统一使用中文回答/);

    const ruledAsk = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '支付回调怎么验签？',
        provider: 'mock',
      }),
    });
    assert.equal(ruledAsk.response.status, 200);
    const ruledTrace = await requestJson(
      `${base}/api/trace?${qs}&runId=${encodeURIComponent(ruledAsk.data.runId)}`,
    );
    const ruledPrompt = ruledTrace.data.steps.find((step) => step.kind === 'prompt');
    assert.ok(ruledPrompt);
    assert.match(ruledPrompt.output.system, /统一使用中文回答/);

    const memoryCreated = await requestJson(`${base}/api/memory`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        action: 'remember',
        content: '项目约定：支付回调验签使用 HMAC-SHA256。',
        type: 'decision',
      }),
    });
    assert.equal(memoryCreated.response.status, 200);
    assert.equal(memoryCreated.data.memory.status, 'active');

    const memoryList = await requestJson(`${base}/api/memory?${qs}&status=all`);
    assert.equal(memoryList.response.status, 200);
    assert.ok(memoryList.data.memories.some(
      (memory) => memory.id === memoryCreated.data.memory.id,
    ));

    const idempotentBody = {
      root,
      requestId: 'api-memory-1',
      action: 'remember',
      content: '幂等 API 写入：支付回调统一使用 HMAC-SHA256。',
      type: 'fact',
    };
    const memoryFirst = await requestJson(`${base}/api/memory`, {
      method: 'POST',
      body: JSON.stringify(idempotentBody),
    });
    const memoryRetry = await requestJson(`${base}/api/memory`, {
      method: 'POST',
      body: JSON.stringify(idempotentBody),
    });
    assert.equal(memoryRetry.data.memory.id, memoryFirst.data.memory.id);
    assert.equal(memoryRetry.data.idempotentReplay, true);
    const idempotentList = await requestJson(`${base}/api/memory?${qs}&status=all`);
    assert.equal(
      idempotentList.data.memories.filter(
        (memory) => memory.content.includes('幂等 API 写入'),
      ).length,
      1,
      '同一 requestId 重试不能重复写入',
    );

    const memoryForgotten = await requestJson(`${base}/api/memory`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        action: 'forget',
        id: memoryCreated.data.memory.id,
      }),
    });
    assert.equal(memoryForgotten.data.memory.status, 'archived');

    const exported = await requestJson(`${base}/api/export?${qs}`);
    assert.equal(exported.response.status, 200);
    assert.match(exported.response.headers.get('content-disposition') || '', /attachment/);
    assert.equal(exported.data.schemaVersion, 1);
    assert.match(exported.data.rules, /统一使用中文回答/);
    assert.ok(exported.data.runs.length >= 1);
    assert.ok(exported.data.documents.some((document) => document.path === 'docs/auth.md'));
    assert.doesNotMatch(JSON.stringify(exported.data), new RegExp(root.replace(/\\/g, '\\\\')));

    const imported = await requestJson(`${base}/api/import`, {
      method: 'POST',
      body: JSON.stringify({ root, package: exported.data }),
    });
    assert.equal(imported.response.status, 200);
    assert.equal(imported.data.ok, true);
    assert.ok(imported.data.memoriesImported >= 1);

    const importedAgain = await requestJson(`${base}/api/import`, {
      method: 'POST',
      body: JSON.stringify({ root, package: exported.data }),
    });
    assert.ok(importedAgain.data.memoriesDuplicate >= 1);

    const trace = await requestJson(
      `${base}/api/trace?${qs}&runId=${encodeURIComponent(asked.data.runId)}`,
    );
    assert.equal(trace.response.status, 200);
    assert.equal(trace.data.run.status, 'completed');
    assert.deepEqual(
      trace.data.steps.map((step) => step.kind),
      ['retrieve', 'prompt', 'generate', 'verify'],
    );

    const events = await requestJson(
      `${base}/api/events?${qs}&runId=${encodeURIComponent(asked.data.runId)}`,
    );
    assert.equal(events.response.status, 200);
    assert.ok(events.data.events.length >= 6);
    assert.equal(events.data.events[0].type, 'run.started');
    assert.equal(events.data.events[events.data.events.length - 1].type, 'run.finished');
    assert.ok(events.data.events.some((event) => event.type === 'step.completed'));

    const observability = await requestJson(
      `${base}/api/observability?${qs}&runId=${encodeURIComponent(asked.data.runId)}`,
    );
    assert.equal(observability.response.status, 200);
    assert.equal(observability.data.run.id, asked.data.runId);
    assert.equal(observability.data.steps.length, 4);
    assert.equal(observability.data.agentRun.status, 'done');
    assert.equal(observability.data.agentRun.verifySpec.kind, 'citation-support');
    assert.ok(observability.data.events.length >= 6);
    assert.ok(Array.isArray(observability.data.toolCalls));
    assert.ok(Array.isArray(observability.data.memories));

    const session = await requestJson(`${base}/api/session?${qs}&since=0&limit=10`);
    assert.equal(session.response.status, 200);
    assert.ok(session.data.runs.length >= 1);
    const sessionRun = session.data.runs.find((run) => run.id === asked.data.runId);
    assert.ok(sessionRun, '会话应包含刚才的 Run');
    assert.match(sessionRun.answer, /支付回调/);
    assert.equal(sessionRun.verification.status, 'verified');

    const emptySession = await requestJson(
      `${base}/api/session?${qs}&since=${Date.now() + 60_000}`,
    );
    assert.equal(emptySession.data.runs.length, 0);

    const file = await requestJson(
      `${base}/api/file?${qs}&file=${encodeURIComponent('docs/auth.md')}`,
    );
    assert.equal(file.response.status, 200);
    assert.match(file.data.content, /HMAC-SHA256/);

    const tools = await requestJson(`${base}/api/tools?${qs}`);
    assert.equal(tools.response.status, 200);
    const byName = Object.fromEntries(tools.data.tools.map((tool) => [tool.name, tool]));
    assert.equal(byName['file.read'].policy, 'allow');
    assert.equal(byName['file.write'].policy, 'deny');
    assert.equal(byName['net.fetch'].policy, 'deny');
    assert.ok(tools.data.calls.some(
      (call) => call.tool === 'file.read' && call.status === 'succeeded',
    ), '原文读取应写入 ToolGateway 审计');

    const notFound = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '量子引力在火星上的测量结果是什么？',
        provider: 'mock',
      }),
    });
    assert.equal(notFound.response.status, 200);
    assert.equal(notFound.data.verification.status, 'not_found');

    const traversal = await requestJson(
      `${base}/api/file?${qs}&file=${encodeURIComponent('../package.json')}`,
    );
    assert.equal(traversal.response.status, 400);

    const badRoot = await requestJson(
      `${base}/api/status?root=${encodeURIComponent(path.join(root, 'missing'))}`,
    );
    assert.equal(badRoot.response.status, 400);

    // CTX-03: a selection carries the file hash; changing the file makes the
    // old selection stale and the ask is rejected instead of silently used.
    const freshFile = await requestJson(
      `${base}/api/file?${qs}&file=${encodeURIComponent('docs/auth.md')}`,
    );
    assert.ok(freshFile.data.hash);
    const quote = {
      file: 'docs/auth.md',
      locator: '3-3',
      text: '支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。',
      hash: freshFile.data.hash,
    };
    const quotedAsk = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '这段内容怎么验签？',
        provider: 'mock',
        quote,
      }),
    });
    assert.equal(quotedAsk.response.status, 200);

    const authPath = path.join(root, 'docs', 'auth.md');
    writeFileSync(authPath, `${freshFile.data.content}\n文件已经变化。\n`);
    const staleAsk = await requestJson(`${base}/api/ask`, {
      method: 'POST',
      body: JSON.stringify({
        root,
        question: '这段内容怎么验签？',
        provider: 'mock',
        quote,
      }),
    });
    assert.equal(staleAsk.response.status, 409);
    assert.match(staleAsk.data.error, /变化|重新选择/);

    // A job row left running after a restart has no worker; status must
    // reconcile it to interrupted instead of showing ghost progress.
    const project = openProject(root);
    const now = Date.now();
    project.db.prepare(`
      INSERT INTO jobs
        (id, project_id, kind, lane, status, payload, progress, attempts, created_at, started_at, updated_at)
      VALUES (?, ?, 'index', 'index', 'running', '{}', '{}', 1, ?, ?, ?)
    `).run('stale-job', project.projectId, now + 1000, now + 1000, now + 1000);
    closeProject(project);

    const stale = await requestJson(`${base}/api/status?${qs}`);
    assert.equal(stale.data.latestJob.id, 'stale-job');
    assert.equal(stale.data.latestJob.state, 'interrupted');
  } finally {
    await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});
