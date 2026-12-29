import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';
import { ReviewAcceptanceError } from './review-acceptance-service.js';

const APPROVAL_KINDS = new Set(['apply', 'save', 'exec']);
const TTL_DEFAULT_MS = 5 * 60 * 1000;
const TTL_MAX_MS = 24 * 60 * 60 * 1000;

function sha256(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

export class ExecutionApprovalError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ExecutionApprovalError';
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new ExecutionApprovalError(code, message, details);
}

function requiredString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('APPROVAL_ARGUMENT_INVALID', `${label} 必须是非空字符串。`, { field: label });
  }
  return value;
}

function optionalDevice(value) {
  if (value != null && (typeof value !== 'string' || !value.trim())) {
    fail('APPROVAL_ARGUMENT_INVALID', 'deviceId 必须是非空字符串或 null。', { field: 'deviceId' });
  }
  return value == null ? null : value;
}

function optionalGeneration(value) {
  if (value != null && (!Number.isInteger(value) || value < 0)) {
    fail('APPROVAL_ARGUMENT_INVALID', 'controlGeneration 必须是非负整数或 null。', {
      field: 'controlGeneration',
    });
  }
  return value;
}

function ttl(value) {
  if (value == null) return TTL_DEFAULT_MS;
  if (!Number.isInteger(value) || value <= 0 || value > TTL_MAX_MS) {
    fail('APPROVAL_ARGUMENT_INVALID', `ttlMs 必须在 1..${TTL_MAX_MS} 之间。`, { field: 'ttlMs' });
  }
  return value;
}

