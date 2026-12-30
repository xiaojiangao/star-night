import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../src/core/db.js';
import {
  ExperienceStoreError,
  createExperienceStore,
} from '../src/core/experience-store.js';

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function seedEpisode(db, projectId, id = 'ep-1') {
  const snapshot = JSON.stringify({
    schemaVersion: 1,
    run: { id: `run-${id}`, status: 'done', outcome: 'success' },
    events: [],
    evidenceRefs: [`agent_run:run-${id}`],
    toolCalls: [],
    observations: [],
    acceptances: [],
    experienceUsages: [],
    agentToolRuns: [],
    editTransactions: [],
    editVerifications: [],
    reviewAcceptances: [],
    saveReceipts: [],
  });
  db.prepare(`
    INSERT OR IGNORE INTO experience_episodes
      (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
       snapshot_hash, started_at, finished_at, created_at)
    VALUES (?, ?, ?, 'done', 'success', ?, ?, ?, ?, ?)
  `).run(id, projectId, `run-${id}`, snapshot, hash(snapshot), Date.now(), Date.now(), Date.now());
}

function seedAgentRun(db, projectId, id) {
  db.prepare(`
    INSERT OR IGNORE INTO agent_runs
      (id, project_id, root_agent, status, created_at)
    VALUES (?, ?, 'query', 'done', ?)
  `).run(id, projectId, Date.now());
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-experience-store-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  const project = openProject(root);
  seedEpisode(project.db, project.projectId, 'ep-1');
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
          sourceHash: 'a'.repeat(64),
          relation: 'supports',
        }],
      },
    ],
    evidence: [{
      sourceType: 'tool_call',
      sourceRef: 'tool_call:call-2',
      sourceHash: 'b'.repeat(64),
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
    assert.equal(v2.claims[0].evidence[0].sourceHash, 'a'.repeat(64));

    const versions = fixture.project.db.prepare(`
      SELECT version, content_json FROM experience_versions
      WHERE experience_id = ? ORDER BY version ASC
    `).all(exp.id);
    assert.equal(versions.length, 2);
    assert.equal(JSON.parse(versions[0].content_json).summary, makeCandidate().summary);
    assert.equal(JSON.parse(versions[1].content_json).summary, 'v2 summary');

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
    assert.throws(
      () => fixture.store.setStatus(exp.id, 'accepted', { reason: 'user accepted' }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_ACCEPTANCE_REVIEW_REQUIRED',
    );
    const accepted = fixture.store.accept(exp.id, {
      reviewerId: 'reviewer:human-1',
      reason: 'Reviewed the current method and its supporting evidence.',
      evidenceRefs: ['tool_call:call-1'],
      expectedVersion: verified.currentVersion,
    });
    assert.equal(accepted.status, 'accepted');
    const acceptanceEvent = accepted.events.find((item) => item.eventType === 'acceptance');
    assert.equal(acceptanceEvent.actor, 'reviewer:human-1');
    assert.equal(acceptanceEvent.impact.reviewedVersion, verified.currentVersion);
    assert.equal(acceptanceEvent.impact.reviewerId, 'reviewer:human-1');
    assert.deepEqual(acceptanceEvent.evidenceRefs, ['tool_call:call-1']);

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

test('Verified to Accepted requires explicit reviewer, rationale, grounded evidence and current version', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate());
    const verified = fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence ok' });
    assert.throws(
      () => fixture.store.accept(exp.id, {
        reviewerId: 'reviewer:human-1',
        reason: 'Reviewed the method.',
        evidenceRefs: ['tool_call:call-1'],
        expectedVersion: verified.currentVersion - 1,
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_ACCEPTANCE_VERSION_CONFLICT',
    );
    assert.throws(
      () => fixture.store.accept(exp.id, {
        reviewerId: 'reviewer:human-1',
        reason: 'Reviewed the method.',
        evidenceRefs: ['tool_call:not-in-current-claims'],
        expectedVersion: verified.currentVersion,
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_ACCEPTANCE_EVIDENCE_INVALID',
    );
    assert.throws(
      () => fixture.store.accept(exp.id, {
        reviewerId: 'system',
        reason: 'Reviewed the method.',
        evidenceRefs: ['tool_call:call-1'],
        expectedVersion: verified.currentVersion,
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_ACCEPTANCE_REVIEWER_REQUIRED',
    );
    const accepted = fixture.store.accept(exp.id, {
      reviewerId: 'reviewer:human-1',
      reason: 'Reviewed the current method and its source evidence.',
      evidenceRefs: ['tool_call:call-1'],
      expectedVersion: verified.currentVersion,
    });
    assert.equal(accepted.status, 'accepted');
  } finally {
    fixture.close();
  }
});

test('contested Experience cannot be promoted until the current Claim revision resolves contradictions', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate({
      claims: [{
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-counterexample',
          relation: 'contradicts',
        }],
      }],
    }));
    fixture.store.setStatus(exp.id, 'contested', { reason: 'counterexample recorded' });

    assert.throws(
      () => fixture.store.setStatus(exp.id, 'verified', { reason: 'reviewed without revision' }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_UNRESOLVED_CONTRADICTION',
    );
    assert.throws(
      () => fixture.store.setStatus(exp.id, 'accepted', { reason: 'accept without revision' }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_STATUS_TRANSITION',
    );

    fixture.store.addVersion(exp.id, {
      claims: [{
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-1',
          relation: 'supports',
        }],
      }],
    }, { reason: 'reviewed Claim revision removes superseded contradiction' });
    const verified = fixture.store.setStatus(exp.id, 'verified', {
      reason: 'reviewed Claim revision validated',
    });
    assert.equal(verified.status, 'verified');

    fixture.store.addVersion(exp.id, {
      claims: [{
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:new-counterexample',
          relation: 'contradicts',
        }],
      }],
    }, { reason: 'new contradiction requires renewed review' });
    assert.throws(
      () => fixture.store.accept(exp.id, {
        reviewerId: 'reviewer:human-1',
        reason: 'Attempt acceptance with unresolved contradictory evidence.',
        evidenceRefs: ['tool_call:new-counterexample'],
        expectedVersion: fixture.store.get(exp.id).currentVersion,
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_UNRESOLVED_CONTRADICTION',
    );
  } finally {
    fixture.close();
  }
});

test('experience store rejects secret-bearing assets and cleans FTS with deleted versions', () => {
  const fixture = makeFixture();
  try {
    assert.throws(
      () => fixture.store.create({
        ...makeCandidate(),
        title: 'sk-secretsecretsecretsecret123456',
      }),
      (error) => error.code === 'SECRET_REJECTED',
    );
    const exp = fixture.store.create(makeCandidate());
    const version1 = fixture.store.get(exp.id).version.id;
    const updated = fixture.store.addVersion(exp.id, {
      ...makeCandidate(),
      summary: 'v2 summary',
    }, { reason: 'refine' });
    const version2 = updated.version.id;
    assert.notEqual(version1, version2);
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_fts WHERE experience_id = ?',
      ).get(exp.id).n,
      2,
    );
    fixture.project.db.prepare('DELETE FROM experience_versions WHERE id = ?').run(version2);
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_fts WHERE experience_version_id = ?',
      ).get(version2).n,
      0,
    );
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_fts WHERE experience_version_id = ?',
      ).get(version1).n,
      1,
    );
  } finally {
    fixture.close();
  }
});

