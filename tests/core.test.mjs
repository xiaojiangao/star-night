import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { indexProject, walkFiles } from '../src/core/indexer.js';
import { MockProvider } from '../src/core/provider.js';
import { search } from '../src/core/retrieval.js';
import { ask } from '../src/core/runtime.js';
import { getTrace } from '../src/core/trace.js';
import { expandEvidenceMarkers } from '../src/core/citations.js';
import { verifyAnswer } from '../src/core/verifier.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-core-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    [
      '# 鉴权设计',
      '',
      '## 登录',
      '',
      '客户端使用 JWT 登录，token 有效期 2 小时。',
      '',
      '## 支付回调',
      '',
      '支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。',
      '',
      '## 重试',
      '',
      '回调失败后按 1s、5s、30s 退避重试。',
      '',
    ].join('\n'),
  );
  writeFileSync(
    path.join(root, 'src', 'auth.ts'),
    [
      'export function verifySignature(payload: string, signature: string) {',
      '  // 使用 HMAC-SHA256 校验支付回调签名',
      '  return hmac(payload, signature);',
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    path.join(root, 'notes.txt'),
    '会议记录：下周一讨论索引性能，以及 PDF 解析的边界。\n',
  );
  writeFileSync(path.join(root, '.gitignore'), 'ignored\n');
  return root;
}

async function withProject(fn) {
  const root = makeProject();
  const project = openProject(root);
  try {
    return await fn({ root, project });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true });
  }
}

test('索引文件夹并按中文词命中片段，忽略隐藏文件与 .startnight', async () => {
  await withProject(async ({ root, project }) => {
    const stats = await indexProject({
      db: project.db,
      projectId: project.projectId,
      root,
    });

    assert.equal(stats.errors, 0);
    assert.equal(stats.files, 3);
    assert.ok(stats.chunks >= 2);

    const walked = walkFiles(root).map((file) => file.relPath);
    assert.ok(!walked.some((rel) => rel.startsWith('.startnight')));
    assert.ok(!walked.includes('.gitignore'));

    const hits = search(project.db, {
      query: '支付回调验签',
      projectId: project.projectId,
    });
    assert.ok(hits.length > 0);
    assert.ok(hits.some((hit) => hit.file === 'docs/auth.md'));
    assert.ok(hits.some((hit) => hit.file === 'src/auth.ts'));
    for (const hit of hits) {
      assert.match(hit.locator, /^(\d+-\d+|p\d+)$/);
      assert.ok(hit.quote.length > 0);
      assert.ok(hit.content.includes(hit.quote));
    }
  });
});

test('提问返回带引用的回答，验证通过并留下 Run/Step/Citation Trace', async () => {
  await withProject(async ({ root, project }) => {
    await indexProject({ db: project.db, projectId: project.projectId, root });

    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });

    assert.equal(result.verification.status, 'verified');
    assert.ok(result.citations.length > 0);
    assert.ok(result.citations.every((citation) => citation.supported));
    assert.match(
      result.answer,
      /\[(docs\/auth\.md|src\/auth\.ts):(\d+-\d+|p\d+)\]/,
    );

    const trace = getTrace(project.db, result.runId);
    assert.equal(trace.run.status, 'completed');
    assert.deepEqual(
      trace.steps.map((step) => step.kind),
      ['retrieve', 'prompt', 'generate', 'verify'],
    );
    assert.equal(trace.citations.length, result.citations.length);
    assert.ok(trace.citations.every((citation) => citation.supported === 1));
  });
});

test('检索不到证据时明确回答未找到，且不调用模型伪造引用', async () => {
  await withProject(async ({ root, project }) => {
    await indexProject({ db: project.db, projectId: project.projectId, root });

    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '量子引力在火星上的测量结果是什么？',
      provider: new MockProvider(),
      model: 'mock',
    });

    assert.equal(result.verification.status, 'not_found');
    assert.match(result.answer, /未找到/);
    assert.equal(result.citations.length, 0);
    assert.equal(result.evidence.length, 0);

    const trace = getTrace(project.db, result.runId);
    assert.equal(trace.run.status, 'not_found');
    assert.deepEqual(trace.steps.map((step) => step.kind), ['retrieve', 'verify']);
  });
});

