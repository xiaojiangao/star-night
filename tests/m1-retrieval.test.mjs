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

import { claimSummary, extractClaims } from '../src/core/claims.js';
import { detectClarification } from '../src/core/clarification.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { MockProvider } from '../src/core/provider.js';
import { search } from '../src/core/retrieval.js';
import { ask } from '../src/core/runtime.js';
import { getTrace } from '../src/core/trace.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m1-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。\n',
  );
  writeFileSync(
    path.join(root, 'docs', 'retry.md'),
    '# 重试\n\n回调失败后按 1s、5s、30s 退避重试。\n',
  );
  return { root, project: openProject(root) };
}

test('M1：本地向量随索引写入、增量替换，并可懒重建', () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const chunks = project.db.prepare(`
      SELECT COUNT(*) AS count FROM chunks c
      JOIN files f ON f.id = c.file_id WHERE f.project_id = ?
    `).get(project.projectId).count;
    const vectors = project.db.prepare(`
      SELECT COUNT(*) AS count FROM chunk_vectors v
      JOIN chunks c ON c.id = v.chunk_id
      JOIN files f ON f.id = c.file_id WHERE f.project_id = ?
    `).get(project.projectId).count;
    assert.ok(chunks > 0);
    assert.equal(vectors, chunks, '每个 chunk 都要有本地向量');

    const evidence = search(project.db, {
      query: '支付回调怎么验签？',
      projectId: project.projectId,
    });
    assert.ok(evidence.length >= 1);
    assert.ok(evidence.some((item) => item.vectorScore > 0), '混合检索应带向量分');

    // 增量索引后旧向量必须被替换，数量与 chunk 对齐。
    writeFileSync(
      path.join(root, 'docs', 'retry.md'),
      '# 重试\n\n回调失败后按 2s、10s、60s 退避重试。\n',
    );
    indexProject({ db: project.db, projectId: project.projectId, root });
    const after = project.db.prepare(`
      SELECT COUNT(*) AS count FROM chunk_vectors v
      JOIN chunks c ON c.id = v.chunk_id
      JOIN files f ON f.id = c.file_id WHERE f.project_id = ?
    `).get(project.projectId).count;
    const chunksAfter = project.db.prepare(`
      SELECT COUNT(*) AS count FROM chunks c
      JOIN files f ON f.id = c.file_id WHERE f.project_id = ?
    `).get(project.projectId).count;
    assert.equal(after, chunksAfter);
    assert.doesNotMatch(
      project.db.prepare(`
        SELECT group_concat(c.content) AS text FROM chunks c
        JOIN files f ON f.id = c.file_id WHERE f.project_id = ?
      `).get(project.projectId).text,
      /1s、5s、30s/,
    );

    // 旧库没有向量时，检索会懒重建。
    project.db.prepare('DELETE FROM chunk_vectors').run();
    search(project.db, { query: '验签', projectId: project.projectId });
    assert.equal(
      project.db.prepare('SELECT COUNT(*) AS count FROM chunk_vectors').get().count,
      chunksAfter,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CLAR-07：回答按句切分并标注已确认 / 推断 / 未知，随 Run 持久化', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.ok(result.claims.length >= 1);
    assert.ok(result.claims.some((claim) => claim.status === 'confirmed'));
    assert.ok(result.claims.every((claim) => ['confirmed', 'inferred', 'unknown'].includes(claim.status)));
    assert.equal(
      result.claimSummary.confirmed,
      result.claims.filter((claim) => claim.status === 'confirmed').length,
    );

    const trace = getTrace(project.db, result.runId);
    assert.deepEqual(trace.run.claims, result.claims);

    const notFound = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '火星上的量子引力测量结果是什么？',
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.equal(notFound.verification.status, 'not_found');
    assert.ok(notFound.claims.length >= 1);
    assert.ok(notFound.claims.every((claim) => claim.status === 'unknown'));

    const unit = extractClaims({
      answer: '支付回调使用 HMAC-SHA256 验签 [docs/auth.md:3-3]。我们推测失败后会一直重试。',
      citations: [{
        evidenceId: 'E1',
        file: 'docs/auth.md',
        locator: '3-3',
        quote: '支付回调使用 HMAC-SHA256 验签',
        supported: true,
      }],
      verification: { status: 'verified' },
    });
    assert.equal(unit.length, 2);
    assert.equal(unit[0].status, 'confirmed');
    assert.equal(unit[0].support, 'supported');
    assert.equal(unit[1].status, 'inferred');
    assert.equal(unit[1].support, 'not_found');
    assert.deepEqual(claimSummary(unit), { confirmed: 1, inferred: 1, unknown: 0 });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CLAR-01/02/06：歧义给 2–4 个选项，已知规则不问，高风险阻塞', () => {
  const ambiguous = detectClarification({ question: '整理一下' });
  assert.equal(ambiguous.kind, 'ambiguous');
  assert.ok(ambiguous.options.length >= 2 && ambiguous.options.length <= 4);
  assert.equal(ambiguous.options[0].recommended, true);
  assert.equal(ambiguous.blocking, false);

  // 项目规则已写明处理方式 → 不问已知。
  assert.equal(
    detectClarification({
      question: '整理一下',
      rules: '整理默认按文档结构输出，固定模板见 docs/template.md。',
    }),
    null,
  );

  const risky = detectClarification({ question: '删除 docs/auth.md' });
  assert.equal(risky.kind, 'high-risk');
  assert.equal(risky.blocking, true);
  assert.equal(risky.options[0].id, 'cancel');
  assert.equal(
    detectClarification({ question: '删除 docs/auth.md', confirmedHighRisk: true }),
    null,
  );

  // 已经给出澄清答案的一轮不再重复提问。
  assert.equal(
    detectClarification({ question: '按文档结构整理', clarifyAnswer: 'structure' }),
    null,
  );

  const limited = detectClarification({ question: '整理一下', askedCount: 2 });
  assert.equal(limited.kind, 'limit');
  assert.equal(limited.options[0].id, 'default');
});