function tokenMatches(storedHash, token) {
  if (typeof storedHash !== 'string' || typeof token !== 'string') return false;
  let expected;
  let actual;
  try {
    expected = Buffer.from(storedHash, 'hex');
    actual = Buffer.from(sha256(token), 'hex');
  } catch {
    return false;
  }
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Durable execution authorization ledger. This table is deliberately separate
 * from tool_calls: tool_calls records calls, execution_approvals records user
 * authorization. Tokens are stored only as hashes.
 */
export class ExecutionApprovalService {
  constructor({
    db,
    projectId,
    reviewAcceptanceService,
    audit = null,
    now = () => Date.now(),
    idFactory = () => randomUUID(),
    tokenFactory = () => randomBytes(32).toString('hex'),
    executionControl = null,
  }) {
    if (!db) throw new Error('ExecutionApprovalService 需要数据库连接。');
    if (!reviewAcceptanceService) {
      throw new Error('ExecutionApprovalService 需要 ReviewAcceptanceService。');
    }
    this.db = db;
    this.projectId = projectId;
    this.reviewAcceptanceService = reviewAcceptanceService;
    this.audit = audit ?? new AuditLog({ db, projectId });
    this.now = now;
    this.idFactory = idFactory;
    this.tokenFactory = tokenFactory;
    this.executionControl = null;
    this.bindExecutionControl(executionControl);
  }

  bindExecutionControl(control) {
    if (control != null
      && typeof control.assertExecutionAllowed !== 'function') {
      throw new Error('executionControl 必须支持 assertExecutionAllowed。');
    }
    this.executionControl = control;
    return this;
  }

  issueApply({
    proposalId,
    acceptanceId,
    identity,
    deviceId = null,
    ttlMs = null,
    controlGeneration = null,
  } = {}) {
    requiredString(proposalId, 'proposalId');
    requiredString(acceptanceId, 'acceptanceId');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    optionalGeneration(controlGeneration);
    const current = this.reviewAcceptanceService.assertCurrent({ acceptanceId, proposalId });
    if (!current.acceptedOperationIds.length) {
      fail('NO_ACCEPTED_OPERATIONS', '没有被接受的操作，不能签发 Apply Approval。');
    }
    if (['applied', 'saved'].includes(current.proposal.status)) {
      fail('PROPOSAL_STATE', `提案不能签发 Apply Approval：${current.proposal.status}`);
    }
    const token = this.tokenFactory();
    const id = this.idFactory();
    const issuedAt = this.now();
    const expiresAt = issuedAt + ttl(ttlMs);
    let effectiveGeneration = controlGeneration ?? 0;
    this._transaction(() => {
      const fence = this._executionFence({
        generation: controlGeneration,
        action: 'approval.issue.apply',
      });
      effectiveGeneration = fence.generation;
      this._insert({
        id,
        kind: 'apply',
        toolName: 'document.apply_edit',
        proposalId,
        transactionId: null,
        reviewAcceptanceId: acceptanceId,
        proposalHash: current.proposal.proposalHash,
        acceptedOperationsHash: current.acceptance.acceptedOperationsHash,
        expectedVersionId: current.proposal.baseVersionId,
        contentHash: null,
        targetIdentityHash: current.proposal.baseIdentity?.identityHash ?? null,
        identitySupport: current.proposal.baseIdentity?.support ?? null,
        identity,
        deviceId,
        tokenHash: sha256(token),
        issuedAt,
        expiresAt,
        controlGeneration: effectiveGeneration,
      });
      this._audit('document.approval.issued', {
        approvalId: id,
        kind: 'apply',
        proposalId,
        acceptanceId,
        proposalHash: current.proposal.proposalHash,
        expectedVersionId: current.proposal.baseVersionId,
        targetIdentityHash: current.proposal.baseIdentity?.identityHash ?? null,
        identitySupport: current.proposal.baseIdentity?.support ?? null,
        identity,
        deviceId,
        controlGeneration: effectiveGeneration,
        expiresAt,
      });
    });
    return this._issuedView({
      id,
      token,
      kind: 'apply',
      proposalId,
      transactionId: null,
      acceptanceId,
      proposalHash: current.proposal.proposalHash,
      acceptedOperationsHash: current.acceptance.acceptedOperationsHash,
      expectedVersionId: current.proposal.baseVersionId,
      contentHash: null,
      targetIdentityHash: current.proposal.baseIdentity?.identityHash ?? null,
      identitySupport: current.proposal.baseIdentity?.support ?? null,
      identity,
      deviceId,
      controlGeneration: effectiveGeneration,
      expiresAt,
    });
  }

  issueCommand({
    toolName, commandHash, identity, deviceId = null, ttlMs = null, controlGeneration = null,
  } = {}) {
    requiredString(toolName, 'toolName');
    requiredString(commandHash, 'commandHash');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    optionalGeneration(controlGeneration);
    const token = this.tokenFactory();
    const id = this.idFactory();
    const issuedAt = this.now();
    const expiresAt = issuedAt + ttl(ttlMs);
    let effectiveGeneration = controlGeneration ?? 0;
    this._transaction(() => {
      const fence = this._executionFence({ generation: controlGeneration, action: 'approval.issue.command' });
      effectiveGeneration = fence.generation;
      this._insert({
        id, kind: 'exec', toolName, proposalId: null, transactionId: null,
        reviewAcceptanceId: null, proposalHash: null, acceptedOperationsHash: null,
        expectedVersionId: null, contentHash: commandHash, identity, deviceId,
        tokenHash: sha256(token), issuedAt, expiresAt, controlGeneration: effectiveGeneration,
      });
      this._audit('project.command.approval.issued', {
        approvalId: id, kind: 'exec', toolName, commandHash, identity, deviceId,
        controlGeneration: effectiveGeneration, expiresAt,
      });
    });
    return this._issuedView({
      id, token, kind: 'exec', toolName, proposalId: null, transactionId: null,
      acceptanceId: null, proposalHash: null, acceptedOperationsHash: null,
      expectedVersionId: null, contentHash: commandHash, identity, deviceId,
      controlGeneration: effectiveGeneration, expiresAt,
    });
  }

  issueSave({
    transactionId,
    identity,
    deviceId = null,
    expectedVersionId = null,
    contentHash = null,
    ttlMs = null,
    controlGeneration = null,
  } = {}) {
    requiredString(transactionId, 'transactionId');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    optionalGeneration(controlGeneration);
    const transaction = this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(transactionId);
    if (!transaction) fail('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (transaction.status === 'saved') {
      fail('TRANSACTION_ALREADY_SAVED', '编辑事务已经保存。');
    }
    if (transaction.status !== 'verified') {
      fail('TRANSACTION_NOT_VERIFIED', '只有已验证事务可以签发 Save Approval。');
    }
    const expected = expectedVersionId ?? transaction.base_version_id;
    if (expected !== transaction.base_version_id) {
      fail('VERSION_MISMATCH', 'Save Approval 的 expectedVersionId 与事务不一致。');
    }
    const expectedContentHash = contentHash ?? transaction.working_content_hash;
    if (expectedContentHash !== transaction.working_content_hash) {
      fail('CONTENT_MISMATCH', 'Save Approval 的 contentHash 与工作副本不一致。');
    }
    const token = this.tokenFactory();
    const id = this.idFactory();
    const issuedAt = this.now();
    const expiresAt = issuedAt + ttl(ttlMs);
    let effectiveGeneration = controlGeneration ?? 0;
    this._transaction(() => {
      const fence = this._executionFence({
        generation: controlGeneration,
        action: 'approval.issue.save',
      });
      effectiveGeneration = fence.generation;
      this._insert({
        id,
        kind: 'save',
        toolName: 'document.save',
        proposalId: transaction.proposal_id,
        transactionId,
        reviewAcceptanceId: null,
        proposalHash: null,
        acceptedOperationsHash: null,
        expectedVersionId: expected,
        contentHash: expectedContentHash,
        targetIdentityHash: transaction.base_identity_hash ?? null,
        identitySupport: transaction.identity_support ?? null,
        identity,
        deviceId,
        tokenHash: sha256(token),
        issuedAt,
        expiresAt,
        controlGeneration: effectiveGeneration,
      });
      this._audit('document.approval.issued', {
        approvalId: id,
        kind: 'save',
        transactionId,
        proposalId: transaction.proposal_id,
        expectedVersionId: expected,
        contentHash: expectedContentHash,
        targetIdentityHash: transaction.base_identity_hash ?? null,
        identitySupport: transaction.identity_support ?? null,
        identity,
        deviceId,
        controlGeneration: effectiveGeneration,
        expiresAt,
      });
    });
    return this._issuedView({
      id,
      token,
      kind: 'save',
      proposalId: transaction.proposal_id,
      transactionId,
      acceptanceId: null,
      proposalHash: null,
      acceptedOperationsHash: null,
      expectedVersionId: expected,
      contentHash: expectedContentHash,
      targetIdentityHash: transaction.base_identity_hash ?? null,
      identitySupport: transaction.identity_support ?? null,
      identity,
      deviceId,
      controlGeneration: effectiveGeneration,
      expiresAt,
    });
  }

  consume({
    approvalId,
    token,
    kind,
    identity,
    deviceId = null,
    proposalId = null,
    transactionId = null,
    proposalHash = null,
    acceptedOperationsHash = null,
    expectedVersionId = null,
    contentHash = null,
    toolName = null,
    callId = null,
  } = {}) {
    requiredString(approvalId, 'approvalId');
    requiredString(token, 'token');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    if (!APPROVAL_KINDS.has(kind)) {
      fail('APPROVAL_KIND', 'Approval kind 必须是 apply、save 或 exec。');
    }
    const at = this.now();
    return runInTransaction(this.db, () => {
      const row = this._row(approvalId);
      if (!row) fail('APPROVAL_NOT_FOUND', 'Approval 不存在。');
      if (!tokenMatches(row.token_hash, token)) {
        fail('APPROVAL_TOKEN', 'Approval token 不匹配。');
      }
      if (row.kind !== kind) {
        fail('APPROVAL_KIND', 'Approval 不能被用于另一种操作。');
      }
      if (row.identity !== identity) {
        fail('APPROVAL_IDENTITY', 'Approval 属于其他身份。');
      }
      const expectedDevice = row.device_id ?? null;
      if (expectedDevice !== (deviceId ?? null)) {
        fail('APPROVAL_DEVICE', 'Approval 属于其他设备。');
      }
      if (row.used_at != null) fail('APPROVAL_USED', 'Approval 已被使用。');
      if (row.revoked_at != null) fail('APPROVAL_REVOKED', 'Approval 已被撤销。');
      if (Number(row.expires_at) <= at) fail('APPROVAL_EXPIRED', 'Approval 已过期。');
      // Defense in depth at the last host-controlled boundary before a
      // handler can write. The execution claim is the primary fence.
      this._executionFence({
        generation: Number(row.control_generation ?? 0),
        action: 'approval.consume',
      });

      if (kind === 'apply') {
        requiredString(proposalId, 'proposalId');
        if (row.proposal_id !== proposalId) {
          fail('APPROVAL_BINDING', 'Apply Approval 与 proposalId 不匹配。');
        }
        if (transactionId != null) {
          fail('APPROVAL_BINDING', 'Apply Approval 不能绑定 transactionId。');
        }
        let current;
        try {
          current = this.reviewAcceptanceService.assertCurrent({
            acceptanceId: row.review_acceptance_id,
            proposalId,
          });
        } catch (error) {
          if (error instanceof ReviewAcceptanceError) {
            fail('APPROVAL_STALE', 'Review Acceptance 已失效。', {
              acceptanceError: error.code,
            });
          }
          throw error;
        }
        if (['applied', 'saved'].includes(current.proposal.status)) {
          fail('APPROVAL_STALE', '提案已经应用或保存。');
        }
        const expectedHash = current.proposal.proposalHash;
        if (row.proposal_hash !== expectedHash
          || (proposalHash != null && proposalHash !== expectedHash)) {
          fail('APPROVAL_STALE', 'Proposal Hash 已变化。');
        }
        const expectedAcceptedHash = current.acceptance.acceptedOperationsHash;
        if (row.accepted_operations_hash !== expectedAcceptedHash
          || (acceptedOperationsHash != null
            && acceptedOperationsHash !== expectedAcceptedHash)) {
          fail('APPROVAL_STALE', 'Acceptance 内容 Hash 已变化。');
        }
        const expectedVersion = current.proposal.baseVersionId;
        if (row.expected_version_id !== expectedVersion
          || (expectedVersionId != null && expectedVersionId !== expectedVersion)) {
          fail('APPROVAL_STALE', '预期版本已变化。');
        }
        const expectedIdentity = current.proposal.baseIdentity?.identityHash ?? null;
        if (row.target_identity_hash != null
          && expectedIdentity != null
          && row.target_identity_hash !== expectedIdentity) {
          fail('APPROVAL_STALE', '文件身份已变化。');
        }
      } else if (kind === 'save') {
        requiredString(transactionId, 'transactionId');
        if (row.transaction_id !== transactionId) {
          fail('APPROVAL_BINDING', 'Save Approval 与 transactionId 不匹配。');
        }
        if (proposalId != null && row.proposal_id !== proposalId) {
          fail('APPROVAL_BINDING', 'Save Approval 与 proposalId 不匹配。');
        }
        const transaction = this.db.prepare(
          'SELECT * FROM edit_transactions WHERE id = ?',
        ).get(transactionId);
        if (!transaction) fail('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
        if (transaction.status === 'saved') {
          fail('TRANSACTION_ALREADY_SAVED', '编辑事务已经保存。');
        }
        if (transaction.status !== 'verified') {
          fail('TRANSACTION_NOT_VERIFIED', '事务未通过独立验证。');
        }
        if (row.expected_version_id !== transaction.base_version_id
          || (expectedVersionId != null
            && expectedVersionId !== transaction.base_version_id)) {
          fail('APPROVAL_STALE', '版本绑定不一致。');
        }
        if (row.content_hash !== transaction.working_content_hash
          || (contentHash != null && contentHash !== row.content_hash)) {
          fail('APPROVAL_STALE', '内容 Hash 绑定不一致。');
        }
        if (row.target_identity_hash != null
          && transaction.base_identity_hash != null
          && row.target_identity_hash !== transaction.base_identity_hash) {
          fail('APPROVAL_STALE', '文件身份绑定不一致。');
        }
      } else {
        requiredString(toolName, 'toolName');
        requiredString(contentHash, 'contentHash');
        if (row.tool_name !== toolName || row.content_hash !== contentHash) {
          fail('APPROVAL_BINDING', '命令 Approval 与工具或参数 Hash 不匹配。');
        }
      }

      const result = this.db.prepare(`
        UPDATE execution_approvals
        SET used_at = ?, used_call_id = ?
        WHERE id = ?
          AND project_id = ?
          AND token_hash = ?
          AND used_at IS NULL
          AND revoked_at IS NULL
          AND expires_at > ?
      `).run(at, callId, approvalId, this.projectId, row.token_hash, at);
      if (Number(result.changes) !== 1) {
        const latest = this._row(approvalId);
        if (latest?.used_at != null) fail('APPROVAL_USED', 'Approval 已被使用。');
        if (latest?.revoked_at != null) fail('APPROVAL_REVOKED', 'Approval 已被撤销。');
        if (latest && Number(latest.expires_at) <= at) fail('APPROVAL_EXPIRED', 'Approval 已过期。');
        fail('APPROVAL_CONSUME_FAILED', 'Approval 原子消费失败。');
      }
      this._audit(kind === 'exec' ? 'project.command.approval.consumed' : 'document.approval.consumed', {
        approvalId,
        kind,
        proposalId: row.proposal_id,
        transactionId: row.transaction_id,
        usedCallId: callId,
      });
      return {
        approvalId,
        kind,
        proposalId: row.proposal_id,
        transactionId: row.transaction_id,
        acceptedOperationsHash: row.accepted_operations_hash,
        expectedVersionId: row.expected_version_id,
        contentHash: row.content_hash,
        usedAt: at,
        usedCallId: callId ?? null,
      };
    });
  }

  /**
   * Non-consuming usability check: token hash, kind, identity/device, unused,
   * unrevoked, unexpired. It must never set used_at.
   */
  assertUsable({
    approvalId,
    token,
    kind,
    identity,
    deviceId = null,
  } = {}) {
    requiredString(approvalId, 'approvalId');
    requiredString(token, 'token');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    if (!APPROVAL_KINDS.has(kind)) {
      fail('APPROVAL_KIND', 'Approval kind 必须是 apply、save 或 exec。');
    }
    const row = this._row(approvalId);
    if (!row) fail('APPROVAL_NOT_FOUND', 'Approval 不存在。');
    if (!tokenMatches(row.token_hash, token)) {
      fail('APPROVAL_TOKEN', 'Approval token 不匹配。');
    }
    if (row.kind !== kind) fail('APPROVAL_KIND', 'Approval 不能被用于另一种操作。');
    if (row.identity !== identity) fail('APPROVAL_IDENTITY', 'Approval 属于其他身份。');
    if ((row.device_id ?? null) !== (deviceId ?? null)) {
      fail('APPROVAL_DEVICE', 'Approval 属于其他设备。');
    }
    if (row.used_at != null) fail('APPROVAL_USED', 'Approval 已被使用。');
    if (row.revoked_at != null) fail('APPROVAL_REVOKED', 'Approval 已被撤销。');
    if (Number(row.expires_at) <= this.now()) fail('APPROVAL_EXPIRED', 'Approval 已过期。');
    return this._view(row);
  }

  /**
   * Non-consuming binding check: proposal/transaction/version/content/
   * acceptance/identity binding. It must never set used_at or write audit.
   */
  assertBinding({
    approvalId,
    kind,
    proposalId = null,
    transactionId = null,
    proposalHash = null,
    acceptedOperationsHash = null,
    expectedVersionId = null,
    contentHash = null,
    toolName = null,
  } = {}) {
    requiredString(approvalId, 'approvalId');
    if (!APPROVAL_KINDS.has(kind)) {
      fail('APPROVAL_KIND', 'Approval kind 必须是 apply、save 或 exec。');
    }
    const row = this._row(approvalId);
    if (!row) fail('APPROVAL_NOT_FOUND', 'Approval 不存在。');
    if (row.kind !== kind) fail('APPROVAL_KIND', 'Approval 不能被用于另一种操作。');

    if (kind === 'apply') {
      requiredString(proposalId, 'proposalId');
      if (row.proposal_id !== proposalId) {
        fail('APPROVAL_BINDING', 'Apply Approval 与 proposalId 不匹配。');
      }
      if (transactionId != null) {
        fail('APPROVAL_BINDING', 'Apply Approval 不能绑定 transactionId。');
      }
      let current;
      try {
        current = this.reviewAcceptanceService.assertCurrent({
          acceptanceId: row.review_acceptance_id,
          proposalId,
        });
      } catch (error) {
        if (error instanceof ReviewAcceptanceError) {
          fail('APPROVAL_STALE', 'Review Acceptance 已失效。', {
            acceptanceError: error.code,
          });
        }
        throw error;
      }
      if (['applied', 'saved'].includes(current.proposal.status)) {
        fail('APPROVAL_STALE', '提案已经应用或保存。');
      }
      const expectedHash = current.proposal.proposalHash;
      if (row.proposal_hash !== expectedHash
        || (proposalHash != null && proposalHash !== expectedHash)) {
        fail('APPROVAL_STALE', 'Proposal Hash 已变化。');
      }
      const expectedAcceptedHash = current.acceptance.acceptedOperationsHash;
      if (row.accepted_operations_hash !== expectedAcceptedHash
        || (acceptedOperationsHash != null
          && acceptedOperationsHash !== expectedAcceptedHash)) {
        fail('APPROVAL_STALE', 'Acceptance 内容 Hash 已变化。');
      }
      const expectedVersion = current.proposal.baseVersionId;
      if (row.expected_version_id !== expectedVersion
        || (expectedVersionId != null && expectedVersionId !== expectedVersion)) {
        fail('APPROVAL_STALE', '预期版本已变化。');
      }
      const expectedIdentity = current.proposal.baseIdentity?.identityHash ?? null;
      if (row.target_identity_hash != null
        && expectedIdentity != null
        && row.target_identity_hash !== expectedIdentity) {
        fail('APPROVAL_STALE', '文件身份已变化。');
      }
    } else if (kind === 'save') {
      requiredString(transactionId, 'transactionId');
      if (row.transaction_id !== transactionId) {
        fail('APPROVAL_BINDING', 'Save Approval 与 transactionId 不匹配。');
      }
      if (proposalId != null && row.proposal_id !== proposalId) {
        fail('APPROVAL_BINDING', 'Save Approval 与 proposalId 不匹配。');
      }
      const transaction = this.db.prepare(
        'SELECT * FROM edit_transactions WHERE id = ?',
      ).get(transactionId);
      if (!transaction) fail('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
      if (transaction.status === 'saved') {
        fail('TRANSACTION_ALREADY_SAVED', '编辑事务已经保存。');
      }
      if (transaction.status !== 'verified') {
        fail('TRANSACTION_NOT_VERIFIED', '事务未通过独立验证。');
      }
      if (row.expected_version_id !== transaction.base_version_id
        || (expectedVersionId != null
          && expectedVersionId !== transaction.base_version_id)) {
        fail('APPROVAL_STALE', '版本绑定不一致。');
      }
      if (row.content_hash !== transaction.working_content_hash
        || (contentHash != null && contentHash !== row.content_hash)) {
        fail('APPROVAL_STALE', '内容 Hash 绑定不一致。');
      }
      if (row.target_identity_hash != null
        && transaction.base_identity_hash != null
        && row.target_identity_hash !== transaction.base_identity_hash) {
        fail('APPROVAL_STALE', '文件身份绑定不一致。');
      }
    } else {
      requiredString(toolName, 'toolName');
      requiredString(contentHash, 'contentHash');
      if (row.tool_name !== toolName || row.content_hash !== contentHash) {
        fail('APPROVAL_BINDING', '命令 Approval 与工具或参数 Hash 不匹配。');
      }
    }
    return this._view(row);
  }

  revoke({ approvalId, identity, deviceId = null } = {}) {
    requiredString(approvalId, 'approvalId');
    requiredString(identity, 'identity');
    optionalDevice(deviceId);
    const row = this._row(approvalId);
    if (!row) fail('APPROVAL_NOT_FOUND', 'Approval 不存在。');
    if (row.identity !== identity) fail('APPROVAL_IDENTITY', 'Approval 属于其他身份。');
    if ((row.device_id ?? null) !== (deviceId ?? null)) {
      fail('APPROVAL_DEVICE', 'Approval 属于其他设备。');
    }
    if (row.used_at != null) fail('APPROVAL_USED', '已使用的 Approval 不能撤销。');
    if (row.revoked_at != null) return this._view(row);
    const at = this.now();
    this._transaction(() => {
      const result = this.db.prepare(`
        UPDATE execution_approvals
        SET revoked_at = ?
        WHERE id = ? AND project_id = ? AND revoked_at IS NULL AND used_at IS NULL
      `).run(at, approvalId, this.projectId);
      if (Number(result.changes) !== 1) {
        const latest = this._row(approvalId);
        if (latest?.used_at != null) fail('APPROVAL_USED', '已使用的 Approval 不能撤销。');
        fail('APPROVAL_REVOKE_FAILED', 'Approval 撤销失败。');
      }
      this._audit('document.approval.revoked', {
        approvalId,
        kind: row.kind,
        identity,
        deviceId,
      });
    });
    return this.get(approvalId);
  }

  /**
   * B4 project kill: revoke every unused, unrevoked approval in one statement.
   * This method joins the caller's transaction when one is open, so the
   * generation fence and approval revocation commit (or roll back) together.
   * Already-consumed approvals are reported, never rewritten as revoked.
   */
  revokeAllForProject({ reason = null, actor = null } = {}) {
    return this._transaction(() => {
      const at = this.now();
      const rows = this.db.prepare(`
        SELECT id, kind, proposal_id, transaction_id
        FROM execution_approvals
        WHERE project_id = ?
          AND revoked_at IS NULL
          AND used_at IS NULL
        ORDER BY issued_at ASC, rowid ASC
      `).all(this.projectId);
      const used = this.db.prepare(`
        SELECT COUNT(*) AS count FROM execution_approvals
        WHERE project_id = ? AND used_at IS NOT NULL AND revoked_at IS NULL
      `).get(this.projectId).count;
      const result = this.db.prepare(`
        UPDATE execution_approvals
        SET revoked_at = ?
        WHERE project_id = ?
          AND revoked_at IS NULL
          AND used_at IS NULL
      `).run(at, this.projectId);
      if (Number(result.changes) !== rows.length) {
        fail('APPROVAL_REVOKE_FAILED', '批量撤销未能在同一事务内线性化。');
      }
      const approvalIds = rows.map((row) => row.id);
      this._audit('document.approval.revoked-all', {
        reason,
        actor,
        revokedCount: approvalIds.length,
        alreadyConsumed: used,
        approvalIds,
        approvals: rows.map((row) => ({
          approvalId: row.id,
          kind: row.kind,
          proposalId: row.proposal_id,
          transactionId: row.transaction_id,
        })),
      });
      return {
        revoked: approvalIds.length,
        approvalIds,
        alreadyConsumed: Number(used),
        revokedAt: at,
      };
    });
  }

  get(approvalId) {
    const row = this._row(approvalId);
    if (!row) fail('APPROVAL_NOT_FOUND', 'Approval 不存在。');
    return this._view(row);
  }

  listForProposal(proposalId) {
    return this.db.prepare(`
      SELECT * FROM execution_approvals
      WHERE project_id = ? AND proposal_id = ?
      ORDER BY issued_at DESC, rowid DESC
    `).all(this.projectId, proposalId).map((row) => this._view(row));
  }

  _row(approvalId) {
    return this.db.prepare(`
      SELECT * FROM execution_approvals WHERE id = ? AND project_id = ?
    `).get(approvalId, this.projectId);
  }

  _insert({
    id, kind, toolName, proposalId, transactionId, reviewAcceptanceId,
    proposalHash, acceptedOperationsHash, expectedVersionId, contentHash,
    targetIdentityHash = null, identitySupport = null,
    identity, deviceId, tokenHash, issuedAt, expiresAt, controlGeneration = 0,
  }) {
    this.db.prepare(`
      INSERT INTO execution_approvals
        (id, project_id, kind, tool_name, proposal_id, transaction_id,
         review_acceptance_id, proposal_hash, accepted_operations_hash,
         expected_version_id, content_hash, target_identity_hash, identity_support,
         identity, device_id, token_hash, issued_at, expires_at, control_generation,
         used_at, used_call_id, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
    `).run(
      id, this.projectId, kind, toolName, proposalId, transactionId,
      reviewAcceptanceId, proposalHash, acceptedOperationsHash,
      expectedVersionId, contentHash, targetIdentityHash, identitySupport,
      identity, deviceId, tokenHash, issuedAt, expiresAt, controlGeneration,
    );
  }

  _issuedView(data) {
    return { ...data };
  }

  _executionFence({ generation = null, action }) {
    if (!this.executionControl) {
      return { generation: generation ?? 0, blocked: false };
    }
    return this.executionControl.assertExecutionAllowed({ generation, action });
  }

  _transaction(fn) {
    return runInTransaction(this.db, fn);
  }

  _view(row) {
    return {
      id: row.id,
      kind: row.kind,
      toolName: row.tool_name,
      proposalId: row.proposal_id,
      transactionId: row.transaction_id,
      reviewAcceptanceId: row.review_acceptance_id,
      proposalHash: row.proposal_hash,
      acceptedOperationsHash: row.accepted_operations_hash,
      expectedVersionId: row.expected_version_id,
      contentHash: row.content_hash,
      targetIdentityHash: row.target_identity_hash ?? null,
      identitySupport: row.identity_support ?? null,
      identity: row.identity,
      deviceId: row.device_id,
      controlGeneration: Number(row.control_generation ?? 0),
      issuedAt: row.issued_at,
      expiresAt: row.expires_at,
      usedAt: row.used_at,
      usedCallId: row.used_call_id,
      revokedAt: row.revoked_at,
    };
  }

  _audit(action, payload) {
    try {
      this.audit.append(action, payload);
    } catch {
      // Audit failure must not silently authorize or consume.
      throw new ExecutionApprovalError('APPROVAL_AUDIT_FAILED', '审批审计写入失败。');
    }
  }
}

export function createExecutionApprovalService(options) {
  return new ExecutionApprovalService(options);
}
