/**
 * B2 acceptance helper: a fresh process reads durable state after a stage and
 * either reports it or calls prepareExecution. It never shares memory with the
 * test process and never receives an Approval token.
 */

import { createAgentRunApprovalService } from '../../src/core/agent-run-approval-service.js';
import { createAgentRunExecutionService } from '../../src/core/agent-run-execution-service.js';
import { createAgentRunWaitService } from '../../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../../src/core/approval-issuer.js';
import { closeProject, openProject } from '../../src/core/db.js';
import { createDocumentService } from '../../src/core/document-service.js';
import { createEditService } from '../../src/core/edit-service.js';
import { createReviewAcceptanceService } from '../../src/core/review-acceptance-service.js';

const env = process.env;
const root = env.B2_ROOT;
const project = openProject(root);
try {
  const docs = createDocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const edit = createEditService({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService: docs,
  });
  const reviews = createReviewAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    editService: edit,
  });
  const waits = createAgentRunWaitService({
    db: project.db,
    projectId: project.projectId,
  });
  const approvalIssuer = createApprovalIssuer({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: reviews,
  });
  const approvals = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer,
  });
  const execution = createAgentRunExecutionService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvalIssuer.service,
  });

  const wait = waits.get(env.B2_WAIT_ID);
  const approval = env.B2_APPROVAL_ID
    ? approvalIssuer.service.get(env.B2_APPROVAL_ID)
    : null;
  const run = project.db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(env.B2_RUN_ID);
  const executions = project.db.prepare(
    'SELECT id, status FROM agent_run_executions WHERE run_id = ? ORDER BY created_at',
  ).all(env.B2_RUN_ID);

  if (env.B2_MODE === 'state') {
    process.stdout.write(JSON.stringify({
      ok: true,
      waitStatus: wait.status,
      runStatus: run?.status ?? null,
      approvalUsedAt: approval?.usedAt ?? null,
      approvalId: wait.approvalId,
      executions,
    }));
  } else if (env.B2_MODE === 'prepare') {
    try {
      const result = execution.prepareExecution({
        waitId: wait.id,
        runId: env.B2_RUN_ID,
        modelCallId: env.B2_MODEL_CALL_ID,
        tool: env.B2_TOOL,
        argsHash: env.B2_ARGS_HASH,
        approvalId: env.B2_APPROVAL_ID,
        processInstanceId: env.B2_PROCESS_INSTANCE_ID,
      });
      process.stdout.write(JSON.stringify({
        ok: true,
        action: result.action,
        status: result.execution?.status ?? null,
        error: result.execution?.error ?? null,
        executionId: result.execution?.id ?? null,
      }));
    } catch (error) {
      process.stdout.write(JSON.stringify({
        ok: false,
        code: error?.code ?? 'UNKNOWN',
        message: error?.message ?? String(error),
      }));
    }
  } else {
    process.stdout.write(JSON.stringify({ ok: false, code: 'MODE_INVALID' }));
  }
} finally {
  closeProject(project);
}
