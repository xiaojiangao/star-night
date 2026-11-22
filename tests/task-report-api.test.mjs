import test from 'node:test';
import assert from 'node:assert/strict';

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

function reportFixture() {
  return {
    taskId: 'task-fixture',
    status: 'partial',
    summary: { text: '原始确定性摘要。', evidenceIds: ['E1'] },
    unfinished: [{
      id: 'U1',
      text: '支付回调验签未完成。',
      evidenceIds: ['E1'],
      locators: ['pptx:s1:sh2'],
    }],
    inconsistencies: [],
    budgetConflicts: [],
    risks: [{
      id: 'R1',
      severity: 'high',
      text: '支付回调验签未完成。',
      evidenceIds: ['E1'],
      basis: 'evidence',
    }],
    nextActions: [{
      id: 'A1',
      action: '处理并复核：支付回调验签未完成。',
      reason: '未完成事项需要收口',
      evidenceIds: ['E1'],
    }],
    missingEvidence: [],
    citations: [{
      evidenceId: 'E1',
      file: 'docs/项目周报.pptx',
      locator: 'pptx:s1:sh2',
      quote: '支付回调验签未完成。',
    }],
    completeness: { status: 'complete', reason: 'ok' },
  };
}

function fakeRouter({ fail = false, result = { summary: '模型润色后的摘要。' } } = {}) {
  const router = {
    calls: 0,
    listProfiles: () => ({
      initialized: true,
      defaultProfileId: 'fake-polish',
      profiles: [{
        id: 'fake-polish',
        name: 'Fake Polish',
        provider: 'mock',
        model: 'mock-polish',
        configured: true,
      }],
    }),
    listProviders: () => [],
    route: (args) => ({
      ...args,
      profileId: 'fake-polish',
      provider: 'mock',
      model: 'mock-polish',
      locality: 'local',
      reason: 'test',
    }),
    create: (_route, options = {}) => {
      assert.equal(options.resilient, false, '润色不得启用自动重试');
      return {
        model: 'mock-polish',
        client: {
          async generate() {
            router.calls += 1;
            if (fail) throw new Error('network down');
            return {
              text: JSON.stringify(result),
              usage: { provider: 'mock', inputTokens: 10, outputTokens: 5 },
            };
          },
        },
      };
    },
  };
  return router;
}

async function start(router) {
  const server = createServer({
    watch: false,
    providerServices: { providerConfig: {}, modelRouter: router },
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}` };
}

test('D5-2-3 API：必须显式确认，且不读取项目 root', async () => {
  const router = fakeRouter();
  const { server, url } = await start(router);
  try {
    const response = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: reportFixture() }),
    });
    assert.equal(response.status, 400);
    assert.equal(router.calls, 0);

    const invalid = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: { summary: {} }, confirmed: true }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(router.calls, 0);
  } finally {
    await close(server);
  }
});

test('D5-2-3 API：润色成功返回新报告，原始报告不受影响', async () => {
  const router = fakeRouter();
  const { server, url } = await start(router);
  const original = reportFixture();
  try {
    const response = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: original, confirmed: true }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'polished');
    assert.equal(body.report.summary.text, '模型润色后的摘要。');
    assert.equal(body.report.unfinished[0].evidenceIds[0], 'E1');
    assert.equal(body.model, 'mock-polish');
    assert.equal(router.calls, 1);
    assert.equal(original.summary.text, '原始确定性摘要。');
  } finally {
    await close(server);
  }
});

test('D5-2-3 API：Provider 失败返回 fallback 和原始报告，只调用一次', async () => {
  const router = fakeRouter({ fail: true });
  const { server, url } = await start(router);
  try {
    const response = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: reportFixture(), confirmed: true }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'fallback');
    assert.match(body.error, /Provider 调用失败/);
    assert.equal(body.report.summary.text, '原始确定性摘要。');
    assert.equal(body.report.unfinished[0].text, '支付回调验签未完成。');
    assert.equal(router.calls, 1);
  } finally {
    await close(server);
  }
});

test('D5-2-3 API：结构校验失败返回安全诊断元数据，不返回 rawText', async () => {
  const router = fakeRouter({
    result: { summary: { text: 123, evidenceIds: ['E999'] }, entries: {} },
  });
  const { server, url } = await start(router);
  try {
    const response = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: reportFixture(), confirmed: true }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'fallback');
    assert.equal(body.error, 'summary 格式非法');
    assert.equal(body.diagnostic.validationError, 'SUMMARY_TYPE_INVALID');
    assert.equal(body.diagnostic.summaryType, 'object');
    assert.deepEqual(body.diagnostic.keys, ['text', 'evidenceIds']);
    assert.equal(body.rawText, undefined);
    assert.equal(body.report.summary.text, '原始确定性摘要。');
    assert.equal(router.calls, 1);
  } finally {
    await close(server);
  }
});

test('D5-2-3 API：Provider 路由不可用时也返回原始报告', async () => {
  const router = fakeRouter();
  router.route = () => { throw new Error('no configured provider'); };
  const { server, url } = await start(router);
  try {
    const response = await fetch(`${url}/api/task-report/polish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ report: reportFixture(), confirmed: true }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'fallback');
    assert.match(body.error, /no configured provider/);
    assert.equal(body.report.summary.text, '原始确定性摘要。');
    assert.equal(router.calls, 0);
  } finally {
    await close(server);
  }
});