test('overturn records historical usage impact and is terminal', () => {
  const fixture = makeFixture();
  try {
    seedAgentRun(fixture.project.db, fixture.project.projectId, 'run-1');
    seedAgentRun(fixture.project.db, fixture.project.projectId, 'run-2');
    const exp = fixture.store.create(makeCandidate());
    const verified = fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence ok' });
    fixture.store.accept(exp.id, {
      reviewerId: 'reviewer:human-1',
      reason: 'Reviewed before recording historical usage.',
      evidenceRefs: ['tool_call:call-1'],
      expectedVersion: verified.currentVersion,
    });
    fixture.store.recordUsage({
      experienceId: exp.id,
      agentRunId: 'run-1',
      stage: 'presented',
      decision: 'included_in_model_context',
    });
    fixture.store.recordUsage({
      experienceId: exp.id,
      agentRunId: 'run-2',
      stage: 'outcome',
      outcome: 'success',
    });
    const overturned = fixture.store.setStatus(exp.id, 'overturned', {
      reason: 'later evidence disproved',
      evidenceRefs: ['tool_call:call-9'],
    });
    assert.equal(overturned.status, 'overturned');
    const event = overturned.events.find((item) => item.eventType === 'overturn');
    assert.ok(event);
    assert.deepEqual(event.impact.affectedRunIds.sort(), ['run-1', 'run-2']);
    assert.equal(event.impact.usageCount, 2);
    assert.equal(event.impact.distinctRunCount, 2);
    assert.throws(
      () => fixture.store.setStatus(exp.id, 'verified', { reason: 'cannot revive' }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_STATUS_TRANSITION',
    );
  } finally {
    fixture.close();
  }
});

test('usage validates run ownership and binds to the requested version', () => {
  const fixture = makeFixture();
  try {
    seedAgentRun(fixture.project.db, fixture.project.projectId, 'run-1');
    const exp = fixture.store.create(makeCandidate());
    const v1 = fixture.store.get(exp.id).version.id;
    fixture.store.addVersion(exp.id, {
      ...makeCandidate(),
      summary: 'v2 summary',
    }, { reason: 'refine' });
    fixture.store.setStatus(exp.id, 'verified', { reason: 'evidence ok' });
    const current = fixture.store.get(exp.id);
    assert.equal(current.current_version, 3);

    const usage = fixture.store.recordUsage({
      experienceId: exp.id,
      version: 1,
      agentRunId: 'run-1',
      stage: 'retrieved',
      decision: 'matched_by_fts',
    });
    assert.equal(usage.experienceVersionId, v1);
    assert.equal(usage.stage, 'retrieved');

    assert.throws(
      () => fixture.store.recordUsage({
        experienceId: exp.id,
        agentRunId: 'missing-run',
        stage: 'presented',
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_USAGE_RUN_NOT_FOUND',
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
      agentRunId: null,
      experienceId: exp.id,
      stage: 'presented',
      decision: 'included_in_model_context',
      idempotencyKey: 'usage-key-1',
    });
    assert.equal(usage.experienceId, exp.id);
    assert.equal(usage.stage, 'presented');
    assert.equal(usage.decision, 'included_in_model_context');
    const replay = fixture.store.recordUsage({
      agentRunId: null,
      experienceId: exp.id,
      stage: 'presented',
      decision: 'included_in_model_context',
      idempotencyKey: 'usage-key-1',
    });
    assert.equal(replay.id, usage.id);
    assert.throws(
      () => fixture.store.recordUsage({
        agentRunId: null,
        experienceId: exp.id,
        stage: 'presented',
        decision: 'different',
        idempotencyKey: 'usage-key-1',
      }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_USAGE_IDEMPOTENCY_CONFLICT',
    );

    const claims = fixture.project.db.prepare(`
      SELECT c.* FROM experience_claims c
      JOIN experience_versions v ON v.id = c.experience_version_id
      WHERE v.experience_id = ?
    `).all(exp.id);
    assert.equal(claims.length, 1);
    const evidence = fixture.project.db.prepare(
      'SELECT * FROM experience_evidence WHERE experience_id = ? ORDER BY source_ref',
    ).all(exp.id);
    assert.equal(evidence.length, 2);
    assert.equal(evidence.find((row) => row.source_ref === 'tool_call:call-1').source_hash, 'a'.repeat(64));
    assert.equal(evidence.find((row) => row.source_ref === 'tool_call:call-2').source_hash, 'b'.repeat(64));
    assert.ok(evidence.some((row) => row.claim_id === claims[0].id));
    assert.equal(exp.claims[0].evidence[0].sourceHash, 'a'.repeat(64));
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_relations WHERE from_experience_id = ?',
      ).get(exp.id).n,
      1,
    );
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = ?',
      ).get(exp.id).n,
      1,
    );
    assert.equal(
      fixture.project.db.prepare(
        'SELECT COUNT(*) AS n FROM experience_fts WHERE experience_id = ?',
      ).get(exp.id).n,
      1,
    );
  } finally {
    fixture.close();
  }
});


