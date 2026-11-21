import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CandidateGenerationError,
  buildCandidatePrompt,
  createModelCandidateProvider,
} from '../src/core/candidate-diff-provider.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createDefaultRouter } from '../src/core/model-router.js';
import { createServer } from '../src/server.js';
import {
  buildUnifiedDiffFromContents,
  textHash,
} from '../src/core/search-replace-diff.js';

const roots = [];

function makeProject({ content = 'export const value = 1;\n' } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-candidate-provider-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src/tool.js'), content, 'utf8');
  const project = openProject(root);
  const proposalId = 'proposal-test';
  const now = Date.now();
  project.db.prepare(`
    INSERT INTO change_proposals
      (id, project_id, goal, target_file, status, proposal_json, created_at, updated_at, reviewed_at)
    VALUES (?, ?, ?, ?, 'reviewed', ?, ?, ?, ?)
  `).run(
    proposalId,
    project.projectId,
    '把 value 改成 2',
    'src/tool.js',
    JSON.stringify({
      goal: '把 value 改成 2',
      targetFile: 'src/tool.js',
      files: [{ file: 'src/tool.js' }],
    }),
    now,
    now,
    now,
  );
  closeProject(project);
  return { root, projectId: project.projectId, proposalId };
}

function insertCandidate({ root, proposalId, before, after }) {
  const project = openProject(root);
  try {
    const candidateId = 'candidate-http-test';
    const diff = buildUnifiedDiffFromContents('src/tool.js', before, after);
    project.db.prepare(`
      INSERT INTO change_proposal_candidates
        (id, proposal_id, project_id, version, status, source, candidate_json, created_at)
      VALUES (?, ?, ?, 1, 'validated', 'model:test', ?, ?)
    `).run(
      candidateId,
      proposalId,
      project.projectId,
      JSON.stringify({
        schemaVersion: 1,
        proposalId,
        status: 'validated',
        source: 'model:test',
        generationProtocol: 'search-replace',
        scope: { allowedFiles: ['src/tool.js'], changedFiles: ['src/tool.js'], violations: [] },
        files: [{
          path: 'src/tool.js',
          before,
          after,
          diff,
          stats: { added: 1, removed: 1 },
          checks: { format: 'pass', syntax: { status: 'pass', detail: 'test' } },
        }],
        checks: {
          candidateDiff: { status: 'pass', reasons: [] },
          static: { status: 'pass', files: [] },
          baselineTest: { status: 'not_run', execution: 'none', detail: 'test' },
          behavior: { status: 'not_run', detail: 'test' },
          projectWrite: { status: 'none', detail: 'test' },
        },
        impact: { basis: 'current_code', status: 'not_computed', reason: 'test' },
      }),
      Date.now(),
    );
    return candidateId;
  } finally {
    closeProject(project);
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function post(port, pathname, body) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

function fakeOpenAiFetch({ malformed = false } = {}) {
  const state = { calls: 0 };
  const fetchImpl = async (url, init) => {
    state.calls += 1;
    const body = JSON.parse(init.body);
    const user = JSON.parse(body.messages[1].content);
    const file = user.files[0];
    const content = malformed
      ? 'this is not json'
      : JSON.stringify({
        files: [{
          path: file.path,
          fileHash: file.fileHash,
          edits: [{
            search: 'export const value = 1;',
            replace: 'export const value = 2;',
            reason: 'test',
          }],
        }],
      });
    return new Response(JSON.stringify({
      model: 'gpt-test',
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetchImpl, state };
}

test('候选 Provider：只调用一次，解析 Search/Replace JSON', async () => {
  let calls = 0;
  const client = {
    async generate({ prompt }) {
      calls += 1;
      const user = JSON.parse(prompt.user);
      const file = user.files[0];
      return {
        text: JSON.stringify({
          files: [{
            path: file.path,
            fileHash: file.fileHash,
            edits: [{ search: 'old', replace: 'new', reason: 'test' }],
          }],
        }),
        usage: { provider: 'fake', model: 'fake-model' },
      };
    },
  };
  const provider = createModelCandidateProvider({
    client,
    route: { provider: 'fake', model: 'fake-model' },
    getRequestCount: () => calls,
  });
  const result = await provider.generate({
    proposal: { goal: 'change old to new', targetFile: 'src/tool.js' },
    files: [{ path: 'src/tool.js', content: 'const old = 1;\n' }],
  });

  assert.equal(calls, 1);
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].edits[0].search, 'old');
  assert.equal(provider.lastGeneration.requestCount, 1);
  assert.equal(provider.lastGeneration.model, 'fake-model');

  const prompt = buildCandidatePrompt({
    proposal: { goal: 'change old to new' },
    files: [{ path: 'src/tool.js', content: 'const old = 1;\n' }],
    maxEditsPerFile: 8,
  });
  assert.match(prompt.system, /Return ONLY a JSON object/);
  assert.match(prompt.system, /preserve exact indentation/);
  assert.match(prompt.system, /comment-only or no-op edits/);
  assert.match(prompt.system, /never leave an in-flight tool_call/);
  assert.match(prompt.system, /Do not invent columns or schema elements/);
  assert.match(prompt.user, /"fileHash"/);
});

test('候选 Provider：malformed JSON、unified diff、错误 fileHash 均拒绝', async () => {
  const files = [{ path: 'src/tool.js', content: 'const old = 1;\n' }];
  const fileHash = textHash(files[0].content);
  const cases = [
    ['not json', 'CANDIDATE_JSON_INVALID'],
    [JSON.stringify({ files: [{ path: 'src/tool.js', fileHash, diff: '@@ x @@' }] }), 'CANDIDATE_PROTOCOL_INVALID'],
    [JSON.stringify({ files: [{ path: 'src/tool.js', fileHash: 'wrong', edits: [{ search: 'old', replace: 'new' }] }] }), 'CANDIDATE_FILE_HASH_MISMATCH'],
  ];
  for (const [text, code] of cases) {
    const provider = createModelCandidateProvider({
      client: { async generate() { return { text }; } },
      route: { provider: 'fake', model: 'fake-model' },
    });
    await assert.rejects(
      () => provider.generate({ proposal: { goal: 'x' }, files }),
      (error) => error instanceof CandidateGenerationError && error.code === code,
    );
  }
});

test('候选 HTTP 路由：真实 transport 一次请求，不使用 fixture', async () => {
  const { root, proposalId } = makeProject();
  const { fetchImpl, state } = fakeOpenAiFetch();
  const modelRouter = createDefaultRouter({
    localOnly: false,
    openaiApiKey: 'test-key',
    openaiBaseUrl: 'https://example.invalid',
    fetchImpl,
  });
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter },
  });
  const port = await listen(server);
  try {
    const { status, data } = await post(port, '/api/change-proposals/candidates', {
      root,
      proposalId,
      provider: 'openai',
      model: 'gpt-test',
      sensitivity: 'L1',
      runBaseline: false,
    });
    assert.equal(status, 200);
    assert.equal(state.calls, 1);
    assert.equal(data.requestCount, 1);
    assert.equal(data.generation.requestCount, 1);
    assert.equal(data.generation.model, 'gpt-test');
    assert.equal(data.candidate.status, 'validated');
    assert.equal(data.candidate.source, 'model:openai:gpt-test');
    assert.ok(!String(data.candidate.source).startsWith('fixture:'));
    assert.match(readFileSync(path.join(root, 'src/tool.js'), 'utf8'), /value = 1/);
  } finally {
    await closeServer(server);
  }
});

