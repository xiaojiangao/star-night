import { createAgentRunApprovalService } from '../../src/core/agent-run-approval-service.js';
import { createAgentRunResumeService } from '../../src/core/agent-run-resume-service.js';
import { createAgentRunWaitService } from '../../src/core/agent-run-wait-service.js';
import { createApprovalIssuer } from '../../src/core/approval-issuer.js';
import { closeProject, openProject } from '../../src/core/db.js';
import { createDocumentService } from '../../src/core/document-service.js';
import { createEditService } from '../../src/core/edit-service.js';
import { createReviewAcceptanceService } from '../../src/core/review-acceptance-service.js';

const env = process.env;
const root = env.RESUME_ROOT;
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
  const approvals = createAgentRunApprovalService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalIssuer: createApprovalIssuer({
      db: project.db,
      projectId: project.projectId,
      reviewAcceptanceService: reviews,
    }),
  });
  const resume = createAgentRunResumeService({
    db: project.db,
    projectId: project.projectId,
    waitService: waits,
    approvalService: approvals,
  });

  const startAt = Number(env.RESUME_START_AT || 0);
  const delay = Math.max(0, startAt - Date.now());
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));

  try {
    const ticket = resume.resumeApproved({
      waitId: env.RESUME_WAIT_ID,
      runId: env.RESUME_RUN_ID,
      approvalId: env.RESUME_APPROVAL_ID,
      token: env.RESUME_TOKEN,
      modelCallId: env.RESUME_MODEL_CALL_ID,
      tool: env.RESUME_TOOL,
      argsHash: env.RESUME_ARGS_HASH,
      kind: env.RESUME_KIND,
      identity: env.RESUME_IDENTITY,
      deviceId: env.RESUME_DEVICE_ID || null,
      processInstanceId: env.RESUME_PROCESS_INSTANCE_ID,
    });
    process.stdout.write(JSON.stringify({
      ok: true,
      waitId: ticket.waitId,
      modelCallId: ticket.originalCall.modelCallId,
    }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      code: error?.code ?? 'UNKNOWN',
      message: error?.message ?? String(error),
    }));
  }
} finally {
  closeProject(project);
}