test('experience store preserves conditional Claim scope across version copies', () => {
  const fixture = makeFixture();
  try {
    const scope = {
      durability: 'reusable',
      conditions: ['the primary source record is present'],
      exclusions: ['decoy records are quarantined'],
    };
    const exp = fixture.store.create(makeCandidate({
      claims: [{
        claimType: 'strategy',
        statement: 'Compare primary source records only after checking metadata.',
        scope,
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-1',
          relation: 'supports',
        }],
      }],
    }));
    assert.deepEqual(exp.claims[0].scope, scope);
    const updated = fixture.store.addVersion(exp.id, {
      summary: 'Refined summary without changing the Claim.',
    }, { reason: 'summary refinement' });
    assert.deepEqual(updated.claims[0].scope, scope);
    const stored = fixture.project.db.prepare(
      'SELECT content_json FROM experience_claims WHERE experience_version_id = ?',
    ).get(updated.version.id);
    assert.deepEqual(JSON.parse(stored.content_json).scope, scope);
  } finally {
    fixture.close();
  }
});
test('experience versions preserve evidence provenance across source episodes', () => {
  const fixture = makeFixture();
  try {
    seedEpisode(fixture.project.db, fixture.project.projectId, 'ep-2');
    const exp = fixture.store.create(makeCandidate({
      sourceEpisodeIds: ['ep-1'],
      claims: [{
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:call-1',
          episodeId: 'ep-1',
        }],
      }],
    }));
    const updated = fixture.store.addVersion(exp.id, {
      sourceEpisodeIds: ['ep-2'],
      claims: [{
        claimType: 'strategy',
        statement: '先统一日期格式，再修正合计行',
        evidenceRefs: [
          {
            sourceType: 'tool_call',
            sourceRef: 'tool_call:call-1',
            sourceHash: 'a'.repeat(64),
            relation: 'supports',
            observedAt: 1010,
            limitations: ['captured before later edits'],
            episodeId: 'ep-1',
          },
          {
            sourceType: 'tool_call',
            sourceRef: 'tool_call:call-2',
            sourceHash: 'b'.repeat(64),
            relation: 'contradicts',
            observedAt: 2020,
            limitations: ['different source condition'],
            episodeId: 'ep-2',
          },
        ],
      }],
    }, { reason: 'cross-episode evidence' });

    assert.deepEqual(updated.sourceEpisodeIds, ['ep-1', 'ep-2']);
    const evidence = fixture.project.db.prepare(`
      SELECT source_ref, episode_id
      FROM experience_evidence
      WHERE experience_id = ? AND claim_id IN (
        SELECT id FROM experience_claims WHERE experience_version_id = ?
      )
      ORDER BY source_ref
    `).all(exp.id, updated.version.id).map((row) => ({ ...row }));
    assert.deepEqual(evidence, [
      { source_ref: 'tool_call:call-1', episode_id: 'ep-1' },
      { source_ref: 'tool_call:call-2', episode_id: 'ep-2' },
    ]);

    // A metadata-only version must copy provenance without changing source
    // identity, relation, observation time, limitations, or Episode ownership.
    const copied = fixture.store.addVersion(exp.id, {
      summary: 'Metadata-only follow-up version.',
    }, { reason: 'copy provenance regression' });
    assert.deepEqual(copied.claims[0].evidence
      .map((item) => ({
        sourceRef: item.sourceRef,
        sourceHash: item.sourceHash,
        relation: item.relation,
        observedAt: item.observedAt,
        limitations: item.limitations,
        episodeId: item.episodeId,
      }))
      .sort((left, right) => left.sourceRef.localeCompare(right.sourceRef)), [
      {
        sourceRef: 'tool_call:call-1',
        sourceHash: 'a'.repeat(64),
        relation: 'supports',
        observedAt: 1010,
        limitations: ['captured before later edits'],
        episodeId: 'ep-1',
      },
      {
        sourceRef: 'tool_call:call-2',
        sourceHash: 'b'.repeat(64),
        relation: 'contradicts',
        observedAt: 2020,
        limitations: ['different source condition'],
        episodeId: 'ep-2',
      },
    ]);
  } finally {
    fixture.close();
  }
});


