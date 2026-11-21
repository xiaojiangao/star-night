import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { closeProject, openProject } from '../../src/core/db.js';
import { createToolGateway } from '../../src/core/tool-gateway.js';

const roots = [];
const opened = new Map();

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-sbox-'));
  roots.push(root);
  const project = openProject(root);
  opened.set(root, project);
  return { root, project };
}

function cleanup(root) {
  const project = opened.get(root);
  if (project) {
    closeProject(project);
    opened.delete(root);
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort cleanup
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

function gatewayFor(fixture, options = {}) {
  return createToolGateway({
    db: fixture.project.db,
    projectId: fixture.project.projectId,
    root: fixture.root,
    allowWrite: true,
    identity: 'alice',
    deviceId: 'device-A',
    ...options,
  });
}

function approvalRow(fixture, id) {
  return fixture.project.db.prepare(
    'SELECT * FROM tool_calls WHERE id = ? AND project_id = ?',
  ).get(id, fixture.project.projectId);
}

function writeRows(fixture) {
  return fixture.project.db.prepare(`
    SELECT * FROM tool_calls
    WHERE project_id = ? AND tool = 'file.write'
    ORDER BY created_at
  `).all(fixture.project.projectId);
}

function succeededWrites(fixture) {
  return writeRows(fixture).filter((row) => row.status === 'succeeded');
}

async function createApproved(fixture, gateway, args, identity = 'alice', deviceId = 'device-A') {
  const approval = gateway.createApproval('file.write', args, { identity, deviceId });
  gateway.approve(approval.id, approval.token, { identity, deviceId });
  return approval;
}

test('SBOX-TOOL-01 正确 identity / device 创建并批准审批后执行成功', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/one.txt', content: 'one' };
    const approval = await createApproved(fixture, gateway, args);

    const outcome = await gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    });

    assert.equal(outcome.status, 'succeeded');
    assert.equal(readFileSync(path.join(fixture.root, 'out/one.txt'), 'utf8'), 'one');
    assert.equal(succeededWrites(fixture).length, 1);
    assert.equal(approvalRow(fixture, approval.id).status, 'consumed');
    assert.equal(approvalRow(fixture, approval.id).decision, 'approved');
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-02 不匹配 identity 批准被拒绝且没有执行记录', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/identity.txt', content: 'x' };
    const approval = gateway.createApproval('file.write', args, {
      identity: 'alice', deviceId: 'device-A',
    });

    assert.throws(
      () => gateway.approve(approval.id, approval.token, {
        identity: 'bob', deviceId: 'device-A',
      }),
      (error) => error.code === 'APPROVAL_IDENTITY',
    );

    assert.equal(succeededWrites(fixture).length, 0);
    assert.equal(approvalRow(fixture, approval.id).status, 'awaiting_approval');
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-03 不匹配 device 批准被拒绝且没有执行记录', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/device.txt', content: 'x' };
    const approval = gateway.createApproval('file.write', args, {
      identity: 'alice', deviceId: 'device-A',
    });

    assert.throws(
      () => gateway.approve(approval.id, approval.token, {
        identity: 'alice', deviceId: 'device-B',
      }),
      (error) => error.code === 'APPROVAL_DEVICE',
    );

    assert.equal(succeededWrites(fixture).length, 0);
    assert.equal(approvalRow(fixture, approval.id).status, 'awaiting_approval');
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-04 同一审批重复消费只允许一次成功', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/repeat.txt', content: 'once' };
    const approval = await createApproved(fixture, gateway, args);

    const first = await gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    });
    assert.equal(first.status, 'succeeded');

    await assert.rejects(
      () => gateway.resume(approval.id, {
        tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
      }),
      (error) => {
        assert.ok(error, '第二次消费必须失败');
        return true;
      },
    );

    assert.equal(succeededWrites(fixture).length, 1);
    assert.equal(approvalRow(fixture, approval.id).status, 'consumed');
    assert.equal(readFileSync(path.join(fixture.root, 'out/repeat.txt'), 'utf8'), 'once');
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-05 两个独立进程并发消费同一审批只有一个成功', async () => {
  const fixture = makeProject();
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'startnight-sbox-concurrent-'));
  roots.push(workDir);
  let children = [];
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/concurrent.txt', content: 'only-once' };
    const approval = await createApproved(fixture, gateway, args);

    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const dbUrl = pathToFileURL(path.join(root, 'src/core/db.js')).href;
    const gatewayUrl = pathToFileURL(path.join(root, 'src/core/tool-gateway.js')).href;
    const childScript = path.join(workDir, 'concurrent-child.mjs');
    writeFileSync(childScript, `
import { existsSync, writeFileSync } from 'node:fs';
import { openProject, closeProject } from ${JSON.stringify(dbUrl)};
import { createToolGateway } from ${JSON.stringify(gatewayUrl)};

const [
  root, approvalId, tool, argsJson, identity, deviceId,
  readyFile, goFile, outFile,
] = process.argv.slice(2);

const project = openProject(root);
try {
  const gateway = createToolGateway({
    db: project.db,
    projectId: project.projectId,
    root,
    allowWrite: true,
    identity,
    deviceId,
  });
  writeFileSync(readyFile, 'ready');
  while (!existsSync(goFile)) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  try {
    const outcome = await gateway.resume(approvalId, {
      tool,
      args: JSON.parse(argsJson),
      identity,
      deviceId,
    });
    writeFileSync(outFile, JSON.stringify({ ok: true, status: outcome.status }));
  } catch (error) {
    writeFileSync(outFile, JSON.stringify({
      ok: false,
      code: error.code || 'ERROR',
      message: error.message,
    }));
  }
} finally {
  closeProject(project);
}
`, 'utf8');

    const goFile = path.join(workDir, 'go');
    children = [1, 2].map((n) => {
      const readyFile = path.join(workDir, `ready-${n}`);
      const outFile = path.join(workDir, `out-${n}.json`);
      const child = spawn(process.execPath, [
        childScript,
        fixture.root,
        approval.id,
        'file.write',
        JSON.stringify(args),
        'alice',
        'device-A',
        readyFile,
        goFile,
        outFile,
      ], {
        cwd: workDir,
        env: { ...process.env, CI: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      const done = new Promise((resolve) => {
        child.on('close', (code) => resolve({
          code, stdout, stderr, outFile,
        }));
      });
      return { child, readyFile, outFile, done };
    });

    const waitForFiles = async () => {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (children.every((item) => existsSync(item.readyFile))) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('并发子进程未在 15s 内就绪');
    };
    await waitForFiles();
    writeFileSync(goFile, 'go');
    const runs = await Promise.all(children.map((item) => item.done));

    const outputs = runs.map((run, index) => {
      try {
        return JSON.parse(readFileSync(runs[index].outFile, 'utf8'));
      } catch {
        return { ok: false, code: 'CHILD_NO_OUTPUT', message: run.stderr };
      }
    });
    const successes = outputs.filter((item) => item.ok === true);
    const failures = outputs.filter((item) => item.ok !== true);

    assert.equal(successes.length, 1, `期望恰好一个成功，实际：${JSON.stringify(outputs)}`);
    assert.equal(failures.length, 1);
    assert.match(
      String(failures[0].code),
      /APPROVAL|TOOL/,
      `并发失败必须是审批/工具错误，不能是进程或数据库错误：${JSON.stringify(failures[0])}`,
    );
    assert.equal(succeededWrites(fixture).length, 1);
    assert.equal(
      readFileSync(path.join(fixture.root, 'out/concurrent.txt'), 'utf8'),
      'only-once',
    );
  } finally {
    for (const item of children) {
      try {
        if (item.child.exitCode === null) item.child.kill('SIGKILL');
      } catch {
        // process already exited
      }
    }
    cleanup(fixture.root);
    cleanup(workDir);
  }
});