test('MEM-03：相似记忆合并为一条并累积来源，不重复占位', () => {
  const { root, project } = makeProject();
  try {
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    const first = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256 验签。',
      type: 'decision',
      memKey: '支付回调验签',
      sourceType: 'user_explicit',
    });
    const again = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256 验签。',
      type: 'decision',
      memKey: '支付回调验签',
      sourceType: 'imported',
      sourceChunkId: 'chunk-1',
      confirmedByUser: true,
    });
    assert.equal(again.duplicate, true);
    assert.equal(again.memory.id, first.memory.id);
    assert.equal(again.memory.sourceCount, 2);

    const similar = memory.propose({
      content: '支付回调采用 HMAC-SHA256 进行验签。',
      type: 'decision',
      memKey: '支付回调验签',
      sourceType: 'imported',
      sourceChunkId: 'chunk-2',
      confirmedByUser: true,
    });
    assert.equal(similar.merged, true);
    assert.equal(similar.memory.id, first.memory.id);
    assert.equal(similar.memory.sourceCount, 3);
    assert.equal(memory.list({ status: 'all' }).length, 1);
    assert.deepEqual(
      memory.sources(first.memory.id).map((item) => item.sourceType),
      ['user_explicit', 'imported', 'imported'],
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('KB-07/08：源文件更新/删除后引用不悬空，相关记忆标 needs_review', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const chunk = project.db.prepare(`
      SELECT c.id FROM chunks c JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? AND f.rel_path = 'docs/auth.md' LIMIT 1
    `).get(project.projectId);
    const memory = createMemoryService({ db: project.db, projectId: project.projectId });
    const proposed = memory.propose({
      content: '支付回调采用 HMAC 验签。',
      type: 'open_question',
      sourceType: 'file',
      sourceChunkId: chunk.id,
    });
    memory.activate(proposed.memory.id);

    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.ok(result.citations.some((citation) => citation.file === 'docs/auth.md'));

    // 修改源文件：旧引用标为旧版本，关联记忆需复核。
    writeFileSync(
      path.join(root, 'docs', 'auth.md'),
      '# 鉴权\n\n支付回调改用 RSA 验签。\n',
    );
    indexProject({ db: project.db, projectId: project.projectId, root });
    const changed = project.db.prepare(
      'SELECT reason FROM citations WHERE file_path = ? LIMIT 1',
    ).get('docs/auth.md');
    assert.match(changed.reason, /旧版本/);
    assert.equal(memory.get(proposed.memory.id).status, 'needs_review');

    // 删除源文件：旧引用标来源已删除，检索不到该文件。
    rmSync(path.join(root, 'docs', 'auth.md'));
    indexProject({ db: project.db, projectId: project.projectId, root });
    const deleted = project.db.prepare(
      'SELECT supported, reason FROM citations WHERE file_path = ? LIMIT 1',
    ).get('docs/auth.md');
    assert.equal(deleted.supported, 0);
    assert.match(deleted.reason, /来源已删除/);
    const after = search(project.db, {
      query: 'RSA 验签',
      projectId: project.projectId,
    });
    assert.equal(after.some((item) => item.file === 'docs/auth.md'), false);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('KB-06/07/12：重复内容折叠、版本优先最新、冲突并列不裁决', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-kb-'));
  const project = openProject(root);
  try {
    mkdirSync(path.join(root, 'docs'), { recursive: true });
    const shared = '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。\n';
    writeFileSync(path.join(root, 'docs', 'auth.md'), shared);
    writeFileSync(path.join(root, 'docs', 'auth-copy.md'), shared);
    writeFileSync(path.join(root, 'docs', 'retry_v1.md'), '# 重试\n\n重试间隔是 5 秒。\n');
    writeFileSync(path.join(root, 'docs', 'retry_v2.md'), '# 重试\n\n重试间隔是 30 秒。\n');
    indexProject({ db: project.db, projectId: project.projectId, root });

    const duplicates = search(project.db, {
      query: 'HMAC 验签',
      projectId: project.projectId,
    });
    const folded = duplicates.find((item) => item.sources.length >= 2);
    assert.ok(folded, '相同内容的多个副本应折叠为一条');
    assert.ok(folded.sources.some((source) => source.file === 'docs/auth.md'));
    assert.ok(folded.sources.some((source) => source.file === 'docs/auth-copy.md'));

    const versions = search(project.db, {
      query: '重试间隔',
      projectId: project.projectId,
    });
    const v1 = versions.find((item) => item.file === 'docs/retry_v1.md');
    const v2 = versions.find((item) => item.file === 'docs/retry_v2.md');
    assert.ok(v1 && v2);
    assert.equal(v1.staleVersion, true);
    assert.equal(v2.staleVersion, false);
    assert.equal(v1.version, '1');
    assert.equal(v2.version, '2');

    // 两份非版本文件对同一主题给出不同取值：并列保留并互相标记冲突。
    writeFileSync(path.join(root, 'docs', 'a-policy.md'), '# A\n\n重试间隔是 5 秒。\n');
    writeFileSync(path.join(root, 'docs', 'b-policy.md'), '# B\n\n重试间隔是 30 秒。\n');
    indexProject({ db: project.db, projectId: project.projectId, root });
    const policy = search(project.db, {
      query: '重试间隔',
      projectId: project.projectId,
    });
    const a = policy.find((item) => item.file === 'docs/a-policy.md');
    const b = policy.find((item) => item.file === 'docs/b-policy.md');
    assert.ok(a && b);
    assert.ok(a.conflictsWith.length >= 1);
    assert.ok(b.conflictsWith.length >= 1);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CORE-04：项目问答跨文件引用至少 2 个文件，无依据明确未找到', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签，失败后如何重试？',
      provider: new MockProvider(),
      model: 'mock',
    });
    const files = new Set(result.citations.map((citation) => citation.file));
    assert.ok(files.size >= 2, `引用文件数不足：${[...files].join(', ')}`);
    assert.ok(result.citations.every((citation) => citation.supported));

    const missing = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '请给出火星基地的氧气配额。',
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.equal(missing.verification.status, 'not_found');
    assert.equal(missing.citations.length, 0);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
