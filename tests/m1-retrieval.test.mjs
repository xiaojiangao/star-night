import test from 'node:test';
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

import { claimSummary, extractClaims } from '../src/core/claims.js';
import { detectClarification } from '../src/core/clarification.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createDefaultContextManager } from '../src/core/context-manager.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { lintSource } from '../scripts/arch-lint.mjs';
import { MockProvider } from '../src/core/provider.js';
import { search } from '../src/core/retrieval.js';
import { ask } from '../src/core/runtime.js';
import { getTrace } from '../src/core/trace.js';
import { exportProject, importProject } from '../src/core/transfer-service.js';
import { exportProjectSync } from '../src/core/sync-service.js';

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

test('KB-05：跨集合检索只覆盖用户勾选范围，回答标注集合', async () => {
  const { root, project } = makeProject();
  const personalRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-personal-'));
  mkdirSync(path.join(personalRoot, 'notes'), { recursive: true });
  writeFileSync(
    path.join(personalRoot, 'notes', 'secret.md'),
    '# 个人笔记\n\n火星基地的氧气配额是每人每天 3 升。\n',
  );
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    const personal = knowledge.createCollection({
      name: '个人资料',
      kind: 'personal',
      root: personalRoot,
    });
    knowledge.indexCollection(personal.id);
    assert.equal(knowledge.collections().length, 2);

    const projectOnly = knowledge.search({
      query: '火星基地氧气配额',
      collectionIds: [project.projectId],
    });
    assert.equal(projectOnly.length, 0, '未勾选的个人集合不能进入检索');

    const both = knowledge.search({
      query: '火星基地氧气配额',
      collectionIds: [project.projectId, personal.id],
    });
    assert.ok(both.length >= 1);
    assert.ok(both.some((item) => item.collectionId === personal.id));
    assert.equal(both[0].collectionName, '个人资料');
    assert.equal(both[0].file, 'notes/secret.md');

    const hidden = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '火星基地的氧气配额是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      collections: [project.projectId],
    });
    assert.equal(hidden.verification.status, 'not_found');

    const visible = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '火星基地的氧气配额是多少？',
      provider: new MockProvider(),
      model: 'mock',
      knowledge,
      collections: [project.projectId, personal.id],
    });
    assert.equal(visible.verification.status, 'verified');
    assert.ok(visible.citations.some((citation) => citation.file === 'notes/secret.md'));
    assert.ok(visible.evidence.some((item) => item.collectionName === '个人资料'));

    const document = await knowledge.readDocument('notes/secret.md', {
      collectionId: personal.id,
    });
    assert.match(document.buffer.toString('utf8'), /3 升/);

    // v0.1 隐私边界：默认导出/同步只带项目集合，不因能力存在而自动带上个人资料。
    const exported = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: false,
    });
    assert.equal(
      exported.documents.some((item) => item.path.includes('secret.md')),
      false,
      '默认导出不能包含个人集合文档',
    );
    assert.equal(
      exported.manifest.documents.some((item) => item.path.includes('secret.md')),
      false,
    );
    const synced = exportProjectSync({
      db: project.db,
      projectId: project.projectId,
      root,
    });
    assert.equal(
      synced.files.some((item) => item.path.includes('secret.md')),
      false,
      '默认同步不能包含个人集合文档',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(personalRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('KB-10：manifest 导出重建校验，缺失源与 hash 漂移分别标记', () => {
  const source = makeProject();
  const target = mkdtempSync(path.join(os.tmpdir(), 'startnight-manifest-dst-'));
  const targetProject = openProject(target);
  try {
    indexProject({ db: source.project.db, projectId: source.project.projectId, root: source.root });
    const pkg = exportProject({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
      includeRuns: false,
    });
    assert.ok(pkg.manifest.documents.length >= 2);
    assert.ok(pkg.manifest.collections.some((item) => item.kind === 'project'));

    mkdirSync(path.join(target, 'docs'), { recursive: true });
    writeFileSync(
      path.join(target, 'docs', 'auth.md'),
      readFileSync(path.join(source.root, 'docs', 'auth.md')),
    );
    writeFileSync(path.join(target, 'docs', 'retry.md'), 'changed content\n');
    // auth.md 一致；retry.md 漂移；无 third.md 缺失。
    const imported = importProject({
      db: targetProject.db,
      projectId: targetProject.projectId,
      root: target,
      packageData: pkg,
    });
    assert.equal(imported.manifest.total >= 2, true);
    assert.equal(imported.manifest.matched, 1);
    assert.ok(imported.manifest.drifted.includes('docs/retry.md'));
    assert.equal(imported.manifest.missing.length, 0);
  } finally {
    closeProject(source.project);
    closeProject(targetProject);
    rmSync(source.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('KB-09：L3 零出站，出站决策写入 egress_log', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowNetwork: true,
      allowedHosts: ['api.local'],
    });
    await assert.rejects(
      () => gateway.execute('net.fetch', {
        url: 'https://api.local/data',
        host: 'api.local',
        sensitivity: 'L3',
      }),
      /L3|零出站/,
    );
    const denied = project.db.prepare(`
      SELECT * FROM egress_log WHERE project_id = ? ORDER BY id DESC LIMIT 1
    `).get(project.projectId);
    assert.equal(denied.allowed, 0);
    assert.equal(denied.rule, 'l3-no-egress');
    assert.equal(denied.sensitivity, 'L3');

    const l2Args = {
      url: 'https://api.local/data',
      host: 'api.local',
      sensitivity: 'L2',
    };
    await assert.rejects(
      () => gateway.execute('net.fetch', l2Args),
      /审批|APPROVAL/,
    );
    const approval = gateway.createApproval('net.fetch', l2Args);
    gateway.approve(approval.id, approval.token);
    await assert.rejects(
      () => gateway.execute('net.fetch', l2Args, { approvalId: approval.id }),
      /未开放|NOT_IMPLEMENTED/,
    );
    const allowed = project.db.prepare(`
      SELECT * FROM egress_log WHERE project_id = ? ORDER BY id DESC LIMIT 1
    `).get(project.projectId);
    assert.equal(allowed.allowed, 1);
    assert.equal(allowed.rule, 'host-allowed');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('LOOP-01/02：查询走短路循环，预算耗尽退出为 partial 且可回放', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const normal = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
    });
    const trace = getTrace(project.db, normal.runId);
    assert.ok(trace.loops.length >= 2);
    assert.ok(trace.loops.some((event) => event.to === 'generate'));
    assert.ok(trace.loops.some((event) => event.to === 'verify'));
    assert.ok(trace.loops.some((event) => event.to === 'done'));

    const limited = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '支付回调怎么验签？',
      provider: new MockProvider(),
      model: 'mock',
      maxSteps: 1,
    });
    assert.equal(limited.partial, true);
    assert.equal(limited.verification.status, 'partial');
    const run = project.db.prepare('SELECT status FROM runs WHERE id = ?').get(limited.runId);
    assert.equal(run.status, 'partial');
    const loops = getTrace(project.db, limited.runId).loops;
    assert.ok(loops.some((event) => event.to === 'budget-exhausted'));
    assert.ok(loops.some((event) => event.to === 'partial'));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('KB-11：插件/MCP 不能直读 SQLite 或文件系统，只能走受控入口', () => {
  const problems = lintSource(
    'plugins/mcp-demo.js',
    "import { openProject } from '../src/core/db.js';\nconst p = openProject('.');\n",
  );
  assert.ok(problems.some((item) => item.rule === 'open-project-through-store'));
  const write = lintSource(
    'plugins/mcp-write.js',
    "db.exec(\"INSERT INTO memories (id) VALUES ('x')\");\n",
  );
  assert.ok(write.some((item) => item.rule === 'write-authority-memories'));
});

test('CLAR-03/04/08：非阻塞澄清、默认假设落库、同类疲劳后不再提问', async () => {
  const { root, project } = makeProject();
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const card = detectClarification({ question: '整理一下' });
    assert.equal(card.blocking, false, '歧义澄清不阻塞可逆工作');
    const risky = detectClarification({ question: '删除 docs/auth.md' });
    assert.equal(risky.blocking, true);

    const fatigued = detectClarification({ question: '整理一下', fatigue: 2 });
    assert.equal(fatigued.autoDefault, true);
    assert.match(fatigued.assumption, /按默认/);

    const assumption = '按默认：按文档结构整理';
    const result = await ask({
      db: project.db,
      projectId: project.projectId,
      question: '按文档结构整理',
      provider: new MockProvider(),
      model: 'mock',
      assumption,
    });
    assert.equal(result.assumption, assumption);
    const run = getTrace(project.db, result.runId).run;
    assert.equal(run.assumption, assumption);

    // 连续两次选择默认后，同类问题不再出卡。
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('MEM-06/08：JSONL 往返保留字段与来源，重复导入不重复；500 条检索与上下文预算', () => {
  const source = makeProject();
  const target = makeProject();
  try {
    const memory = createMemoryService({ db: source.project.db, projectId: source.project.projectId });
    const first = memory.propose({
      content: '支付回调统一使用 HMAC-SHA256。',
      type: 'decision',
      memKey: '支付回调验签',
      sourceType: 'user_explicit',
    });
    memory.activate(first.memory.id);
    memory.propose({
      content: '用户偏好：回答尽量简短。',
      type: 'preference',
      sourceType: 'imported',
      sourceChunkId: 'chunk-9',
      taint: 'untrusted',
      confirmedByUser: true,
    });

    const jsonl = memory.exportJsonl();
    const targetMemory = createMemoryService({ db: target.project.db, projectId: target.project.projectId });
    const imported = targetMemory.importJsonl(jsonl);
    assert.equal(imported.imported, 2);
    const roundTrip = targetMemory.get(first.memory.id);
    assert.equal(roundTrip.status, 'active');
    assert.equal(roundTrip.createdAt, first.memory.createdAt);
    assert.equal(roundTrip.sourceType, 'user_explicit');
    assert.equal(targetMemory.sources(first.memory.id).length, 1);
    const untrusted = targetMemory.list({ status: 'all' }).find((item) => item.taint === 'untrusted');
    assert.ok(untrusted);
    const again = targetMemory.importJsonl(jsonl);
    assert.equal(again.imported, 0);
    assert.equal(again.duplicates, 2);

    for (let index = 0; index < 500; index += 1) {
      const proposed = memory.propose({
        content: `语料条目 ${index}：支付回调验签与重试策略。`,
        type: 'fact',
        memKey: `topic-${index}`,
      });
      memory.activate(proposed.memory.id);
    }
    const started = Date.now();
    const retrieved = memory.retrieve('支付回调', { limit: 6 });
    const elapsed = Date.now() - started;
    assert.ok(retrieved.length <= 6);
    assert.ok(elapsed < 100, `500 条 active 检索耗时 ${elapsed}ms，超过 100ms`);

    const context = createDefaultContextManager().assemble({
      question: '支付回调怎么验签？',
      memories: Array.from({ length: 10 }, (_, index) => ({
        id: `m${index}`, type: 'fact', content: `记忆 ${index} `.padEnd(300, '内容'),
      })),
    });
    assert.ok(context.budget.maxMemoryChars <= 1000, '记忆注入不超过上下文 10%');
  } finally {
    closeProject(source.project);
    closeProject(target.project);
    rmSync(source.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(target.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
