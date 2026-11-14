import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import {
  EvolutionError,
  createEvolutionService,
} from '../src/core/evolution-service.js';

function makeProject() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-evo-'));
  mkdirSync(path.join(root, '.startnight'), { recursive: true });
  writeFileSync(path.join(root, '.startnight', 'rules.md'), '旧规则：统一中文。\n');
  return { root, project: openProject(root) };
}

const sample = [{ ref: 'run-1', quote: '用户纠正了支付回调验签方式' }];
const evaluation = { regressionSet: 'answer-fixture-v1', score: 0.92 };

test('EVO-01/03/05/06：提案必须完整，中风险必须审批，安全对象不可进化', () => {
  const { root, project } = makeProject();
  try {
    const service = createEvolutionService({
      db: project.db, projectId: project.projectId, root,
    });
    assert.throws(
      () => service.propose({ kind: 'rule', risk: 'medium', title: 'x', diff: 'x', evaluation }),
      (err) => err.code === 'EVO_SOURCE',
    );
    assert.throws(
      () => service.propose({ kind: 'rule', risk: 'medium', title: 'x', sourceSamples: sample, diff: 'x' }),
      (err) => err.code === 'EVO_EVAL',
    );
    assert.throws(
      () => service.propose({
        kind: 'rule', risk: 'low', title: 'x', sourceSamples: sample, diff: 'x', evaluation,
      }),
      (err) => err.code === 'EVO_RISK_FLOOR',
    );
    assert.throws(
      () => service.propose({
        kind: 'security', risk: 'high', title: 'x', sourceSamples: sample, diff: 'x', evaluation,
      }),
      (err) => err.code === 'EVO_KIND',
    );
    assert.throws(
      () => service.propose({
        kind: 'rule',
        risk: 'medium',
        title: 'x',
        sourceSamples: sample,
        diff: 'x',
        evaluation,
        artifact: { kind: 'code', content: 'rm -rf' },
      }),
      (err) => err.code === 'EVO_FORBIDDEN',
    );

    const proposal = service.propose({
      kind: 'rule',
      risk: 'medium',
      title: '补一条支付规则',
      sourceSamples: sample,
      diff: { before: '旧规则', after: '新规则' },
      evaluation,
      artifact: { kind: 'rules', content: '新规则：支付回调必须验签。\n' },
    });
    assert.equal(proposal.status, 'proposed');
    assert.throws(
      () => service.deploy(proposal.id),
      (err) => err.code === 'EVO_APPROVAL',
    );
    const approved = service.approve(proposal.id);
    assert.equal(approved.status, 'approved');
    const deployed = service.deploy(proposal.id);
    assert.equal(deployed.status, 'deployed');
    assert.match(readFileSync(path.join(root, '.startnight', 'rules.md'), 'utf8'), /必须验签/);
    service.rollback(proposal.id);
    assert.equal(service.get(proposal.id).status, 'rolled_back');
    assert.match(readFileSync(path.join(root, '.startnight', 'rules.md'), 'utf8'), /旧规则/);
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('EVO-02/04：低风险自动生效可撤销；shadow 回退 >5% 自动回滚', () => {
  const { root, project } = makeProject();
  try {
    const service = createEvolutionService({
      db: project.db, projectId: project.projectId, root,
    });
    const low = service.propose({
      kind: 'memory',
      risk: 'low',
      title: '合并重复记忆',
      sourceSamples: sample,
      diff: { merge: ['m1', 'm2'] },
      evaluation,
      autoDeploy: true,
    });
    assert.equal(low.status, 'deployed');
    assert.equal(service.rollback(low.id).status, 'rolled_back');

    const medium = service.propose({
      kind: 'retrieval',
      risk: 'medium',
      title: '调整检索权重',
      sourceSamples: sample,
      diff: { weight: 1.1 },
      evaluation,
    });
    service.approve(medium.id);
    service.shadow(medium.id);
    const regressed = service.recordMetric(medium.id, { baseline: 1, candidate: 0.9 });
    assert.equal(regressed.status, 'rolled_back');
    assert.match(regressed.error, /指标回退/);

    const stable = service.propose({
      kind: 'retrieval',
      risk: 'medium',
      title: '稳定候选',
      sourceSamples: sample,
      diff: { weight: 1.05 },
      evaluation,
    });
    service.approve(stable.id);
    service.shadow(stable.id);
    const kept = service.recordMetric(stable.id, { baseline: 1, candidate: 0.98 });
    assert.equal(kept.status, 'shadow');
    assert.equal(service.activate(stable.id).status, 'deployed');
  } finally {
    closeProject(project);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
