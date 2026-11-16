#!/usr/bin/env node
/**
 * C2.3 crash child: opens the real project database and file system, runs the
 * authenticated Save, and SIGKILLs itself at a requested point.
 *
 * Modes:
 *   after-intent    - Save Intent COMMIT done, user file untouched
 *   before-replace  - temp file written and synced, target not replaced
 *   after-replace   - target replaced, Version/Receipt not written
 */
import { closeProject, openProject } from '../../src/core/db.js';
import { DocumentService } from '../../src/core/document-service.js';
import { EditService } from '../../src/core/edit-service.js';
import { createExecutionApprovalService } from '../../src/core/execution-approval-service.js';
import { createReviewAcceptanceService } from '../../src/core/review-acceptance-service.js';
import { createToolGateway } from '../../src/core/tool-gateway.js';

const root = process.env.STARTNIGHT_C23_ROOT;
const transactionId = process.env.STARTNIGHT_C23_TRANSACTION;
const approvalId = process.env.STARTNIGHT_C23_APPROVAL;
const token = process.env.STARTNIGHT_C23_TOKEN;
const identity = process.env.STARTNIGHT_C23_IDENTITY || 'alice';
const deviceId = process.env.STARTNIGHT_C23_DEVICE || 'device-a';
const mode = process.env.STARTNIGHT_C23_MODE || 'after-intent';

const project = openProject(root);
const documents = new DocumentService({ db: project.db, projectId: project.projectId, root });
const edits = new EditService({
  db: project.db,
  projectId: project.projectId,
  root,
  documentService: documents,
});
const reviews = createReviewAcceptanceService({
  db: project.db,
  projectId: project.projectId,
  editService: edits,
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
edits.approvalService = approvals;
edits.toolGateway = gateway;

const kill = () => process.kill(process.pid, 'SIGKILL');
const options = { approvalId, token, identity, deviceId };
if (mode === 'after-intent') options.onIntentCommitted = kill;
if (mode === 'after-rename') options.hooks = { afterRenameAway: kill };
if (mode === 'after-temp') options.hooks = { afterTempReady: kill };
if (mode === 'after-link') options.hooks = { afterLinkTarget: kill };
if (mode === 'before-link') options.hooks = { beforeLinkTarget: kill };
if (mode === 'after-placement') options.hooks = { afterPlacement: kill };

try {
  edits.saveWithApproval(transactionId, options);
} catch (error) {
  console.error(`unexpected error: ${error.code || ''} ${error.message}`);
  closeProject(project);
  process.exit(2);
}
console.error('crash hook did not fire');
closeProject(project);
process.exit(3);
