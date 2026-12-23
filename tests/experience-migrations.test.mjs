import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { closeProject, openProject } from '../src/core/db.js';

function hash(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-exp-migrations-'));
  mkdirSync(path.join(root, 'docs'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'a.md'), '# A\n');
  return root;
}

function dropUnifiedTables(db) {
  for (const name of [
    'experience_evidence', 'experience_claims', 'experience_versions',
    'experience_relations', 'experience_usages', 'experience_events',
    'experience_fts', 'experience_usage', 'experiences_fts',
    'experiences', 'experience_episodes',
  ]) {
    db.exec(`DROP TABLE IF EXISTS ${name}`);
  }
}

const OURS_DDL = `
CREATE TABLE experience_episodes (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, agent_run_id TEXT NOT NULL,
  agent_tool_run_id TEXT, task TEXT, initial_intent TEXT, final_outcome TEXT,
  outcome_status TEXT NOT NULL, events_json TEXT NOT NULL,
  evidence_refs_json TEXT NOT NULL,
  reconstruction_status TEXT NOT NULL DEFAULT 'reconstructed',
  started_at INTEGER, completed_at INTEGER, created_at INTEGER NOT NULL,
  UNIQUE(project_id, agent_run_id)
);
CREATE TABLE experiences (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'atom',
  title TEXT NOT NULL, summary TEXT NOT NULL, problem_json TEXT, causal_json TEXT,
  strategy_json TEXT, applicability_json TEXT, exclusions_json TEXT,
  source_episode_ids_json TEXT, scope TEXT NOT NULL DEFAULT 'project',
  status TEXT NOT NULL DEFAULT 'candidate',
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE experience_versions (
  id TEXT PRIMARY KEY, experience_id TEXT NOT NULL, version INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL, reason TEXT, created_by TEXT,
  created_at INTEGER NOT NULL, UNIQUE(experience_id, version)
);
CREATE TABLE experience_claims (
  id TEXT PRIMARY KEY, experience_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, claim_type TEXT NOT NULL,
  statement TEXT NOT NULL, scope_json TEXT,
  status TEXT NOT NULL DEFAULT 'proposed', confidence REAL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE experience_evidence (
  id TEXT PRIMARY KEY, claim_id TEXT, experience_id TEXT NOT NULL,
  source_type TEXT NOT NULL, source_ref TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'supports', observed_at INTEGER,
  limitations_json TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE experience_relations (
  from_id TEXT NOT NULL, to_id TEXT NOT NULL, relation_type TEXT NOT NULL,
  reason TEXT, evidence_refs_json TEXT, confidence REAL,
  created_at INTEGER NOT NULL, PRIMARY KEY (from_id, to_id, relation_type)
);
CREATE TABLE experience_usage (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, agent_run_id TEXT,
  experience_id TEXT NOT NULL, stage TEXT NOT NULL,
  retrieved INTEGER NOT NULL DEFAULT 0, presented INTEGER NOT NULL DEFAULT 0,
  adopted INTEGER, executed INTEGER, outcome TEXT,
  evidence_refs_json TEXT, created_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE experiences_fts USING fts5(
  experience_id UNINDEXED, tokens, tokenize = 'unicode61'
);
`;

