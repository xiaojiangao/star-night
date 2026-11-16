import { createHash, randomUUID } from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';

function sha256(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

export class ReviewAcceptanceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ReviewAcceptanceError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new ReviewAcceptanceError(code, message, details);
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizedIds(ids) {
  return [...new Set((Array.isArray(ids) ? ids : []).map(String))].sort();
}

/**
 * Immutable Review Acceptance fact. Identity/time are audit metadata and are
 * deliberately excluded from the content hash.
 */
export function acceptedOperationsHash(proposalHash, acceptedOperationIds) {
  return sha256(JSON.stringify({
    proposalHash: String(proposalHash ?? ''),
    acceptedOperationIds: normalizedIds(acceptedOperationIds),
  }));
}

function sameIds(left, right) {
  const a = normalizedIds(left);
  const b = normalizedIds(right);
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export class ReviewAcceptanceService {
  constructor({
    db,
    projectId,
    editService,
    audit = null,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
  }) {
    if (!db) throw new Error('ReviewAcceptanceService 需要数据库连接。');
    if (!editService) throw new Error('ReviewAcceptanceService 需要 EditService。');
    this.db = db;
    this.projectId = projectId;
    this.editService = editService;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
    this.idFactory = idFactory;
  }

  capture({ proposalId, reviewerIdentity, deviceId = null } = {}) {
    if (typeof proposalId !== 'string' || !proposalId) {
      fail('PROPOSAL_REQUIRED', 'proposalId 必须是非空字符串。');
    }
    if (typeof reviewerIdentity !== 'string' || !reviewerIdentity.trim()) {
      fail('REVIEWER_REQUIRED', 'reviewerIdentity 必须由可信宿主注入。');
    }
    if (deviceId != null && (typeof deviceId !== 'string' || !deviceId.trim())) {
      fail('DEVICE_INVALID', 'deviceId 必须是非空字符串或 null。');
    }

    const proposal = this.editService.getProposal(proposalId);
    if (['applied', 'saved', 'verifying'].includes(proposal.status)) {
      fail('PROPOSAL_STATE', `提案不能在此状态生成 Review Acceptance：${proposal.status}`);
    }
    const acceptedOperationIds = normalizedIds(
      proposal.operations
        .filter((operation) => operation.reviewStatus === 'accepted')
        .map((operation) => operation.id),
    );
    const hash = acceptedOperationsHash(proposal.proposalHash, acceptedOperationIds);
    const previous = this.getCurrent(proposalId);
    const id = this.idFactory();
    const at = this.now();

    this._transaction(() => {
      this.db.prepare(`
        INSERT INTO edit_review_acceptances
          (id, proposal_id, proposal_hash, accepted_operations,
           accepted_operations_hash, reviewer_identity, device_id, created_at,
           supersedes_acceptance_id, base_identity_hash, identity_support)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        proposalId,
        proposal.proposalHash,
        JSON.stringify(acceptedOperationIds),
        hash,
        reviewerIdentity,
        deviceId,
        at,
        previous?.id ?? null,
        proposal.baseIdentity?.identityHash ?? null,
        proposal.baseIdentity?.support ?? null,
      );
      this.audit.append('document.review.accepted', {
        acceptanceId: id,
        proposalId,
        proposalHash: proposal.proposalHash,
        acceptedOperationIds,
        acceptedOperationsHash: hash,
        reviewerIdentity,
        deviceId,
        supersedesAcceptanceId: previous?.id ?? null,
        baseIdentityHash: proposal.baseIdentity?.identityHash ?? null,
        identitySupport: proposal.baseIdentity?.support ?? null,
      });
    });

    return this.get(id);
  }

  get(acceptanceId) {
    const row = this.db.prepare(`
      SELECT * FROM edit_review_acceptances WHERE id = ?
    `).get(acceptanceId);
    if (!row) fail('ACCEPTANCE_NOT_FOUND', 'Review Acceptance 不存在。');
    return this._view(row);
  }

  getCurrent(proposalId) {
    const row = this.db.prepare(`
      SELECT * FROM edit_review_acceptances
      WHERE proposal_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(proposalId);
    return row ? this._view(row) : null;
  }

  list(proposalId) {
    return this.db.prepare(`
      SELECT * FROM edit_review_acceptances
      WHERE proposal_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(proposalId).map((row) => this._view(row));
  }

  /**
   * Validate that acceptanceId is still the current acceptance for the
   * proposal and that the proposal/operations have not changed.
   */
  assertCurrent({ acceptanceId, proposalId } = {}) {
    if (typeof acceptanceId !== 'string' || !acceptanceId) {
      fail('ACCEPTANCE_REQUIRED', 'acceptanceId 必须是非空字符串。');
    }
    if (typeof proposalId !== 'string' || !proposalId) {
      fail('PROPOSAL_REQUIRED', 'proposalId 必须是非空字符串。');
    }
    const acceptance = this.get(acceptanceId);
    if (acceptance.proposalId !== proposalId) {
      fail('ACCEPTANCE_BINDING', 'Acceptance 不属于该提案。');
    }
    const current = this.getCurrent(proposalId);
    if (!current || current.id !== acceptanceId) {
      fail('ACCEPTANCE_SUPERSEDED', '该 Review Acceptance 已被新的审阅记录取代。', {
        acceptanceId,
        currentAcceptanceId: current?.id ?? null,
      });
    }
    const proposal = this.editService.getProposal(proposalId);
    if (proposal.proposalHash !== acceptance.proposalHash) {
      fail('ACCEPTANCE_HASH_MISMATCH', '提案 Hash 已变化，Acceptance 失效。');
    }
    const acceptedOperationIds = normalizedIds(
      proposal.operations
        .filter((operation) => operation.reviewStatus === 'accepted')
        .map((operation) => operation.id),
    );
    if (!sameIds(acceptedOperationIds, acceptance.acceptedOperationIds)) {
      fail('ACCEPTANCE_OPERATIONS_MISMATCH', '当前接受操作与 Acceptance 不一致。');
    }
    const expectedHash = acceptedOperationsHash(proposal.proposalHash, acceptedOperationIds);
    if (expectedHash !== acceptance.acceptedOperationsHash) {
      fail('ACCEPTANCE_HASH_MISMATCH', 'Acceptance 内容 Hash 不一致。');
    }
    const currentIdentityHash = proposal.baseIdentity?.identityHash ?? null;
    if (acceptance.baseIdentityHash != null
      && currentIdentityHash != null
      && acceptance.baseIdentityHash !== currentIdentityHash) {
      fail('ACCEPTANCE_BINDING', '提案绑定的文件身份与 Acceptance 不一致。');
    }
    return { acceptance, proposal, acceptedOperationIds };
  }

  _view(row) {
    return {
      id: row.id,
      proposalId: row.proposal_id,
      proposalHash: row.proposal_hash,
      acceptedOperationIds: parseJson(row.accepted_operations, []),
      acceptedOperationsHash: row.accepted_operations_hash,
      reviewerIdentity: row.reviewer_identity,
      deviceId: row.device_id,
      createdAt: row.created_at,
      supersedesAcceptanceId: row.supersedes_acceptance_id,
      baseIdentityHash: row.base_identity_hash ?? null,
      identitySupport: row.identity_support ?? null,
    };
  }

  _transaction(fn) {
    return runInTransaction(this.db, fn);
  }
}

export function createReviewAcceptanceService(options) {
  return new ReviewAcceptanceService(options);
}
