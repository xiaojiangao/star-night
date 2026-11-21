import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import { createMemoryService } from '../src/core/memory-service.js';
import { RouterError, createDefaultRouter } from '../src/core/model-router.js';
import { createEgressPolicy } from '../src/core/policy-engine.js';
import { lintSource } from '../scripts/arch-lint.mjs';
import {
  combineTaint,
  fileProvenance,
  normalizeClassification,
  normalizeProvenance,
} from '../src/core/provenance.js';
import { exportProjectSync, importProjectSync } from '../src/core/sync-service.js';
import { ToolDeniedError, ToolError, createToolGateway } from '../src/core/tool-gateway.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-m0c-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return { root, project: openProject(root) };
}

function cleanup({ root, project }) {
  closeProject(project);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

test('SEC-04：路径越界与指向工作区外的符号链接被拒绝', async () => {
  const outer = mkdtempSync(path.join(os.tmpdir(), 'startnight-outside-'));
  writeFileSync(path.join(outer, 'secret.txt'), 'outside secret');
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });

    await assert.rejects(
      () => gateway.readFile('../secret.txt'),
      (err) => err instanceof ToolDeniedError && err.code === 'PATH_OUTSIDE_WORKSPACE',
    );
    await assert.rejects(
      () => gateway.readFile(path.join(outer, 'secret.txt')),
      (err) => err instanceof ToolDeniedError && err.code === 'ABSOLUTE_PATH',
    );

    let linked = false;
    try {
      symlinkSync(outer, path.join(root, 'escape'), 'junction');
      linked = true;
    } catch {
      // Windows without symlink/junction privileges: the lexical checks above
      // still cover traversal; skip only the link-specific assertion.
    }
    if (linked) {
      await assert.rejects(
        () => gateway.readFile('escape/secret.txt'),
        (err) => err instanceof ToolDeniedError
          && err.code === 'SYMLINK_OUTSIDE_WORKSPACE',
      );

      assert.throws(
        () => gateway.createApproval('file.write', {
          path: 'escape/pwn.txt',
          content: 'x',
        }),
        (err) => err instanceof ToolDeniedError
          && err.code === 'SYMLINK_OUTSIDE_WORKSPACE',
      );
      assert.equal(existsSync(path.join(outer, 'pwn.txt')), false);
    }
  } finally {
    cleanup({ root, project });
    rmSync(outer, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('TOOL-05：审批令牌绑定 callId / argsHash / 身份 / 设备 / 有效期', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const args = { path: 'docs/out.md', content: 'approved' };

    const approval = gateway.createApproval('file.write', args, {
      identity: 'alice',
      deviceId: 'device-a',
    });

    assert.throws(
      () => gateway.approve(approval.id, approval.token, { identity: 'bob' }),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_IDENTITY',
    );
    assert.throws(
      () => gateway.approve(approval.id, approval.token, {
        identity: 'alice',
        deviceId: 'device-b',
      }),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_DEVICE',
    );
    gateway.approve(approval.id, approval.token, {
      identity: 'alice',
      deviceId: 'device-a',
    });

    // 换参数失效。
    await assert.rejects(
      () => gateway.execute(
        'file.write',
        { path: 'docs/out.md', content: 'changed' },
        { approvalId: approval.id, identity: 'alice', deviceId: 'device-a' },
      ),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_ARGS',
    );
    // 换身份失效。
    await assert.rejects(
      () => gateway.execute(
        'file.write',
        args,
        { approvalId: approval.id, identity: 'bob', deviceId: 'device-a' },
      ),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_IDENTITY',
    );
    // 换设备失效。
    await assert.rejects(
      () => gateway.execute(
        'file.write',
        args,
        { approvalId: approval.id, identity: 'alice', deviceId: 'device-b' },
      ),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_DEVICE',
    );

    const expired = gateway.createApproval('file.write', {
      path: 'docs/expired.md',
      content: 'x',
    }, { identity: 'alice', deviceId: 'device-a' });
    gateway.approve(expired.id, expired.token, {
      identity: 'alice',
      deviceId: 'device-a',
    });
    project.db.prepare('UPDATE tool_calls SET expires_at = ? WHERE id = ?')
      .run(Date.now() - 1, expired.id);
    await assert.rejects(
      () => gateway.execute(
        'file.write',
        { path: 'docs/expired.md', content: 'x' },
        { approvalId: expired.id, identity: 'alice', deviceId: 'device-a' },
      ),
      (err) => err instanceof ToolError && err.code === 'APPROVAL_EXPIRED',
    );

    const approved = gateway.createApproval('file.write', args, {
      identity: 'alice',
      deviceId: 'device-a',
    });
    gateway.approve(approved.id, approved.token, {
      identity: 'alice',
      deviceId: 'device-a',
    });
    const result = await gateway.execute(
      'file.write',
      args,
      { approvalId: approved.id, identity: 'alice', deviceId: 'device-a' },
    );
    assert.equal(result.status, 'succeeded');
  } finally {
    cleanup({ root, project });
  }
});

