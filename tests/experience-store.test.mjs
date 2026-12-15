import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import {
  ExperienceStoreError,
  createExperienceStore,
} from '../src/core/experience-store.js';

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-store-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  const store = createExperienceStore({
    db: project.db,
    projectId: project.projectId,
  });
  return {
    root,
    project,
    store,
    close() {
      closeProject(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

function makeCandidate(overrides = {}) {
  return {
    title: '统一日期口径后再修正合计行',
    summary: '修改报表日期格式时要同时检查合计行引用',
    problem: { goal: '统一日期口径' },
    strategy: { steps: [{ action: 'edit', description: '统一日期格式' }] },
    applicability: ['存在合计行'],
    exclusions: ['独立明细表'],
    claims: [
      {
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-1',
          relation: 'supports',
        }],
      },
    ],
    evidence: [{
      sourceType: 'tool_call',
      sourceRef: 'tool_call:call-2',
      relation: 'supports',
    }],
    sourceEpisodeIds: ['ep-1'],
    ...overrides,
  };
}

test('experience store keeps immutable versions and filters by project', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate());
    assert.equal(exp.status, 'candidate');
    assert.equal(exp.current_version, 1);

    const v2 = fixture.store.addVersion(exp.id, {
      ...makeCandidate(),
      summary: 'v2 summary',
    }, { reason: 'refine', actor: 'test' });
    assert.equal(v2.current_version, 2);
    assert.equal(v2.summary, 'v2 summary');

    const versions = fixture.project.db.prepare(`
      SELECT version, snapshot_json FROM experience_versions
      WHERE experience_id = ? ORDER BY version ASC
    `).all(exp.id);
    assert.equal(versions.length, 2);
    assert.equal(JSON.parse(versions[0].snapshot_json).summary, makeCandidate().summary);
    assert.equal(JSON.parse(versions[1].snapshot_json).summary, 'v2 summary');

    const other = createExperienceStore({
      db: fixture.project.db,
      projectId: 'other-project',
    });
    assert.equal(other.list({}).length, 0);
    assert.equal(other.get(exp.id), null);
  } finally {
    fixture.close();
  }
});

test('experience lifecycle enforces allowed transitions', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate());
    const verified = fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence ok' });
    assert.equal(verified.status, 'verified');
    const accepted = fixture.store.setStatus(exp.id, 'accepted', { reason: 'user accepted' });
    assert.equal(accepted.status, 'accepted');

    const contested = fixture.store.setStatus(exp.id, 'contested', { reason: 'counterexample' });
    assert.equal(contested.status, 'contested');
    const overturned = fixture.store.setStatus(exp.id, 'overturned', { reason: 'overturned' });
    assert.equal(overturned.status, 'overturned');

    assert.throws(
      () => fixture.store.setStatus(exp.id, 'verified'),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_STATUS_TRANSITION',
    );

    const second = fixture.store.create(makeCandidate({ title: 'second' }));
    assert.throws(
      () => fixture.store.setStatus(second.id, 'accepted'),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_STATUS_TRANSITION',
    );
  } finally {
    fixture.close();
  }
});

test('experience store persists claims, evidence, relations and usage', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate());
    const second = fixture.store.create(makeCandidate({ title: 'second', summary: 'second' }));
    const relation = fixture.store.addRelation(exp.id, second.id, 'similar_to', {
      reason: 'same dependency pattern',
      evidenceRefs: ['tool_call:call-1'],
    });
    assert.equal(relation.relationType, 'similar_to');

    const usage = fixture.store.recordUsage({
      agentRunId: 'run-1',
      experienceId: exp.id,
      stage: 'plan',
      retrieved: true,
      presented: true,
      outcome: 'success',
      evidenceRefs: ['agent_run:run-1'],
    });
    assert.equal(usage.experienceId, exp.id);
    assert.equal(usage.presented, true);
    assert.equal(usage.adopted, null);
    assert.equal(usage.executed, null);

    const claims = fixture.project.db.prepare(
      'SELECT * FROM experience_claims WHERE experience_id = ?',
    ).all(exp.id);
    assert.equal(claims.length, 1);
    const evidence = fixture.project.db.prepare(
      'SELECT * FROM experience_evidence WHERE experience_id = ? ORDER BY source_ref',
    ).all(exp.id);
    assert.equal(evidence.length, 2);
    assert.ok(evidence.some((row) => row.claim_id === claims[0].id));
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_relations WHERE from_id = ?',
      ).get(exp.id).n,
      1,
    );
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_usage WHERE experience_id = ?',
      ).get(exp.id).n,
      1,
    );
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experiences_fts WHERE experience_id = ?',
      ).get(exp.id).n,
      1,
    );
  } finally {
    fixture.close();
  }
});