const BRANCH_DDL = `
CREATE TABLE experience_episodes (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, agent_run_id TEXT NOT NULL,
  run_status TEXT NOT NULL, outcome TEXT, snapshot_json TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL, started_at INTEGER, finished_at INTEGER,
  created_at INTEGER NOT NULL, UNIQUE(project_id, agent_run_id)
);
CREATE TABLE experiences (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  origin_episode_id TEXT NOT NULL REFERENCES experience_episodes(id),
  scope TEXT NOT NULL DEFAULT 'project' CHECK(scope IN ('project')),
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK(status IN ('proposed','supported','mature','contested','revised','deprecated','rejected')),
  title TEXT NOT NULL, summary TEXT, current_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE experience_versions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, parent_version_id TEXT REFERENCES experience_versions(id),
  lifecycle_status TEXT NOT NULL DEFAULT 'proposed'
    CHECK(lifecycle_status IN ('proposed','supported','mature','contested','deprecated','rejected')),
  content_json TEXT NOT NULL, content_hash TEXT NOT NULL, change_note TEXT,
  created_at INTEGER NOT NULL, UNIQUE(experience_id, version)
);
CREATE TABLE experience_claims (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  experience_version_id TEXT NOT NULL REFERENCES experience_versions(id) ON DELETE CASCADE,
  claim_type TEXT NOT NULL
    CHECK(claim_type IN ('fact','causal','strategy','applicability','risk','verification','transfer')),
  content_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE experience_evidence (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  episode_id TEXT NOT NULL REFERENCES experience_episodes(id),
  claim_id TEXT NOT NULL REFERENCES experience_claims(id) ON DELETE CASCADE,
  evidence_type TEXT NOT NULL,
  source_type TEXT NOT NULL
    CHECK(source_type IN ('agent_run','tool_call','observation','acceptance','experience_usage','agent_tool_run')),
  source_ref TEXT NOT NULL, source_hash TEXT, metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL, UNIQUE(claim_id, source_type, source_ref)
);
CREATE TABLE experience_relations (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
  from_experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  to_experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL
    CHECK(relation_type IN ('similar_to','specializes','generalizes','contradicts','derived_from','supersedes')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  CHECK(from_experience_id <> to_experience_id),
  UNIQUE(project_id, from_experience_id, to_experience_id, relation_type)
);
CREATE TABLE experience_usages (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL, experience_id TEXT NOT NULL,
  experience_version_id TEXT NOT NULL, agent_run_id TEXT, stage TEXT NOT NULL,
  decision TEXT, outcome TEXT, detail_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT, created_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE experience_fts USING fts5(
  experience_version_id UNINDEXED, project_id UNINDEXED,
  experience_id UNINDEXED, tokens, tokenize = 'unicode61'
);
`;

