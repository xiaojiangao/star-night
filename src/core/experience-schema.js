import { createHash, randomUUID } from 'node:crypto';

import { redactSecrets } from './secrets.js';
import { ftsTokens } from './text.js';

const FINAL_TABLES = [
  'experience_episodes',
  'experiences',
  'experience_versions',
  'experience_claims',
  'experience_evidence',
  'experience_relations',
  'experience_usages',
  'experience_events',
];

const UNIFIED_DDL = `
CREATE TABLE IF NOT EXISTS experience_episodes (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  agent_run_id    TEXT NOT NULL,
  run_status      TEXT NOT NULL,
  outcome         TEXT,
  snapshot_json   TEXT NOT NULL,
  snapshot_hash   TEXT NOT NULL,
  started_at      INTEGER,
  finished_at     INTEGER,
  created_at      INTEGER NOT NULL,
  UNIQUE(project_id, agent_run_id)
);
CREATE INDEX IF NOT EXISTS idx_experience_episodes_project
  ON experience_episodes(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS experiences (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  origin_episode_id TEXT REFERENCES experience_episodes(id),
  scope             TEXT NOT NULL DEFAULT 'project'
    CHECK(scope IN ('project','global','user','shared','public')),
  status            TEXT NOT NULL DEFAULT 'candidate'
    CHECK(status IN ('candidate','verified','accepted','contested','overturned','deprecated','rejected')),
  title             TEXT NOT NULL,
  summary           TEXT,
  current_version   INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiences_project_status
  ON experiences(project_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_experiences_episode
  ON experiences(origin_episode_id);

CREATE TABLE IF NOT EXISTS experience_versions (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  experience_id     TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  version           INTEGER NOT NULL,
  parent_version_id TEXT REFERENCES experience_versions(id),
  lifecycle_status  TEXT NOT NULL DEFAULT 'candidate'
    CHECK(lifecycle_status IN ('candidate','verified','accepted','contested','overturned','deprecated','rejected')),
  content_json      TEXT NOT NULL,
  content_hash      TEXT NOT NULL,
  change_note       TEXT,
  created_at        INTEGER NOT NULL,
  UNIQUE(experience_id, version)
);
CREATE INDEX IF NOT EXISTS idx_experience_versions_history
  ON experience_versions(experience_id, version DESC);

CREATE TABLE IF NOT EXISTS experience_claims (
  id                    TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  experience_version_id TEXT NOT NULL REFERENCES experience_versions(id) ON DELETE CASCADE,
  claim_type            TEXT NOT NULL
    CHECK(claim_type IN ('fact','causal','strategy','applicability','risk','verification','transfer')),
  content_json          TEXT NOT NULL,
  created_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experience_claims_version
  ON experience_claims(experience_version_id);

CREATE TABLE IF NOT EXISTS experience_evidence (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  experience_id   TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  episode_id      TEXT REFERENCES experience_episodes(id),
  claim_id        TEXT REFERENCES experience_claims(id) ON DELETE CASCADE,
  evidence_type   TEXT NOT NULL,
  source_type     TEXT NOT NULL
    CHECK(source_type IN (
      'agent_run','tool_call','observation','acceptance','task_acceptance',
      'experience_usage','agent_tool_run','edit_transaction','edit_verification',
      'review_acceptance','save_receipt','work_verification','evidence'
    )),
  source_ref      TEXT NOT NULL,
  source_hash     TEXT,
  metadata_json   TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL,
  UNIQUE(claim_id, source_type, source_ref)
);
CREATE INDEX IF NOT EXISTS idx_experience_evidence_episode
  ON experience_evidence(project_id, episode_id);
CREATE INDEX IF NOT EXISTS idx_experience_evidence_source
  ON experience_evidence(source_type, source_ref);
CREATE INDEX IF NOT EXISTS idx_experience_evidence_experience
  ON experience_evidence(experience_id);

CREATE TABLE IF NOT EXISTS experience_relations (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  to_experience_id   TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  relation_type      TEXT NOT NULL
    CHECK(relation_type IN (
      'similar_to','specializes','generalizes','contradicts','derived_from',
      'supersedes','depends_on','complements','supports'
    )),
  reason             TEXT,
  evidence_refs_json TEXT,
  confidence         REAL,
  metadata_json      TEXT NOT NULL DEFAULT '{}',
  created_at         INTEGER NOT NULL,
  CHECK(from_experience_id <> to_experience_id),
  UNIQUE(project_id, from_experience_id, to_experience_id, relation_type)
);
CREATE INDEX IF NOT EXISTS idx_experience_relations_from
  ON experience_relations(project_id, from_experience_id);
CREATE INDEX IF NOT EXISTS idx_experience_relations_to
  ON experience_relations(project_id, to_experience_id);

CREATE TABLE IF NOT EXISTS experience_usages (
  id                    TEXT PRIMARY KEY,
  project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  experience_id         TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  experience_version_id TEXT NOT NULL REFERENCES experience_versions(id),
  agent_run_id          TEXT,
  stage                 TEXT NOT NULL
    CHECK(stage IN ('retrieved','presented','adopted','executed','outcome')),
  decision              TEXT,
  outcome               TEXT,
  detail_json           TEXT NOT NULL DEFAULT '{}',
  idempotency_key       TEXT,
  created_at            INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experience_usages_run
  ON experience_usages(project_id, agent_run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_experience_usages_experience
  ON experience_usages(project_id, experience_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_experience_usages_idempotency
  ON experience_usages(project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS experience_events (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  experience_id      TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
  version            INTEGER,
  event_type         TEXT NOT NULL
    CHECK(event_type IN ('validation','acceptance','contest','overturn','migration')),
  status             TEXT,
  reason             TEXT,
  evidence_refs_json TEXT,
  impact_json        TEXT,
  actor              TEXT,
  created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experience_events_experience
  ON experience_events(project_id, experience_id, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS experience_fts USING fts5(
  experience_version_id UNINDEXED,
  project_id UNINDEXED,
  experience_id UNINDEXED,
  tokens,
  tokenize = 'unicode61'
);

CREATE TRIGGER IF NOT EXISTS experience_fts_cleanup
AFTER DELETE ON experience_versions
BEGIN
  DELETE FROM experience_fts
  WHERE experience_version_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS experience_episodes_no_update
BEFORE UPDATE ON experience_episodes
BEGIN
  SELECT RAISE(ABORT, 'experience_episodes are immutable');
END;
CREATE TRIGGER IF NOT EXISTS experience_versions_no_update
BEFORE UPDATE ON experience_versions
BEGIN
  SELECT RAISE(ABORT, 'experience_versions are immutable');
END;
CREATE TRIGGER IF NOT EXISTS experience_claims_no_update
BEFORE UPDATE ON experience_claims
BEGIN
  SELECT RAISE(ABORT, 'experience_claims are immutable');
END;
CREATE TRIGGER IF NOT EXISTS experience_evidence_no_update
BEFORE UPDATE ON experience_evidence
BEGIN
  SELECT RAISE(ABORT, 'experience_evidence are immutable');
END;
CREATE TRIGGER IF NOT EXISTS experience_usages_no_update
BEFORE UPDATE ON experience_usages
BEGIN
  SELECT RAISE(ABORT, 'experience_usages are immutable');
END;
CREATE TRIGGER IF NOT EXISTS experience_events_no_update
BEFORE UPDATE ON experience_events
BEGIN
  SELECT RAISE(ABORT, 'experience_events are immutable');
END;
`;

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function hasTable(db, name) {
  return Boolean(db.prepare(
    "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(name));
}

function columnsOf(db, table) {
  if (!hasTable(db, table)) return new Set();
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name));
}

