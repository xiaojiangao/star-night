/**
 * M5.3-B document handlers.
 *
 * B1.3 only exposes the read-only session opener. It must not write user files
 * and must not create proposals or edit transactions.
 */

import { operationsFromModelResponse } from '../edit-service.js';
import { handlerError, isSensitivePath } from './common.js';

function assertOpenablePath(relPath) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized === '.startnight' || normalized.startsWith('.startnight/')) {
    throw handlerError('PATH_OUTSIDE_WORKSPACE', '不能通过 document.open 打开内部目录。');
  }
  if (isSensitivePath(normalized)) {
    throw handlerError('SENSITIVE_PATH', '不能通过 document.open 打开敏感文件。');
  }
}

function proposalOperations(proposal) {
  return proposal.operations.map((operation) => ({
    id: operation.id,
    locator: operation.locator,
    before: operation.before,
    after: operation.after,
    reviewStatus: operation.reviewStatus,
  }));
}

export function createDocumentHandlers({
  documentService,
  editService = null,
  reviewAcceptanceService = null,
} = {}) {
  if (!documentService) {
    throw new Error('createDocumentHandlers 需要 DocumentService。');
  }

  const handlers = {
    'document.open': async (args) => {
      assertOpenablePath(args.path);
      const opened = documentService.open({
        relPath: args.path,
        mode: 'read',
      });
      const format = opened.version?.format ?? null;
      return {
        content: {
          documentId: opened.document.documentId,
          sessionId: opened.session.sessionId,
          versionId: opened.version.id,
          versionNumber: opened.version.versionNumber,
          contentHash: opened.version.contentHash,
          format: opened.document.kind,
          formatSupportsEdit: Boolean(format?.isText),
          agentCanWrite: false,
        },
        sourceRef: `file:${args.path}`,
        taint: [],
      };
    },
  };

  if (editService) {
    handlers['document.propose_edit'] = async (args, context) => {
      const read = documentService.read(args.sessionId);
      assertOpenablePath(read.document.relPath);
      if (read.session.documentId !== args.documentId) {
        throw handlerError('DECLARATION_MISMATCH', 'documentId 与会话不一致。');
      }
      if (read.baseVersion.id !== args.baseVersionId) {
        throw handlerError('DECLARATION_MISMATCH', 'baseVersionId 与当前会话不一致。');
      }
      if (read.stale) {
        throw handlerError('SESSION_STALE', '会话基础版本已过期。');
      }
      if (!read.format.isText || read.content == null) {
        throw handlerError('UNSUPPORTED_FORMAT', '只支持文本文件的编辑提案。');
      }
      const parsed = operationsFromModelResponse(JSON.stringify({
        rationale: args.rationale ?? 'AI 修改提案',
        edits: args.edits,
      }), read.content, { selection: args.selection ?? null });
      const proposal = editService.createProposal({
        sessionId: args.sessionId,
        operations: parsed.operations,
        rationale: parsed.rationale,
        createdBy: 'agent',
        runId: context?.runId ?? null,
      });
      return {
        content: {
          proposalId: proposal.proposalId,
          proposalHash: proposal.proposalHash,
          status: 'proposed',
          baseVersionId: proposal.baseVersionId,
          rationale: proposal.rationale,
          operations: proposalOperations(proposal),
          requiresReview: true,
          requiresExecutionApproval: true,
        },
        sourceRef: `proposal:${proposal.proposalId}`,
        taint: [],
      };
    };

    handlers['document.apply_edit'] = async (args, context) => {
      const grant = context?.approvalGrant;
      const token = context?.approvalToken;
      if (!grant || grant.approvalKind !== 'apply' || !token) {
        throw handlerError('APPROVAL_REQUIRED', 'Apply 需要宿主注入 Apply Approval。');
      }
      const proposal = editService.getProposal(args.proposalId);
      if (proposal.proposalHash !== args.proposalHash) {
        throw handlerError('PROPOSAL_HASH_MISMATCH', 'proposalHash 与当前提案不一致。');
      }
      const acceptance = reviewAcceptanceService?.getCurrent(args.proposalId);
      if (!acceptance) {
        throw handlerError('ACCEPTANCE_REQUIRED', 'Apply 需要当前 Review Acceptance。');
      }
      const requested = [...new Set((args.acceptedOperationIds ?? []).map(String))].sort();
      const accepted = [...acceptance.acceptedOperationIds].sort();
      if (requested.length !== accepted.length
        || requested.some((id, index) => id !== accepted[index])) {
        throw handlerError('ACCEPTANCE_MISMATCH', 'acceptedOperationIds 与当前审阅不一致。');
      }
      const result = editService.applyWithApproval(args.proposalId, {
        approvalId: grant.approvalId,
        token,
        identity: context.identity,
        deviceId: context.deviceId,
        idempotencyKey: args.idempotencyKey ?? null,
        runId: context.runId ?? null,
        traceId: context.traceId ?? null,
        appliedBy: context.identity,
      });
      if (result.transaction.status !== 'applied') {
        throw handlerError('TRANSACTION_STATE', `Apply 事务状态为 ${result.transaction.status}\。`);
      }
      return {
        content: {
          transactionId: result.transaction.transactionId,
          status: 'applied',
          workingHash: result.transaction.workingContentHash,
          documentId: result.transaction.documentId,
          reviewAcceptanceId: acceptance.id,
          approvalId: grant.approvalId,
        },
        sourceRef: `transaction:${result.transaction.transactionId}`,
        taint: [],
      };
    };

    handlers['document.get_proposal'] = async (args) => {
      const proposal = editService.getProposal(args.proposalId);
      const acceptance = reviewAcceptanceService?.getCurrent(args.proposalId) ?? null;
      return {
        content: {
          proposalId: proposal.proposalId,
          proposalHash: proposal.proposalHash,
          status: proposal.status,
          baseVersionId: proposal.baseVersionId,
          operations: proposalOperations(proposal),
          acceptedOperationIds: acceptance?.acceptedOperationIds ?? [],
          ...(acceptance ? { reviewAcceptanceId: acceptance.id } : {}),
        },
        sourceRef: `proposal:${proposal.proposalId}`,
        taint: [],
      };
    };
  }

  return handlers;
}