function downgradeToOurs(root, projectId) {
  const db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
  try {
    dropUnifiedTables(db);
    db.exec(OURS_DDL);
    db.exec('DELETE FROM schema_migrations WHERE version >= 62');
    const now = 1000;
    db.prepare("INSERT INTO projects (id, root, name, created_at) VALUES ('foreign-project', '/foreign', 'Foreign', ?)").run(now);
    db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, outcome_status, events_json, evidence_refs_json, created_at)
      VALUES ('ep-foreign', 'foreign-project', 'run-foreign', 'success', '[]', '[]', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, task, initial_intent, final_outcome,
         outcome_status, events_json, evidence_refs_json, reconstruction_status,
         started_at, completed_at, created_at)
      VALUES ('ep-old', ?, 'run-old', '旧任务', '旧任务', '旧答案', 'success',
              '[{"type":"tool_call","args":{"token":"ours-event-secret","note":"api_key=ours-inline-secret","headers":"Authorization: Bearer ours-header-secret"}}]', '["tool_call:call-old","token=ours-ref-secret","edit_verification:v-old"]',
              'reconstructed', ?, ?, ?)
    `).run(projectId, now, now + 10, now);
    db.prepare(`
      INSERT INTO agent_runs (id, project_id, root_agent, status, verify_spec, created_at)
      VALUES ('run-old', ?, 'query', 'done', ?, ?)
    `).run(projectId, JSON.stringify({ checks: [{ api_key: 'ours-run-secret' }] }), now);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, type, title, summary, problem_json, causal_json,
         strategy_json, applicability_json, exclusions_json,
         source_episode_ids_json, scope, status, current_version, created_at, updated_at)
      VALUES ('exp-old', ?, 'atom', '旧标题', '旧摘要', '{"goal":"旧目标"}', NULL,
              '{"steps":["a"]}', '["适用"]', '[]', '["ep-old"]', 'project',
              'verified', 2, ?, ?)
    `).run(projectId, now, now + 20);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, type, title, summary, source_episode_ids_json,
         scope, status, current_version, created_at, updated_at)
      VALUES ('exp-old-2', ?, 'atom', '旧标题2', '旧摘要2', '["ep-old"]',
              'project', 'candidate', 1, ?, ?)
    `).run(projectId, now, now + 20);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, type, title, summary, source_episode_ids_json,
         scope, status, current_version, created_at, updated_at)
      VALUES ('exp-cross', ?, 'atom', '跨项目旧经验', '跨项目旧摘要',
              '["ep-old","ep-foreign"]', 'project', 'candidate', 1, ?, ?)
    `).run(projectId, now, now + 20);
    db.prepare(`
      INSERT INTO experience_versions
        (id, experience_id, version, snapshot_json, reason, created_by, created_at)
      VALUES ('ver-cross', 'exp-cross', 1, ?, 'create', 'test', ?)
    `).run(JSON.stringify({
      title: '跨项目旧经验',
      summary: '跨项目旧摘要',
      sourceEpisodeIds: ['ep-old', 'ep-foreign'],
    }), now);
    db.prepare(`
      INSERT INTO experience_versions
        (id, experience_id, version, snapshot_json, reason, created_by, created_at)
      VALUES ('ver-old', 'exp-old', 1, ?, 'create', 'test', ?)
    `).run(JSON.stringify({
      type: 'atom',
      title: '旧标题',
      summary: '旧摘要',
      problem: { goal: '旧目标' },
      strategy: { steps: ['a'] },
      sourceEpisodeIds: ['ep-old'],
    }), now);
    db.prepare(`
      INSERT INTO experience_versions
        (id, experience_id, version, snapshot_json, reason, created_by, created_at)
      VALUES ('ver-old-2', 'exp-old-2', 1, ?, 'create', 'test', ?)
    `).run(JSON.stringify({ title: '旧标题2', summary: '旧摘要2' }), now);
    db.prepare(`
      INSERT INTO experience_claims
        (id, experience_id, version, claim_type, statement, scope_json,
         status, confidence, created_at, updated_at)
      VALUES ('claim-old', 'exp-old', 1, 'strategy', '旧策略', NULL,
              'proposed', 0.8, ?, ?)
    `).run(now, now);
    db.prepare(`
      INSERT INTO experience_evidence
        (id, claim_id, experience_id, source_type, source_ref, relation,
         observed_at, limitations_json, created_at)
      VALUES ('ev-old', 'claim-old', 'exp-old', 'tool_call', 'tool_call:call-old',
              'supports', NULL, NULL, ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_relations
        (from_id, to_id, relation_type, reason, evidence_refs_json, confidence, created_at)
      VALUES ('exp-old', 'exp-old-2', 'similar_to', '相似', '[]', 0.5, ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_usage
        (id, project_id, agent_run_id, experience_id, stage, retrieved, presented,
         adopted, executed, outcome, evidence_refs_json, created_at)
      VALUES ('use-old', ?, 'run-old', 'exp-old', 'understand', 1, 1, 0, NULL,
              'success', '[]', ?)
    `).run(projectId, now);
    db.prepare(`
      INSERT INTO experience_usage
        (id, project_id, agent_run_id, experience_id, stage, retrieved, presented,
         adopted, executed, outcome, evidence_refs_json, created_at)
      VALUES ('use-old-foreign-project', 'foreign-project', 'run-foreign',
              'exp-old', 'understand', 1, 1, 1, 1, 'success', '[]', ?)
    `).run(now);
    db.prepare("UPDATE experience_usage SET outcome = ? WHERE id = 'use-old'")
      .run('token=ours-usage-outcome-secret');
    db.prepare("UPDATE experience_versions SET snapshot_json = ? WHERE id = 'ver-old'").run(JSON.stringify({
      title: '旧标题', summary: '旧摘要', strategy: { steps: ['a'], api_key: 'ours-version-secret' },
    }));
    db.prepare("UPDATE experience_claims SET statement = ?, scope_json = ? WHERE id = 'claim-old'")
      .run('旧策略 password=ours-claim-secret', JSON.stringify({ token: 'ours-claim-scope-secret' }));
    db.prepare("UPDATE experience_evidence SET source_ref = ?, limitations_json = ? WHERE id = 'ev-old'")
      .run('tool_call:api_key=ours-source-secret', JSON.stringify({ authorization: 'ours-evidence-secret' }));
    db.prepare("UPDATE experience_relations SET reason = ?, evidence_refs_json = ? WHERE from_id = 'exp-old'")
      .run('api_key=ours-relation-secret', JSON.stringify(['token=ours-relation-ref-secret']));
    db.prepare("UPDATE experience_usage SET evidence_refs_json = ? WHERE id = 'use-old'")
      .run(JSON.stringify(['token=ours-usage-secret']));
  } finally {
    db.close();
  }
}

