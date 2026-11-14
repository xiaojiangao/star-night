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
import { indexProject } from '../src/core/indexer.js';
import { MockProvider } from '../src/core/provider.js';
import { resumeRun } from '../src/core/resume-service.js';
import { ask } from '../src/core/runtime.js';
import {
  createRun, finishRun, getRun, getTrace,
} from '../src/core/trace.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-resume-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs', 'auth.md'),
    '# 鉴权\n\n支付回调使用 HMAC-SHA256 验签，签名放在 X-Signature 头里。\n',
  );
  return root;
}

async function withProject(fn) {
  const root = makeProject();
  const project = openProject(root);
  try {
    return await fn({ root, project });
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

class FailingProvider extends MockProvider {
  async generate() {
    throw new Error('model down');
  }
}

test('M0-B：模型失败后从 Prompt 检查点恢复 Run，并生成引用', async () => {
  await withProject(async ({ root, project }) => {
    indexProject({ db: project.db, projectId: project.projectId, root });

    await assert.rejects(
      () => ask({
        db: project.db,
        projectId: project.projectId,
        question: '支付回调怎么验签？',
        provider: new FailingProvider(),
        model: 'mock',
      }),
      /model down/,
    );

    const run = project.db.prepare(
      'SELECT * FROM runs ORDER BY started_at DESC LIMIT 1',
    ).get();
    assert.equal(run.status, 'error');
    const trace = getTrace(project.db, run.id);
    assert.ok(trace.steps.some((step) => step.kind === 'retrieve' && step.checkpoint?.evidence?.length));
    assert.ok(trace.steps.some((step) => step.kind === 'prompt' && step.checkpoint?.system));

    const result = await resumeRun({
      db: project.db,
      projectId: project.projectId,
      runId: run.id,
      provider: new MockProvider(),
      model: 'mock',
    });
    assert.equal(result.resumed, true);
    assert.equal(result.verification.status, 'verified');
    assert.ok(result.citations.some((citation) => citation.supported));

    const after = getRun(project.db, run.id);
    assert.equal(after.status, 'completed');
    assert.equal(after.resume_count, 1);

    const resumedTrace = getTrace(project.db, run.id);
    const kinds = resumedTrace.steps.map((step) => step.kind);
    assert.ok(kinds.includes('resume'));
    assert.ok(kinds.filter((kind) => kind === 'generate').length >= 2);
    assert.ok(kinds.includes('verify'));

    await assert.rejects(
      () => resumeRun({
        db: project.db,
        projectId: project.projectId,
        runId: run.id,
        provider: new MockProvider(),
        model: 'mock',
      }),
      /不能恢复/,
    );
  });
});

test('M0-B：没有检索检查点的 Run 拒绝恢复', async () => {
  await withProject(async ({ project }) => {
    const runId = createRun(project.db, {
      projectId: project.projectId,
      question: '没有检查点的问题',
      model: 'mock',
      verifySpec: { kind: 'citation-support' },
    });
    finishRun(project.db, {
      runId,
      status: 'error',
      verification: { status: 'failed', reasons: ['no checkpoints'] },
    });
    await assert.rejects(
      () => resumeRun({
        db: project.db,
        projectId: project.projectId,
        runId,
        provider: new MockProvider(),
        model: 'mock',
      }),
      /缺少检索检查点/,
    );
  });
});
