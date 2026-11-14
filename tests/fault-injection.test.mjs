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
import { createJobService } from '../src/core/job-service.js';
import { createToolGateway } from '../src/core/tool-gateway.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-fault-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return { root, project: openProject(root) };
}

test('故障注入：写入失败不留下虚假成功，状态与错误可审计', async () => {
  const { root, project } = makeProject();
  try {
    const gateway = createToolGateway({
      db: project.db,
      projectId: project.projectId,
      root,
      allowWrite: true,
    });
    const args = { path: 'docs', content: 'cannot overwrite a directory' };
    const approval = gateway.createApproval('file.write', args);
    gateway.approve(approval.id, approval.token);
    await assert.rejects(
      () => gateway.execute('file.write', args, { approvalId: approval.id }),
      /EISDIR|EPERM|EACCES|illegal operation|not a file/i,
    );
    const failed = project.db.prepare(`
      SELECT status, error FROM tool_calls
      WHERE project_id = ? AND tool = 'file.write' AND status = 'failed'
      ORDER BY created_at DESC LIMIT 1
    `).get(project.projectId);
    assert.ok(failed, '失败调用必须落库');
    assert.match(failed.error, /EISDIR|EPERM|EACCES|illegal operation|not a file/i);
    assert.equal(
      project.db.prepare(`
        SELECT COUNT(*) AS count FROM tool_calls
        WHERE project_id = ? AND tool = 'file.write' AND status = 'succeeded'
      `).get(project.projectId).count,
      0,
      '失败不得同时留下成功记录',
    );
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('故障注入：verifying 中断的任务重启后回收，不会伪装成 done', () => {
  const { root, project } = makeProject();
  let reopened = null;
  try {
    const jobs = createJobService({ db: project.db, projectId: project.projectId });
    const job = jobs.create({ kind: 'index' }).job;
    jobs.start(job.id);
    jobs.beginVerification(job.id);
    assert.equal(jobs.get(job.id).status, 'verifying');

    closeProject(project);
    reopened = openProject(root);
    const recovered = createJobService({
      db: reopened.db,
      projectId: reopened.projectId,
    }).get(job.id);
    assert.equal(recovered.status, 'interrupted');
    assert.equal(recovered.finishedAt != null, true);
  } finally {
    if (reopened) closeProject(reopened);
    else closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
