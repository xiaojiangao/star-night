import { openProject } from '../../src/core/db.js';

const root = process.env.INT_F04_ROOT;
const scenario = process.env.INT_F04_SCENARIO;
if (!root || !scenario) {
  console.error('missing INT_F04_ROOT / INT_F04_SCENARIO');
  process.exit(2);
}

const project = openProject(root, {
  processInstanceId: 'proc-int-f04-child',
  singleInstanceOwned: true,
});
const now = Date.now();
const projectId = project.projectId;
const runId = `run-${scenario}`;
const waitId = `wait-${scenario}`;
const approvalId = `approval-${scenario}`;
const executionId = `execution-${scenario}`;
const toolRunId = `tool-run-${scenario}`;
const requestId = `request-${scenario}`;
const processId = 'proc-int-f04-child';

project.db.prepare(`
  INSERT INTO agent_runs
    (id, project_id, root_agent, status, verify_spec, budget, used, trace_id,
     created_at, process_instance_id)
  VALUES (?, ?, 'query', 'running', NULL, NULL, NULL, NULL, ?, ?)
`).run(runId, projectId, now, processId);

project.db.prepare(`
  INSERT INTO agent_run_waits
    (id, project_id, run_id, status, tool, tool_version, model_call_id,
     args_hash, approval_kind, proposal_id, transaction_id,
     review_acceptance_id, approval_id, identity, device_id,
     conversation_json, counters_json, control_generation,
     created_at, expires_at, resolved_at, resolution, resolved_by, error,
     process_instance_id)
  VALUES (?, ?, ?, 'approved', 'document.apply_edit', '1.0.0', 'call-int-f04',
          'args-int-f04', 'apply', 'proposal-int-f04', NULL,
          NULL, NULL, 'local-user', NULL,
          '{}', '{}', 0, ?, ?, NULL, NULL, NULL, NULL, ?)
`).run(waitId, projectId, runId, now, now + 600_000, processId);

project.db.prepare(`
  INSERT INTO execution_approvals
    (id, project_id, kind, tool_name, proposal_id, transaction_id,
     review_acceptance_id, proposal_hash, accepted_operations_hash,
     expected_version_id, content_hash, identity, device_id, token_hash,
     issued_at, expires_at, used_at, used_call_id, revoked_at, control_generation)
  VALUES (?, ?, 'apply', 'document.apply_edit', 'proposal-int-f04', NULL,
          NULL, NULL, NULL, NULL, NULL, 'local-user', NULL, ?,
          ?, ?, NULL, NULL, NULL, 0)
`).run(approvalId, projectId, 'a'.repeat(64), now, now + 600_000);

project.db.prepare(`
  INSERT INTO agent_tool_runs
    (id, project_id, agent_run_id, identity, device_id, status,
     result_json, cleanup_json, error, created_at, updated_at)
  VALUES (?, ?, ?, 'local-user', NULL, 'running', NULL, NULL, NULL, ?, ?)
`).run(toolRunId, projectId, runId, now, now);

project.db.prepare(`
  INSERT INTO agent_tool_operations
    (project_id, request_id, operation, run_id, wait_id, params_hash,
     status, result_json, error, created_at, updated_at)
  VALUES (?, ?, 'agent-tool-approve', ?, ?, 'params-int-f04',
          'in_progress', NULL, NULL, ?, ?)
`).run(projectId, requestId, toolRunId, waitId, now, now);

if (scenario === 'claimed-not-started') {
  project.db.prepare(`
    INSERT INTO agent_run_executions
      (id, project_id, run_id, wait_id, model_call_id, tool, args_hash,
       approval_id, status, transaction_id, evidence_json, process_instance_id,
       created_at, updated_at, error)
    VALUES (?, ?, ?, ?, 'call-int-f04', 'document.apply_edit', 'args-int-f04',
            ?, 'claimed', NULL, NULL, ?, ?, ?, NULL)
  `).run(executionId, projectId, runId, waitId, approvalId, processId, now, now);
}

if (scenario === 'handler-started') {
  project.db.prepare(`
    INSERT INTO edit_transactions
      (id, proposal_id, document_id, session_id, base_version_id,
       base_content_hash, accepted_operations, working_content_hash,
       working_snapshot_path, status, created_at)
    VALUES ('tx-int-f04', 'proposal-int-f04', 'doc-int-f04', 'sess-int-f04',
            'ver-int-f04', 'hash-base', '[]', 'hash-working',
            'working.bin', 'preparing', ?)
  `).run(now);
  project.db.prepare(`
    INSERT INTO agent_run_executions
      (id, project_id, run_id, wait_id, model_call_id, tool, args_hash,
       approval_id, status, transaction_id, evidence_json, process_instance_id,
       created_at, updated_at, error)
    VALUES (?, ?, ?, ?, 'call-int-f04', 'document.apply_edit', 'args-int-f04',
            ?, 'started', 'tx-int-f04', NULL, ?, ?, ?, NULL)
  `).run(executionId, projectId, runId, waitId, approvalId, processId, now, now);
}

process.kill(process.pid, 'SIGKILL');
