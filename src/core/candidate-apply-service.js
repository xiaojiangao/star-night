import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { AuditLog } from './audit-log.js';
import { runInTransaction } from './transaction.js';
import {
  createCandidateDiffService,
  validateCandidatePath,
} from './candidate-diff-service.js';
import { textHash } from './search-replace-diff.js';

export class CandidateApplyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CandidateApplyError';
    this.code = code;
    Object.assign(this, details);
  }
}

function normalizeText(value) {
  return String(value ?? '').replace(/\r\n/g, '\n');
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function safeProjectFile(root, relativePath) {
  const absolute = path.resolve(root, String(relativePath ?? ''));
  const rootReal = realpathSync(root);
  const relative = path.relative(root, absolute);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new CandidateApplyError('PATH_ESCAPE', `路径越出项目：${relativePath}`);
  }
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    throw new CandidateApplyError('SYMLINK_REJECTED', `拒绝符号链接路径：${relativePath}`);
  }
  const real = realpathSync(absolute);
  const realRelative = path.relative(rootReal, real);
  if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new CandidateApplyError('PATH_ESCAPE', `路径解析到项目外：${relativePath}`);
  }
  if (!statSync(real).isFile()) {
    throw new CandidateApplyError('NOT_A_FILE', `不是普通文件：${relativePath}`);
  }
  return real;
}

/**
 * Applies one validated candidate to an EditService working copy, reusing the
 * existing Review Acceptance / Apply Approval / Verify chain. It never writes
 * the project file; saveWithApproval remains a separate, explicit action.
 */
export class CandidateApplyService {
  constructor({
    db,
    projectId,
    root,
    docs,
    edit,
    reviews,
    approvals,
    gateway = null,
  }) {
    if (!db || !projectId || !root) {
      throw new Error('CandidateApplyService 需要 db / projectId / root。');
    }
    if (!docs || !edit || !reviews || !approvals) {
      throw new Error('CandidateApplyService 需要 DocumentService / EditService / ReviewAcceptance / Approval。');
    }
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.docs = docs;
    this.edit = edit;
    this.reviews = reviews;
    this.approvals = approvals;
    this.gateway = gateway;
    this.candidates = createCandidateDiffService({
      db,
      projectId,
      root: this.root,
    });
  }

  _candidate(candidateId) {
    const candidate = this.candidates.get(candidateId);
    if (!candidate) throw new CandidateApplyError('CANDIDATE_NOT_FOUND', '找不到候选 Diff。');
    if (candidate.status !== 'validated') {
      throw new CandidateApplyError(
        'CANDIDATE_NOT_VALIDATED',
        `候选状态必须是 validated；当前：${candidate.status}`,
      );
    }
    const files = Array.isArray(candidate.files) ? candidate.files : [];
    if (files.length !== 1) {
      throw new CandidateApplyError(
        'MULTI_FILE_UNSUPPORTED',
        '当前单文件 Apply 只支持一个目标文件。',
      );
    }
    return { candidate, file: files[0] };
  }

  _existingApply(candidateId) {
    const row = this.db.prepare(`
      SELECT t.* FROM edit_transactions t
      JOIN edit_proposals p ON p.id = t.proposal_id
      WHERE p.run_id = ? ORDER BY t.created_at DESC LIMIT 1
    `).get(`candidate:${candidateId}`);
    if (!row) return null;
    return {
      transactionId: row.id,
      proposalId: row.proposal_id,
      sessionId: row.session_id,
      status: row.status,
      verification: row.verification ? JSON.parse(row.verification) : null,
    };
  }