test('候选 HTTP 路由：响应不合规时失败且不重试、不切 fixture', async () => {
  const { root, proposalId } = makeProject();
  const { fetchImpl, state } = fakeOpenAiFetch({ malformed: true });
  const modelRouter = createDefaultRouter({
    localOnly: false,
    openaiApiKey: 'test-key',
    openaiBaseUrl: 'https://example.invalid',
    fetchImpl,
  });
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter },
  });
  const port = await listen(server);
  try {
    const { status, data } = await post(port, '/api/change-proposals/candidates', {
      root,
      proposalId,
      provider: 'openai',
      model: 'gpt-test',
      sensitivity: 'L1',
      runBaseline: false,
    });
    assert.equal(status, 200);
    assert.equal(state.calls, 1);
    assert.equal(data.requestCount, 1);
    assert.equal(data.candidate.status, 'failed');
    assert.equal(data.candidate.error.code, 'CANDIDATE_JSON_INVALID');
    assert.equal(data.candidate.source, 'model:openai:gpt-test');
    assert.ok(!String(data.candidate.source).startsWith('fixture:'));
  } finally {
    await closeServer(server);
  }
});

test('沙箱 HTTP 路由：返回逐项结果，不返回原始日志正文', async () => {
  const { root } = makeProject();
  let received = null;
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter: {} },
    sandboxValidationFactory: (options) => {
      received = options;
      return {
        async validate(candidateId) {
          return {
            status: 'PASS',
            candidateId,
            staticChecks: {
              status: 'pass',
              source: 'sandbox_applied_copy',
              historical: 'pass',
              files: [],
            },
            apply: { status: 'pass', files: [], error: null },
            targetedTests: {
              status: 'pass',
              cases: [{ name: 'SBOX-TOOL-01', status: 'pass' }],
              detail: '1/1 通过',
            },
            regressionTests: {
              status: 'pass',
              suites: [{ file: 'tests/x.test.mjs', status: 'pass', testCount: 1, failedCount: 0 }],
              detail: '1/1 套件通过',
            },
            originalIntegrity: { unchanged: true, changedFiles: [], snapshotComplete: true },
            sandbox: {
              isolationLevel: 'L0',
              copyCleanup: { status: 'pass' },
              processTreeCleanup: { status: 'not_needed' },
            },
            limitations: ['L0 不是安全沙箱'],
            logs: [{ name: 'targeted', content: 'full log body', truncated: false }],
            reportMarkdown: '# report',
            error: null,
          };
        },
      };
    },
  });
  const port = await listen(server);
  try {
    const { status, data } = await post(port, '/api/change-proposals/sandbox', {
      root,
      candidateId: 'candidate-1',
    });
    assert.equal(status, 200);
    assert.equal(received.root, root);
    assert.equal(data.result.status, 'PASS');
    assert.equal(data.result.reportMarkdown, '# report');
    assert.equal(data.result.logFiles[0].name, 'targeted');
    assert.equal(data.result.logFiles[0].tail, 'full log body');
    assert.equal(data.result.logs, undefined);
  } finally {
    await closeServer(server);
  }
});