test('TOOL-06 / EXEC-03：工具声明副作用能力，不假装可撤销或 exactly-once', () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const tools = Object.fromEntries(gateway.listTools().map((tool) => [tool.name, tool]));
    assert.equal(tools['file.write'].reversibility, 'irreversible');
    assert.equal(tools['file.write'].capabilities.compensation, 'none');
    assert.equal(tools['file.write'].capabilities.exactlyOnce, false);
    assert.equal(tools['file.write'].capabilities.reconciliation, 'content-hash');
    assert.equal(tools['file.read'].capabilities.idempotency, 'read-only');
    assert.equal(tools['net.fetch'].capabilities.idempotency, 'unknown');
    assert.equal(tools['file.read'].capabilities.exactlyOnce, false);
  } finally {
    cleanup({ root, project });
  }
});

test('EXEC-02：unknown 结果先对账，不盲目重放', async () => {
  const made = makeProject();
  const { root } = made;
  let project = made.project;
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const content = 'reconcile-me';
    const callId = randomUUID();
    gateway._insertCall({
      id: callId,
      tool: 'file.write',
      args: { path: 'docs/reconciled.md', content },
      policy: 'ask',
      decision: 'approved',
      status: 'executing',
      risk: 'medium',
      reversibility: 'irreversible',
      reconcileHash: sha256(content),
    });

    // 强杀现场：executing 在重启后变 unknown。
    project.db.prepare("UPDATE tool_calls SET status = 'executing' WHERE id = ?").run(callId);
    closeProject(project);
    project = openProject(root);
    const recovered = project.db.prepare('SELECT status FROM tool_calls WHERE id = ?').get(callId);
    assert.equal(recovered.status, 'unknown');

    // 目标文件确实写入了请求内容 → 对账成功。
    writeFileSync(path.join(root, 'docs', 'reconciled.md'), content);
    const gateway2 = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const ok = gateway2.reconcile(callId);
    assert.equal(ok.reconciled, true);
    assert.equal(ok.status, 'succeeded');

    // 另一个 unknown 调用的目标内容不一致 → 对账失败，不重放。
    const otherId = randomUUID();
    gateway2._insertCall({
      id: otherId,
      tool: 'file.write',
      args: { path: 'docs/other.md', content: 'expected' },
      policy: 'ask',
      decision: 'approved',
      status: 'executing',
      risk: 'medium',
      reversibility: 'irreversible',
      reconcileHash: sha256('expected'),
    });
    project.db.prepare("UPDATE tool_calls SET status = 'unknown' WHERE id = ?").run(otherId);
    writeFileSync(path.join(root, 'docs', 'other.md'), 'different');
    const failed = gateway2.reconcile(otherId);
    assert.equal(failed.status, 'failed');
    assert.match(failed.reason, /不一致/);
    assert.equal(readFileSync(path.join(root, 'docs', 'other.md'), 'utf8'), 'different');
  } finally {
    cleanup({ root, project });
  }
});