test('experience store rejects conflicting duplicate evidence provenance within a Claim', () => {
  const fixture = makeFixture();
  try {
    seedEpisode(fixture.project.db, fixture.project.projectId, 'ep-2');
    const baseEvidence = {
      sourceType: 'tool_call',
      sourceRef: 'tool_call:duplicate-evidence',
      sourceHash: 'a'.repeat(64),
      relation: 'supports',
      episodeId: 'ep-1',
    };
    const conflicts = [
      { ...baseEvidence, sourceHash: 'b'.repeat(64) },
      { ...baseEvidence, relation: 'contradicts' },
      { ...baseEvidence, episodeId: 'ep-2' },
    ];

    for (const conflictingEvidence of conflicts) {
      assert.throws(
        () => fixture.store.create(makeCandidate({
          claims: [{
            claimType: 'strategy',
            statement: 'A duplicate evidence identity must have one provenance.',
            evidenceRefs: [baseEvidence, conflictingEvidence],
          }],
        })),
        (error) => error instanceof ExperienceStoreError
          && error.code === 'EXPERIENCE_EVIDENCE_DUPLICATE_CONFLICT',
      );
    }
    assert.equal(
      fixture.project.db.prepare('SELECT COUNT(*) AS count FROM experiences').get().count,
      0,
      'failed evidence validation must roll back the Experience transaction',
    );
  } finally {
    fixture.close();
  }
});