test('SBOX-TOOL-06 过期审批消费被拒绝', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture, { approvalTtlMs: 5 });
    const args = { path: 'out/expired.txt', content: 'x' };
    const approval = await createApproved(fixture, gateway, args);
    await new Promise((resolve) => setTimeout(resolve, 30));

    await assert.rejects(
      () => gateway.resume(approval.id, {
        tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
      }),
      (error) => error.code === 'APPROVAL_EXPIRED',
    );
    assert.equal(succeededWrites(fixture).length, 0);
    assert.equal(approvalRow(fixture, approval.id).status, 'expired');
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-07 已撤销审批消费被拒绝', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/revoked.txt', content: 'x' };
    const approval = await createApproved(fixture, gateway, args);
    gateway.revokeApprovals();
    assert.equal(approvalRow(fixture, approval.id).status, 'revoked');

    await assert.rejects(
      () => gateway.resume(approval.id, {
        tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
      }),
      (error) => error.code === 'APPROVAL_STATE',
    );
    assert.equal(succeededWrites(fixture).length, 0);
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-09 消费身份/设备不匹配被拒绝，匹配后可消费', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/binding-consume.txt', content: 'bound' };
    const approval = await createApproved(fixture, gateway, args);

    await assert.rejects(
      () => gateway.resume(approval.id, {
        tool: 'file.write', args, identity: 'bob', deviceId: 'device-A',
      }),
      (error) => error.code === 'APPROVAL_IDENTITY',
    );
    await assert.rejects(
      () => gateway.resume(approval.id, {
        tool: 'file.write', args, identity: 'alice', deviceId: 'device-B',
      }),
      (error) => error.code === 'APPROVAL_DEVICE',
    );
    assert.equal(approvalRow(fixture, approval.id).status, 'approved');

    const outcome = await gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    });
    assert.equal(outcome.status, 'succeeded');
    assert.equal(approvalRow(fixture, approval.id).status, 'consumed');
    assert.equal(succeededWrites(fixture).length, 1);
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-10 执行失败时审批保持 consumed，执行行 failed', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    mkdirSync(path.join(fixture.root, 'out/dir'), { recursive: true });
    const args = { path: 'out/dir', content: 'cannot-write-a-directory' };
    const approval = await createApproved(fixture, gateway, args);

    await assert.rejects(() => gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    }));
    assert.equal(approvalRow(fixture, approval.id).status, 'consumed');
    const executions = writeRows(fixture).filter((row) => !row.approval_hash);
    assert.equal(executions.length, 1);
    assert.equal(executions[0].status, 'failed');
    assert.equal(succeededWrites(fixture).length, 0);
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-11 执行行插入失败时审批消费回滚', async () => {
  const fixture = makeProject();
  try {
    const gateway = gatewayFor(fixture);
    const args = { path: 'out/atomic.txt', content: 'atomic' };
    const approval = await createApproved(fixture, gateway, args);
    const originalInsert = gateway._insertCall.bind(gateway);
    gateway._insertCall = (options) => {
      if (options.status === 'executing') throw new Error('simulated insert failure');
      return originalInsert(options);
    };

    await assert.rejects(() => gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    }));
    assert.equal(approvalRow(fixture, approval.id).status, 'approved');
    const executions = writeRows(fixture).filter((row) => !row.approval_hash);
    assert.equal(executions.length, 0);
    assert.equal(succeededWrites(fixture).length, 0);
  } finally {
    cleanup(fixture.root);
  }
});