function downgradeToBranch(root, projectId) {
  const db = new DatabaseSync(path.join(root, '.startnight', 'startnight.db'));
  try {
    dropUnifiedTables(db);
    db.exec(BRANCH_DDL);
    db.exec('DELETE FROM schema_migrations WHERE version >= 63');
    const now = 2000;
    db.prepare("INSERT INTO projects (id, root, name, created_at) VALUES ('foreign-project', '/foreign', 'Foreign', ?)").run(now);
    db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, run_status, snapshot_json, snapshot_hash, created_at)
      VALUES ('ep-foreign', 'foreign-project', 'run-foreign', 'done', '{}', ?, ?)
    `).run(hash('{}'), now);
    db.prepare(`
      INSERT INTO agent_runs
        (id, project_id, root_agent, status, outcome, question, answer, model,
         provider, created_at, finished_at)
      VALUES ('run-branch', ?, 'query', 'done', 'success', '分支问题', '分支答案',
              'branch-model', 'branch-provider', ?, ?)
    `).run(projectId, now, now + 10);
    const snapshot = JSON.stringify({
      schemaVersion: 1,
      run: {
        id: 'run-branch',
        status: 'done',
        outcome: 'success',
        question: '分支问题',
        answer: '分支答案',
        model: 'branch-model',
        provider: 'branch-provider',
      },
      events: [{ type: 'tool_call', args: { password: 'branch-event-secret' } }],
      evidenceRefs: ['tool_call:call-branch', 'secret=branch-ref-secret'],
      toolCalls: [],
      observations: [],
      acceptances: [],
      experienceUsages: [],
      agentToolRuns: [],
    });
    db.prepare(`
      INSERT INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES ('ep-branch', ?, 'run-branch', 'done', 'success', ?, ?, ?, ?, ?)
    `).run(projectId, snapshot, hash(snapshot), now, now + 10, now);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, origin_episode_id, scope, status, title, summary,
         current_version, created_at, updated_at)
      VALUES ('exp-branch', ?, 'ep-branch', 'project', 'supported', '分支标题',
              '分支摘要', 2, ?, ?)
    `).run(projectId, now, now + 10);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, origin_episode_id, scope, status, title, summary,
         current_version, created_at, updated_at)
      VALUES ('exp-branch-2', ?, 'ep-branch', 'project', 'proposed', '分支标题2',
              '分支摘要2', 1, ?, ?)
    `).run(projectId, now, now + 10);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, origin_episode_id, scope, status, title, summary,
         current_version, created_at, updated_at)
      VALUES ('exp-branch-cross', ?, 'ep-foreign', 'project', 'proposed',
              '跨项目分支标题', '跨项目分支摘要', 1, ?, ?)
    `).run(projectId, now, now + 10);
    db.prepare(`
      INSERT INTO experiences
        (id, project_id, origin_episode_id, scope, status, title, summary,
         current_version, created_at, updated_at)
      VALUES ('exp-branch-no-valid-version', ?, 'ep-branch', 'project', 'proposed',
              '无有效版本经验', '需要生成安全回退版本', 7, ?, ?)
    `).run(projectId, now, now + 10);
    db.prepare(`
      INSERT INTO experience_versions
        (id, project_id, experience_id, version, parent_version_id,
         lifecycle_status, content_json, content_hash, change_note, created_at)
      VALUES ('ver-branch-cross', ?, 'exp-branch-cross', 1, NULL, 'proposed', ?, ?, 'create', ?)
    `).run(projectId, JSON.stringify({
      summary: '跨项目分支摘要',
      sourceEpisodeIds: ['ep-branch', 'ep-foreign'],
    }), hash('cross-branch'), now);
    db.prepare(`
      INSERT INTO experience_versions
        (id, project_id, experience_id, version, parent_version_id,
         lifecycle_status, content_json, content_hash, change_note, created_at)
      VALUES ('ver-branch-no-valid-version', 'foreign-project',
              'exp-branch-no-valid-version', 7, NULL, 'supported', '{}', ?, 'foreign owner', ?)
    `).run(hash('{}'), now);
    db.prepare(`
      INSERT INTO experience_versions
        (id, project_id, experience_id, version, parent_version_id,
         lifecycle_status, content_json, content_hash, change_note, created_at)
      VALUES ('ver-branch', ?, 'exp-branch', 1, NULL, 'supported', ?, ?, 'create', ?)
    `).run(projectId, JSON.stringify({ summary: '分支摘要' }), hash('分支内容'), now);
    db.prepare(`
      INSERT INTO experience_claims
        (id, project_id, experience_version_id, claim_type, content_json, created_at)
      VALUES ('claim-branch', ?, 'ver-branch', 'strategy', ?, ?)
    `).run(projectId, JSON.stringify({ statement: '分支策略' }), now);
    db.prepare(`
      INSERT INTO experience_versions
        (id, project_id, experience_id, version, parent_version_id,
         lifecycle_status, content_json, content_hash, change_note, created_at)
      VALUES ('ver-branch-foreign-project', 'foreign-project', 'exp-branch', 2,
              'ver-branch', 'supported', '{}', ?, 'invalid ownership', ?)
    `).run(hash('{}'), now);
    db.prepare(`
      INSERT INTO experience_claims
        (id, project_id, experience_version_id, claim_type, content_json, created_at)
      VALUES ('claim-branch-foreign-project', 'foreign-project', 'ver-branch',
              'strategy', '{"statement":"foreign claim"}', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_claims
        (id, project_id, experience_version_id, claim_type, content_json, created_at)
      VALUES ('claim-branch-foreign-version', 'foreign-project',
              'ver-branch-foreign-project', 'strategy', '{"statement":"foreign version claim"}', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_evidence
        (id, project_id, episode_id, claim_id, evidence_type, source_type,
         source_ref, source_hash, metadata_json, created_at)
      VALUES ('ev-branch', ?, 'ep-branch', 'claim-branch', 'tool_call', 'tool_call',
              'call-branch', NULL, '{}', ?)
    `).run(projectId, now);
    db.prepare(`
      INSERT INTO experience_evidence
        (id, project_id, episode_id, claim_id, evidence_type, source_type,
         source_ref, source_hash, metadata_json, created_at)
      VALUES ('ev-branch-foreign', ?, 'ep-foreign', 'claim-branch', 'tool_call',
              'tool_call', 'call-foreign', NULL, '{}', ?)
    `).run(projectId, now);
    db.prepare(`
      INSERT INTO experience_usages
        (id, project_id, experience_id, experience_version_id, agent_run_id,
         stage, decision, outcome, detail_json, idempotency_key, created_at)
      VALUES ('use-branch', ?, 'exp-branch', 'ver-branch', 'run-branch',
              'presented', 'included_in_model_context', NULL, '{}', 'k-branch', ?)
    `).run(projectId, now);
    db.prepare(`
      INSERT INTO experience_relations
        (id, project_id, from_experience_id, to_experience_id, relation_type,
         metadata_json, created_at)
      VALUES ('rel-branch', ?, 'exp-branch', 'exp-branch-2', 'specializes',
              '{"note":"branch relation"}', ?)
    `).run(projectId, now);
    db.prepare(`
      INSERT INTO experience_usages
        (id, project_id, experience_id, experience_version_id, agent_run_id,
         stage, decision, outcome, detail_json, idempotency_key, created_at)
      VALUES ('use-branch-foreign-project', 'foreign-project', 'exp-branch',
              'ver-branch', 'run-foreign', 'executed', NULL, NULL, '{}', 'k-foreign', ?)
    `).run(now);
    db.prepare(`
      INSERT INTO experience_relations
        (id, project_id, from_experience_id, to_experience_id, relation_type,
         metadata_json, created_at)
      VALUES ('rel-branch-foreign-project', 'foreign-project', 'exp-branch',
              'exp-branch-2', 'contradicts', '{}', ?)
    `).run(now);
    db.prepare("UPDATE experience_versions SET content_json = ? WHERE id = 'ver-branch'")
      .run(JSON.stringify({ summary: '分支摘要', strategy: { token: 'branch-version-secret' } }));
    db.prepare("UPDATE experience_claims SET content_json = ? WHERE id = 'claim-branch'")
      .run(JSON.stringify({ statement: '分支策略', api_key: 'branch-claim-secret' }));
    db.prepare("UPDATE experience_evidence SET source_ref = ?, metadata_json = ? WHERE id = 'ev-branch'")
      .run('tool_call:credential=branch-source-secret', JSON.stringify({ secret: 'branch-evidence-secret' }));
    db.prepare("UPDATE experience_usages SET detail_json = ? WHERE id = 'use-branch'")
      .run(JSON.stringify({ credential: 'branch-usage-secret' }));
    db.prepare("UPDATE experience_relations SET metadata_json = ? WHERE id = 'rel-branch'")
      .run(JSON.stringify({ token: 'branch-relation-secret' }));
    db.prepare("UPDATE experience_episodes SET outcome = ? WHERE id = 'ep-branch'")
      .run('password=branch-episode-outcome-secret');
  } finally {
    db.close();
  }
}

