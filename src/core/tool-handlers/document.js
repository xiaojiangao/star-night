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
    'document.open': async (args, context) => {
      assertOpenablePath(args.path);
      const mode = args.mode === 'edit' ? 'edit' : 'read';
      const opened = documentService.open({
        relPath: args.path,
        mode,
        runId: context?.runId ?? null,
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
          agentCanWrite: mode === 'edit',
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
      if (read.session.mode !== 'edit') {
        throw handlerError('DOCUMENT_READ_ONLY', '只读会话不能创建编辑提案，请以 edit 模式重新打开文档。');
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
      const proposalSession = documentService.read(proposal.sessionId);
      if (proposalSession.session.mode !== 'edit') {
        throw handlerError('DOCUMENT_READ_ONLY', '只读会话创建的提案不能应用，请以 edit 模式重新打开并创建提案。');
      }
      if (proposal.proposalHash !== args.proposalHash) {
        throw handlerError('PROPOSAL_HASH_MISMATCH', 'proposalHash 与当前提案不一致。');
      }
      const acceptance = reviewAcceptanceService?.getCurrent(args.proposalId);
      if (!acceptance) {
        throw handlerError('ACCEPTANCE_REQUIRED', 'Apply 需要当前 Review Acceptance。');
      }
      const accepted = [...acceptance.acceptedOperationIds].sort();
      // The host-owned Review Acceptance is the source of truth. The model
      // should not have to copy opaque operation UUIDs into a second request.
      // If a caller explicitly supplies IDs, retain strict mismatch rejection.
      if (args.acceptedOperationIds != null) {
        const requested = [...new Set(args.acceptedOperationIds.map(String))].sort();
        if (requested.length !== accepted.length
          || requested.some((id, index) => id !== accepted[index])) {
          throw handlerError('ACCEPTANCE_MISMATCH', 'acceptedOperationIds 与当前审阅不一致。');
        }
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

    handlers['document.save'] = async (args, context) => {
      const grant = context?.approvalGrant;
      const token = context?.approvalToken;
      if (!grant || grant.approvalKind !== 'save' || !token) {
        throw handlerError('APPROVAL_REQUIRED', 'Save 需要宿主注入独立 Save Approval。');
      }
      const row = editService.db.prepare(
        'SELECT * FROM edit_transactions WHERE id = ?',
      ).get(args.transactionId);
      if (!row) throw handlerError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
      if (args.expectedVersionId !== row.base_version_id) {
        throw handlerError('VERSION_MISMATCH', 'expectedVersionId 与可信事务不一致。');
      }
      if (args.contentHash !== row.working_content_hash) {
        throw handlerError('CONTENT_MISMATCH', 'contentHash 与可信工作副本不一致。');
      }
      if (row.status !== 'verified') {
        throw handlerError('TRANSACTION_NOT_VERIFIED', `事务状态为 ${row.status}，不能保存。`);
      }
      const toolHooks = context?.toolHooks ?? null;
      const result = editService.saveWithApproval(args.transactionId, {
        approvalId: grant.approvalId,
        token,
        identity: context.identity,
        deviceId: context.deviceId,
        idempotencyKey: args.idempotencyKey ?? null,
        runId: context?.runId ?? null,
        traceId: context?.traceId ?? null,
        onIntentCommitted: toolHooks?.onIntentCommitted ?? null,
        hooks: toolHooks?.save ?? null,
      });
      const transaction = result.transaction;
      const saved = result.save ?? null;
      const version = saved?.version ?? (transaction.savedVersionId
        ? editService.db.prepare('SELECT * FROM document_versions WHERE id = ?')
          .get(transaction.savedVersionId)
        : null);
      const receipt = saved?.receiptId
        ? { id: saved.receiptId }
        : editService.db.prepare(
          "SELECT id FROM document_save_receipts WHERE transaction_id = ? AND status = 'saved' ORDER BY created_at DESC LIMIT 1",
        ).get(args.transactionId);
      return {
        content: {
          versionId: version?.id ?? transaction.savedVersionId,
          versionNumber: version?.version_number ?? version?.versionNumber ?? 0,
          contentHash: version?.content_hash ?? version?.contentHash ?? transaction.workingContentHash,
          savedAt: transaction.savedAt ?? Date.now(),
          saveReceiptId: receipt?.id ?? '',
          approvalId: grant.approvalId,
        },
        sourceRef: `transaction:${args.transactionId}`,
        taint: [],
      };
    };

    handlers['document.verify_edit'] = async (args, context) => {
      const row = editService.db.prepare(
        'SELECT * FROM edit_transactions WHERE id = ?',
      ).get(args.transactionId);
      if (!row) {
        throw handlerError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
      }
      const proposal = editService.getProposal(row.proposal_id);
      const acceptance = reviewAcceptanceService?.getCurrent(row.proposal_id) ?? null;
      const evidence = {
        transactionId: row.id,
        proposalId: row.proposal_id,
        documentId: row.document_id,
        basis: {
          baseVersionId: row.base_version_id,
          baseContentHash: row.base_content_hash,
          workingContentHash: row.working_content_hash,
          ...(row.base_identity_hash ? { baseIdentityHash: row.base_identity_hash } : {}),
        },
        applyReceipt: {
          ...(row.apply_tool_call_id ? { toolCallId: row.apply_tool_call_id } : {}),
          ...(row.apply_tool_call_id
            ? { status: editService.db.prepare('SELECT status FROM tool_calls WHERE id = ?')
              .get(row.apply_tool_call_id)?.status ?? 'missing' }
            : {}),
        },
        backup: { status: 'not_applicable_until_save' },
      };
      const failed = (reason, checks = []) => ({
        content: {
          transactionId: row.id,
          status: 'verification_failed',
          ok: false,
          verificationRecordId: '',
          checks,
          evidenceRefs: [`transaction:${row.id}`, `proposal:${row.proposal_id}`],
          evidence: { ...evidence, reason },
        },
        sourceRef: `transaction:${row.id}`,
        taint: [],
      });
      const incomplete = (reason, checks = []) => ({
        content: {
          transactionId: row.id,
          status: 'verification_incomplete',
          ok: false,
          verificationRecordId: '',
          checks,
          evidenceRefs: [`transaction:${row.id}`, `proposal:${row.proposal_id}`],
          evidence: { ...evidence, reason },
        },
        sourceRef: `transaction:${row.id}`,
        taint: [],
      });
      if (args.proposalHash && args.proposalHash !== proposal.proposalHash) {
        return failed('PROPOSAL_HASH_MISMATCH');
      }
      if (args.acceptanceId && acceptance?.id !== args.acceptanceId) {
        return failed('ACCEPTANCE_MISMATCH');
      }
      if (!acceptance) return incomplete('ACCEPTANCE_MISSING');
      if (args.workingHash && args.workingHash !== row.working_content_hash) {
        return failed('WORKING_HASH_MISMATCH');
      }
      if (row.base_version_id !== proposal.baseVersionId
        || row.base_content_hash !== proposal.baseContentHash) {
        return failed('TRANSACTION_VERSION_MISMATCH');
      }
      if (!row.apply_tool_call_id) return incomplete('APPLY_RECEIPT_MISSING');
      if (evidence.applyReceipt.status !== 'succeeded') {
        return evidence.applyReceipt.status === 'failed'
          ? failed('APPLY_RECEIPT_FAILED')
          : incomplete('APPLY_RECEIPT_INCOMPLETE');
      }
      if (!row.base_identity_hash) return incomplete('FILE_IDENTITY_MISSING');
      if (!row.working_snapshot_path) return incomplete('WORKING_SNAPSHOT_MISSING');
      let verified;
      try {
        verified = editService.verify(args.transactionId, {
          verifiedBy: context?.identity ?? 'verifier',
        });
      } catch (error) {
        const code = error?.code ?? 'VERIFY_ERROR';
        const confirmed = ['FILE_IDENTITY_CHANGED', 'EXTERNAL_CHANGE', 'OPERATION_STALE',
          'OPERATION_MISSING', 'PROPOSAL_TAMPERED'].includes(code);
        return confirmed ? failed(code) : incomplete(code);
      }
      const verification = verified.verification ?? null;
      const record = editService.db.prepare(
        'SELECT id FROM edit_verifications WHERE transaction_id = ? ORDER BY created_at DESC LIMIT 1',
      ).get(args.transactionId);
      const ok = verified.ok === true
        || (verification && verification.status === 'verified');
      const checks = (verification?.checks ?? []).map((check) => ({
        name: check.check,
        ok: check.ok === true,
        detail: check.error ?? '',
      }));
      return {
        content: {
          transactionId: row.id,
          status: ok ? 'verified' : 'verification_failed',
          ok,
          verificationRecordId: record?.id ?? '',
          checks,
          evidenceRefs: [
            `transaction:${row.id}`,
            `proposal:${row.proposal_id}`,
            `tool_call:${row.apply_tool_call_id}`,
          ],
          evidence: {
            ...evidence,
            ...(verification?.status ? { verificationStatus: verification.status } : {}),
          },
        },
        sourceRef: `transaction:${row.id}`,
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