function rowsOf(db, table) {
  if (!hasTable(db, table)) return [];
  return db.prepare(`SELECT * FROM ${table}`).all();
}

function mapOursStatus(status) {
  const map = {
    candidate: 'candidate',
    verified: 'verified',
    accepted: 'accepted',
    contested: 'contested',
    overturned: 'overturned',
    deprecated: 'deprecated',
    archived: 'deprecated',
    rejected: 'rejected',
  };
  return map[status] ?? 'candidate';
}

function mapBranchStatus(status) {
  const map = {
    proposed: 'candidate',
    supported: 'verified',
    mature: 'verified',
    contested: 'contested',
    revised: 'candidate',
    deprecated: 'deprecated',
    rejected: 'rejected',
  };
  return map[status] ?? 'candidate';
}

function mapSourceType(value) {
  const allowed = new Set([
    'agent_run', 'tool_call', 'observation', 'acceptance', 'task_acceptance',
    'experience_usage', 'agent_tool_run', 'edit_transaction', 'edit_verification',
    'review_acceptance', 'save_receipt', 'work_verification', 'evidence',
  ]);
  const text = String(value ?? '').trim();
  if (text === 'transaction') return 'edit_transaction';
  return allowed.has(text) ? text : 'evidence';
}

function mapRelationType(value) {
  const allowed = new Set([
    'similar_to', 'specializes', 'generalizes', 'contradicts', 'derived_from',
    'supersedes', 'depends_on', 'complements', 'supports',
  ]);
  return allowed.has(value) ? value : 'similar_to';
}

function detectFlavor(db) {
  if (!hasTable(db, 'experiences')) return 'none';
  if (hasTable(db, 'experience_events') && hasTable(db, 'experience_usages')) return 'unified';
  const cols = columnsOf(db, 'experiences');
  if (cols.has('origin_episode_id')) return 'branch';
  if (cols.has('problem_json') || cols.has('source_episode_ids_json')) return 'ours';
  if (cols.has('acceptance_status')) return 'unified';
  return 'none';
}

