import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  root       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path     TEXT NOT NULL,
  ext          TEXT,
  size         INTEGER,
  mtime        INTEGER,
  hash         TEXT,
  index_status TEXT NOT NULL DEFAULT 'pending',
  index_error  TEXT,
  UNIQUE(project_id, rel_path)
);

CREATE TABLE IF NOT EXISTS chunks (
  id         TEXT PRIMARY KEY,
  file_id    TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ordinal    INTEGER NOT NULL,
  kind       TEXT,
  heading    TEXT,
  start_line INTEGER,
  end_line   INTEGER,
  page       INTEGER,
  content    TEXT NOT NULL,
  token_count INTEGER
);

CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id, ordinal);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  chunk_id UNINDEXED,
  tokens,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS runs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  question     TEXT NOT NULL,
  model        TEXT,
  status       TEXT NOT NULL,
  verify_spec  TEXT,
  answer       TEXT,
  verification TEXT,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

CREATE TABLE IF NOT EXISTS steps (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  ordinal    INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  input      TEXT,
  output     TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_steps_run ON steps(run_id, ordinal);

CREATE TABLE IF NOT EXISTS citations (
  id        TEXT PRIMARY KEY,
  run_id    TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  chunk_id  TEXT,
  file_id   TEXT,
  file_path TEXT,
  locator   TEXT,
  quote     TEXT,
  supported INTEGER NOT NULL DEFAULT 0,
  reason    TEXT
);

CREATE INDEX IF NOT EXISTS idx_citations_run ON citations(run_id);

CREATE TABLE IF NOT EXISTS tool_calls (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id           TEXT,
  trace_id         TEXT,
  tool             TEXT NOT NULL,
  args_hash        TEXT,
  args_redacted    TEXT,
  status           TEXT NOT NULL,
  policy           TEXT NOT NULL,
  decision         TEXT,
  risk             TEXT,
  reversibility    TEXT,
  approval_hash    TEXT,
  approved_at      INTEGER,
  expires_at       INTEGER,
  result_hash      TEXT,
  error            TEXT,
  duration_ms      INTEGER,
  taint            TEXT,
  created_at       INTEGER NOT NULL,
  finished_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_tool_calls_project ON tool_calls(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS memories (
  id             TEXT PRIMARY KEY,
  scope          TEXT NOT NULL DEFAULT 'project',
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chat_id        TEXT,
  type           TEXT NOT NULL,
  mem_key        TEXT,
  content        TEXT NOT NULL,
  structured     TEXT,
  confidence     REAL DEFAULT 0.8,
  importance     INTEGER DEFAULT 1,
  sensitivity    TEXT DEFAULT 'normal',
  status         TEXT NOT NULL DEFAULT 'proposed',
  source_type    TEXT,
  source_chunk_id TEXT,
  supersedes_id  TEXT,
  version        INTEGER DEFAULT 1,
  last_used_at   INTEGER,
  use_count      INTEGER DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(project_id, scope, status);
CREATE INDEX IF NOT EXISTS idx_memories_key ON memories(project_id, mem_key);

CREATE TABLE IF NOT EXISTS memory_links (
  from_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_id    TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, relation)
);

CREATE TABLE IF NOT EXISTS memory_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id   TEXT,
  action      TEXT NOT NULL,
  actor       TEXT NOT NULL,
  before_hash TEXT,
  after_hash  TEXT,
  detail      TEXT,
  created_at  INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
  memory_id UNINDEXED,
  tokens,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      TEXT,
  root_agent  TEXT NOT NULL DEFAULT 'query',
  status      TEXT NOT NULL,
  verify_spec TEXT,
  budget      TEXT,
  used        TEXT,
  trace_id    TEXT,
  created_at  INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  lane         TEXT NOT NULL DEFAULT 'index',
  status       TEXT NOT NULL,
  payload      TEXT,
  deps         TEXT,
  timeout_ms   INTEGER,
  idempotency_key TEXT,
  progress     TEXT,
  result       TEXT,
  error        TEXT,
  attempts     INTEGER DEFAULT 1,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bus_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT,
  run_id     TEXT,
  trace_id   TEXT,
  type       TEXT NOT NULL,
  payload    TEXT,
  taint      TEXT NOT NULL DEFAULT 'trusted',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bus_events_run ON bus_events(run_id, id);
`;

function ensureColumn(db, table, column, definition) {
  try {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((entry) => entry.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  } catch {
    // Migration is best-effort; a fresh database already has the column.
  }
}

export function openProject(rootInput) {
  const root = path.resolve(rootInput);
  const stateDir = path.join(root, '.startnight');
  mkdirSync(stateDir, { recursive: true });
  const dbPath = path.join(stateDir, 'startnight.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  // Background indexing runs in a worker with its own connection; readers and
  // the writer must wait for each other instead of failing with SQLITE_BUSY.
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  ensureColumn(db, 'runs', 'verify_spec', 'TEXT');
  ensureColumn(db, 'agent_runs', 'verify_spec', 'TEXT');
  ensureColumn(db, 'jobs', 'deps', 'TEXT');
  ensureColumn(db, 'jobs', 'timeout_ms', 'INTEGER');
  ensureColumn(db, 'jobs', 'idempotency_key', 'TEXT');
  try {
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency
        ON jobs(project_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL
    `);
  } catch {
    // Older databases already contain duplicates; keep running without it.
  }

  const existing = db.prepare('SELECT id FROM projects WHERE root = ?').get(root);
  let projectId;
  if (existing) {
    projectId = existing.id;
  } else {
    projectId = randomUUID();
    db.prepare(
      'INSERT INTO projects (id, root, name, created_at) VALUES (?, ?, ?, ?)',
    ).run(projectId, root, path.basename(root), Date.now());
  }
  return { db, projectId, dbPath, root, stateDir };
}

export function now() {
  return Date.now();
}

/**
 * Diagnostic entry point so the CLI never imports node:sqlite directly.
 */
export function checkFts5() {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE t USING fts5(x)');
  } finally {
    db.close();
  }
  return true;
}

export function closeProject(project) {
  try {
    project.db.close();
  } catch {
    // already closed
  }
}