test('fresh database installs unified experience schema and triggers', () => {
  const root = makeRoot();
  try {
    const project = openProject(root);
    try {
      const tables = project.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      ).all().map((row) => row.name);
      for (const name of [
        'experience_episodes', 'experiences', 'experience_versions',
        'experience_claims', 'experience_evidence', 'experience_relations',
        'experience_usages', 'experience_events', 'experience_fts', 'memories',
      ]) {
        assert.ok(tables.includes(name), `missing ${name}`);
      }
      const triggers = project.db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger'",
      ).all().map((row) => row.name);
      assert.ok(triggers.includes('experience_episodes_no_update'));
      assert.ok(triggers.includes('experience_versions_no_update'));
      assert.ok(triggers.includes('experience_fts_cleanup'));
      assert.throws(
        () => project.db.prepare(`
          INSERT INTO experiences
            (id, project_id, origin_episode_id, scope, status, title, summary,
             current_version, created_at, updated_at)
          VALUES ('bad', ?, NULL, 'project', 'bogus', 't', 's', 1, 1, 1)
        `).run(project.projectId),
        /CHECK constraint/,
      );
    } finally {
      closeProject(project);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('upgrades old main-branch experience schema and maps data', () => {
  const root = makeRoot();
  try {
    const initial = openProject(root);
    const projectId = initial.projectId;
    closeProject(initial);
    downgradeToOurs(root, projectId);
    const project = openProject(root);
    try {
      const episodeRow = project.db.prepare(
        "SELECT * FROM experience_episodes WHERE id = 'ep-old'",
      ).get();
      const snapshot = JSON.parse(episodeRow.snapshot_json);
      assert.equal(snapshot.run.question, '旧任务');
      assert.equal(snapshot.run.answer, '旧答案');
      assert.equal(snapshot.run.verifySpec.checks[0].api_key, '[REDACTED]');
      assert.equal(JSON.stringify(snapshot).includes('ours-run-secret'), false);
      assert.equal(snapshot.events[0].args.token, '[REDACTED]');
      assert.equal(snapshot.events[0].args.note, '[REDACTED]');
      assert.equal(snapshot.evidenceRefs[1], '[REDACTED]');
      assert.equal(JSON.stringify(snapshot).includes('ours-event-secret'), false);
      assert.equal(JSON.stringify(snapshot).includes('ours-inline-secret'), false);
      assert.equal(JSON.stringify(snapshot).includes('ours-header-secret'), false);
      assert.equal(JSON.stringify(snapshot).includes('ours-ref-secret'), false);
      assert.equal(episodeRow.outcome, 'success');

      const exp = project.db.prepare(
        "SELECT * FROM experiences WHERE id = 'exp-old'",
      ).get();
      assert.equal(exp.status, 'verified');
      assert.equal(exp.origin_episode_id, 'ep-old');
      assert.equal(exp.current_version, 1, 'current_version must fall back to the latest valid migrated version');
      const crossExp = project.db.prepare(
        "SELECT origin_episode_id FROM experiences WHERE id = 'exp-cross'",
      ).get();
      assert.equal(crossExp.origin_episode_id, 'ep-old');
      const crossContent = project.db.prepare(
        "SELECT content_json FROM experience_versions WHERE id = 'ver-cross'",
      ).get();
      assert.deepEqual(JSON.parse(crossContent.content_json).sourceEpisodeIds, ['ep-old']);

      const version = project.db.prepare(
        "SELECT * FROM experience_versions WHERE id = 'ver-old'",
      ).get();
      assert.match(version.content_json, /旧摘要/);
      assert.equal(version.content_json.includes('ours-version-secret'), false);
      assert.equal(version.content_hash, hash(version.content_json));
      const claim = project.db.prepare(
        "SELECT * FROM experience_claims WHERE id = 'claim-old'",
      ).get();
      assert.equal(claim.experience_version_id, 'ver-old');
      assert.equal(claim.content_json.includes('ours-claim-secret'), false);
      assert.equal(claim.content_json.includes('ours-claim-scope-secret'), false);
      const evidence = project.db.prepare(
        "SELECT * FROM experience_evidence WHERE id = 'ev-old'",
      ).get();
      assert.equal(evidence.episode_id, 'ep-old');
      assert.equal(evidence.source_type, 'tool_call');
      assert.equal(evidence.source_ref.includes('ours-source-secret'), false);
      assert.equal(evidence.metadata_json.includes('ours-evidence-secret'), false);

      const relation = project.db.prepare(
        "SELECT * FROM experience_relations WHERE from_experience_id = 'exp-old'",
      ).get();
      assert.equal(relation.relation_type, 'similar_to');
      assert.equal(relation.reason, '[REDACTED]');
      assert.equal(relation.evidence_refs_json.includes('ours-relation-ref-secret'), false);

      const usages = project.db.prepare(
        'SELECT stage FROM experience_usages WHERE agent_run_id = ? ORDER BY stage',
      ).all('run-old').map((row) => row.stage);
      assert.deepEqual(usages, ['adopted', 'outcome', 'presented', 'retrieved']);
      assert.equal(
        project.db.prepare("SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = 'exp-old'").get().n,
        4,
      );
      assert.equal(project.db.prepare("SELECT outcome FROM experience_usages WHERE id = 'use-old:outcome'").get().outcome, '[REDACTED]');
      assert.equal(
        project.db.prepare(
          "SELECT COUNT(*) AS n FROM experience_fts WHERE experience_id = 'exp-old'",
        ).get().n,
        1,
      );
      assert.equal(
        project.db.prepare(
          "SELECT COUNT(*) AS n FROM experience_events WHERE experience_id = 'exp-old'",
        ).get().n,
        1,
      );
      assert.equal(
        project.db.prepare(
          "SELECT version FROM experience_events WHERE experience_id = 'exp-old' AND event_type = 'migration'",
        ).get().version,
        1,
        'migration event must reference the reconciled current version',
      );
    } finally {
      closeProject(project);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('upgrades old feature-branch experience schema and maps data', () => {
  const root = makeRoot();
  try {
    const initial = openProject(root);
    const projectId = initial.projectId;
    closeProject(initial);
    downgradeToBranch(root, projectId);
    const project = openProject(root);
    try {
      const episode = project.db.prepare(
        "SELECT * FROM experience_episodes WHERE id = 'ep-branch'",
      ).get();
      const snapshot = JSON.parse(episode.snapshot_json);
      assert.equal(snapshot.run.question, '分支问题');
      assert.equal(episode.outcome, '[REDACTED]');
      assert.equal(snapshot.run.model, 'branch-model');
      assert.equal(snapshot.events[0].args.password, '[REDACTED]');
      assert.equal(snapshot.evidenceRefs[1], '[REDACTED]');
      assert.equal(JSON.stringify(snapshot).includes('branch-event-secret'), false);
      assert.equal(JSON.stringify(snapshot).includes('branch-ref-secret'), false);

      const exp = project.db.prepare(
        "SELECT * FROM experiences WHERE id = 'exp-branch'",
      ).get();
      assert.equal(exp.status, 'verified');
      assert.equal(exp.origin_episode_id, 'ep-branch');
      const crossExp = project.db.prepare(
        "SELECT origin_episode_id FROM experiences WHERE id = 'exp-branch-cross'",
      ).get();
      assert.equal(crossExp.origin_episode_id, null);
      const crossContent = project.db.prepare(
        "SELECT content_json FROM experience_versions WHERE id = 'ver-branch-cross'",
      ).get();
      assert.deepEqual(JSON.parse(crossContent.content_json).sourceEpisodeIds, ['ep-branch']);
      const crossVersion = project.db.prepare(
        "SELECT content_hash FROM experience_versions WHERE id = 'ver-branch-cross'",
      ).get();
      assert.equal(crossVersion.content_hash, hash(crossContent.content_json));
      assert.equal(
        project.db.prepare(
          "SELECT id FROM experience_evidence WHERE id = 'ev-branch-foreign'",
        ).get(),
        undefined,
      );

      const version = project.db.prepare(
        "SELECT * FROM experience_versions WHERE id = 'ver-branch'",
      ).get();
      assert.equal(version.lifecycle_status, 'verified');
      assert.equal(version.content_json.includes('branch-version-secret'), false);
      assert.equal(version.content_hash, hash(version.content_json));
      assert.match(version.content_json, /分支摘要/);

      const claim = project.db.prepare(
        "SELECT * FROM experience_claims WHERE id = 'claim-branch'",
      ).get();
      assert.equal(claim.experience_version_id, 'ver-branch');
      assert.equal(claim.content_json.includes('branch-claim-secret'), false);
      assert.equal(
        project.db.prepare("SELECT current_version FROM experiences WHERE id = 'exp-branch'").get().current_version,
        1,
      );
      const fallbackExperience = project.db.prepare(
        "SELECT current_version FROM experiences WHERE id = 'exp-branch-no-valid-version'",
      ).get();
      assert.equal(fallbackExperience.current_version, 1);
      const fallbackVersion = project.db.prepare(
        "SELECT content_json, content_hash FROM experience_versions WHERE experience_id = 'exp-branch-no-valid-version'",
      ).get();
      assert.ok(fallbackVersion);
      assert.equal(fallbackVersion.content_hash, hash(fallbackVersion.content_json));
      assert.equal(
        project.db.prepare("SELECT COUNT(*) AS n FROM experience_versions WHERE experience_id = 'exp-branch'").get().n,
        1,
      );
      assert.equal(
        project.db.prepare("SELECT COUNT(*) AS n FROM experience_claims WHERE experience_version_id = 'ver-branch'").get().n,
        1,
      );
      assert.equal(
        project.db.prepare("SELECT COUNT(*) AS n FROM experience_usages WHERE experience_id = 'exp-branch'").get().n,
        1,
      );
      assert.equal(
        project.db.prepare("SELECT COUNT(*) AS n FROM experience_relations WHERE from_experience_id = 'exp-branch'").get().n,
        1,
      );

      const evidence = project.db.prepare(
        "SELECT * FROM experience_evidence WHERE id = 'ev-branch'",
      ).get();
      assert.equal(evidence.experience_id, 'exp-branch');
      assert.equal(evidence.episode_id, 'ep-branch');
      assert.equal(evidence.source_ref.includes('branch-source-secret'), false);
      assert.equal(evidence.metadata_json.includes('branch-evidence-secret'), false);

      const usage = project.db.prepare(
        "SELECT * FROM experience_usages WHERE id = 'use-branch'",
      ).get();
      assert.equal(usage.stage, 'presented');
      assert.equal(usage.detail_json.includes('branch-usage-secret'), false);
      assert.equal(usage.idempotency_key, 'k-branch');

      const relation = project.db.prepare(
        "SELECT * FROM experience_relations WHERE id = 'rel-branch'",
      ).get();
      assert.equal(relation.from_experience_id, 'exp-branch');
      assert.equal(relation.to_experience_id, 'exp-branch-2');
      assert.equal(relation.relation_type, 'specializes');
      assert.equal(relation.metadata_json.includes('branch-relation-secret'), false);
      assert.equal(
        project.db.prepare(
          "SELECT status FROM experiences WHERE id = 'exp-branch-2'",
        ).get().status,
        'candidate',
      );
      assert.equal(
        project.db.prepare(
          "SELECT COUNT(*) AS n FROM experience_fts WHERE experience_id = 'exp-branch'",
        ).get().n,
        1,
      );
    } finally {
      closeProject(project);
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
