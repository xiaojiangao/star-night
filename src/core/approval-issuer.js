import { createExecutionApprovalService } from './execution-approval-service.js';

/**
 * Trusted approval composition root.
 *
 * Only the local host / HTTP composition layer may issue execution approvals.
 * Agent runtimes and tools must never call these functions. This module exists
 * so the boundary is explicit and enforce-able by `arch-lint`.
 */
export function createApprovalIssuer({
  db,
  projectId,
  reviewAcceptanceService,
  now,
}) {
  const service = createExecutionApprovalService({
    db,
    projectId,
    reviewAcceptanceService,
    ...(now ? { now } : {}),
  });
  return {
    service,
    issueApplyApproval(input) {
      return service.issueApply(input);
    },
    issueSaveApproval(input) {
      return service.issueSave(input);
    },
    issueCommandApproval(input) {
      return service.issueCommand(input);
    },
  };
}