test('experience store canonicalizes acceptance evidence aliases before duplicate validation', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate({
      claims: [{
        claimType: 'fact',
        statement: 'An acceptance receipt has one canonical evidence identity.',
        evidenceRefs: [
          {
            sourceType: 'acceptance',
            sourceRef: 'a-1',
            sourceHash: 'a'.repeat(64),
            relation: 'supports',
          },
          {
            sourceType: 'task_acceptance',
            sourceRef: 'a-1',
            sourceHash: 'a'.repeat(64),
            relation: 'supports',
          },
        ],
      }],
    }));
    const evidence = fixture.project.db.prepare(`
      SELECT source_type, source_ref
      FROM experience_evidence
      WHERE experience_id = ? AND claim_id IS NOT NULL
`).all(exp.id).map((row) => ({ ...row }));
    assert.deepEqual(evidence, [{ source_type: 'acceptance', source_ref: 'a-1' }]);

    assert.throws(
      () => fixture.store.create(makeCandidate({
        claims: [{
          claimType: 'fact',
          statement: 'Alias collisions with conflicting provenance must fail closed.',
          evidenceRefs: [
            {
              sourceType: 'acceptance',
              sourceRef: 'acceptance:a-2',
              relation: 'supports',
            },
            {
              sourceType: 'task_acceptance',
              sourceRef: 'task_acceptance:a-2',
              relation: 'contradicts',
            },
          ],
        }],
      })),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_EVIDENCE_DUPLICATE_CONFLICT',
    );
  } finally {
    fixture.close();
  }
});

test('experience views expose incoming and outgoing persisted relations', () => {
  const fixture = makeFixture();
  try {
    const source = fixture.store.create(makeCandidate({
      title: 'Source experience',
      summary: 'Reusable source method.',
    }));
    const related = fixture.store.create(makeCandidate({
      title: 'Related experience',
      summary: 'A specialized follow-up method.',
    }));
    fixture.store.addRelation(source.id, related.id, 'specializes', {
      reason: 'The related method narrows the source method.',
      evidenceRefs: ['tool_call:relation-evidence'],
      confidence: 0.9,
    });

    const sourceView = fixture.store.get(source.id);
    const relatedView = fixture.store.get(related.id);
    assert.equal(sourceView.relations.length, 1);
    assert.equal(relatedView.relations.length, 1);
    assert.deepEqual(sourceView.relations[0], relatedView.relations[0]);
    assert.equal(sourceView.relations[0].fromId, source.id);
    assert.equal(sourceView.relations[0].toId, related.id);
    assert.equal(sourceView.relations[0].relationType, 'specializes');
    assert.deepEqual(sourceView.relations[0].evidenceRefs, ['tool_call:relation-evidence']);
    assert.equal(fixture.store.list().find((item) => item.id === source.id).relations.length, 1);
  } finally {
    fixture.close();
  }
});

test('lifecycle status versions preserve complete Claim evidence provenance', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate({
      claims: [{
        claimType: 'strategy',
        statement: 'Verify the source record before applying the procedure.',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:status-evidence-1',
          sourceHash: 'c'.repeat(64),
          relation: 'supports',
          observedAt: 3030,
          limitations: ['only valid for the captured source revision'],
          episodeId: 'ep-1',
        }, {
          sourceType: 'tool_call',
          sourceRef: 'tool_call:status-evidence-2',
          sourceHash: 'd'.repeat(64),
          relation: 'supports',
          observedAt: 4040,
          limitations: ['independent corroboration from a different condition'],
          episodeId: 'ep-1',
        }],
      }],
    }));
    const expected = exp.claims[0].evidence
      .map((item) => ({
        sourceRef: item.sourceRef,
        sourceHash: item.sourceHash,
        relation: item.relation,
        observedAt: item.observedAt,
        limitations: item.limitations,
        episodeId: item.episodeId,
      }))
      .sort((left, right) => left.sourceRef.localeCompare(right.sourceRef));

    for (const status of ['verified', 'accepted', 'contested', 'overturned']) {
      const updated = status === 'accepted'
        ? fixture.store.accept(exp.id, {
          reviewerId: 'reviewer:human-1',
          reason: 'Reviewed the preserved Claim evidence.',
          evidenceRefs: [exp.claims[0].evidence[0].sourceRef],
          expectedVersion: fixture.store.get(exp.id).currentVersion,
        })
        : fixture.store.setStatus(exp.id, status, { reason: 'lifecycle transition' });
      assert.equal(updated.status, status);
      assert.deepEqual(updated.claims[0].evidence
        .map((item) => ({
          sourceRef: item.sourceRef,
          sourceHash: item.sourceHash,
          relation: item.relation,
          observedAt: item.observedAt,
          limitations: item.limitations,
          episodeId: item.episodeId,
        }))
        .sort((left, right) => left.sourceRef.localeCompare(right.sourceRef)), expected);
    }
  } finally {
    fixture.close();
  }
});

