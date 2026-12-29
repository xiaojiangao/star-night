/**
 * Schema migration for project command Wait approvals.
 *
 * This is the sole schema-migration exception to AgentRun Wait/Execution write
 * authority. It preserves existing durable rows while widening the Wait kind.
 */
export function migrateProjectCommandWaits(db) {
  db.exec(\`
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
  \`);
}