test('增量索引只重建变化的文件，并移除已删除文件', async () => {
  await withProject(async ({ root, project }) => {
    const legacyPath = path.join(root, 'docs', 'legacy.md');
    writeFileSync(legacyPath, '# 旧方案\n\n旧方案使用 ALPHA 队列。\n');

    const first = await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.ok(first.indexed >= 4);
    assert.ok(search(project.db, {
      query: 'ALPHA',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/legacy.md'));

    writeFileSync(legacyPath, '# 新方案\n\n新方案使用 BETA 队列。\n');
    const second = await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.equal(second.indexed, 1);
    assert.ok(second.skipped >= 2);

    assert.ok(!search(project.db, {
      query: 'ALPHA',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/legacy.md'));
    assert.ok(search(project.db, {
      query: 'BETA',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/legacy.md'));

    unlinkSync(legacyPath);
    const third = await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.equal(third.removed, 1);
    assert.ok(!search(project.db, {
      query: 'BETA',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/legacy.md'));
  });
});

test('文件变成无法解析时清掉旧片段，不把过期内容当证据', async () => {
  await withProject(async ({ root, project }) => {
    const brokenPath = path.join(root, 'docs', 'broken.md');
    writeFileSync(brokenPath, '# 旧内容\n\nUNIQUE_STALE_TOKEN 仍然可以被检索。\n');

    await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.ok(search(project.db, {
      query: 'UNIQUE_STALE_TOKEN',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/broken.md'));

    writeFileSync(brokenPath, Buffer.from([0, 1, 2, 3, 4]));
    const stats = await indexProject({ db: project.db, projectId: project.projectId, root });
    assert.equal(stats.errors, 1);

    assert.ok(!search(project.db, {
      query: 'UNIQUE_STALE_TOKEN',
      projectId: project.projectId,
    }).some((hit) => hit.file === 'docs/broken.md'));

    const row = project.db.prepare(
      'SELECT index_status FROM files WHERE project_id = ? AND rel_path = ?',
    ).get(project.projectId, 'docs/broken.md');
    assert.equal(row.index_status, 'error');
  });
});

test('验证器拒绝不在证据包中的引用与无法定位的引文', () => {
  const evidence = [{
    evidenceId: 'E1',
    chunkId: 'chunk-1',
    fileId: 'file-1',
    file: 'docs/auth.md',
    locator: '10-12',
    quote: '支付回调使用 HMAC-SHA256 验签。',
    content: '支付回调使用 HMAC-SHA256 验签。',
  }];

  const unknown = verifyAnswer({
    answer: '结论 [docs/auth.md:99-100]',
    evidence,
    citations: [{
      evidenceId: 'E9',
      chunkId: 'missing',
      file: 'docs/auth.md',
      locator: '99-100',
      quote: '不存在的原文',
    }],
  });
  assert.equal(unknown.status, 'failed');
  assert.equal(unknown.citations[0].supported, false);

  const wrongQuote = verifyAnswer({
    answer: '结论 [docs/auth.md:10-12]',
    evidence,
    citations: [{
      evidenceId: 'E1',
      chunkId: 'chunk-1',
      file: 'docs/auth.md',
      locator: '10-12',
      quote: '原文里没有这句话',
    }],
  });
  assert.equal(wrongQuote.status, 'failed');
  assert.match(wrongQuote.citations[0].reason, /逐字定位/);

  const valid = verifyAnswer({
    answer: '结论 [docs/auth.md:10-12]',
    evidence,
    citations: [{
      evidenceId: 'E1',
      chunkId: 'chunk-1',
      file: 'docs/auth.md',
      locator: '10-12',
      quote: '支付回调使用 HMAC-SHA256 验签。',
    }],
  });
  assert.equal(valid.status, 'verified');
});

test('引用展开支持 [E1]、[E1、E2] 与证据包外的编号', () => {
  const evidence = [
    {
      evidenceId: 'E1',
      chunkId: 'c1',
      fileId: 'f1',
      file: 'a.md',
      locator: '1-2',
      startLine: 1,
      endLine: 2,
      quote: '甲',
    },
    {
      evidenceId: 'E2',
      chunkId: 'c2',
      fileId: 'f2',
      file: 'b.md',
      locator: 'p3',
      quote: '乙',
    },
  ];

  const expanded = expandEvidenceMarkers('甲 [E1]，乙 [E1、E2]，未知 [E9]', evidence);
  assert.equal(expanded.citations.length, 2);
  assert.deepEqual(expanded.unresolved, ['[E9]']);
  assert.match(expanded.answer, /\[a\.md:1-2\]/);
  assert.match(expanded.answer, /\[b\.md:p3\]/);
  assert.match(expanded.answer, /\[E9\]/);

  const direct = expandEvidenceMarkers('见 [a.md:2]', evidence);
  assert.equal(direct.citations.length, 1);
  assert.equal(direct.citations[0].evidenceId, 'E1');
});
