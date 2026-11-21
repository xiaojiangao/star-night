import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AuditLog, exportAuditLog, verifyAuditChain } from '../src/core/audit-log.js';
import { extractClaims } from '../src/core/claims.js';
import { createDefaultContextManager } from '../src/core/context-manager.js';
import { closeProject, openProject } from '../src/core/db.js';
import { createJobService } from '../src/core/job-service.js';
import { pluginPermissionSummary, verifyPluginManifest } from '../src/core/plugin-manifest.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { indexProject } from '../src/core/indexer.js';
import { exportProject, verifyHandoffContext } from '../src/core/transfer-service.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m3-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return { root, project: openProject(root) };
}

test('SEC-05：L2 出站必须逐次确认，L3 始终拒绝并留下 egress_log', async () => {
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
        sensitivity: 'L2',
      }),
      (err) => err.code === 'APPROVAL_REQUIRED',
    );
    const args = { url: 'https://api.local/data', host: 'api.local', sensitivity: 'L2' };
    const approval = gateway.createApproval('net.fetch', args);
    gateway.approve(approval.id, approval.token);
    await assert.rejects(
      () => gateway.execute('net.fetch', args, { approvalId: approval.id }),
      /未开放|NOT_IMPLEMENTED/,
    );
    const log = project.db.prepare(
      'SELECT * FROM egress_log WHERE project_id = ? ORDER BY id DESC LIMIT 1',
    ).get(project.projectId);
    assert.equal(log.allowed, 1);
    assert.equal(log.sensitivity, 'L2');

    await assert.rejects(
      () => gateway.execute('net.fetch', {
        url: 'https://api.local/data',
        host: 'api.local',
        sensitivity: 'L3',
      }),
      /L3|零出站/,
    );
    assert.equal(
      project.db.prepare(
        'SELECT allowed FROM egress_log WHERE project_id = ? ORDER BY id DESC LIMIT 1',
      ).get(project.projectId).allowed,
      0,
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('SEC-06：密钥不进入 Prompt、Agent 消息与工具审计参数', async () => {
  const context = createDefaultContextManager().assemble({
    question: '我的 api_key = sk-secret-1234567890abcdef 应该放哪？',
    evidence: [{
      evidenceId: 'E1',
      file: 'docs/a.md',
      locator: '1-1',
      content: '配置：api_key = sk-secret-1234567890abcdef',
      quote: '配置',
    }],
    rules: '不要把 token = sk-secret-1234567890abcdef 写进仓库。',
    history: [{ role: 'user', content: 'password = sk-secret-1234567890abcdef' }],
    memories: [{ id: 'm1', type: 'fact', content: 'secret = sk-secret-1234567890abcdef' }],
  });
  assert.doesNotMatch(context.system, /sk-secret-1234567890abcdef/);
  assert.doesNotMatch(context.user, /sk-secret-1234567890abcdef/);
  assert.match(context.system, /REDACTED/);
  assert.match(context.user, /REDACTED/);
  // 证据原文保持可用，逐字核验不受影响。
  assert.match(context.evidence[0].content, /sk-secret-1234567890abcdef/);

  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const args = { path: 'docs/secret.md', content: 'api_key = sk-secret-1234567890abcdef' };
    const approval = gateway.createApproval('file.write', args);
    const row = project.db.prepare(
      'SELECT args_redacted FROM tool_calls WHERE id = ?',
    ).get(approval.id);
    assert.doesNotMatch(row.args_redacted, /sk-secret-1234567890abcdef/);
    assert.match(row.args_redacted, /REDACTED/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('SEC-10：Kill switch 撤销待审批/已批准能力', () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const pending = gateway.createApproval('file.write', { path: 'docs/p.md', content: 'p' });
    const approved = gateway.createApproval('file.write', { path: 'docs/a.md', content: 'a' });
    gateway.approve(approved.id, approved.token);
    const revoked = gateway.revokeApprovals();
    assert.equal(revoked, 2);
    const rows = project.db.prepare(
      'SELECT status, decision FROM tool_calls WHERE id IN (?, ?) ORDER BY id',
    ).all(pending.id, approved.id);
    assert.ok(rows.every((row) => row.status === 'revoked' && row.decision === 'revoked'));
    assert.equal(gateway.revokeApprovals(), 0);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('VER-02/03：Job 创建带 verify_spec，完成记录必须匹配类型', () => {
  const { root, project } = makeProject();
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const job = jobs.create({ kind: 'index' }).job;
    assert.equal(job.verifySpec.kind, 'index-coverage');
    jobs.start(job.id);
    jobs.beginVerification(job.id);
    assert.throws(
      () => jobs.finishVerification(job.id, {
        verification: { kind: 'generic', passed: true, checks: [] },
      }),
      /VERIFICATION_KIND/,
    );
    const done = jobs.finishVerification(job.id, {
      verification: { kind: 'index-coverage', passed: true, checks: [{ name: 'coverage', passed: true }] },
      result: { indexed: 1 },
    });
    assert.equal(done.status, 'done');
    assert.equal(done.verification.kind, 'index-coverage');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CLAIM-03/04：claim 区分 fact / inference / recommendation / prediction', () => {
  const claims = extractClaims({
    answer: '支付回调使用 HMAC 验签 [docs/a.md:3-3]。我们推断失败后可能重试。建议把重试间隔写成配置。预计下季度流量会增长。',
    citations: [{
      evidenceId: 'E1', file: 'docs/a.md', locator: '3-3', quote: 'HMAC', supported: true,
    }],
    verification: { status: 'verified' },
  });
  assert.equal(claims[0].type, 'fact');
  assert.equal(claims[0].status, 'confirmed');
  assert.equal(claims[1].type, 'inference');
  assert.equal(claims[2].type, 'recommendation');
  assert.equal(claims[3].type, 'prediction');

  const unsupportedFact = extractClaims({
    answer: '支付回调使用 HMAC 验签。',
    citations: [],
    verification: { status: 'verified' },
  })[0];
  assert.equal(unsupportedFact.type, 'inference');
  assert.notEqual(unsupportedFact.status, 'confirmed');
});

test('SEC-08：审计链启动校验，改写或删除记录可被发现并可导出', () => {
  const { root, project } = makeProject();
  let reopened = null;
  try {
    const audit = new AuditLog({ db: project.db, projectId: project.projectId });
    audit.append('test.one', { value: 1 });
    audit.append('test.two', { value: 2 });
    assert.equal(audit.verify().valid, true);
    const exported = exportAuditLog(project.db, project.projectId);
    assert.equal(exported.entries.length, 2);

    project.db.prepare(
      "UPDATE audit_log SET payload = '{\"action\":\"test.one\",\"payload\":{\"value\":9}}' WHERE seq = 1",
    ).run();
    assert.equal(verifyAuditChain(project.db, project.projectId).valid, false);
    closeProject(project);
    reopened = openProject(root);
    assert.equal(reopened.audit.valid, false, '启动时必须发现审计链被改写');
  } finally {
    if (reopened) closeProject(reopened);
    else closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('CTX-04：交接上下文按 contentHash 校验，缺失/漂移可见', () => {
  const { root, project } = makeProject();
  const targetRoot = mkdtempSync(path.join(os.tmpdir(), 'startnight-ctx-dst-'));
  try {
    writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n\n支付回调使用 HMAC 验签。\n');
    indexProject({ db: project.db, projectId: project.projectId, root });
    const pkg = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: false,
    });
    assert.ok(pkg.context.documents.length >= 1);

    mkdirSync(path.join(targetRoot, 'docs'), { recursive: true });
    writeFileSync(path.join(targetRoot, 'docs', 'a.md'), readFileSync(path.join(root, 'docs', 'a.md')));
    const valid = verifyHandoffContext({ root: targetRoot, context: pkg.context });
    assert.equal(valid.valid, true);

    writeFileSync(path.join(targetRoot, 'docs', 'a.md'), 'changed\n');
    const stale = verifyHandoffContext({ root: targetRoot, context: pkg.context });
    assert.equal(stale.valid, false);
    assert.ok(stale.stale.includes('docs/a.md'));

    rmSync(path.join(targetRoot, 'docs', 'a.md'));
    const missing = verifyHandoffContext({ root: targetRoot, context: pkg.context });
    assert.ok(missing.missing.includes('docs/a.md'));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    rmSync(targetRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('VER-04/06/07：验收失败可修复重试，验收证据随任务导出，partial 不进 done 列表', () => {
  const { root, project } = makeProject();
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const job = jobs.create({ kind: 'index' }).job;
    jobs.start(job.id);
    jobs.beginVerification(job.id);
    const repaired = jobs.requestRepair(job.id, { error: '覆盖率不足' });
    assert.equal(repaired.status, 'running');
    assert.equal(repaired.attempts, 2);
    jobs.beginVerification(job.id);
    const partial = jobs.finishVerification(job.id, {
      verification: {
        kind: 'index-coverage',
        passed: false,
        outcome: 'partial',
        checks: [{ name: 'coverage', passed: false, detail: '80%' }],
      },
      result: { coverage: 0.8 },
    });
    assert.equal(partial.status, 'partial');
    assert.equal(partial.verification.checks[0].detail, '80%');
    assert.deepEqual(jobs.list({ status: 'done' }), [], '未过验收的任务不能进入 done 列表');
    assert.equal(jobs.list({ status: 'partial' }).length, 1);

    const pkg = exportProject({
      db: project.db,
      projectId: project.projectId,
      root,
      includeRuns: false,
    });
    const exported = pkg.jobs.find((item) => item.id === job.id);
    assert.ok(exported, '任务验收记录应随导出包保存');
    assert.equal(exported.verification.checks[0].name, 'coverage');
    assert.equal(exported.verifySpec.kind, 'index-coverage');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('SEC-07：插件清单必须固定 hash 与白名单权限，禁止静默升级/直读 DB', () => {
  const hash = 'a'.repeat(64);
  const verified = verifyPluginManifest({
    id: 'preview',
    version: '1.0.0',
    hash,
    permissions: ['read:knowledge', 'ui:panel'],
  });
  assert.equal(verified.verified, true);
  assert.equal(verified.silentUpgrade, false);
  assert.equal(pluginPermissionSummary({ id: 'x', version: '1', hash, permissions: [] }), '无敏感权限');
  assert.throws(
    () => verifyPluginManifest({ id: 'x', version: '1', hash: 'bad', permissions: [] }),
    /sha256/,
  );
  assert.throws(
    () => verifyPluginManifest({ id: 'x', version: '1', hash, permissions: ['db:direct'] }),
    /不能申请/,
  );
  assert.throws(
    () => verifyPluginManifest({ id: 'x', version: '1', hash, permissions: ['exec:shell'] }),
    /不能申请/,
  );
});

test('SEC-12：工具超时、结果 schema 与并发上限', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      timeoutMs: 10,
      maxConcurrent: 1,
    });
    gateway._run = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { path: 'docs/a.md' };
    };
    await assert.rejects(
      () => gateway.execute('file.read', { path: 'docs/a.md' }),
      (err) => err.code === 'TOOL_TIMEOUT',
    );

    gateway.timeoutMs = 1000;
    let active = 0;
    let maxActive = 0;
    gateway._run = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return { path: 'docs/a.md' };
    };
    await Promise.all([
      gateway.execute('file.read', { path: 'docs/a.md' }),
      gateway.execute('file.read', { path: 'docs/a.md' }),
    ]);
    assert.equal(maxActive, 1, '工具并发不能超过 maxConcurrent');

    gateway._run = async () => ({});
    await assert.rejects(
      () => gateway.execute('file.read', { path: 'docs/a.md' }),
      (err) => err.code === 'TOOL_RESULT_SCHEMA',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('EXEC-01：工具调用执行状态映射 not_started / in_flight / confirmed_* / unknown', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const approval = gateway.createApproval('file.write', { path: 'docs/x.md', content: 'x' });
    assert.equal(gateway.listCalls(10)[0].execution_state, 'not_started');
    gateway.approve(approval.id, approval.token);
    const executed = await gateway.execute(
      'file.write',
      { path: 'docs/x.md', content: 'x' },
      { approvalId: approval.id },
    );
    assert.ok(gateway.listCalls(10).some((call) => call.execution_state === 'confirmed_succeeded'));
    project.db.prepare("UPDATE tool_calls SET status = 'unknown' WHERE id = ?").run(executed.callId);
    assert.ok(gateway.listCalls(10).some((call) => call.execution_state === 'unknown'));
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('TOOL-04：submit 等待审批不占执行槽位，approve 后 resume 继续', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
      maxConcurrent: 1,
    });
    const approval = gateway.submit('file.write', { path: 'docs/async.md', content: 'ok' });
    assert.equal(gateway.activeTools, 0);
    assert.equal(gateway.pendingApprovals().length, 1);
    await assert.rejects(
      () => gateway.resume(approval.id, { tool: 'file.write', args: { path: 'docs/async.md', content: 'ok' } }),
      /尚未批准|审批/,
    );
    gateway.approve(approval.id, approval.token);
    const result = await gateway.resume(approval.id, {
      tool: 'file.write',
      args: { path: 'docs/async.md', content: 'ok' },
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(gateway.activeTools, 0);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