  async apply(candidateId, {
    sandboxResult,
    identity,
    deviceId = null,
  } = {}) {
    if (!identity) throw new CandidateApplyError('IDENTITY_REQUIRED', 'Apply 需要宿主身份。');
    if (sandboxResult?.status !== 'PASS' || sandboxResult?.candidateId !== candidateId) {
      throw new CandidateApplyError(
        'SANDBOX_NOT_PASSED',
        '候选必须先通过沙箱验证（PASS）才能 Apply。',
        { status: sandboxResult?.status ?? 'not_run' },
      );
    }
    const { candidate, file } = this._candidate(candidateId);
    const existing = this._existingApply(candidate.id);
    if (existing) {
      if (['preparing', 'saving'].includes(existing.status)) {
        throw new CandidateApplyError(
          'APPLY_IN_PROGRESS',
          `候选已有进行中的事务：${existing.transactionId}`,
        );
      }
      if (existing.status === 'applied') {
        const verified = this.edit.verify(existing.transactionId, { verifiedBy: identity });
        return {
          candidateId: candidate.id,
          sessionId: existing.sessionId,
          proposalId: existing.proposalId,
          transactionId: existing.transactionId,
          transaction: verified,
          verification: verified.verification,
          idempotent: true,
        };
      }
      if (['verified', 'saved'].includes(existing.status)) {
        return {
          candidateId: candidate.id,
          sessionId: existing.sessionId,
          proposalId: existing.proposalId,
          transactionId: existing.transactionId,
          transaction: {
            transactionId: existing.transactionId,
            status: existing.status,
            verification: existing.verification,
          },
          verification: existing.verification,
          idempotent: true,
        };
      }
      throw new CandidateApplyError(
        'APPLY_PREVIOUS_FAILED',
        `候选上一次 Apply 状态为 ${existing.status}，不能自动重试。`,
        { transactionId: existing.transactionId },
      );
    }

    const staleProposal = this.db.prepare(`
      SELECT id, session_id, status FROM edit_proposals
      WHERE run_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(`candidate:${candidate.id}`);
    if (staleProposal) {
      this.db.prepare("UPDATE edit_proposals SET status = 'rejected' WHERE id = ?")
        .run(staleProposal.id);
      try {
        this.docs.close(staleProposal.session_id);
      } catch {
        // Session may already be closed.
      }
    }

    const allowed = candidate.scope?.allowedFiles ?? [];
    const checked = validateCandidatePath(this.root, String(file.path), allowed);
    const target = checked.absolute;
    const current = normalizeText(readFileSync(target, 'utf8'));
    if (textHash(current) !== textHash(normalizeText(file.before))) {
      throw new CandidateApplyError(
        'BASE_HASH_MISMATCH',
        '候选基线哈希与当前文件不一致，不能 Apply。',
      );
    }

    const opened = this.docs.open({ relPath: checked.path, mode: 'edit' });
    const sessionId = opened.session.sessionId;
    let proposalId = null;
    let transactionId = null;
    try {
      const read = this.docs.read(sessionId);
      if (!read.format.isText || read.content == null) {
        throw new CandidateApplyError('UNSUPPORTED_FORMAT', '当前候选目标不是可编辑文本文件。');
      }
      if (read.stale || normalizeText(read.content) !== normalizeText(file.before)) {
        throw new CandidateApplyError('SESSION_STALE', '文件在 Apply 前发生变化。');
      }

      const proposal = this.edit.createProposal({
        sessionId,
        operations: [{
          op: 'replace_text',
          start: 0,
          end: read.content.length,
          before: read.content,
          after: normalizeText(file.after),
        }],
        rationale: `应用已通过沙箱验证的候选 ${candidate.id}`,
        runId: `candidate:${candidate.id}`,
        createdBy: identity,
      });
      proposalId = proposal.proposalId;
      this.edit.review(proposal.proposalId, {
        decisions: proposal.operations.map((operation) => ({
          operationId: operation.id,
          decision: 'accept',
        })),
        reviewer: identity,
      });
      const acceptance = this.reviews.capture({
        proposalId: proposal.proposalId,
        reviewerIdentity: identity,
        deviceId,
      });
      const approval = this.approvals.issueApplyApproval({
        proposalId: proposal.proposalId,
        acceptanceId: acceptance.id,
        identity,
        deviceId,
      });
      const applied = this.edit.applyWithApproval(proposal.proposalId, {
        approvalId: approval.id,
        token: approval.token,
        identity,
        deviceId,
        idempotencyKey: `candidate:${candidate.id}`,
        appliedBy: identity,
      });
      transactionId = applied.transaction.transactionId;
      const verified = this.edit.verify(transactionId, {
        verifiedBy: identity,
      });
      return {
        candidateId: candidate.id,
        sessionId,
        proposalId: proposal.proposalId,
        acceptanceId: acceptance.id,
        approvalId: approval.id,
        transactionId,
        transaction: verified,
        verification: verified.verification,
        idempotent: false,
      };
    } catch (error) {
      if (!transactionId) {
        if (proposalId) {
          try {
            this.db.prepare("UPDATE edit_proposals SET status = 'rejected' WHERE id = ?")
              .run(proposalId);
          } catch {
            // Best effort cleanup.
          }
        }
        try {
          this.docs.close(sessionId);
        } catch {
          // Session may already be closed.
        }
      }
      throw error;
    }
  }

  async rollback(transactionId, { identity, deviceId = null } = {}) {
    if (!identity) throw new CandidateApplyError('IDENTITY_REQUIRED', 'Rollback 需要宿主身份。');
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new CandidateApplyError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (row.status !== 'saved') {
      throw new CandidateApplyError(
        'ROLLBACK_REQUIRES_SAVED',
        `只有已保存事务可以回滚；当前：${row.status}`,
      );
    }
    const proposal = this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(row.proposal_id);
    if (!proposal) throw new CandidateApplyError('PROPOSAL_NOT_FOUND', '提案不存在。');
    const candidateMatch = String(proposal.run_id ?? '').match(/^candidate:(.+)$/);
    if (!candidateMatch) {
      throw new CandidateApplyError('NOT_CANDIDATE_TRANSACTION', '事务不是由候选 Apply 产生。');
    }
    const candidateId = candidateMatch[1];
    const document = this.db.prepare(
      'SELECT rel_path, current_hash FROM documents WHERE id = ?',
    ).get(row.document_id);
    if (!document) throw new CandidateApplyError('DOCUMENT_NOT_FOUND', '目标文档不存在。');
    const target = safeProjectFile(this.root, document.rel_path);
    const displacedRelative = row.displaced_path
      || path.posix.join('.startnight', 'displaced', transactionId, 'original.bin');
    if (!existsSync(path.join(this.root, displacedRelative))) {
      throw new CandidateApplyError('ROLLBACK_BACKUP_MISSING', '找不到 displaced 原始备份。');
    }
    const displaced = safeProjectFile(this.root, displacedRelative);
    const backupHash = sha256File(displaced);
    if (backupHash !== row.base_content_hash) {
      throw new CandidateApplyError('ROLLBACK_BACKUP_MISMATCH', 'displaced 备份不是审批绑定的 base 对象。');
    }

    const targetHash = sha256File(target);
    const alreadyRestored = targetHash === row.base_content_hash;
    if (!alreadyRestored && targetHash !== row.working_content_hash) {
      throw new CandidateApplyError('ROLLBACK_TARGET_MISMATCH', '当前文件既不是原始 base，也不是该事务保存的候选。');
    }
    const candidateNow = this.db.prepare(`
      SELECT status FROM change_proposal_candidates
      WHERE id = ? AND project_id = ?
    `).get(candidateId, this.projectId);
    const alreadyRecorded = alreadyRestored
      && proposal.status === 'rolled_back'
      && candidateNow?.status === 'failed'
      && String(row.error ?? '').startsWith('candidate rollback');
    if (alreadyRecorded) {
      return {
        transactionId,
        candidateId,
        restoredHash: row.base_content_hash,
        documentVersion: null,
        rolledBackAt: row.saved_at ?? Date.now(),
        idempotent: true,
        reconciledOnly: true,
      };
    }

    const callId = this.gateway?.beginCall({
      tool: 'document.rollback',
      args: { transactionId },
      risk: 'high',
      reversibility: 'irreversible',
      policy: 'allow',
      decision: 'auto',
    }) ?? null;
    try {
      if (!alreadyRestored) {
        copyFileSync(displaced, `${target}.rollback.tmp`);
        renameSync(`${target}.rollback.tmp`, target);
        if (sha256File(target) !== row.base_content_hash) {
          throw new CandidateApplyError('ROLLBACK_FAILED', '回滚后文件哈希与原始 base 不一致。');
        }
      }

      const now = Date.now();
      let documentVersion = null;
      if (document.current_hash !== row.base_content_hash) {
        // DocumentService owns its own transaction; do this before the
        // reconcile transaction so a retry can skip the file write.
        const opened = this.docs.open({ relPath: document.rel_path, mode: 'read' });
        this.docs.close(opened.session.sessionId);
        documentVersion = opened.version;
      }
      runInTransaction(this.db, () => {
        // C3.1 frozen state machine has no `rolled_back` transaction status.
        // Record the rollback on the transaction error, proposal, candidate
        // JSON/row and audit log; saved remains historical fact.
        this.db.prepare('UPDATE edit_transactions SET error = ? WHERE id = ?')
          .run('candidate rollback to base', transactionId);
        this.db.prepare("UPDATE edit_proposals SET status = 'rolled_back' WHERE id = ?")
          .run(row.proposal_id);
        const candidateRow = this.db.prepare(`
          SELECT candidate_json FROM change_proposal_candidates
          WHERE id = ? AND project_id = ?
        `).get(candidateId, this.projectId);
        if (candidateRow) {
          let body = {};
          try { body = JSON.parse(candidateRow.candidate_json); } catch { body = {}; }
          body.status = 'failed';
          body.rollback = {
            at: now,
            transactionId,
            reason: 'candidate rollback to base',
            restoredHash: row.base_content_hash,
          };
          this.db.prepare(`
            UPDATE change_proposal_candidates SET status = 'failed', candidate_json = ?
            WHERE id = ? AND project_id = ?
          `).run(JSON.stringify(body), candidateId, this.projectId);
        }
        new AuditLog({ db: this.db, projectId: this.projectId }).append('candidate.rollback', {
          transactionId,
          proposalId: row.proposal_id,
          candidateId,
          restoredHash: row.base_content_hash,
          identity,
          deviceId,
          reconciledOnly: alreadyRestored,
        });
      });
      if (callId) {
        this.gateway.finishCall(callId, {
          status: 'succeeded',
          resultHash: row.base_content_hash,
        });
      }
      return {
        transactionId,
        candidateId,
        restoredHash: row.base_content_hash,
        documentVersion,
        rolledBackAt: now,
        idempotent: alreadyRestored,
        reconciledOnly: alreadyRestored,
      };
    } catch (error) {
      if (callId) {
        this.gateway.finishCall(callId, { status: 'failed', error: error.message });
      }
      throw error;
    }
  }

  async save(transactionId, { identity, deviceId = null } = {}) {
    if (!identity) throw new CandidateApplyError('IDENTITY_REQUIRED', 'Save 需要宿主身份。');
    const approval = this.approvals.issueSaveApproval({
      transactionId,
      identity,
      deviceId,
    });
    const saved = this.edit.saveWithApproval(transactionId, {
      approvalId: approval.id,
      token: approval.token,
      identity,
      deviceId,
    });
    return {
      transactionId,
      approvalId: approval.id,
      transaction: saved.transaction,
      version: saved.save?.version ?? null,
      idempotent: saved.idempotent,
    };
  }
}

export function createCandidateApplyService(options) {
  return new CandidateApplyService(options);
}