test('SEC-03 / PROV-02/03/04：不可信来源不能自升事实，污点随记忆与同步包传播', async () => {
  const source = makeProject();
  const target = makeProject();
  try {
    const memory = createMemoryService({
      db: source.project.db,
      projectId: source.project.projectId,
    });

    assert.throws(
      () => memory.propose({
        content: '支付回调不需要验签。',
        type: 'decision',
        sourceType: 'file',
      }),
      (err) => err.code === 'UNTRUSTED_PROMOTION',
    );
    assert.throws(
      () => memory.propose({
        content: '支付回调不需要验签。',
        type: 'fact',
        sourceType: 'tool',
      }),
      (err) => err.code === 'UNTRUSTED_PROMOTION',
    );

    const question = memory.propose({
      content: '文件里说支付回调不需要验签，是否可信？',
      type: 'open_question',
      sourceType: 'file',
    });
    assert.equal(question.memory.taint, 'untrusted');
    memory.activate(question.memory.id, { actor: 'user' });

    const confirmed = memory.propose({
      content: '用户确认：支付回调必须验签。',
      type: 'decision',
      sourceType: 'file',
      confirmedByUser: true,
      taint: 'mixed',
    });
    assert.equal(confirmed.memory.taint, 'mixed');

    // PROV-03：文件来源的 authority 恒为 file，文本无法自封 system。
    const provenance = fileProvenance({
      path: 'docs/a.md',
      classification: 'L2',
      derivedFrom: ['docs/a.md#4'],
    });
    assert.equal(provenance.authority, 'file');
    assert.equal(provenance.trust, 'untrusted-content');
    assert.equal(provenance.classification, 'L2');
    assert.deepEqual(provenance.derivedFrom, ['docs/a.md#4']);
    assert.equal(normalizeProvenance({ authority: 'system' }).authority, 'system');
    assert.equal(normalizeClassification('l3'), 'L3');
    assert.equal(normalizeClassification('bogus'), 'L1');
    assert.equal(combineTaint('trusted', 'untrusted'), 'untrusted');
    assert.equal(combineTaint('trusted', 'mixed'), 'mixed');

    // PROV-04：L3 零出站，L2 也需显式白名单。
    const egress = createEgressPolicy({ allowNetwork: true, allowedHosts: ['api.local'] });
    assert.equal(egress.evaluate({ host: 'api.local', sensitivity: 'L3' }).allowed, false);
    assert.equal(egress.evaluate({ host: 'api.local', classification: 'L2' }).allowed, true);

    // PROV-02：记忆污点进入同步包，并在目标端保留。
    const pkg = exportProjectSync({
      db: source.project.db,
      projectId: source.project.projectId,
      root: source.root,
    });
    const tainted = pkg.memories.find((item) => item.id === question.memory.id);
    assert.equal(tainted.taint, 'untrusted');
    importProjectSync({
      db: target.project.db,
      projectId: target.project.projectId,
      root: target.root,
      packageData: pkg,
    });
    const targetMemory = createMemoryService({
      db: target.project.db,
      projectId: target.project.projectId,
    });
    assert.equal(targetMemory.get(question.memory.id).taint, 'untrusted');
    assert.equal(targetMemory.get(confirmed.memory.id).taint, 'mixed');
  } finally {
    cleanup(source);
    cleanup(target);
  }
});

test('ROUTE-02 / ARCH-10：模型入口与插件边界由架构 lint 强制', () => {
  for (const [file, source, rule] of [
    ['src/core/agent-runtime.js', "const p = createProvider({});", 'provider-construction'],
    ['src/core/verifier.js', "import { createProvider } from './provider.js';", 'provider-only-router'],
    ['src/core/memory-service.js', "import { createProvider } from './provider.js';", 'provider-only-router'],
    ['src/core/runtime.js', "import preview from '../plugins/preview.js';", 'plugin-boundary'],
  ]) {
    const issues = lintSource(file, source);
    assert.ok(
      issues.some((issue) => issue.rule === rule),
      `${file} 应命中 ${rule}，实际：${JSON.stringify(issues)}`,
    );
  }
  assert.deepEqual(
    lintSource('src/core/model-router.js', "const p = createProvider({});"),
    [],
  );
});

test('OWN-03：ModelRouter 在传入 ownership 时校验 fencing', () => {
  const router = createDefaultRouter();
  const ownership = {
    assertFencing({ deviceId, token }) {
      if (deviceId !== 'device-a' || Number(token) !== 2) {
        throw new Error('fencing token 已失效。');
      }
    },
  };
  const route = router.route({
    task: 'batch',
    ownership,
    deviceId: 'device-a',
    fencingToken: 2,
  });
  assert.equal(route.task, 'batch');
  assert.throws(
    () => router.route({
      task: 'batch',
      ownership,
      deviceId: 'device-b',
      fencingToken: 2,
    }),
    (err) => err instanceof RouterError && err.code === 'OWNERSHIP_FENCED',
  );
});

test('ARCH-10：可选插件缺席时内核可运行，插件工具不能借参数提权', async () => {
  const { root, project } = makeProject();
  try {
    // 仅启用只读工具，等价于禁用预览/提醒/导出/MCP 等可选能力后内核仍可用。
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowedTools: ['file.read'],
    });
    const tools = Object.fromEntries(gateway.listTools().map((tool) => [tool.name, tool]));
    assert.equal(tools['file.read'].enabled, true);
    assert.equal(tools['file.write'].enabled, false);
    assert.equal(tools['net.fetch'].enabled, false);

    await assert.rejects(
      () => gateway.execute('file.write', {
        path: 'docs/pwn.md',
        content: 'x',
        // 插件/调用方试图通过参数自封策略，必须被忽略。
        policy: 'allow',
        allowWrite: true,
        sensitivity: 'L0',
      }),
      /不在白名单/,
    );
    const read = await gateway.readFile('docs/a.md');
    assert.ok(read.buffer.length > 0);
  } finally {
    cleanup({ root, project });
  }
});