test('候选 Apply HTTP：先写工作副本，Save 后再写项目文件', async () => {
  const { root, proposalId } = makeProject();
  const before = 'export const value = 1;\n';
  const after = 'export const value = 2;\n';
  const candidateId = insertCandidate({ root, proposalId, before, after });
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter: {} },
    sandboxValidationFactory: () => ({
      async validate(id) {
        return { status: 'PASS', candidateId: id };
      },
    }),
  });
  const port = await listen(server);
  try {
    const applied = await post(port, '/api/change-proposals/apply', {
      root,
      candidateId,
    });
    assert.equal(applied.status, 200);
    assert.equal(applied.data.transaction.status, 'verified');
    assert.equal(readFileSync(path.join(root, 'src/tool.js'), 'utf8'), before);

    const saved = await post(port, '/api/change-proposals/save', {
      root,
      transactionId: applied.data.transactionId,
    });
    assert.equal(saved.status, 200);
    assert.ok(saved.data.version.id);
    assert.equal(readFileSync(path.join(root, 'src/tool.js'), 'utf8'), after);
  } finally {
    await closeServer(server);
  }
});

test('候选 Save HTTP：全量回归不通过时拒绝保存', async () => {
  const { root, proposalId } = makeProject();
  const before = 'export const value = 1;\n';
  const after = 'export const value = 2;\n';
  const candidateId = insertCandidate({ root, proposalId, before, after });
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter: {} },
    sandboxValidationFactory: () => ({
      async validate(id, options = {}) {
        if (options.fullSuite) {
          return {
            status: 'FAIL',
            candidateId: id,
            fullSuite: { status: 'fail', passCount: 1, failCount: 1 },
            targetedTests: { status: 'not_run' },
            regressionTests: { status: 'not_run' },
          };
        }
        return { status: 'PASS', candidateId: id };
      },
    }),
  });
  const port = await listen(server);
  try {
    const applied = await post(port, '/api/change-proposals/apply', { root, candidateId });
    assert.equal(applied.status, 200);
    const saved = await post(port, '/api/change-proposals/save', {
      root,
      transactionId: applied.data.transactionId,
    });
    assert.equal(saved.status, 409);
    assert.equal(saved.data.code, 'FULL_SUITE_NOT_PASSED');
    assert.equal(readFileSync(path.join(root, 'src/tool.js'), 'utf8'), before);

    const genericApproval = await post(
      port,
      '/api/documents/edit-transactions/save-approval',
      { root, transactionId: applied.data.transactionId },
    );
    assert.equal(genericApproval.status, 409);
    const genericSave = await post(
      port,
      '/api/documents/edit-transactions/save',
      {
        root,
        transactionId: applied.data.transactionId,
        approvalId: 'fake',
        approvalToken: 'fake',
      },
    );
    assert.equal(genericSave.status, 409);
    assert.equal(readFileSync(path.join(root, 'src/tool.js'), 'utf8'), before);
  } finally {
    await closeServer(server);
  }
});

test('候选 Apply HTTP：客户端提交的 sandbox PASS 被忽略', async () => {
  const { root, proposalId } = makeProject();
  const candidateId = insertCandidate({
    root,
    proposalId,
    before: 'export const value = 1;\n',
    after: 'export const value = 2;\n',
  });
  const server = createServer({
    providerServices: { providerConfig: {}, modelRouter: {} },
    sandboxValidationFactory: () => ({
      async validate(id) {
        return { status: 'INCOMPLETE', candidateId: id };
      },
    }),
  });
  const port = await listen(server);
  try {
    const applied = await post(port, '/api/change-proposals/apply', {
      root,
      candidateId,
      sandboxResult: { status: 'PASS', candidateId },
    });
    assert.equal(applied.status, 409);
    assert.equal(applied.data.code, 'SANDBOX_NOT_PASSED');
    const project = openProject(root);
    const count = project.db.prepare('SELECT COUNT(*) AS c FROM edit_transactions').get().c;
    closeProject(project);
    assert.equal(count, 0);
  } finally {
    await closeServer(server);
  }
});

after(() => {
  for (const root of roots) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // best effort
    }
  }
});