function readOurs(db) {
  return {
    episodes: rowsOf(db, 'experience_episodes'),
    experiences: rowsOf(db, 'experiences'),
    versions: rowsOf(db, 'experience_versions'),
    claims: rowsOf(db, 'experience_claims'),
    evidence: rowsOf(db, 'experience_evidence'),
    relations: rowsOf(db, 'experience_relations'),
    usages: rowsOf(db, 'experience_usage'),
  };
}

function readBranch(db) {
  return {
    episodes: rowsOf(db, 'experience_episodes'),
    experiences: rowsOf(db, 'experiences'),
    versions: rowsOf(db, 'experience_versions'),
    claims: rowsOf(db, 'experience_claims'),
    evidence: rowsOf(db, 'experience_evidence'),
    relations: rowsOf(db, 'experience_relations'),
    usages: rowsOf(db, 'experience_usages'),
  };
}

function dropLegacyExperienceTables(db) {
  for (const name of [
    'experience_evidence',
    'experience_claims',
    'experience_versions',
    'experience_relations',
    'experience_usages',
    'experience_usage',
    'experience_events',
    'experience_fts',
    'experiences_fts',
    'experiences',
    'experience_episodes',
  ]) {
    db.exec(`DROP TABLE IF EXISTS ${name}`);
  }
}

function lookupRun(db, projectId, agentRunId) {
  if (!agentRunId) return null;
  const cols = columnsOf(db, 'agent_runs');
  const wanted = ['id', 'project_id', 'run_id', 'root_agent', 'status', 'outcome',
    'question', 'answer', 'model', 'provider', 'verify_spec', 'budget', 'used',
    'trace_id', 'verification', 'technical_verification', 'created_at', 'finished_at']
    .filter((col) => cols.has(col));
  if (!wanted.includes('id') || !wanted.includes('project_id')) return null;
  const select = wanted.map((col) => (
    col === 'question' ? 'question' : col === 'answer' ? 'answer'
      : col === 'model' ? 'model' : col === 'provider' ? 'provider' : col
  ));
  return db.prepare(`
    SELECT ${select.join(', ')} FROM agent_runs WHERE id = ? AND project_id = ?
  `).get(agentRunId, projectId) ?? null;
}

function indexVersion(db, { versionId, experienceId, projectId, title, summary, contentJson, claims }) {
  const claimTexts = claims.map((claim) => claim.contentHeader ?? claim.content_json ?? '');
  const tokens = ftsTokens([
    title,
    summary,
    contentJson,
    ...claimTexts,
  ].join('\n'));
  if (!tokens) return;
  db.prepare(`
    INSERT INTO experience_fts
      (experience_version_id, project_id, experience_id, tokens)
    VALUES (?, ?, ?, ?)
  `).run(versionId, projectId, experienceId, tokens);
}

