import { closeProject, openProject } from '../../src/core/db.js';
import { DocumentService } from '../../src/core/document-service.js';
import { EditService } from '../../src/core/edit-service.js';
import { createExecutionApprovalService } from '../../src/core/execution-approval-service.js';
import { createReviewAcceptanceService } from '../../src/core/review-acceptance-service.js';
import { createToolGateway } from '../../src/core/tool-gateway.js';

const root = process.env.STARTNIGHT_C2_ROOT;
const proposalId = process.env.STARTNIGHT_C2_PROPOSAL;
const approvalId = process.env.STARTNIGHT_C2_APPROVAL;
const token = process.env.STARTNIGHT_C2_TOKEN;
const identity = process.env.STARTNIGHT_C2_IDENTITY;
const deviceId = process.env.STARTNIGHT_C2_DEVICE || null;
const project = openProject(root);
try {
  const documents = new DocumentService({
    db: project.db,
    projectId: project.projectId,
    root,
  });
  const reviews = createReviewAcceptanceService({
    db: project.db,
    projectId: project.projectId,
    editService: new EditService({
      db: project.db,
      projectId: project.projectId,
      root,
      documentService: documents,
    }),
  });
  const approvals = createExecutionApprovalService({
    db: project.db,
    projectId: project.projectId,
    reviewAcceptanceService: reviews,
  });
  const gateway = createToolGateway({
    db: project.db,
    projectId: project.projectId,
    root,
    allowedTools: [],
  });
  const edits = new EditService({
    db: project.db,
    projectId: project.projectId,
    root,
    documentService: documents,
    approvalService: approvals,
    toolGateway: gateway,
  });
  edits.applyWithApproval(proposalId, {
    approvalId,
    token,
    identity,
    deviceId,
    idempotencyKey: 'crash-child-apply',
    onIntentCommitted: () => {
      // Real process termination after the DB intent commit, before working.bin.
      process.kill(process.pid, 'SIGKILL');
    },
  });
  console.error('child unexpectedly continued');
  process.exitCode = 2;
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
} finally {
  closeProject(project);
}
