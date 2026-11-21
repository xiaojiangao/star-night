import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCandidateApplyService } from '../src/core/candidate-apply-service.js';
import { closeProject, openProject } from '../src/core/db.js';
import { ProjectExecutionServicesRegistry } from '../src/core/project-execution-services.js';
import { buildUnifiedDiffFromContents } from '../src/core/search-replace-diff.js';

const roots = [];

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-candidate-apply-'));
  roots.push(root);
  const before = 'export const value = 1;\n';
  const after = 'export const value = 2;\n';
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }), 'utf8');
  writeFileSync(path.join(root, 'tool.js'), before, 'utf8');
  const project = openProject(root);
  const proposalId = 'candidate-apply-proposal';
  const candidateId = 'candidate-apply-test';
  const now = Date.now();
  project.db.prepare(`
    INSERT INTO change_proposals
      (id, project_id, goal, target_file, status, proposal_json, created_at, updated_at, reviewed_at)
    VALUES (?, ?, ?, ?, 'reviewed', ?, ?, ?, ?)
  `).run(
    proposalId,
    project.projectId,
    '把 value 改成 2',
    'tool.js',
    JSON.stringify({ goal: '把 value 改成 2', targetFile: 'tool.js', files: [{ file: 'tool.js' }] }),
    now,
    now,
    now,
  );
  const diff = buildUnifiedDiffFromContents('tool.js', before, after);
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
      scope: { allowedFiles: ['tool.js'], changedFiles: ['tool.js'], violations: [] },
      files: [{
        path: 'tool.js',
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
    now,
  );
  const registry = new ProjectExecutionServicesRegistry({
    identity: 'tester',
    deviceId: 'device-test',
  });
  const services = registry.get(root, project);
  const applyService = createCandidateApplyService({
    db: project.db,
    projectId: project.projectId,
    root,
    docs: services.docs,
    edit: services.editService,
    reviews: services.reviewAcceptanceService,
    approvals: services.approvalIssuer,
  });
  return {
    root,
    project,
    services,
    applyService,
    candidateId,
    before,
    after,
  };
}

test('候选 Apply：沙箱 PASS 后写入工作副本，原项目文件不变', async () => {
  const fixture = makeFixture();
  try {
    const result = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.ok(result.transactionId);
    assert.equal(result.transaction.status, 'verified');
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.before);
    assert.ok(result.transaction.workingSnapshotPath);
    const working = readFileSync(
      path.join(fixture.root, '.startnight', result.transaction.workingSnapshotPath),
      'utf8',
    );
    assert.equal(working, fixture.after);
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：Save 是独立确认，保存后项目文件才变化', async () => {
  const fixture = makeFixture();
  try {
    const applied = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.before);

    const saved = await fixture.applyService.save(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.after);
    assert.equal(saved.transactionId, applied.transactionId);
    assert.ok(saved.version.id);
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：重复 Apply 返回原事务，不创建新提案', async () => {
  const fixture = makeFixture();
  try {
    const first = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    const proposalsBefore = fixture.project.db.prepare(
      'SELECT COUNT(*) AS c FROM edit_proposals',
    ).get().c;
    const second = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    const proposalsAfter = fixture.project.db.prepare(
      'SELECT COUNT(*) AS c FROM edit_proposals',
    ).get().c;
    assert.equal(second.idempotent, true);
    assert.equal(second.transactionId, first.transactionId);
    assert.equal(proposalsAfter, proposalsBefore);
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：Save 后可回滚，事务/提案/候选状态同步', async () => {
  const fixture = makeFixture();
  try {
    const applied = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    await fixture.applyService.save(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.after);

    const rolled = await fixture.applyService.rollback(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(rolled.restoredHash, fixture.project.db.prepare(
      'SELECT base_content_hash FROM edit_transactions WHERE id = ?',
    ).get(applied.transactionId).base_content_hash);
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.before);
    const tx = fixture.project.db.prepare(
      'SELECT status, error FROM edit_transactions WHERE id = ?',
    ).get(applied.transactionId);
    assert.equal(tx.status, 'saved');
    assert.match(tx.error, /rollback/);
    const proposal = fixture.project.db.prepare(
      'SELECT status FROM edit_proposals WHERE id = ?',
    ).get(applied.proposalId);
    assert.equal(proposal.status, 'rolled_back');
    const candidateRow = fixture.project.db.prepare(
      'SELECT status, candidate_json FROM change_proposal_candidates WHERE id = ?',
    ).get(fixture.candidateId);
    assert.equal(candidateRow.status, 'failed');
    assert.equal(JSON.parse(candidateRow.candidate_json).status, 'failed');

    const second = await fixture.applyService.rollback(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(second.idempotent, true);
    assert.equal(second.reconciledOnly, true);
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：文件已恢复时回滚只补记录，不重复写文件', async () => {
  const fixture = makeFixture();
  try {
    const applied = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    await fixture.applyService.save(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    const tx = fixture.project.db.prepare(
      'SELECT displaced_path FROM edit_transactions WHERE id = ?',
    ).get(applied.transactionId);
    copyFileSync(
      path.join(fixture.root, tx.displaced_path),
      path.join(fixture.root, 'tool.js'),
    );
    const rolled = await fixture.applyService.rollback(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    assert.equal(rolled.reconciledOnly, true);
    assert.equal(rolled.idempotent, true);
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.before);
    const proposal = fixture.project.db.prepare(
      'SELECT status FROM edit_proposals WHERE id = ?',
    ).get(applied.proposalId);
    assert.equal(proposal.status, 'rolled_back');
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：回滚拒绝越界 displaced 路径', async () => {
  const fixture = makeFixture();
  const outside = path.join(fixture.root, '..', `outside-${Date.now()}.bin`);
  try {
    const applied = await fixture.applyService.apply(fixture.candidateId, {
      sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
      identity: 'tester',
      deviceId: 'device-test',
    });
    await fixture.applyService.save(applied.transactionId, {
      identity: 'tester',
      deviceId: 'device-test',
    });
    writeFileSync(outside, 'outside');
    fixture.project.db.prepare(
      'UPDATE edit_transactions SET displaced_path = ? WHERE id = ?',
    ).run(`../${path.basename(outside)}`, applied.transactionId);
    await assert.rejects(
      () => fixture.applyService.rollback(applied.transactionId, {
        identity: 'tester',
        deviceId: 'device-test',
      }),
      (error) => error.code === 'PATH_ESCAPE',
    );
    assert.equal(readFileSync(path.join(fixture.root, 'tool.js'), 'utf8'), fixture.after);
  } finally {
    try { rmSync(outside, { force: true }); } catch { /* ignore */ }
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

test('候选 Apply：沙箱未 PASS 或基线变化时拒绝', async () => {
  const fixture = makeFixture();
  try {
    await assert.rejects(
      () => fixture.applyService.apply(fixture.candidateId, {
        sandboxResult: { status: 'INCOMPLETE', candidateId: fixture.candidateId },
        identity: 'tester',
      }),
      (error) => error.code === 'SANDBOX_NOT_PASSED',
    );
    writeFileSync(path.join(fixture.root, 'tool.js'), 'export const value = 9;\n', 'utf8');
    await assert.rejects(
      () => fixture.applyService.apply(fixture.candidateId, {
        sandboxResult: { status: 'PASS', candidateId: fixture.candidateId },
        identity: 'tester',
      }),
      (error) => error.code === 'BASE_HASH_MISMATCH',
    );
  } finally {
    closeProject(fixture.project);
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});

after(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // best effort
    }
  }
});