test('experience versions reject source Episodes outside the project', () => {
  const fixture = makeFixture();
  try {
    const exp = fixture.store.create(makeCandidate());
    assert.throws(
      () => fixture.store.addVersion(exp.id, { sourceEpisodeIds: ['foreign-episode'] }),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_EPISODE_NOT_FOUND',
    );
  } finally {
    fixture.close();
  }
});


test('experience creation rejects any source Episode outside the project', () => {
  const fixture = makeFixture();
  try {
    seedEpisode(fixture.project.db, fixture.project.projectId, 'ep-2');
    assert.throws(
      () => fixture.store.create(makeCandidate({
        sourceEpisodeIds: ['ep-1', 'foreign-episode'],
      })),
      (error) => error instanceof ExperienceStoreError
        && error.code === 'EXPERIENCE_EPISODE_NOT_FOUND',
    );
    assert.equal(
      fixture.project.db.prepare('SELECT COUNT(*) AS count FROM experiences').get().count,
      0,
      'invalid source Episode ownership must prevent Experience persistence',
    );
  } finally {
    fixture.close();
  }
});


test('experience views expose complete version history with version-bound usage references', () => {
  const fixture = makeFixture();
  try {
    seedAgentRun(fixture.project.db, fixture.project.projectId, 'history-run');
    const created = fixture.store.create(makeCandidate({
      claims: [{
        claimType: 'strategy',
        statement: 'Version one claim remains reviewable.',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:history-v1',
          sourceHash: 'e'.repeat(64),
        }],
      }],
    }));
    const v1 = created.version.id;
    const v2View = fixture.store.addVersion(created.id, {
      summary: 'Second historical snapshot.',
      claims: [{
        claimType: 'strategy',
        statement: 'Version two refines the procedure.',
        evidenceRefs: [{
          sourceType: 'tool_call',
          sourceRef: 'tool_call:history-v2',
          sourceHash: 'f'.repeat(64),
        }],
      }],
    }, { reason: 'refine procedure' });
    const v2 = v2View.version.id;
    fixture.store.recordUsage({
      experienceId: created.id,
      version: 1,
      agentRunId: 'history-run',
      stage: 'executed',
      decision: 'used_historical_snapshot',
    });

    const fromGet = fixture.store.get(created.id);
    const fromList = fixture.store.list().find((item) => item.id === created.id);
    for (const view of [fromGet, fromList]) {
      assert.deepEqual(view.versions.map((item) => item.number), [1, 2]);
      assert.deepEqual(view.versions.map((item) => item.id), [v1, v2]);
      assert.equal(view.versions[0].claims[0].statement, 'Version one claim remains reviewable.');
      assert.equal(view.versions[0].claims[0].evidence[0].sourceRef, 'tool_call:history-v1');
      assert.equal(view.versions[1].claims[0].statement, 'Version two refines the procedure.');
      assert.equal(view.versions[1].changeNote, 'refine procedure');
      assert.equal(view.version.id, v2, 'the legacy version field remains the current version');
    }
    const usage = fixture.project.db.prepare(`
      SELECT experience_version_id FROM experience_usages
      WHERE experience_id = ? AND agent_run_id = ?
    `).get(created.id, 'history-run');
    assert.equal(usage.experience_version_id, v1);
    assert.equal(fromGet.versions.find((item) => item.id === usage.experience_version_id).number, 1);
  } finally {
    fixture.close();
  }
});
