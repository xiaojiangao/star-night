import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createServer } from '../src/server.js';
import { closeProject, openProject } from '../src/core/db.js';
import { indexProject } from '../src/core/indexer.js';
import { createKnowledgeService } from '../src/core/knowledge-service.js';
import { createFileDiscoveryService } from '../src/core/file-discovery.js';
import { createToolGateway } from '../src/core/tool-gateway.js';
import { canonicalPlanHash, createTaskPlan } from '../src/core/task-planner.js';
import { executeTaskPlan } from '../src/core/task-executor.js';
import { getTrace } from '../src/core/trace.js';

const TASK = '帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function writeProject(root) {
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'docs/接口说明.md'), [
    '# 接口说明',
    '`POST /callback` 必须使用 HMAC-SHA256 验签。',
    '支付回调验签未完成。',
  ].join('\n'));
  writeFileSync(path.join(root, 'src/auth.ts'), [
    'export async function verifyCallback(signature: string, body: string) {',
    '  return Boolean(signature) && Boolean(body);',
    '}',
  ].join('\n'));
}

async function initialRun(root) {
  const project = openProject(root);
  try {
    indexProject({ db: project.db, projectId: project.projectId, root });
    const gateway = createToolGateway({ db: project.db, projectId: project.projectId, root });
    const knowledge = createKnowledgeService({
      db: project.db, projectId: project.projectId, root, gateway,
    });
    const fileDiscovery = createFileDiscoveryService({
      db: project.db, projectId: project.projectId, root,
    });
    const plan = createTaskPlan({ question: TASK });
    const result = await executeTaskPlan({
      db: project.db,
      projectId: project.projectId,
      root,
      plan,
      planHash: canonicalPlanHash(plan),
      confirmed: true,
      knowledge,
      fileDiscovery,
      question: TASK,
    });
    return { plan, result };
  } finally {
    closeProject(project);
  }
}

test('D5-3-2 API：preview 与 continue 创建新 Run，原 Run 不变', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-cont-api-'));
  const { plan, result } = await initialRun(root);
  const server = createServer({ watch: false });
  try {
    const port = await listen(server);
    const url = `http://127.0.0.1:${port}`;
    const previewResponse = await fetch(`${url}/api/task-continuation/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, taskId: plan.planId, previousRunId: result.runId }),
    });
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    assert.equal(preview.taskId, plan.planId);
    assert.equal(preview.previousRunId, result.runId);
    assert.match(preview.continuationHash, /^[a-f0-9]{64}$/);
    assert.ok(preview.stepsToRun.includes('step-6'));

    const continueResponse = await fetch(`${url}/api/task-continuation/continue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        root,
        taskId: plan.planId,
        previousRunId: result.runId,
        continuationHash: preview.continuationHash,
        confirmed: true,
        includeBlocked: false,
      }),
    });
    assert.equal(continueResponse.status, 200);
    const continuation = await continueResponse.json();
    assert.notEqual(continuation.runId, result.runId);
    assert.equal(continuation.continuationOf, result.runId);
    assert.equal(continuation.taskId, plan.planId);
    assert.equal(continuation.report.taskId, plan.planId);
  } finally {
    await close(server);
    const project = openProject(root);
    try {
      assert.ok(getTrace(project.db, result.runId));
      assert.ok(project.db.prepare('SELECT COUNT(*) AS count FROM runs').get().count >= 2);
    } finally {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});