function insertMapped(db, rows) {
  const now = Date.now();
  for (const episode of rows.episodes) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      episode.id, episode.projectId, episode.agentRunId, episode.runStatus,
      episode.outcome, episode.snapshotJson, episode.snapshotHash,
      episode.startedAt, episode.finishedAt, episode.createdAt,
    );
  }
  for (const exp of rows.experiences) {
    db.prepare(`
      INSERT OR IGNORE INTO experiences
        (id, project_id, origin_episode_id, scope, status, title, summary,
         current_version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      exp.id, exp.projectId, exp.originEpisodeId, exp.scope, exp.status,
      exp.title, exp.summary, exp.currentVersion, exp.createdAt, exp.updatedAt,
    );
  }
  for (const version of rows.versions) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_versions
        (id, project_id, experience_id, version, parent_version_id,
         lifecycle_status, content_json, content_hash, change_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      version.id, version.projectId, version.experienceId, version.version,
      version.parentVersionId, version.lifecycleStatus, version.contentJson,
      version.contentHash, version.changeNote, version.createdAt,
    );
  }
  for (const claim of rows.claims) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_claims
        (id, project_id, experience_version_id, claim_type, content_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      claim.id, claim.projectId, claim.experienceVersionId, claim.claimType,
      claim.contentJson, claim.createdAt,
    );
  }
  for (const evidence of rows.evidence) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_evidence
        (id, project_id, experience_id, episode_id, claim_id, evidence_type,
         source_type, source_ref, source_hash, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      evidence.id, evidence.projectId, evidence.experienceId, evidence.episodeId,
      evidence.claimId, evidence.evidenceType, evidence.sourceType,
      evidence.sourceRef, evidence.sourceHash, evidence.metadataJson,
      evidence.createdAt,
    );
  }
  for (const relation of rows.relations) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_relations
        (id, project_id, from_experience_id, to_experience_id, relation_type,
         reason, evidence_refs_json, confidence, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      relation.id, relation.projectId, relation.fromExperienceId,
      relation.toExperienceId, relation.relationType, relation.reason,
      relation.evidenceRefsJson, relation.confidence, relation.metadataJson,
      relation.createdAt,
    );
  }
  for (const usage of rows.usages) {
    db.prepare(`
      INSERT OR IGNORE INTO experience_usages
        (id, project_id, experience_id, experience_version_id, agent_run_id,
         stage, decision, outcome, detail_json, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      usage.id, usage.projectId, usage.experienceId, usage.experienceVersionId,
      usage.agentRunId, usage.stage, usage.decision, usage.outcome,
      usage.detailJson, usage.idempotencyKey, usage.createdAt,
    );
  }
  for (const event of rows.events) {
    db.prepare(`
      INSERT INTO experience_events
        (id, project_id, experience_id, version, event_type, status, reason,
         evidence_refs_json, impact_json, actor, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id, event.projectId, event.experienceId, event.version,
      event.eventType, event.status, event.reason, event.evidenceRefsJson,
      event.impactJson, event.actor, event.createdAt ?? now,
    );
  }
}

function redactJsonField(value, fallback = {}) {
  return JSON.stringify(redactSnapshotValue(parseJson(value, fallback) ?? fallback));
}

function redactText(value) {
  return typeof value === 'string' ? redactSecrets(value) : value ?? null;
}

function redactSnapshotValue(value, key = '') {
  if (/(?:api[_-]?key|password|passwd|secret|token|authorization|credential|private[_-]?key)/i.test(key)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactSnapshotValue(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => (
      [childKey, redactSnapshotValue(childValue, childKey)]
    )));
  }
  return value;
}

function sanitizeEpisodeReferences(content, projectId, episodeProjectById) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return content;
  if (!Array.isArray(content.sourceEpisodeIds)) return content;
  return {
    ...content,
    sourceEpisodeIds: [...new Set(content.sourceEpisodeIds.filter(
      (id) => typeof id === 'string' && episodeProjectById.get(id) === projectId,
    ))],
  };
}

function mapOurs(db, old) {
  const episodeProjectById = new Map(old.episodes.map((row) => [row.id, row.project_id]));
  const experienceById = new Map(old.experiences.map((row) => [row.id, row]));
  const sourceEpisodesByExperience = new Map();
  for (const exp of old.experiences) {
    const refs = parseJson(exp.source_episode_ids_json, []) ?? [];
    const found = refs.find((id) => episodeProjectById.get(id) === exp.project_id) ?? null;
    sourceEpisodesByExperience.set(exp.id, found);
  }

  const episodes = old.episodes.map((row) => {
    const run = lookupRun(db, row.project_id, row.agent_run_id);
    const snapshot = {
      schemaVersion: 1,
      legacySource: 'experience-ours-v1',
      run: {
        id: run?.id ?? row.agent_run_id,
        runId: run?.run_id ?? null,
        rootAgent: run?.root_agent ?? null,
        status: run?.status ?? 'unknown',
        outcome: row.outcome_status ?? run?.outcome ?? null,
        question: redactSecrets(row.task ?? run?.question ?? '') || null,
        answer: redactSecrets(row.final_outcome ?? run?.answer ?? '') || null,
        model: run?.model ?? null,
        provider: run?.provider ?? null,
        verifySpec: parseJson(run?.verify_spec, null),
        budget: parseJson(run?.budget, null),
        used: parseJson(run?.used, null),
        traceId: run?.trace_id ?? null,
        verification: parseJson(run?.verification, null),
        technicalVerification: parseJson(run?.technical_verification, null),
        createdAt: run?.created_at ?? row.started_at ?? row.created_at,
        finishedAt: run?.finished_at ?? row.completed_at ?? null,
      },
      events: redactSnapshotValue(parseJson(row.events_json, [])),
      evidenceRefs: redactSnapshotValue(parseJson(row.evidence_refs_json, [])),
      toolCalls: [],
      observations: [],
      acceptances: [],
      experienceUsages: [],
      agentToolRuns: [],
      editTransactions: [],
      editVerifications: [],
      reviewAcceptances: [],
      saveReceipts: [],
    };
    const snapshotJson = JSON.stringify(redactSnapshotValue(snapshot));
    return {
      id: row.id,
      projectId: row.project_id,
      agentRunId: row.agent_run_id,
      runStatus: run?.status ?? 'unknown',
      outcome: redactText(row.outcome_status ?? run?.outcome ?? null),
      snapshotJson,
      snapshotHash: hash(snapshotJson),
      startedAt: row.started_at ?? run?.created_at ?? null,
      finishedAt: row.completed_at ?? run?.finished_at ?? null,
      createdAt: row.created_at,
    };
  });

  const experiences = old.experiences.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    originEpisodeId: sourceEpisodesByExperience.get(row.id),
    scope: ['project', 'global', 'user', 'shared', 'public'].includes(row.scope)
      ? row.scope : 'project',
    status: mapOursStatus(row.status),
    title: redactText(row.title),
    summary: redactText(row.summary),
    currentVersion: row.current_version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const versionRows = [];
  const versionByExpVersion = new Map();
  const currentVersionByExperience = new Map();
  const oldVersionsByExperience = new Map();
  for (const version of old.versions) {
    const list = oldVersionsByExperience.get(version.experience_id) ?? [];
    list.push(version);
    oldVersionsByExperience.set(version.experience_id, list);
  }
  for (const exp of experiences) {
    const oldExp = experienceById.get(exp.id);
    const sourceVersions = (oldVersionsByExperience.get(exp.id) ?? [])
      .slice()
      .sort((a, b) => Number(a.version) - Number(b.version));
    let previousId = null;
    if (!sourceVersions.length) {
      const content = {
        type: oldExp?.type ?? 'atom',
        title: exp.title,
        summary: exp.summary,
        problem: parseJson(oldExp?.problem_json, null),
        causal: parseJson(oldExp?.causal_json, null),
        strategy: parseJson(oldExp?.strategy_json, null),
        applicability: parseJson(oldExp?.applicability_json, null),
        exclusions: parseJson(oldExp?.exclusions_json, null),
        scope: exp.scope,
        sourceEpisodeIds: parseJson(oldExp?.source_episode_ids_json, []),
      };
      const safeContent = redactSnapshotValue(sanitizeEpisodeReferences(content, exp.projectId, episodeProjectById));
      const contentJson = JSON.stringify(safeContent);
      const id = `mig-${hash(`${exp.id}:1`).slice(0, 24)}`;
      const version = {
        id,
        projectId: exp.projectId,
        experienceId: exp.id,
        version: 1,
        parentVersionId: null,
        lifecycleStatus: exp.status,
        contentJson,
        contentHash: hash(contentJson),
        changeNote: 'migrated from legacy experience',
        createdAt: exp.createdAt,
      };
      versionRows.push(version);
      versionByExpVersion.set(`${exp.id}:1`, id);
      currentVersionByExperience.set(exp.id, id);
      previousId = id;
      continue;
    }
    for (const oldVersion of sourceVersions) {
      const snapshot = parseJson(oldVersion.snapshot_json, null);
      const content = snapshot && typeof snapshot === 'object'
        ? snapshot
        : {
          type: oldExp?.type ?? 'atom',
          title: exp.title,
          summary: exp.summary,
          problem: parseJson(oldExp?.problem_json, null),
          causal: parseJson(oldExp?.causal_json, null),
          strategy: parseJson(oldExp?.strategy_json, null),
          applicability: parseJson(oldExp?.applicability_json, null),
          exclusions: parseJson(oldExp?.exclusions_json, null),
          scope: exp.scope,
          sourceEpisodeIds: parseJson(oldExp?.source_episode_ids_json, []),
        };
      const safeContent = redactSnapshotValue(sanitizeEpisodeReferences(content, exp.projectId, episodeProjectById));
      const contentJson = JSON.stringify(safeContent);
      const versionNumber = Number(oldVersion.version);
      const id = oldVersion.id;
      const statusCandidate = snapshot?.status;
      const lifecycleStatus = versionNumber === Number(exp.currentVersion)
        ? exp.status
        : (statusCandidate ? mapOursStatus(statusCandidate) : 'candidate');
      const version = {
        id,
        projectId: exp.projectId,
        experienceId: exp.id,
        version: versionNumber,
        parentVersionId: previousId,
        lifecycleStatus,
        contentJson,
        contentHash: hash(contentJson),
        changeNote: redactText(oldVersion.reason),
        createdAt: oldVersion.created_at,
      };
      versionRows.push(version);
      versionByExpVersion.set(`${exp.id}:${versionNumber}`, id);
      if (versionNumber === Number(exp.currentVersion)) currentVersionByExperience.set(exp.id, id);
      previousId = id;
    }
    if (!currentVersionByExperience.has(exp.id)) {
      const latest = sourceVersions[sourceVersions.length - 1];
      exp.currentVersion = Number(latest.version);
      currentVersionByExperience.set(exp.id, versionByExpVersion.get(`${exp.id}:${latest.version}`));
    }
  }

  const claims = [];
  const claimExperienceId = new Map();
  const claimVersionId = new Map();
  for (const row of old.claims) {
    const exp = experienceById.get(row.experience_id);
    if (!exp) continue;
    const versionId = versionByExpVersion.get(`${row.experience_id}:${row.version}`)
      ?? currentVersionByExperience.get(row.experience_id);
    if (!versionId) continue;
    const claimType = ['fact', 'causal', 'strategy', 'applicability', 'risk', 'verification', 'transfer']
      .includes(row.claim_type) ? row.claim_type : 'fact';
    const contentJson = JSON.stringify({
      statement: redactText(row.statement),
      scope: redactSnapshotValue(parseJson(row.scope_json, null)),
      status: row.status,
      confidence: row.confidence,
    });
    claims.push({
      id: row.id,
      projectId: exp.project_id,
      experienceVersionId: versionId,
      claimType,
      contentJson,
      createdAt: row.created_at,
    });
    claimExperienceId.set(row.id, row.experience_id);
    claimVersionId.set(row.id, versionId);
  }

  const evidence = [];
  for (const row of old.evidence) {
    const exp = experienceById.get(row.experience_id);
    if (!exp) continue;
    if (row.claim_id && claimExperienceId.get(row.claim_id) !== row.experience_id) continue;
    const sourceType = mapSourceType(row.source_type);
    const episodeId = sourceEpisodesByExperience.get(row.experience_id) ?? null;
    const metadata = {
      relation: row.relation ?? 'supports',
      observedAt: row.observed_at ?? null,
      limitations: parseJson(row.limitations_json, null),
    };
    evidence.push({
      id: row.id,
      projectId: exp.project_id,
      experienceId: row.experience_id,
      episodeId,
      claimId: row.claim_id ?? null,
      evidenceType: sourceType,
      sourceType,
      sourceRef: redactText(row.source_ref),
      sourceHash: null,
      metadataJson: JSON.stringify(redactSnapshotValue(metadata)),
      createdAt: row.created_at,
    });
  }

  const relations = [];
  for (const row of old.relations) {
    const fromExp = experienceById.get(row.from_id);
    const toExp = experienceById.get(row.to_id);
    if (!fromExp || !toExp || fromExp.project_id !== toExp.project_id) continue;
    relations.push({
      id: randomUUID(),
      projectId: fromExp.project_id,
      fromExperienceId: row.from_id,
      toExperienceId: row.to_id,
      relationType: mapRelationType(row.relation_type),
      reason: redactText(row.reason),
      evidenceRefsJson: redactJsonField(row.evidence_refs_json, []),
      confidence: row.confidence ?? null,
      metadataJson: '{}',
      createdAt: row.created_at,
    });
  }

  const usages = [];
  for (const row of old.usages) {
    const experience = experienceById.get(row.experience_id);
    if (!experience || row.project_id !== experience.project_id) continue;
    const versionId = currentVersionByExperience.get(row.experience_id);
    if (!versionId) continue;
    const base = {
      projectId: experience.project_id,
      experienceId: row.experience_id,
      experienceVersionId: versionId,
      agentRunId: row.agent_run_id && (
        lookupRun(db, experience.project_id, row.agent_run_id)
        || old.episodes.some((episode) => (
          episode.project_id === experience.project_id
          && episode.agent_run_id === row.agent_run_id
        ))
      ) ? row.agent_run_id : null,
      idempotencyKey: null,
      createdAt: row.created_at,
    };
    const detailBase = {
      legacyStage: row.stage,
      evidenceRefs: redactSnapshotValue(parseJson(row.evidence_refs_json, [])),
    };
    let added = 0;
    const pushUsage = (suffix, stage, decision, outcome, detailExtra = {}) => {
      usages.push({
        ...base,
        id: `${row.id}:${suffix}`,
        stage,
        decision,
        outcome: redactText(outcome),
        detailJson: JSON.stringify(redactSnapshotValue({ ...detailBase, ...detailExtra })),
      });
      added += 1;
    };
    if (row.retrieved) pushUsage('retrieved', 'retrieved', 'migrated', null);
    if (row.presented) pushUsage('presented', 'presented', 'migrated', null);
    if (row.adopted != null) {
      pushUsage('adopted', 'adopted', row.adopted ? 'adopted' : 'not_adopted', null);
    }
    if (row.executed != null) {
      pushUsage('executed', 'executed', row.executed ? 'executed' : 'not_executed', null);
    }
    if (row.outcome != null) {
      pushUsage('outcome', 'outcome', 'migrated', row.outcome);
    }
    if (!added) {
      pushUsage('legacy', 'retrieved', 'migrated', null);
    }
  }

  const events = experiences.map((exp) => ({
    id: randomUUID(),
    projectId: exp.projectId,
    experienceId: exp.id,
    version: exp.currentVersion,
    eventType: 'migration',
    status: exp.status,
    reason: 'migrated from experience-ours-v1 schema',
    evidenceRefsJson: '[]',
    impactJson: null,
    actor: 'migration',
    createdAt: exp.updatedAt,
  }));

  return { episodes, experiences, versions: versionRows, claims, evidence, relations, usages, events };
}

function mapBranch(db, old) {
  const episodeProjectById = new Map(old.episodes.map((row) => [row.id, row.project_id]));
  const experienceById = new Map(old.experiences.map((row) => [row.id, row]));
  const versionById = new Map();
  const episodes = old.episodes.map((row) => {
    const legacySnapshot = parseJson(row.snapshot_json, { schemaVersion: 1, run: {}, events: [], evidenceRefs: [] });
    const snapshotJson = JSON.stringify(redactSnapshotValue(legacySnapshot));
    return {
      id: row.id,
      projectId: row.project_id,
      agentRunId: row.agent_run_id,
      runStatus: row.run_status,
      outcome: redactText(row.outcome),
      snapshotJson,
      snapshotHash: hash(snapshotJson),
      startedAt: row.started_at ?? null,
      finishedAt: row.finished_at ?? null,
      createdAt: row.created_at,
    };
  });

  const experiences = old.experiences.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    originEpisodeId: episodeProjectById.get(row.origin_episode_id) === row.project_id
      ? row.origin_episode_id : null,
    scope: ['project', 'global', 'user', 'shared', 'public'].includes(row.scope)
      ? row.scope : 'project',
    status: mapBranchStatus(row.status),
    title: redactText(row.title),
    summary: redactText(row.summary ?? ''),
    currentVersion: row.current_version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));

  const versions = [];
  const versionByExpVersion = new Map();
  const currentVersionByExperience = new Map();
  const sortedOldVersions = old.versions.slice().sort((a, b) => (
    String(a.experience_id).localeCompare(String(b.experience_id))
    || Number(a.version) - Number(b.version)
  ));
  const insertedVersionIds = new Set();
  for (const row of sortedOldVersions) {
    const owner = experienceById.get(row.experience_id);
    if (!owner || owner.project_id !== row.project_id) continue;
    const parentRow = row.parent_version_id
      ? old.versions.find((candidate) => candidate.id === row.parent_version_id)
      : null;
    const parent = parentRow
      && parentRow.experience_id === row.experience_id
      && parentRow.project_id === row.project_id
      && insertedVersionIds.has(parentRow.id)
      ? parentRow.id : null;
    const contentJson = JSON.stringify(redactSnapshotValue(sanitizeEpisodeReferences(
      parseJson(row.content_json ?? '{}', {}) ?? {},
      owner.project_id,
      episodeProjectById,
    )));
    versions.push({
      id: row.id,
      projectId: owner.project_id,
      experienceId: owner.id,
      version: row.version,
      parentVersionId: parent,
      lifecycleStatus: mapBranchStatus(row.lifecycle_status),
      contentJson,
      contentHash: hash(contentJson),
      changeNote: redactText(row.change_note),
      createdAt: row.created_at,
    });
    versionByExpVersion.set(`${row.experience_id}:${row.version}`, row.id);
    versionById.set(row.id, { ...row, project_id: owner.project_id, experience_id: owner.id });
    insertedVersionIds.add(row.id);
  }
  for (const exp of experiences) {
    const selectedVersion = versions.find((version) => (
      version.experienceId === exp.id && Number(version.version) === Number(exp.currentVersion)
    )) ?? versions
      .filter((version) => version.experienceId === exp.id)
      .sort((a, b) => Number(b.version) - Number(a.version))[0] ?? null;
    if (selectedVersion) {
      exp.currentVersion = Number(selectedVersion.version);
      currentVersionByExperience.set(exp.id, selectedVersion.id);
      continue;
    }
    const contentJson = JSON.stringify(redactSnapshotValue(sanitizeEpisodeReferences({
      title: exp.title,
      summary: exp.summary,
      scope: exp.scope,
      sourceEpisodeIds: [],
    }, exp.projectId, episodeProjectById)));
    const id = `mig-${hash(`${exp.id}:1`).slice(0, 24)}`;
    const version = {
      id,
      projectId: exp.projectId,
      experienceId: exp.id,
      version: 1,
      parentVersionId: null,
      lifecycleStatus: exp.status,
      contentJson,
      contentHash: hash(contentJson),
      changeNote: 'migrated because no valid project-owned version remained',
      createdAt: exp.createdAt,
    };
    versions.push(version);
    versionByExpVersion.set(`${exp.id}:1`, id);
    versionById.set(id, {
      id,
      project_id: exp.projectId,
      experience_id: exp.id,
      version: 1,
    });
    exp.currentVersion = 1;
    currentVersionByExperience.set(exp.id, id);
  }

  const claims = old.claims
    .filter((row) => {
      const version = versionById.get(row.experience_version_id);
      return version && row.project_id === version.project_id;
    })
    .map((row) => {
      const version = versionById.get(row.experience_version_id);
      return {
        id: row.id,
        projectId: version.project_id,
        experienceVersionId: row.experience_version_id,
        claimType: ['fact', 'causal', 'strategy', 'applicability', 'risk', 'verification', 'transfer']
          .includes(row.claim_type) ? row.claim_type : 'fact',
        contentJson: redactJsonField(row.content_json, {}),
        createdAt: row.created_at,
      };
    });
  const claimExperienceId = new Map();
  for (const claim of claims) {
    const version = versionById.get(claim.experienceVersionId);
    if (version) claimExperienceId.set(claim.id, version.experience_id);
  }

  const evidence = old.evidence
    .filter((row) => {
      const experienceId = claimExperienceId.get(row.claim_id);
      const owner = experienceById.get(experienceId);
      if (!owner || row.project_id !== owner.project_id) return false;
      return !row.episode_id || episodeProjectById.get(row.episode_id) === owner.project_id;
    })
    .map((row) => {
      const experienceId = claimExperienceId.get(row.claim_id);
      const owner = experienceById.get(experienceId);
      return {
        id: row.id,
        projectId: owner.project_id,
        experienceId,
        episodeId: row.episode_id ?? null,
        claimId: row.claim_id,
        evidenceType: row.evidence_type ?? row.source_type,
        sourceType: mapSourceType(row.source_type),
        sourceRef: redactText(row.source_ref),
        sourceHash: row.source_hash ?? null,
        metadataJson: redactJsonField(row.metadata_json, {}),
        createdAt: row.created_at,
      };
    });

  const relations = old.relations
    .filter((row) => {
      const from = experienceById.get(row.from_experience_id);
      const to = experienceById.get(row.to_experience_id);
      return from && to && from.project_id === to.project_id && row.project_id === from.project_id;
    })
    .map((row) => ({
      id: row.id ?? randomUUID(),
      projectId: experienceById.get(row.from_experience_id).project_id,
      fromExperienceId: row.from_experience_id,
      toExperienceId: row.to_experience_id,
      relationType: mapRelationType(row.relation_type),
      reason: redactText(row.reason),
      evidenceRefsJson: redactJsonField(row.evidence_refs_json, []),
      confidence: row.confidence ?? null,
      metadataJson: redactJsonField(row.metadata_json, {}),
      createdAt: row.created_at,
    }));

  const usages = old.usages
    .filter((row) => {
      const experience = experienceById.get(row.experience_id);
      const version = versionById.get(row.experience_version_id);
      return experience && version
        && experience.project_id === row.project_id
        && version.experience_id === experience.id
        && version.project_id === experience.project_id;
    })
    .map((row) => {
      const experience = experienceById.get(row.experience_id);
      return {
        id: row.id,
        projectId: experience.project_id,
        experienceId: experience.id,
        experienceVersionId: row.experience_version_id,
        agentRunId: row.agent_run_id && lookupRun(db, experience.project_id, row.agent_run_id)
          ? row.agent_run_id : null,
        stage: ['retrieved', 'presented', 'adopted', 'executed', 'outcome'].includes(row.stage)
          ? row.stage : 'retrieved',
        decision: redactText(row.decision),
        outcome: redactText(row.outcome),
        detailJson: redactJsonField(row.detail_json, {}),
        idempotencyKey: row.idempotency_key ?? null,
        createdAt: row.created_at,
      };
    });

  const events = experiences.map((exp) => ({
    id: randomUUID(),
    projectId: exp.projectId,
    experienceId: exp.id,
    version: exp.currentVersion,
    eventType: 'migration',
    status: exp.status,
    reason: 'migrated from experience branch schema',
    evidenceRefsJson: '[]',
    impactJson: null,
    actor: 'migration',
    createdAt: exp.updatedAt,
  }));

  return { episodes, experiences, versions, claims, evidence, relations, usages, events };
}

function rebuildIndexes(db) {
  const rows = db.prepare(`
    SELECT e.id AS experience_id, e.project_id, e.title, e.summary,
           v.id AS version_id, v.version, v.content_json
    FROM experiences e
    JOIN experience_versions v
      ON v.experience_id = e.id AND v.version = e.current_version
  `).all();
  for (const row of rows) {
    const claimTexts = db.prepare(`
      SELECT content_json FROM experience_claims WHERE experience_version_id = ?
    `).all(row.version_id).map((claim) => claim.content_json ?? '');
    indexVersion(db, {
      versionId: row.version_id,
      experienceId: row.experience_id,
      projectId: row.project_id,
      title: row.title,
      summary: row.summary,
      contentJson: row.content_json,
      claims: claimTexts.map((text) => ({ content_json: text })),
    });
  }
}

/**
 * Migration 63: consolidate both pre-merge experience prototypes into the
 * unified domain schema. Runs on fresh DBs (after our old migration 61) and
 * on old databases created by either branch. The migration runner wraps this
 * in a transaction and restores a pre-migration snapshot on failure.
 */
export function unifyExperienceSchema(db) {
  const flavor = detectFlavor(db);
  if (flavor === 'unified') {
    db.exec(UNIFIED_DDL);
    return;
  }

  let mapped = {
    episodes: [], experiences: [], versions: [], claims: [],
    evidence: [], relations: [], usages: [], events: [],
  };
  if (flavor === 'ours') {
    mapped = mapOurs(db, readOurs(db));
  } else if (flavor === 'branch') {
    mapped = mapBranch(db, readBranch(db));
  }

  dropLegacyExperienceTables(db);
  db.exec(UNIFIED_DDL);
  insertMapped(db, mapped);
  rebuildIndexes(db);
}

export { FINAL_TABLES as UNIFIED_EXPERIENCE_TABLES };
