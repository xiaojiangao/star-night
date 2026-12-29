import { DatabaseSync } from 'node:sqlite';

import { verifyAuditChain } from './audit-log.js';
import { ensureBootGate, setBootGate } from './boot-gate.js';
import {
  recoverInterruptedState,
  recoverProjectStartup,
} from './startup-recovery-service.js';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { FileLock } from './file-lock.js';
import { unifyExperienceSchema } from './experience-schema.js';

export { recoverInterruptedState };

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
  index_warnings TEXT,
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
  anchor     TEXT,
  block_kind TEXT,
  heading_path TEXT,
  content    TEXT NOT NULL,
  token_count INTEGER
);

CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id, ordinal);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  chunk_id UNINDEXED,
  tokens,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS chunk_vectors (
  chunk_id   TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  model      TEXT NOT NULL,
  dim        INTEGER NOT NULL,
  vector     BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  question     TEXT NOT NULL,
  model        TEXT,
  status       TEXT NOT NULL,
  verify_spec  TEXT,
  resume_count INTEGER DEFAULT 0,
  answer       TEXT,
  verification TEXT,
  claims       TEXT,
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
  checkpoint TEXT,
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
  approval_identity TEXT,
  approval_device_id TEXT,
  approved_at      INTEGER,
  expires_at       INTEGER,
  result_hash      TEXT,
  reconcile_hash   TEXT,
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
  taint          TEXT NOT NULL DEFAULT 'trusted',
  evidence_status TEXT NOT NULL DEFAULT 'uncertain',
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

CREATE TABLE IF NOT EXISTS memory_sources (
  memory_id     TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  source_type   TEXT NOT NULL,
  source_ref    TEXT NOT NULL DEFAULT '',
  source_run_id TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (memory_id, source_type, source_ref)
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
  verification TEXT,
  verify_spec  TEXT,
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
  event_key  TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bus_events_run ON bus_events(run_id, id);
`;

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

const MIGRATIONS = [
  {
    version: 1,
    up(db) {
      db.exec(SCHEMA);
    },
  },
  {
    version: 2,
    up(db) {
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
        // Older databases may contain duplicate keys; keep running without it.
      }
    },
  },
  {
    version: 3,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS outbox_events (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  TEXT,
          topic       TEXT NOT NULL,
          payload     TEXT,
          status      TEXT NOT NULL DEFAULT 'pending',
          attempts    INTEGER NOT NULL DEFAULT 0,
          last_error  TEXT,
          created_at  INTEGER NOT NULL,
          published_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_outbox_pending
          ON outbox_events(project_id, status, id);
      `);
    },
  },
  {
    version: 4,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_ops (
          seq           INTEGER PRIMARY KEY AUTOINCREMENT,
          op_id         TEXT NOT NULL UNIQUE,
          project_id    TEXT NOT NULL,
          entity_type   TEXT NOT NULL,
          entity_id     TEXT NOT NULL,
          op            TEXT NOT NULL,
          payload       TEXT,
          state_version INTEGER NOT NULL DEFAULT 1,
          created_at    INTEGER NOT NULL,
          synced_at     INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_sync_ops_pending
          ON sync_ops(project_id, synced_at, seq);
      `);
    },
  },
  {
    version: 5,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ownership_leases (
          project_id      TEXT PRIMARY KEY,
          owner_device_id TEXT NOT NULL,
          fencing_token   INTEGER NOT NULL DEFAULT 1,
          status          TEXT NOT NULL DEFAULT 'active',
          expires_at      INTEGER NOT NULL,
          updated_at      INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ownership_events (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id    TEXT NOT NULL,
          action        TEXT NOT NULL,
          device_id     TEXT,
          fencing_token INTEGER,
          detail        TEXT,
          created_at    INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_ownership_events
          ON ownership_events(project_id, id);

        CREATE TABLE IF NOT EXISTS transfer_tickets (
          id               TEXT PRIMARY KEY,
          project_id       TEXT NOT NULL,
          source_device_id TEXT NOT NULL,
          target_device_id TEXT NOT NULL,
          status           TEXT NOT NULL,
          ticket_hash      TEXT NOT NULL,
          fencing_token    INTEGER NOT NULL,
          created_at       INTEGER NOT NULL,
          expires_at       INTEGER NOT NULL,
          accepted_at      INTEGER,
          released_at      INTEGER
        );

        CREATE INDEX IF NOT EXISTS idx_transfer_tickets
          ON transfer_tickets(project_id, status);
      `);
    },
  },
  {
    version: 6,
    up(db) {
      ensureColumn(db, 'runs', 'resume_count', 'INTEGER DEFAULT 0');
      ensureColumn(db, 'steps', 'checkpoint', 'TEXT');
    },
  },
  {
    version: 7,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS write_requests (
          project_id TEXT NOT NULL,
          request_id TEXT NOT NULL,
          operation  TEXT,
          result     TEXT,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, request_id)
        );
      `);
    },
  },
  {
    version: 8,
    up(db) {
      ensureColumn(db, 'jobs', 'verification', 'TEXT');
    },
  },
  {
    version: 9,
    up(db) {
      ensureColumn(db, 'tool_calls', 'approval_identity', 'TEXT');
      ensureColumn(db, 'tool_calls', 'approval_device_id', 'TEXT');
    },
  },
  {
    version: 10,
    up(db) {
      ensureColumn(db, 'tool_calls', 'reconcile_hash', 'TEXT');
    },
  },
  {
    version: 11,
    up(db) {
      ensureColumn(db, 'memories', 'taint', "TEXT NOT NULL DEFAULT 'trusted'");
    },
  },
  {
    version: 12,
    up(db) {
      ensureColumn(db, 'bus_events', 'event_key', 'TEXT');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_bus_events_key
          ON bus_events(project_id, event_key)
          WHERE event_key IS NOT NULL
      `);
    },
  },
  {
    version: 13,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS chunk_vectors (
          chunk_id   TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
          model      TEXT NOT NULL,
          dim        INTEGER NOT NULL,
          vector     BLOB NOT NULL,
          updated_at INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 14,
    up(db) {
      ensureColumn(db, 'runs', 'claims', 'TEXT');
    },
  },
  {
    version: 15,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS memory_sources (
          memory_id   TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
          source_type TEXT NOT NULL,
          source_ref  TEXT NOT NULL DEFAULT '',
          created_at  INTEGER NOT NULL,
          PRIMARY KEY (memory_id, source_type, source_ref)
        );
      `);
    },
  },
  {
    version: 16,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS clarifications (
          id          TEXT PRIMARY KEY,
          project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          question    TEXT NOT NULL,
          card        TEXT NOT NULL,
          status      TEXT NOT NULL DEFAULT 'pending',
          created_at  INTEGER NOT NULL,
          answered_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_clarifications_pending
          ON clarifications(project_id, status, created_at);
      `);
    },
  },
  {
    version: 17,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS kb_collections (
          id          TEXT PRIMARY KEY,
          project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          kind        TEXT NOT NULL DEFAULT 'project',
          sensitivity TEXT NOT NULL DEFAULT 'L1',
          root        TEXT,
          created_at  INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS kb_sources (
          id            TEXT PRIMARY KEY,
          collection_id TEXT NOT NULL REFERENCES kb_collections(id) ON DELETE CASCADE,
          type          TEXT NOT NULL,
          uri           TEXT NOT NULL,
          sensitivity   TEXT NOT NULL DEFAULT 'L1',
          status        TEXT NOT NULL DEFAULT 'active',
          last_error    TEXT,
          last_ingested_at INTEGER,
          created_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_kb_sources_collection
          ON kb_sources(collection_id, status);
      `);
      ensureColumn(db, 'files', 'collection_id', 'TEXT');
      ensureColumn(db, 'files', 'display_path', 'TEXT');
      db.exec(`
        INSERT OR IGNORE INTO kb_collections (id, project_id, name, kind, sensitivity, root, created_at)
        SELECT id, id, name, 'project', 'L1', root, created_at FROM projects;
        INSERT OR IGNORE INTO kb_sources (id, collection_id, type, uri, sensitivity, status, created_at)
        SELECT id || ':folder', id, 'folder', root, 'L1', 'active', created_at FROM projects;
        UPDATE files SET collection_id = project_id WHERE collection_id IS NULL;
        UPDATE files SET display_path = rel_path WHERE display_path IS NULL;
        CREATE INDEX IF NOT EXISTS idx_files_collection ON files(project_id, collection_id);
      `);
    },
  },
  {
    version: 18,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS egress_log (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  TEXT NOT NULL,
          tool        TEXT NOT NULL,
          host        TEXT,
          sensitivity TEXT,
          allowed     INTEGER NOT NULL,
          rule        TEXT,
          reason      TEXT,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_egress_log_project
          ON egress_log(project_id, created_at DESC);
      `);
    },
  },
  {
    version: 19,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS loop_events (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  TEXT NOT NULL,
          run_id      TEXT NOT NULL,
          step        INTEGER NOT NULL,
          from_phase  TEXT,
          to_phase    TEXT NOT NULL,
          reason      TEXT,
          budget_used INTEGER,
          budget_limit INTEGER,
          payload     TEXT,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_loop_events_run
          ON loop_events(run_id, id);
      `);
    },
  },
  {
    version: 20,
    up(db) {
      ensureColumn(db, 'clarifications', 'kind', 'TEXT');
      ensureColumn(db, 'clarifications', 'answered_choice', 'TEXT');
      ensureColumn(db, 'clarifications', 'was_default', 'INTEGER DEFAULT 0');
      ensureColumn(db, 'runs', 'assumption', 'TEXT');
    },
  },
  {
    version: 21,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_messages (
          id          TEXT PRIMARY KEY,
          run_id      TEXT NOT NULL,
          trace_id    TEXT NOT NULL,
          from_agent  TEXT NOT NULL,
          to_agent    TEXT NOT NULL,
          kind        TEXT NOT NULL,
          intent      TEXT NOT NULL,
          payload     TEXT NOT NULL,
          evidence    TEXT,
          confidence  REAL,
          taint       TEXT NOT NULL DEFAULT 'trusted',
          provenance  TEXT,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_messages_run
          ON agent_messages(run_id, created_at);
        CREATE TABLE IF NOT EXISTS agent_blackboard (
          run_id     TEXT NOT NULL,
          key        TEXT NOT NULL,
          value      TEXT NOT NULL,
          version    INTEGER NOT NULL DEFAULT 1,
          updated_by TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, key)
        );
      `);
    },
  },
  {
    version: 22,
    up(db) {
      ensureColumn(db, 'jobs', 'verify_spec', 'TEXT');
    },
  },
  {
    version: 23,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_log (
          seq         INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  TEXT NOT NULL,
          action      TEXT NOT NULL,
          payload     TEXT,
          prev_hash   TEXT,
          hash        TEXT NOT NULL,
          created_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_project
          ON audit_log(project_id, seq);
      `);
    },
  },
  {
    version: 24,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_conflicts (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id  TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id   TEXT NOT NULL,
          local_hash  TEXT,
          remote_hash TEXT,
          reason      TEXT,
          created_at  INTEGER NOT NULL,
          resolved_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_sync_conflicts_project
          ON sync_conflicts(project_id, resolved_at, id);
      `);
    },
  },
  {
    version: 25,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_tombstones (
          project_id  TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id   TEXT NOT NULL,
          deleted_at  INTEGER NOT NULL,
          device_id   TEXT,
          PRIMARY KEY (project_id, entity_type, entity_id)
        );
        CREATE TABLE IF NOT EXISTS sync_devices (
          project_id  TEXT NOT NULL,
          device_id   TEXT NOT NULL,
          status      TEXT NOT NULL DEFAULT 'active',
          created_at  INTEGER NOT NULL,
          revoked_at  INTEGER,
          PRIMARY KEY (project_id, device_id)
        );
      `);
    },
  },
  {
    version: 26,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS sync_transfers (
          id           TEXT PRIMARY KEY,
          project_id   TEXT NOT NULL,
          kind         TEXT NOT NULL,
          filename     TEXT,
          total_size   INTEGER NOT NULL,
          chunk_size   INTEGER NOT NULL,
          total_chunks INTEGER NOT NULL,
          hash         TEXT,
          status       TEXT NOT NULL DEFAULT 'pending',
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sync_transfer_chunks (
          transfer_id TEXT NOT NULL,
          chunk_index INTEGER NOT NULL,
          data        BLOB NOT NULL,
          hash        TEXT NOT NULL,
          created_at  INTEGER NOT NULL,
          PRIMARY KEY (transfer_id, chunk_index)
        );
      `);
    },
  },
  {
    version: 27,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dock_sessions (
          id           TEXT PRIMARY KEY,
          project_id   TEXT NOT NULL,
          kind         TEXT NOT NULL,
          name         TEXT NOT NULL,
          endpoint     TEXT,
          identity     TEXT,
          trust        TEXT NOT NULL DEFAULT 'unverified',
          status       TEXT NOT NULL DEFAULT 'discovered',
          contract     TEXT,
          capabilities TEXT,
          scopes       TEXT,
          token_hash   TEXT,
          last_error   TEXT,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL,
          authorized_at INTEGER,
          expires_at   INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_dock_sessions_project
          ON dock_sessions(project_id, status, updated_at DESC);
      `);
    },
  },
  {
    version: 28,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS evolution_proposals (
          id            TEXT PRIMARY KEY,
          project_id    TEXT NOT NULL,
          kind          TEXT NOT NULL,
          risk          TEXT NOT NULL,
          status        TEXT NOT NULL DEFAULT 'proposed',
          title         TEXT NOT NULL,
          source_samples TEXT NOT NULL,
          diff          TEXT NOT NULL,
          evaluation    TEXT,
          metrics       TEXT,
          artifact      TEXT,
          version       INTEGER NOT NULL DEFAULT 1,
          error         TEXT,
          created_at    INTEGER NOT NULL,
          updated_at    INTEGER NOT NULL,
          approved_at   INTEGER,
          deployed_at   INTEGER,
          rolled_back_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_evolution_project
          ON evolution_proposals(project_id, status, updated_at DESC);
      `);
    },
  },
  {
    version: 29,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS todos (
          id           TEXT PRIMARY KEY,
          project_id   TEXT NOT NULL,
          title        TEXT NOT NULL,
          notes        TEXT,
          status       TEXT NOT NULL DEFAULT 'open',
          priority     INTEGER NOT NULL DEFAULT 1,
          due_at       INTEGER,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL,
          completed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_todos_project
          ON todos(project_id, status, due_at);
        CREATE TABLE IF NOT EXISTS reminders (
          id           TEXT PRIMARY KEY,
          project_id   TEXT NOT NULL,
          todo_id      TEXT,
          title        TEXT NOT NULL,
          due_at       INTEGER NOT NULL,
          status       TEXT NOT NULL DEFAULT 'pending',
          notified_at  INTEGER,
          created_at   INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reminders_due
          ON reminders(project_id, status, due_at);
      `);
    },
  },
  {
    version: 30,
    up(db) {
      ensureColumn(db, 'jobs', 'state_version', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'todos', 'state_version', 'INTEGER NOT NULL DEFAULT 1');
      ensureColumn(db, 'tool_calls', 'state_version', 'INTEGER NOT NULL DEFAULT 1');
    },
  },
  {
    version: 31,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS documents (
          id                    TEXT PRIMARY KEY,
          project_id            TEXT NOT NULL,
          rel_path              TEXT NOT NULL,
          kind                  TEXT NOT NULL DEFAULT 'other',
          current_version_id    TEXT,
          current_version_number INTEGER NOT NULL DEFAULT 0,
          current_hash          TEXT NOT NULL,
          size                  INTEGER NOT NULL,
          mtime                 INTEGER NOT NULL,
          status                TEXT NOT NULL DEFAULT 'active',
          created_at            INTEGER NOT NULL,
          updated_at            INTEGER NOT NULL,
          UNIQUE(project_id, rel_path)
        );
        CREATE INDEX IF NOT EXISTS idx_documents_project_status
          ON documents(project_id, status, rel_path);

        CREATE TABLE IF NOT EXISTS document_path_history (
          id          TEXT PRIMARY KEY,
          document_id TEXT NOT NULL,
          rel_path    TEXT NOT NULL,
          from_at     INTEGER NOT NULL,
          to_at       INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_document_path_history_doc
          ON document_path_history(document_id, from_at);

        CREATE TABLE IF NOT EXISTS document_versions (
          id                TEXT PRIMARY KEY,
          document_id       TEXT NOT NULL,
          version_number    INTEGER NOT NULL,
          parent_version_id TEXT,
          content_hash      TEXT NOT NULL,
          bytes             INTEGER NOT NULL,
          encoding          TEXT,
          bom               INTEGER NOT NULL DEFAULT 0,
          line_ending       TEXT,
          final_newline     INTEGER,
          format_json       TEXT,
          snapshot_path     TEXT,
          source            TEXT NOT NULL,
          created_at        INTEGER NOT NULL,
          UNIQUE(document_id, version_number)
        );
        CREATE INDEX IF NOT EXISTS idx_document_versions_doc
          ON document_versions(document_id, version_number DESC);

        CREATE TABLE IF NOT EXISTS document_sessions (
          id              TEXT PRIMARY KEY,
          document_id     TEXT NOT NULL,
          base_version_id TEXT NOT NULL,
          mode            TEXT NOT NULL DEFAULT 'read',
          dirty           INTEGER NOT NULL DEFAULT 0,
          created_at      INTEGER NOT NULL,
          updated_at      INTEGER NOT NULL,
          closed_at       INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_document_sessions_doc
          ON document_sessions(document_id, closed_at);
      `);
    },
  },
  {
    version: 32,
    up(db) {
      ensureColumn(db, 'document_sessions', 'initial_version_id', 'TEXT');
      ensureColumn(db, 'document_sessions', 'history_cursor', 'INTEGER NOT NULL DEFAULT 0');
      db.exec(`
        CREATE TABLE IF NOT EXISTS document_session_history (
          id             TEXT PRIMARY KEY,
          session_id     TEXT NOT NULL,
          seq            INTEGER NOT NULL,
          content_hash   TEXT NOT NULL,
          bytes          INTEGER NOT NULL,
          snapshot_path  TEXT,
          created_at     INTEGER NOT NULL,
          UNIQUE(session_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_document_session_history_session
          ON document_session_history(session_id, seq);

        CREATE TABLE IF NOT EXISTS document_save_receipts (
          id             TEXT PRIMARY KEY,
          session_id     TEXT NOT NULL,
          document_id    TEXT NOT NULL,
          version_id     TEXT NOT NULL,
          content_hash   TEXT NOT NULL,
          bytes          INTEGER NOT NULL,
          status         TEXT NOT NULL,
          created_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_document_save_receipts_doc
          ON document_save_receipts(document_id, created_at DESC);
      `);
    },
  },
  {
    version: 33,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS edit_proposals (
          id                  TEXT PRIMARY KEY,
          task_id             TEXT,
          work_package_id     TEXT,
          document_id         TEXT NOT NULL,
          session_id          TEXT NOT NULL,
          base_version_id     TEXT NOT NULL,
          base_content_hash   TEXT NOT NULL,
          rationale           TEXT NOT NULL,
          evidence_refs       TEXT,
          verification_plan   TEXT,
          proposal_hash       TEXT NOT NULL,
          status              TEXT NOT NULL DEFAULT 'proposed',
          created_by          TEXT NOT NULL,
          run_id              TEXT,
          created_at          INTEGER NOT NULL,
          expires_at          INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_edit_proposals_doc
          ON edit_proposals(document_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS edit_operations (
          id              TEXT PRIMARY KEY,
          proposal_id     TEXT NOT NULL,
          op_index        INTEGER NOT NULL,
          op              TEXT NOT NULL,
          target          TEXT,
          before_value    TEXT,
          after_value     TEXT,
          metadata        TEXT,
          review_status   TEXT NOT NULL DEFAULT 'pending',
          reviewed_by     TEXT,
          reviewed_at     INTEGER,
          UNIQUE(proposal_id, op_index)
        );
        CREATE INDEX IF NOT EXISTS idx_edit_operations_proposal
          ON edit_operations(proposal_id, op_index);

        CREATE TABLE IF NOT EXISTS edit_transactions (
          id                    TEXT PRIMARY KEY,
          proposal_id           TEXT NOT NULL,
          document_id           TEXT NOT NULL,
          session_id            TEXT NOT NULL,
          base_version_id       TEXT NOT NULL,
          base_content_hash     TEXT NOT NULL,
          accepted_operations   TEXT NOT NULL,
          working_content_hash  TEXT NOT NULL,
          working_snapshot_path TEXT NOT NULL,
          status                TEXT NOT NULL,
          verification          TEXT,
          saved_version_id      TEXT,
          idempotency_key       TEXT UNIQUE,
          error                 TEXT,
          created_at            INTEGER NOT NULL,
          applied_at            INTEGER,
          verified_at           INTEGER,
          saved_at              INTEGER,
          UNIQUE(proposal_id)
        );
        CREATE INDEX IF NOT EXISTS idx_edit_transactions_doc
          ON edit_transactions(document_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS edit_verifications (
          id            TEXT PRIMARY KEY,
          transaction_id TEXT NOT NULL,
          status        TEXT NOT NULL,
          evidence      TEXT,
          verified_by   TEXT NOT NULL,
          created_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_edit_verifications_tx
          ON edit_verifications(transaction_id, created_at DESC);
      `);
    },
  },
  {
    version: 34,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS edit_review_acceptances (
          id                       TEXT PRIMARY KEY,
          proposal_id              TEXT NOT NULL,
          proposal_hash            TEXT NOT NULL,
          accepted_operations      TEXT NOT NULL,
          accepted_operations_hash TEXT NOT NULL,
          reviewer_identity        TEXT NOT NULL,
          device_id                TEXT,
          created_at               INTEGER NOT NULL,
          supersedes_acceptance_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_edit_review_acceptances_proposal
          ON edit_review_acceptances(proposal_id, created_at DESC);

        CREATE TRIGGER IF NOT EXISTS edit_review_acceptances_no_update
        BEFORE UPDATE ON edit_review_acceptances
        BEGIN
          SELECT RAISE(ABORT, 'edit_review_acceptances is append-only');
        END;

        CREATE TRIGGER IF NOT EXISTS edit_review_acceptances_no_delete
        BEFORE DELETE ON edit_review_acceptances
        BEGIN
          SELECT RAISE(ABORT, 'edit_review_acceptances is append-only');
        END;

        CREATE TABLE IF NOT EXISTS execution_approvals (
          id                     TEXT PRIMARY KEY,
          project_id             TEXT NOT NULL,
          kind                   TEXT NOT NULL,
          tool_name              TEXT NOT NULL,
          proposal_id            TEXT,
          transaction_id         TEXT,
          review_acceptance_id   TEXT,
          proposal_hash          TEXT,
          accepted_operations_hash TEXT,
          expected_version_id    TEXT,
          content_hash           TEXT,
          identity               TEXT NOT NULL,
          device_id              TEXT,
          token_hash             TEXT NOT NULL,
          issued_at              INTEGER NOT NULL,
          expires_at             INTEGER NOT NULL,
          used_at                INTEGER,
          used_call_id           TEXT,
          revoked_at             INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_execution_approvals_project
          ON execution_approvals(project_id, kind, issued_at DESC);
        CREATE INDEX IF NOT EXISTS idx_execution_approvals_proposal
          ON execution_approvals(proposal_id);
        CREATE INDEX IF NOT EXISTS idx_execution_approvals_transaction
          ON execution_approvals(transaction_id);
      `);
      ensureColumn(db, 'edit_transactions', 'apply_approval_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'save_approval_id', 'TEXT');
    },
  },
  {
    version: 35,
    up(db) {
      ensureColumn(db, 'edit_transactions', 'apply_tool_call_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'save_tool_call_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'target_path', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'save_intent_created_at', 'INTEGER');
      ensureColumn(db, 'document_save_receipts', 'transaction_id', 'TEXT');

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_save_receipt_transaction_success
        ON document_save_receipts(transaction_id)
        WHERE transaction_id IS NOT NULL AND status = 'saved';

        CREATE TRIGGER IF NOT EXISTS edit_transactions_status_insert
        BEFORE INSERT ON edit_transactions
        WHEN NEW.status NOT IN ('preparing', 'applied', 'failed', 'recovery_required')
        BEGIN
          SELECT RAISE(ABORT, 'invalid edit_transaction initial status');
        END;

        CREATE TRIGGER IF NOT EXISTS edit_transactions_status_update
        BEFORE UPDATE OF status ON edit_transactions
        WHEN NEW.status NOT IN (
          'preparing', 'applied', 'failed', 'recovery_required',
          'verified', 'verify_failed', 'saving', 'saved', 'save_failed'
        ) OR NOT (
          NEW.status = OLD.status
          OR (OLD.status = 'preparing' AND NEW.status IN ('applied', 'failed', 'recovery_required'))
          OR (OLD.status = 'applied' AND NEW.status IN ('verified', 'verify_failed', 'failed', 'recovery_required'))
          OR (OLD.status = 'verify_failed' AND NEW.status IN ('failed', 'recovery_required'))
          OR (OLD.status = 'verified' AND NEW.status IN ('saving', 'failed', 'recovery_required'))
          OR (OLD.status = 'saving' AND NEW.status IN ('saved', 'save_failed', 'verified', 'failed', 'recovery_required'))
          OR (OLD.status = 'save_failed' AND NEW.status IN ('saving', 'saved', 'verified', 'failed', 'recovery_required'))
        )
        BEGIN
          SELECT RAISE(ABORT, 'invalid edit_transaction status transition');
        END;
      `);
    },
  },
  {
    // C3.0: cross-process recovery ownership. The lease is project-scoped;
    // claims fence individual transactions so a stale owner cannot commit
    // after another process has taken over.
    version: 36,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS recovery_leases (
          project_id    TEXT PRIMARY KEY,
          owner_id      TEXT NOT NULL,
          fencing_token INTEGER NOT NULL,
          acquired_at   INTEGER NOT NULL,
          expires_at    INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS recovery_claims (
          transaction_id TEXT PRIMARY KEY,
          owner_id       TEXT NOT NULL,
          fencing_token  INTEGER NOT NULL,
          expires_at     INTEGER NOT NULL
        );
      `);
    },
  },
  {
    // C3.1: file object identity. Path, file object identity, content hash and
    // business version stay separate. Columns are nullable for historical rows
    // and for `hash-only` filesystems.
    version: 37,
    up(db) {
      ensureColumn(db, 'edit_proposals', 'base_identity_scheme', 'TEXT');
      ensureColumn(db, 'edit_proposals', 'base_volume_id', 'TEXT');
      ensureColumn(db, 'edit_proposals', 'base_file_id', 'TEXT');
      ensureColumn(db, 'edit_proposals', 'base_identity_hash', 'TEXT');
      ensureColumn(db, 'edit_proposals', 'identity_support', 'TEXT');

      ensureColumn(db, 'edit_review_acceptances', 'base_identity_hash', 'TEXT');
      ensureColumn(db, 'edit_review_acceptances', 'identity_support', 'TEXT');

      ensureColumn(db, 'execution_approvals', 'target_identity_hash', 'TEXT');
      ensureColumn(db, 'execution_approvals', 'identity_support', 'TEXT');

      ensureColumn(db, 'edit_transactions', 'base_identity_scheme', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'base_volume_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'base_file_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'base_identity_hash', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'identity_support', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'displaced_identity_scheme', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'displaced_volume_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'displaced_file_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'displaced_content_hash', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'displaced_path', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'result_identity_scheme', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'result_volume_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'result_file_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'result_content_hash', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'backup_evidence', 'TEXT');

      ensureColumn(db, 'document_save_receipts', 'identity_support', 'TEXT');
      ensureColumn(db, 'document_save_receipts', 'backup_evidence', 'TEXT');
      ensureColumn(db, 'document_save_receipts', 'base_identity_hash', 'TEXT');
      ensureColumn(db, 'document_save_receipts', 'displaced_identity_hash', 'TEXT');
      ensureColumn(db, 'document_save_receipts', 'result_identity_hash', 'TEXT');

      db.exec(`
        CREATE TABLE IF NOT EXISTS file_save_backups (
          id             TEXT PRIMARY KEY,
          transaction_id TEXT NOT NULL,
          document_id    TEXT NOT NULL,
          content_hash   TEXT NOT NULL,
          evidence       TEXT NOT NULL,
          source_scheme  TEXT,
          source_file_id TEXT,
          backup_path    TEXT NOT NULL,
          bytes          INTEGER NOT NULL,
          created_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_file_save_backups_transaction
          ON file_save_backups(transaction_id);
      `);
    },
  },
  {
    // C3.1.2: content-verified backup evidence with explicit lifecycle and
    // failure reasons. Only one ready backup per transaction.
    version: 38,
    up(db) {
      ensureColumn(db, 'file_save_backups', 'status', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'failure_reason', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'base_identity_hash', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'base_content_hash', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'backup_hash', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'updated_at', 'INTEGER');

      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_file_save_backups_ready
        ON file_save_backups(transaction_id)
        WHERE status = 'ready';
      `);
    },
  },
  {
    // C3.1.2 follow-up: base size binding, directory fsync evidence, and
    // crash-orphan backup adoption.
    version: 39,
    up(db) {
      ensureColumn(db, 'edit_proposals', 'base_size', 'INTEGER');
      ensureColumn(db, 'edit_transactions', 'base_size', 'INTEGER');
      ensureColumn(db, 'file_save_backups', 'dir_fsync', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'dir_fsync_error', 'TEXT');
      ensureColumn(db, 'file_save_backups', 'recovered', 'INTEGER DEFAULT 0');
    },
  },
  {
    // C3.1.4: persist temp object evidence before placement so crash recovery
    // can attribute the final target to this transaction, not just by hash.
    version: 40,
    up(db) {
      ensureColumn(db, 'edit_transactions', 'temp_path', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'temp_identity_scheme', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'temp_volume_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'temp_file_id', 'TEXT');
      ensureColumn(db, 'edit_transactions', 'temp_content_hash', 'TEXT');
    },
  },
  {
    // C3.1.4: a transaction may create at most one document version, even if
    // recovery runs after a partial database write.
    version: 41,
    up(db) {
      ensureColumn(db, 'document_versions', 'transaction_id', 'TEXT');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_document_versions_transaction
        ON document_versions(transaction_id)
        WHERE transaction_id IS NOT NULL;
      `);
    },
  },
  {
    // M5.3-B B2.1: durable waiting_approval facts and process identity.
    // project_execution_controls is schema-only here; Kill Switch logic is B4.
    version: 42,
    up(db) {
      ensureColumn(db, 'agent_runs', 'process_instance_id', 'TEXT');
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_run_waits (
          id                  TEXT PRIMARY KEY,
          project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          run_id              TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          status              TEXT NOT NULL CHECK(status IN ('pending','approved','denied','canceled','expired')),
          tool                TEXT NOT NULL,
          tool_version        TEXT,
          model_call_id       TEXT NOT NULL,
          args_hash           TEXT NOT NULL,
          approval_kind       TEXT NOT NULL CHECK(approval_kind IN ('apply','save')),
          proposal_id         TEXT,
          transaction_id      TEXT,
          review_acceptance_id TEXT,
          approval_id         TEXT,
          identity            TEXT NOT NULL,
          device_id           TEXT,
          conversation_json   TEXT NOT NULL,
          counters_json       TEXT NOT NULL,
          control_generation  INTEGER NOT NULL DEFAULT 0,
          created_at          INTEGER NOT NULL,
          expires_at          INTEGER NOT NULL,
          resolved_at         INTEGER,
          resolution          TEXT,
          resolved_by         TEXT,
          error               TEXT,
          process_instance_id TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_run_waits_pending
          ON agent_run_waits(run_id)
          WHERE status = 'pending';
        CREATE INDEX IF NOT EXISTS idx_agent_run_waits_project_status
          ON agent_run_waits(project_id, status, created_at);

        CREATE TABLE IF NOT EXISTS project_execution_controls (
          project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
          blocked    INTEGER NOT NULL DEFAULT 0 CHECK(blocked IN (0,1)),
          reason     TEXT,
          generation INTEGER NOT NULL DEFAULT 0,
          changed_at INTEGER NOT NULL,
          changed_by TEXT NOT NULL
        );
      `);
    },
  },
  {
    // M5.3-B B2.2.4: one execution claim per resumed original call.
    // This is evidence/idempotency state, not a file transaction.
    version: 43,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_run_executions (
          id                  TEXT PRIMARY KEY,
          project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          run_id              TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          wait_id             TEXT NOT NULL REFERENCES agent_run_waits(id) ON DELETE CASCADE,
          model_call_id       TEXT NOT NULL,
          tool                TEXT NOT NULL,
          args_hash           TEXT NOT NULL,
          approval_id         TEXT,
          status              TEXT NOT NULL CHECK(status IN ('claimed','started','settled','unknown','recovery_required','canceled')),
          transaction_id      TEXT,
          evidence_json       TEXT,
          process_instance_id TEXT NOT NULL,
          created_at          INTEGER NOT NULL,
          updated_at          INTEGER NOT NULL,
          error               TEXT,
          UNIQUE(run_id, model_call_id),
          UNIQUE(wait_id)
        );
        CREATE INDEX IF NOT EXISTS idx_agent_run_executions_project_status
          ON agent_run_executions(project_id, status, updated_at);
      `);
    },
  },
  {
    // M5.3-B B4.1: Kill Switch lifecycle evidence on project execution
    // controls. blocked/generation/changed_* already exist from migration 42.
    version: 44,
    up(db) {
      ensureColumn(db, 'project_execution_controls', 'kill_started_at', 'INTEGER');
      ensureColumn(db, 'project_execution_controls', 'kill_completed_at', 'INTEGER');
    },
  },
  {
    // M5.3-B B4.2: approvals bind the project execution generation so an
    // approval issued before a Kill cannot be consumed after a later unblock.
    version: 45,
    up(db) {
      ensureColumn(
        db,
        'execution_approvals',
        'control_generation',
        'INTEGER NOT NULL DEFAULT 0',
      );
    },
  },
  {
    // M5.3-B B4.3: session lifecycle ownership and durable cleanup tasks.
    // Closing a session is database-only; it must never touch a C3.1 file
    // transaction that is still executing or awaiting recovery.
    version: 46,
    up(db) {
      ensureColumn(db, 'document_sessions', 'run_id', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_document_sessions_run
          ON document_sessions(run_id);

        CREATE TABLE IF NOT EXISTS session_cleanup_tasks (
          id          TEXT PRIMARY KEY,
          project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          session_id  TEXT NOT NULL,
          document_id TEXT,
          run_id      TEXT,
          wait_id     TEXT,
          reason      TEXT NOT NULL,
          status      TEXT NOT NULL CHECK(status IN ('pending','deferred','closed','failed')),
          attempts    INTEGER NOT NULL DEFAULT 0,
          detail      TEXT,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL,
          closed_at   INTEGER,
          UNIQUE(project_id, session_id)
        );
        CREATE INDEX IF NOT EXISTS idx_session_cleanup_status
          ON session_cleanup_tasks(project_id, status, updated_at);
      `);
    },
  },
  {
    // M5.3-B B4.4: durable boot recovery gate. A process must not execute
    // until startup recovery has explicitly succeeded.
    version: 47,
    up(db) {
      ensureColumn(db, 'project_execution_controls', 'boot_recovery_status', "TEXT NOT NULL DEFAULT 'idle'");
      ensureColumn(db, 'project_execution_controls', 'boot_recovery_started_at', 'INTEGER');
      ensureColumn(db, 'project_execution_controls', 'boot_recovery_finished_at', 'INTEGER');
      ensureColumn(db, 'project_execution_controls', 'boot_recovery_process_id', 'TEXT');
      ensureColumn(db, 'project_execution_controls', 'boot_recovery_failures', 'TEXT');
    },
  },
  {
    // INT-F04.1: async Agent tool runs and durable operation idempotency.
    // These are projections/indexes over the existing B2/B3/C3.1 facts.
    version: 48,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_tool_runs (
          id          TEXT PRIMARY KEY,
          project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          agent_run_id TEXT,
          identity    TEXT NOT NULL,
          device_id   TEXT,
          status      TEXT NOT NULL CHECK(status IN (
            'queued','running','waiting_approval','done','partial','failed',
            'denied','canceled','expired','unknown','recovery_required'
          )),
          result_json TEXT,
          cleanup_json TEXT,
          error       TEXT,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_tool_runs_project_status
          ON agent_tool_runs(project_id, status, updated_at);
        CREATE INDEX IF NOT EXISTS idx_agent_tool_runs_agent_run
          ON agent_tool_runs(agent_run_id);

        CREATE TABLE IF NOT EXISTS agent_tool_operations (
          project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          request_id  TEXT NOT NULL,
          operation   TEXT NOT NULL,
          run_id      TEXT,
          wait_id     TEXT,
          params_hash TEXT NOT NULL,
          status      TEXT NOT NULL CHECK(status IN (
            'in_progress','settled','failed','unknown','recovery_required'
          )),
          result_json TEXT,
          error       TEXT,
          created_at  INTEGER NOT NULL,
          updated_at  INTEGER NOT NULL,
          PRIMARY KEY(project_id, request_id)
        );
        CREATE INDEX IF NOT EXISTS idx_agent_tool_operations_status
          ON agent_tool_operations(project_id, status, updated_at);
      `);
    },
  },
  {
    // INT-F04.2: explicit Apply/Verify origin linkage for the independent Save
    // path. The transaction/proposal themselves remain the authority.
    version: 49,
    up(db) {
      ensureColumn(db, 'agent_tool_runs', 'origin_run_id', 'TEXT');
      ensureColumn(db, 'agent_tool_runs', 'proposal_id', 'TEXT');
      ensureColumn(db, 'agent_tool_runs', 'transaction_id', 'TEXT');
    },
  },
  {
    // M5: lightweight symbol / call-site evidence. These tables only hold
    // relationships written in source; they are rebuilt with the file index.
    version: 50,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS code_symbols (
          id          TEXT PRIMARY KEY,
          file_id     TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          name        TEXT NOT NULL,
          kind        TEXT NOT NULL,
          owner       TEXT,
          line        INTEGER NOT NULL,
          end_line    INTEGER,
          params      TEXT,
          returns     TEXT,
          source_kind TEXT NOT NULL DEFAULT 'production'
        );
        CREATE INDEX IF NOT EXISTS idx_code_symbols_name ON code_symbols(name);
        CREATE INDEX IF NOT EXISTS idx_code_symbols_file ON code_symbols(file_id);

        CREATE TABLE IF NOT EXISTS code_calls (
          id            TEXT PRIMARY KEY,
          file_id       TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          caller        TEXT NOT NULL,
          caller_kind   TEXT,
          callee        TEXT NOT NULL,
          receiver      TEXT,
          receiver_type TEXT,
          args          TEXT,
          line          INTEGER NOT NULL,
          source_kind   TEXT NOT NULL DEFAULT 'production'
        );
        CREATE INDEX IF NOT EXISTS idx_code_calls_callee ON code_calls(callee);
        CREATE INDEX IF NOT EXISTS idx_code_calls_caller ON code_calls(caller);
        CREATE INDEX IF NOT EXISTS idx_code_calls_file ON code_calls(file_id);

        CREATE TABLE IF NOT EXISTS code_imports (
          id            TEXT PRIMARY KEY,
          file_id       TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
          local_name    TEXT NOT NULL,
          imported_name TEXT NOT NULL,
          module_path   TEXT NOT NULL,
          line          INTEGER NOT NULL,
          source_kind   TEXT NOT NULL DEFAULT 'production'
        );
        CREATE INDEX IF NOT EXISTS idx_code_imports_module ON code_imports(module_path);
        CREATE INDEX IF NOT EXISTS idx_code_imports_file ON code_imports(file_id);
      `);
    },
  },
  {
    // M5 impact analysis: keep the owning class next to a method call so
    // indirect traversal does not confuse `create` / `run` across modules.
    version: 51,
    up(db) {
      ensureColumn(db, 'code_calls', 'caller_owner', 'TEXT');
    },
  },
  {
    // M5.6: file-level change proposals. A proposal is a review artifact,
    // never an execution grant; approving it does not write project files.
    version: 52,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS change_proposals (
          id            TEXT PRIMARY KEY,
          project_id    TEXT NOT NULL,
          goal          TEXT NOT NULL,
          target_file   TEXT,
          status        TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'reviewed', 'approved', 'rejected')),
          proposal_json TEXT NOT NULL,
          created_at    INTEGER NOT NULL,
          updated_at    INTEGER NOT NULL,
          reviewed_at   INTEGER,
          decided_at    INTEGER,
          decision_note TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_change_proposals_project
          ON change_proposals(project_id, updated_at DESC);
      `);
    },
  },
  {
    // M5.6 candidate diffs are immutable versions. A candidate is generated
    // against a reviewed proposal and never applied to the project.
    version: 53,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS change_proposal_candidates (
          id             TEXT PRIMARY KEY,
          proposal_id    TEXT NOT NULL,
          project_id     TEXT NOT NULL,
          version        INTEGER NOT NULL,
          status         TEXT NOT NULL
            CHECK (status IN ('generated', 'validated', 'out_of_scope', 'failed')),
          source         TEXT NOT NULL,
          candidate_json TEXT NOT NULL,
          created_at     INTEGER NOT NULL,
          UNIQUE(proposal_id, version)
        );
        CREATE INDEX IF NOT EXISTS idx_change_candidates_proposal
          ON change_proposal_candidates(proposal_id, version DESC);
      `);
    },
  },
  {
    // P2-3: separate content type from evidence strength, and preserve the
    // originating Run alongside the existing chunk source reference.
    version: 54,
    up(db) {
      ensureColumn(db, 'memories', 'evidence_status', "TEXT NOT NULL DEFAULT 'uncertain'");
      ensureColumn(db, 'memory_sources', 'source_run_id', 'TEXT');
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_memory_sources_run
          ON memory_sources(source_run_id);
      `);
    },
  },
  {
    // D1-1: DOCX blocks need stable anchors independent of line/page numbers.
    version: 55,
    up(db) {
      ensureColumn(db, 'chunks', 'anchor', 'TEXT');
      ensureColumn(db, 'chunks', 'block_kind', 'TEXT');
      ensureColumn(db, 'chunks', 'heading_path', 'TEXT');
    },
  },
  {
    // D1-2: partial parse status must be visible to retrieval/context/verifier.
    version: 56,
    up(db) {
      ensureColumn(db, 'files', 'index_warnings', 'TEXT');
    },
  },
  {
    // P0: durable tool observations, post-run user acceptance, and a canonical
    // tool-path outcome. Additive only; existing run rows stay valid.
    version: 57,
    up(db) {
      ensureColumn(db, 'agent_runs', 'outcome', 'TEXT');
      ensureColumn(db, 'agent_runs', 'verification', 'TEXT');
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_tool_observations (
          id            TEXT PRIMARY KEY,
          project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          agent_run_id  TEXT NOT NULL,
          tool_call_id  TEXT,
          tool          TEXT NOT NULL,
          status        TEXT NOT NULL,
          summary       TEXT,
          content_json  TEXT,
          content_hash  TEXT,
          content_bytes INTEGER NOT NULL DEFAULT 0,
          truncated     INTEGER NOT NULL DEFAULT 0,
          taint         TEXT,
          artifact_ref  TEXT,
          created_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_obs_run
          ON agent_tool_observations(project_id, agent_run_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_obs_tool_call
          ON agent_tool_observations(tool_call_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_obs_once
          ON agent_tool_observations(project_id, tool_call_id)
          WHERE tool_call_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS agent_run_acceptances (
          id                TEXT PRIMARY KEY,
          project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          agent_run_id      TEXT NOT NULL,
          agent_tool_run_id TEXT,
          decision          TEXT NOT NULL CHECK(decision IN ('accepted','rejected')),
          reviewer_identity TEXT NOT NULL,
          device_id         TEXT,
          note              TEXT,
          evidence_refs     TEXT,
          idempotency_key   TEXT,
          created_at        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_run_acceptances
          ON agent_run_acceptances(project_id, agent_run_id, created_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_run_acceptance_idem
          ON agent_run_acceptances(project_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL;

        CREATE TRIGGER IF NOT EXISTS agent_run_acceptances_no_update
        BEFORE UPDATE ON agent_run_acceptances
        BEGIN
          SELECT RAISE(ABORT, 'agent_run_acceptances is append-only');
        END;
        CREATE TRIGGER IF NOT EXISTS agent_run_acceptances_no_delete
        BEFORE DELETE ON agent_run_acceptances
        BEGIN
          SELECT RAISE(ABORT, 'agent_run_acceptances is append-only');
        END;
      `);
    },
  },
  {
    // P0 review: technical verification is independent from user acceptance.
    version: 58,
    up(db) {
      ensureColumn(db, 'agent_runs', 'technical_verification', 'TEXT');
    },
  },
  {
    // P0 review: idempotent acceptance retries must not duplicate outbox rows.
    version: 59,
    up(db) {
      ensureColumn(db, 'outbox_events', 'dedupe_key', 'TEXT');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_dedupe
          ON outbox_events(project_id, dedupe_key)
          WHERE dedupe_key IS NOT NULL;
      `);
    },
  },
  {
    // P0 review: outbox is at-least-once; side-effecting subscribers dedupe by
    // (consumer, event_key) instead of assuming exactly-once delivery.
    version: 60,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bus_event_consumptions (
          project_id TEXT NOT NULL,
          consumer   TEXT NOT NULL,
          event_key  TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, consumer, event_key)
        );
      `);
    },
  },
  {
    // P1: minimal experience domain tables (Episode → Experience → Claims).
    version: 61,
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS experience_episodes (
          id                    TEXT PRIMARY KEY,
          project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          agent_run_id          TEXT NOT NULL,
          agent_tool_run_id     TEXT,
          task                  TEXT,
          initial_intent        TEXT,
          final_outcome         TEXT,
          outcome_status        TEXT NOT NULL,
          events_json           TEXT NOT NULL,
          evidence_refs_json    TEXT NOT NULL,
          reconstruction_status TEXT NOT NULL DEFAULT 'reconstructed',
          started_at            INTEGER,
          completed_at          INTEGER,
          created_at            INTEGER NOT NULL,
          UNIQUE(project_id, agent_run_id)
        );
        CREATE INDEX IF NOT EXISTS idx_exp_episodes_project
          ON experience_episodes(project_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS experiences (
          id                     TEXT PRIMARY KEY,
          project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          type                   TEXT NOT NULL DEFAULT 'atom',
          title                  TEXT NOT NULL,
          summary                TEXT NOT NULL,
          problem_json           TEXT,
          causal_json            TEXT,
          strategy_json          TEXT,
          applicability_json     TEXT,
          exclusions_json        TEXT,
          source_episode_ids_json TEXT,
          scope                  TEXT NOT NULL DEFAULT 'project',
          status                 TEXT NOT NULL DEFAULT 'candidate',
          current_version        INTEGER NOT NULL DEFAULT 1,
          created_at             INTEGER NOT NULL,
          updated_at             INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_experiences_project_status
          ON experiences(project_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS experience_versions (
          id            TEXT PRIMARY KEY,
          experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          version       INTEGER NOT NULL,
          snapshot_json TEXT NOT NULL,
          reason        TEXT,
          created_by    TEXT,
          created_at    INTEGER NOT NULL,
          UNIQUE(experience_id, version)
        );

        CREATE TABLE IF NOT EXISTS experience_claims (
          id            TEXT PRIMARY KEY,
          experience_id TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          version       INTEGER NOT NULL DEFAULT 1,
          claim_type    TEXT NOT NULL,
          statement     TEXT NOT NULL,
          scope_json    TEXT,
          status        TEXT NOT NULL DEFAULT 'proposed',
          confidence    REAL,
          created_at    INTEGER NOT NULL,
          updated_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_exp_claims_experience
          ON experience_claims(experience_id, version);

        CREATE TABLE IF NOT EXISTS experience_evidence (
          id               TEXT PRIMARY KEY,
          claim_id         TEXT REFERENCES experience_claims(id) ON DELETE CASCADE,
          experience_id    TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          source_type      TEXT NOT NULL,
          source_ref       TEXT NOT NULL,
          relation         TEXT NOT NULL DEFAULT 'supports',
          observed_at      INTEGER,
          limitations_json TEXT,
          created_at       INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_exp_evidence_experience
          ON experience_evidence(experience_id, source_ref);

        CREATE TABLE IF NOT EXISTS experience_relations (
          from_id           TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          to_id             TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          relation_type     TEXT NOT NULL,
          reason            TEXT,
          evidence_refs_json TEXT,
          confidence        REAL,
          created_at        INTEGER NOT NULL,
          PRIMARY KEY (from_id, to_id, relation_type)
        );

        CREATE TABLE IF NOT EXISTS experience_usage (
          id                TEXT PRIMARY KEY,
          project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          agent_run_id      TEXT,
          experience_id     TEXT NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
          stage             TEXT NOT NULL,
          retrieved         INTEGER NOT NULL DEFAULT 0,
          presented         INTEGER NOT NULL DEFAULT 0,
          adopted           INTEGER,
          executed          INTEGER,
          outcome           TEXT,
          evidence_refs_json TEXT,
          created_at        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_exp_usage_experience
          ON experience_usage(project_id, experience_id, created_at DESC);

        CREATE VIRTUAL TABLE IF NOT EXISTS experiences_fts USING fts5(
          experience_id UNINDEXED,
          tokens,
          tokenize = 'unicode61'
        );
      `);
    },
  },
  {
    // Experience episodes must preserve the request, answer and model metadata.
    version: 62,
    up(db) {
      ensureColumn(db, 'agent_runs', 'question', 'TEXT');
      ensureColumn(db, 'agent_runs', 'answer', 'TEXT');
      ensureColumn(db, 'agent_runs', 'model', 'TEXT');
      ensureColumn(db, 'agent_runs', 'provider', 'TEXT');
    },
  },
  {
    // Unify the two P1 experience schemas into one versioned, immutable domain.
    version: 63,
    up(db) {
      unifyExperienceSchema(db);
    },
  },

  {
    // Root Workflow identity and immutable settlement / learning package.
    version: 64,
    up(db) {
      ensureColumn(db, 'agent_runs', 'workflow_id', 'TEXT');
      ensureColumn(db, 'agent_tool_runs', 'workflow_id', 'TEXT');
      db.exec(`
        CREATE TABLE IF NOT EXISTS root_workflows (
          id                    TEXT PRIMARY KEY,
          project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          workflow_type         TEXT NOT NULL DEFAULT 'agent',
          status                TEXT NOT NULL DEFAULT 'open'
            CHECK(status IN ('open','settled','canceled','abandoned')),
          root_agent_run_id     TEXT,
          root_agent_tool_run_id TEXT,
          final_outcome         TEXT,
          metadata_json         TEXT NOT NULL DEFAULT '{}',
          created_at            INTEGER NOT NULL,
          updated_at            INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_root_workflows_project_status
          ON root_workflows(project_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS workflow_settlements (
          id                TEXT PRIMARY KEY,
          project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          workflow_id       TEXT NOT NULL REFERENCES root_workflows(id),
          version           INTEGER NOT NULL,
          trigger           TEXT NOT NULL,
          outcome           TEXT NOT NULL
            CHECK(outcome IN ('success','partial_success','failed','blocked','unverified','overturned')),
          learning_ready    INTEGER NOT NULL CHECK(learning_ready IN (0,1)),
          positive_learning_ready INTEGER NOT NULL DEFAULT 0
            CHECK(positive_learning_ready IN (0,1)),
          readiness_json    TEXT NOT NULL,
          evidence_view_json TEXT NOT NULL,
          package_json      TEXT NOT NULL,
          package_hash      TEXT NOT NULL,
          created_at        INTEGER NOT NULL,
          UNIQUE(project_id, workflow_id, version),
          UNIQUE(project_id, workflow_id, package_hash)
        );
        CREATE INDEX IF NOT EXISTS idx_workflow_settlements_latest
          ON workflow_settlements(project_id, workflow_id, version DESC);

        CREATE TRIGGER IF NOT EXISTS workflow_settlements_no_update
        BEFORE UPDATE ON workflow_settlements
        BEGIN
          SELECT RAISE(ABORT, 'workflow_settlements are immutable');
        END;
        CREATE TRIGGER IF NOT EXISTS workflow_settlements_no_delete
        BEFORE DELETE ON workflow_settlements
        BEGIN
          SELECT RAISE(ABORT, 'workflow_settlements are immutable');
        END;
      `);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_agent_runs_workflow
          ON agent_runs(project_id, workflow_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_agent_tool_runs_workflow
          ON agent_tool_runs(project_id, workflow_id, created_at);
      `);
    },
  },
,
  {
    // Project command Waits use the existing approval/resume authority.
    // Rebuild the child execution table first so the Wait kind constraint can
    // be widened without losing durable execution evidence.
    version: 65,
    up(db) {
      db.exec(`
        CREATE TABLE agent_run_executions_backup AS SELECT * FROM agent_run_executions;
        DROP TABLE agent_run_executions;
        ALTER TABLE agent_run_waits RENAME TO agent_run_waits_legacy;
        CREATE TABLE agent_run_waits (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','canceled','expired')),
          tool TEXT NOT NULL,
          tool_version TEXT,
          model_call_id TEXT NOT NULL,
          args_hash TEXT NOT NULL,
          approval_kind TEXT NOT NULL CHECK(approval_kind IN ('apply','save','exec')),
          proposal_id TEXT,
          transaction_id TEXT,
          command_hash TEXT,
          command_summary TEXT,
          review_acceptance_id TEXT,
          approval_id TEXT,
          identity TEXT NOT NULL,
          device_id TEXT,
          conversation_json TEXT NOT NULL,
          counters_json TEXT NOT NULL,
          control_generation INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          resolved_at INTEGER,
          resolution TEXT,
          resolved_by TEXT,
          error TEXT,
          process_instance_id TEXT NOT NULL
        );
        INSERT INTO agent_run_waits (
          id, project_id, run_id, status, tool, tool_version, model_call_id, args_hash,
          approval_kind, proposal_id, transaction_id, command_hash, command_summary,
          review_acceptance_id, approval_id, identity, device_id, conversation_json,
          counters_json, control_generation, created_at, expires_at, resolved_at,
          resolution, resolved_by, error, process_instance_id
        )
        SELECT id, project_id, run_id, status, tool, tool_version, model_call_id, args_hash,
          approval_kind, proposal_id, transaction_id, NULL, NULL, review_acceptance_id,
          approval_id, identity, device_id, conversation_json, counters_json,
          control_generation, created_at, expires_at, resolved_at, resolution,
          resolved_by, error, process_instance_id
        FROM agent_run_waits_legacy;
        DROP TABLE agent_run_waits_legacy;
        CREATE UNIQUE INDEX idx_agent_run_waits_pending
          ON agent_run_waits(run_id) WHERE status = 'pending';
        CREATE INDEX idx_agent_run_waits_project_status
          ON agent_run_waits(project_id, status, created_at);
        CREATE TABLE agent_run_executions (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          wait_id TEXT NOT NULL REFERENCES agent_run_waits(id) ON DELETE CASCADE,
          model_call_id TEXT NOT NULL,
          tool TEXT NOT NULL,
          args_hash TEXT NOT NULL,
          approval_id TEXT,
          status TEXT NOT NULL CHECK(status IN ('claimed','started','settled','unknown','recovery_required','canceled')),
          transaction_id TEXT,
          evidence_json TEXT,
          process_instance_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          error TEXT,
          UNIQUE(run_id, model_call_id),
          UNIQUE(wait_id)
        );
        INSERT INTO agent_run_executions SELECT * FROM agent_run_executions_backup;
        DROP TABLE agent_run_executions_backup;
        CREATE INDEX idx_agent_run_executions_project_status
          ON agent_run_executions(project_id, status, updated_at);
      `);
    },
  }

];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    )
  `);
  const applied = new Set(
    db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN');
    try {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
        .run(migration.version, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }
}

function schemaVersionOf(db) {
  const table = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  ).get();
  if (!table) return 0;
  return db.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations').get().version;
}

/**
 * A schema upgrade must be recoverable. Before applying pending migrations,
 * take an online snapshot with VACUUM INTO (safe with WAL). A failed upgrade
 * restores that snapshot so the old application can still open the project.
 */
function migrateWithRollback(db, dbPath) {
  const lock = new FileLock(`${dbPath}.migration.lock`);
  const owner = `${process.pid}:${randomUUID()}`;
  lock.acquire(owner, { waitMs: 10_000 });
  try {
    return migrateWithRollbackLocked(db, dbPath);
  } finally {
    lock.release(owner);
  }
}

function migrateWithRollbackLocked(db, dbPath) {
  const previousVersion = schemaVersionOf(db);
  let snapshotPath = null;
  if (previousVersion > 0 && previousVersion < SCHEMA_VERSION) {
    snapshotPath = `${dbPath}.pre-migrate-${previousVersion}-${Date.now()}.db`;
    db.exec(`VACUUM INTO '${snapshotPath.replace(/'/g, "''")}'`);
  }
  try {
    migrate(db);
    return { previousVersion, snapshotPath };
  } catch (err) {
    let rolledBack = false;
    if (snapshotPath && existsSync(snapshotPath)) {
      try {
        db.close();
      } catch {
        // already closed
      }
      try {
        rmSync(dbPath, { force: true });
        rmSync(`${dbPath}-wal`, { force: true });
        rmSync(`${dbPath}-shm`, { force: true });
        copyFileSync(snapshotPath, dbPath);
        rolledBack = true;
      } catch {
        // Keep the migration error; the snapshot remains on disk for manual repair.
      }
    }
    err.migrationRolledBack = rolledBack;
    err.migrationSnapshot = snapshotPath;
    err.migrationFromVersion = previousVersion;
    throw err;
  }
}

function ensureProjectCollection(db, projectId, root) {
  const now = Date.now();
  db.prepare(`
    INSERT OR IGNORE INTO kb_collections
      (id, project_id, name, kind, sensitivity, root, created_at)
    VALUES (?, ?, ?, 'project', 'L1', ?, ?)
  `).run(projectId, projectId, path.basename(root), root, now);
  db.prepare(`
    INSERT OR IGNORE INTO kb_sources
      (id, collection_id, type, uri, sensitivity, status, created_at)
    VALUES (?, ?, 'folder', ?, 'L1', 'active', ?)
  `).run(`${projectId}:folder`, projectId, root, now);
  db.prepare(`
    UPDATE files SET collection_id = ?, display_path = COALESCE(display_path, rel_path)
    WHERE project_id = ? AND collection_id IS NULL
  `).run(projectId, projectId);
}

/**
 * Read-only inspection for backup verification. Only db.js may use SQLite
 * directly; callers receive plain metadata.
 */
export function inspectDatabaseFile(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const schema = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    const tables = [
      'projects', 'files', 'chunks', 'chunk_vectors', 'memories', 'memory_events',
      'runs', 'steps', 'agent_runs', 'agent_messages', 'clarifications',
      'jobs', 'tool_calls', 'citations', 'audit_log',
      'kb_collections', 'kb_sources', 'sync_ops', 'outbox_events',
    ];
    const counts = {};
    for (const table of tables) {
      try {
        counts[table] = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
      } catch {
        counts[table] = null;
      }
    }
    return {
      valid: integrity?.integrity_check === 'ok',
      integrity: integrity?.integrity_check ?? 'unknown',
      schemaVersion: schema?.version ?? null,
      counts,
    };
  } finally {
    db.close();
  }
}

/**
 * Rebind a restored database to a new project root. Used by the backup restore
 * flow before openProject(); no other module may open SQLite directly.
 */
export function rebindProjectDatabase(dbPath, root) {
  const resolvedRoot = path.resolve(root);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    const project = db.prepare('SELECT id FROM projects LIMIT 1').get();
    if (!project) throw new Error('备份数据库中没有项目记录。');
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE projects SET root = ?, name = ? WHERE id = ?')
        .run(resolvedRoot, path.basename(resolvedRoot), project.id);
      db.prepare(`
        UPDATE kb_collections SET root = ?
        WHERE project_id = ? AND kind = 'project'
      `).run(resolvedRoot, project.id);
      db.prepare(`
        UPDATE kb_sources SET uri = ?
        WHERE collection_id = ? AND type = 'folder'
      `).run(resolvedRoot, project.id);
      db.exec('COMMIT');
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
    migrateWithRollback(db, dbPath);
    return project.id;
  } finally {
    try {
      db.close();
    } catch {
      // migration rollback may already have closed the connection
    }
  }
}

export function openProject(rootInput, {
  processInstanceId = null,
  singleInstanceOwned = false,
  startupRecovery = null,
} = {}) {
  if (processInstanceId && !singleInstanceOwned) {
    const error = new Error('启动恢复前必须已取得单实例所有权。');
    error.code = 'SINGLE_INSTANCE_REQUIRED';
    throw error;
  }
  const root = path.resolve(rootInput);
  const shouldRecoverStartup = startupRecovery == null
    ? Boolean(processInstanceId)
    : Boolean(startupRecovery);
  if (shouldRecoverStartup && !processInstanceId) {
    const error = new Error('启动恢复需要 processInstanceId。');
    error.code = 'STARTUP_RECOVERY_IDENTITY_REQUIRED';
    throw error;
  }

  const stateDir = path.join(root, '.startnight');
  mkdirSync(stateDir, { recursive: true });
  const dbPath = path.join(stateDir, 'startnight.db');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrateWithRollback(db, dbPath);
  if (shouldRecoverStartup) {
    ensureBootGate(db);
    setBootGate(db, false);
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
  let startup = null;
  if (shouldRecoverStartup) {
    try {
      startup = recoverProjectStartup({
        db,
        projectId,
        processInstanceId,
        root,
      });
    } catch (error) {
      try { db.close(); } catch { /* ignore */ }
      const failure = new Error(`项目启动恢复失败：${error.message}`);
      failure.code = ['SQLITE_ERROR', 'ERR_SQLITE_ERROR', 'SQLITE_CORRUPT'].includes(error?.code)
        ? 'PROCESS_CLEANUP_FAILED'
        : 'STARTUP_RECOVERY_FAILED';
      failure.cause = error;
      throw failure;
    }
  } else {
    recoverInterruptedState(db, projectId);
  }
  ensureProjectCollection(db, projectId, root);

  let audit = { valid: true, count: 0, brokenAt: null, reason: null };
  try {
    audit = verifyAuditChain(db, projectId);
  } catch {
    audit = { valid: false, count: 0, brokenAt: null, reason: '审计链不可读' };
  }
  return { db, projectId, dbPath, root, stateDir, audit, startup };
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