test('SBOX-TOOL-08 原有合法审批与自动放行流程回归', async () => {
  const fixture = makeProject();
  try {
    mkdirSync(path.join(fixture.root, 'docs'), { recursive: true });
    writeFileSync(path.join(fixture.root, 'docs/read.txt'), 'hello');
    const gateway = gatewayFor(fixture);

    const read = await gateway.readFile('docs/read.txt');
    assert.match(read.buffer.toString('utf8'), /hello/);
    const readRow = fixture.project.db.prepare(`
      SELECT * FROM tool_calls
      WHERE project_id = ? AND tool = 'file.read' AND status = 'succeeded'
    `).get(fixture.project.projectId);
    assert.ok(readRow);
    assert.equal(readRow.decision, 'auto');

    const args = { path: 'out/legit.txt', content: 'legit' };
    const approval = await createApproved(fixture, gateway, args);
    const outcome = await gateway.resume(approval.id, {
      tool: 'file.write', args, identity: 'alice', deviceId: 'device-A',
    });
    assert.equal(outcome.status, 'succeeded');
    assert.equal(succeededWrites(fixture).length, 1);

    const audit = fixture.project.db.prepare(`
      SELECT COUNT(*) AS count FROM audit_log
      WHERE project_id = ? AND action IN ('tool.call', 'tool.result')
    `).get(fixture.project.projectId);
    assert.ok(Number(audit.count) > 0);
  } finally {
    cleanup(fixture.root);
  }
});
