import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';

import {
  captureFileIdentity,
  compareFileIdentity,
  identityFromRow,
  identityHash,
  identitySupportOf,
} from './file-identity.js';
import { createSaveBackupService } from './save-backup-service.js';
import {
  DocumentError,
  createDocumentService,
  detectTextFormat,
  encodeText,
  normalizeTextForSave,
} from './document-service.js';
import { runInTransaction } from './transaction.js';

export class EditError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EditError';
    this.code = code;
  }
}

const DEFAULT_CHECKS = {
  json: 'json',
  jsonc: null,
  xml: 'xml',
  csv: 'csv_columns',
  tsv: 'csv_columns',
  js: 'js_syntax',
  mjs: 'js_syntax',
  cjs: 'js_syntax',
};

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function operationRange(row) {
  const target = parseJson(row.target, {});
  const start = Number.isInteger(target.start) ? target.start : target.at;
  const end = Number.isInteger(target.end) ? target.end : target.at;
  return { start, end };
}

function proposalHashForRow(row, operations) {
  return proposalHash({
    taskId: row.task_id,
    workPackageId: row.work_package_id,
    documentId: row.document_id,
    sessionId: row.session_id,
    baseVersionId: row.base_version_id,
    baseContentHash: row.base_content_hash,
    rationale: row.rationale,
    evidenceRefs: parseJson(row.evidence_refs, []),
    verificationPlan: parseJson(row.verification_plan, null),
    operations: operations.map((operation) => {
      const range = operationRange(operation);
      return {
        op: operation.op,
        start: range.start,
        end: range.end,
        before: operation.before_value || '',
        after: operation.after_value || '',
      };
    }),
  });
}

function atomicWrite(file, buffer) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeSync(fd, buffer);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}

function lineAt(text, offset) {
  return String(text).slice(0, Math.max(0, offset)).split('\n').length;
}

function normalizeOperation(input, index, baseText) {
  if (!input || typeof input !== 'object') {
    throw new EditError('OPERATION_INVALID', `第 ${index + 1} 个操作不是对象。`);
  }
  const op = String(input.op);
  const after = input.after == null ? '' : String(input.after);
  const before = input.before == null ? '' : String(input.before);
  if (op === 'insert_text') {
    const at = Number(input.at);
    if (!Number.isInteger(at) || at < 0 || at > baseText.length) {
      throw new EditError('OPERATION_INVALID', `插入位置无效：${input.at}`);
    }
    return {
      id: randomUUID(),
      index,
      op,
      start: at,
      end: at,
      before: '',
      after,
      target: JSON.stringify({ at }),
      metadata: input.metadata ?? null,
    };
  }
  const start = Number(input.start);
  const end = Number(input.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > baseText.length) {
    throw new EditError('OPERATION_INVALID', `修改范围无效：${input.start}-${input.end}`);
  }
  if (baseText.slice(start, end) !== before) {
    throw new EditError('OPERATION_BEFORE_MISMATCH', `第 ${index + 1} 个操作的 before 与目标原文不一致。`);
  }
  if (op !== 'replace_text' && op !== 'delete_text') {
    throw new EditError('OPERATION_UNSUPPORTED', `不支持的编辑操作：${op}`);
  }
  return {
    id: randomUUID(),
    index,
    op,
    start,
    end,
    before,
    after: op === 'delete_text' ? '' : after,
    target: JSON.stringify({ start, end }),
    metadata: input.metadata ?? null,
  };
}

function validateNoOverlap(operations) {
  const sorted = [...operations].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1];
    const current = sorted[i];
    if (current.start < previous.end || (current.start === previous.start)) {
      throw new EditError('OPERATION_OVERLAP', '修改操作范围重叠，无法独立审阅/应用。');
    }
  }
}

function applyOperations(baseText, operations) {
  const ordered = [...operations].sort((a, b) => b.start - a.start || b.end - a.end);
  let text = baseText;
  for (const operation of ordered) {
    if (text.slice(operation.start, operation.end) !== operation.before) {
      throw new EditError('OPERATION_STALE', `操作 ${operation.id} 的原文已变化。`);
    }
    text = `${text.slice(0, operation.start)}${operation.after}${text.slice(operation.end)}`;
  }
  return text;
}

function diffForOperation(baseText, operation) {
  const startLine = lineAt(baseText, operation.start);
  const endLine = lineAt(baseText, operation.end);
  return {
    id: operation.id,
    op: operation.op,
    target: parseJson(operation.target, null),
    locator: startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`,
    before: operation.before,
    after: operation.after,
    reviewStatus: operation.review_status ?? operation.reviewStatus ?? 'pending',
    unified: `--- before\n+++ after\n-${operation.before || ''}\n+${operation.after || ''}`,
  };
}

function proposalHash({ taskId, workPackageId, documentId, sessionId, baseVersionId, baseContentHash, rationale, evidenceRefs, verificationPlan, operations }) {
  return sha256(Buffer.from(stable({
    taskId: taskId ?? null,
    workPackageId: workPackageId ?? null,
    documentId,
    sessionId,
    baseVersionId,
    baseContentHash,
    rationale,
    evidenceRefs: evidenceRefs ?? [],
    verificationPlan: verificationPlan ?? null,
    operations: operations.map((operation) => ({
      op: operation.op,
      start: operation.start,
      end: operation.end,
      before: operation.before,
      after: operation.after,
    })),
  }), 'utf8'));
}

function defaultChecks(relPath) {
  const ext = path.extname(relPath).slice(1).toLowerCase();
  const check = DEFAULT_CHECKS[ext];
  return ['non_empty', ...(check ? [check] : [])];
}

function validateXml(text) {
  const stack = [];
  const stripped = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '');
  const tag = /<\/?([A-Za-z_][\w:.-]*)(?:\s[^<>]*?)?\/?>/g;
  let match;
  while ((match = tag.exec(stripped))) {
    const raw = match[0];
    const name = match[1];
    if (raw.startsWith('</')) {
      if (stack.pop() !== name) return false;
    } else if (!raw.endsWith('/>')) {
      stack.push(name);
    }
  }
  return stack.length === 0;
}

function parseCsvRows(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell); cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = []; cell = '';
    } else {
      cell += char;
    }
  }
  if (quoted) throw new EditError('VERIFY_CSV', 'CSV 引号未闭合。');
  if (cell || row.length) { row.push(cell); if (row.some((value) => value.length > 0)) rows.push(row); }
  return rows;
}

function runFormatChecks({ document, text, checks }) {
  const ext = path.extname(document.rel_path).slice(1).toLowerCase();
  const results = [];
  for (const check of checks) {
    try {
      if (check === 'non_empty') {
        if (!text.trim()) throw new EditError('VERIFY_EMPTY', '修改后内容为空。');
      } else if (check === 'json') {
        JSON.parse(text);
      } else if (check === 'xml') {
        if (!validateXml(text)) throw new EditError('VERIFY_XML', 'XML 结构不平衡。');
      } else if (check === 'csv_columns') {
        const rows = parseCsvRows(text, ext === 'tsv' ? '\t' : ',');
        if (rows.length > 0) {
          const count = rows[0].length;
          if (rows.some((row) => row.length !== count)) {
            throw new EditError('VERIFY_CSV', 'CSV 列数不一致。');
          }
        }
      } else if (check === 'js_syntax') {
        const target = path.join(document.root, '.startnight', 'verify', `${process.pid}-${Date.now()}.${ext}`);
        atomicWrite(target, Buffer.from(text, 'utf8'));
        try {
          const result = spawnSync(process.execPath, ['--check', target], {
            encoding: 'utf8',
            timeout: 10_000,
            env: {
              ...process.env,
              ...(process.versions?.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            },
          });
          if (result.error?.code === 'ETIMEDOUT') {
            throw new EditError('VERIFY_TIMEOUT', 'JavaScript 语法检查超时。');
          }
          if (result.status !== 0) {
            throw new EditError('VERIFY_CODE', result.stderr?.trim() || 'JavaScript 语法检查失败。');
          }
        } finally {
          try { unlinkSync(target); } catch { /* best effort */ }
        }
      } else {
        throw new EditError('VERIFY_UNSUPPORTED', `不支持的验证项：${check}`);
      }
      results.push({ check, ok: true });
    } catch (error) {
      results.push({ check, ok: false, error: error.message });
    }
  }
  return results;
}

function parseJsonObject(text) {
  const raw = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new EditError('MODEL_UPDATE_INVALID', '模型没有返回 JSON 修改方案。');
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new EditError('MODEL_UPDATE_INVALID', '模型返回的修改方案不是合法 JSON。');
  }
}

/**
 * Convert a model's { rationale, edits:[{find, replace}] } response into
 * offset-based operations. The model never supplies offsets directly; the
 * server locates each exact `find` within the selected range (or a unique
 * occurrence in the file) so a hallucinated offset cannot target wrong text.
 */
export function operationsFromModelResponse(responseText, baseText, {
  selection = null,
  maxEdits = 20,
} = {}) {
  const parsed = parseJsonObject(responseText);
  const edits = Array.isArray(parsed.edits) ? parsed.edits : parsed.operations;
  if (!Array.isArray(edits) || !edits.length) {
    throw new EditError('MODEL_UPDATE_EMPTY', '模型没有提出可审阅的修改项。');
  }
  if (edits.length > maxEdits) {
    throw new EditError('MODEL_UPDATE_TOO_LARGE', `修改项超过 ${maxEdits} 个。`);
  }
  const searchStart = Number.isInteger(selection?.start) ? selection.start : 0;
  const searchEnd = Number.isInteger(selection?.end) ? selection.end : baseText.length;
  const operations = [];
  for (const edit of edits) {
    const find = String(edit?.find ?? edit?.before ?? '');
    const replace = String(edit?.replace ?? edit?.after ?? '');
    if (!find) throw new EditError('MODEL_UPDATE_INVALID', '修改项缺少 find 原文。');
    const scope = baseText.slice(searchStart, searchEnd);
    const first = scope.indexOf(find);
    if (first < 0) throw new EditError('MODEL_UPDATE_NOT_FOUND', `修改原文不在当前选区/文件中：${find.slice(0, 80)}`);
    if (scope.indexOf(find, first + 1) >= 0) {
      throw new EditError('MODEL_UPDATE_AMBIGUOUS', `修改原文出现多次，需要更精确的选区：${find.slice(0, 80)}`);
    }
    const start = searchStart + first;
    operations.push({
      op: replace ? 'replace_text' : 'delete_text',
      start,
      end: start + find.length,
      before: find,
      after: replace,
      metadata: { source: 'agent', reason: edit.reason ?? null },
    });
  }
  return {
    rationale: String(parsed.rationale ?? parsed.summary ?? 'AI 修改提案'),
    operations,
  };
}

/**
 * M3 edit transaction service. Proposals are immutable; review is per
 * operation; apply produces a working copy; verify is independent; save is a
 * separate, explicit DocumentService write.
 */
export class EditService {
  constructor({
    db, projectId, root, documentService = null, now = () => Date.now(),
    approvalService = null, toolGateway = null, backupService = null,
    sessionLifecycle = null,
  } = {}) {
    if (!db || !projectId || !root) throw new EditError('EDIT_ARGS', 'EditService 参数不完整。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.now = now;
    this.docs = documentService ?? createDocumentService({ db, projectId, root, now });
    this.approvalService = approvalService;
    this.toolGateway = toolGateway;
    this.backupService = backupService ?? createSaveBackupService({ db, projectId, root, now });
    this.sessionLifecycle = sessionLifecycle;
  }

  _notifyProposalTerminal(proposalId) {
    if (!this.sessionLifecycle
      || typeof this.sessionLifecycle.requestForProposal !== 'function') {
      return null;
    }
    try {
      return this.sessionLifecycle.requestForProposal({
        proposalId,
        reason: 'proposal_terminal',
      });
    } catch {
      // A lifecycle notification must never turn a successful review/save
      // into a failure. Cleanup failures are recorded by the lifecycle service.
      return null;
    }
  }

  _tx(fn) {
    // An outer transaction (for example Review + Acceptance) owns commit/
    // rollback; joining it is intentional and avoids nested BEGIN failures.
    return runInTransaction(this.db, fn);
  }

  /**
   * C3.0: recovery-only transaction. The optional guard runs inside the same
   * SQLite transaction as the state change, so a stale recovery owner cannot
   * commit after another process has taken over the claim.
   */
  _recoveryTx(guard, fn) {
    return this._tx(() => {
      if (typeof guard === 'function') guard();
      return fn();
    });
  }

  _document(documentId) {
    return this.db.prepare(
      'SELECT * FROM documents WHERE id = ? AND project_id = ?',
    ).get(documentId, this.projectId);
  }

  _proposalRows(proposalId) {
    const proposal = this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(proposalId);
    if (!proposal) throw new EditError('PROPOSAL_NOT_FOUND', '编辑提案不存在。');
    const operations = this.db.prepare(
      'SELECT * FROM edit_operations WHERE proposal_id = ? ORDER BY op_index',
    ).all(proposalId);
    return { proposal, operations };
  }

  _verifyProjectHash(proposal, operations) {
    const expected = proposalHashForRow(proposal, operations);
    if (expected !== proposal.proposal_hash) {
      throw new EditError('PROPOSAL_TAMPERED', '提案内容已被修改，拒绝继续。');
    }
  }

  _baseContent(proposal) {
    const version = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(proposal.base_version_id);
    if (!version) throw new EditError('BASE_VERSION_MISSING', '提案基础版本不存在。');
    if (version.snapshot_path) {
      const bytes = readFileSync(path.join(this.root, '.startnight', version.snapshot_path));
      const info = detectTextFormat(bytes);
      if (!info.isText) throw new EditError('UNSUPPORTED_FORMAT', 'M3 只支持文本提案。');
      return { version, bytes, text: info.text, format: info };
    }
    const document = this._document(proposal.document_id);
    if (!document) throw new EditError('DOCUMENT_NOT_FOUND', '提案文档不存在。');
    const bytes = readFileSync(path.join(this.root, document.rel_path));
    if (sha256(bytes) !== proposal.base_content_hash) {
      throw new EditError('BASE_VERSION_MISSING', '基础版本没有快照，且磁盘内容已变化。');
    }
    const info = detectTextFormat(bytes);
    if (!info.isText) throw new EditError('UNSUPPORTED_FORMAT', 'M3 只支持文本提案。');
    return { version, bytes, text: info.text, format: info };
  }

  _assertBaseCurrent(proposal) {
    const document = this._document(proposal.document_id);
    if (!document) throw new EditError('DOCUMENT_NOT_FOUND', '提案文档不存在。');
    const absolute = path.join(this.root, document.rel_path);
    const disk = readFileSync(absolute);
    const diskHash = sha256(disk);
    if (proposal.base_identity_scheme) {
      const expected = identityFromRow(proposal, 'base');
      const actual = captureFileIdentity(absolute, { contentHash: diskHash });
      const compared = compareFileIdentity(expected, actual);
      if (!compared.match) {
        throw new EditError(
          compared.reason === 'file-object-changed' ? 'FILE_IDENTITY_CHANGED' : 'EXTERNAL_CHANGE',
          compared.reason === 'file-object-changed'
            ? '路径相同，但文件对象已变化。'
            : '文件内容已变化，提案基础版本过期。',
        );
      }
    } else if (diskHash !== proposal.base_content_hash) {
      throw new EditError('EXTERNAL_CHANGE', '文件已变化，提案基础版本过期。');
    }
    return document;
  }

  _proposalView(row, operations) {
    const base = this._baseContent(row);
    const items = operations.map((operation) => {
      const range = operationRange(operation);
      return diffForOperation(base.text, {
        ...operation,
        start: range.start,
        end: range.end,
        before: operation.before_value || '',
        after: operation.after_value || '',
      });
    });
    return {
      proposalId: row.id,
      taskId: row.task_id,
      workPackageId: row.work_package_id,
      baseIdentity: row.base_identity_scheme ? {
        scheme: row.base_identity_scheme,
        volumeId: row.base_volume_id ?? null,
        fileId: row.base_file_id ?? null,
        contentHash: row.base_content_hash ?? null,
        identityHash: row.base_identity_hash ?? null,
        support: row.identity_support ?? null,
      } : null,
      documentId: row.document_id,
      sessionId: row.session_id,
      baseVersionId: row.base_version_id,
      baseContentHash: row.base_content_hash,
      baseIdentity: row.base_identity_scheme ? {
        scheme: row.base_identity_scheme,
        volumeId: row.base_volume_id ?? null,
        fileId: row.base_file_id ?? null,
        contentHash: row.base_content_hash ?? null,
        identityHash: row.base_identity_hash ?? null,
        support: row.identity_support ?? null,
      } : null,
      rationale: row.rationale,
      evidenceRefs: parseJson(row.evidence_refs, []),
      verificationPlan: parseJson(row.verification_plan, null),
      status: row.status,
      createdBy: row.created_by,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      proposalHash: row.proposal_hash,
      operations: items,
    };
  }

  createProposal({
    sessionId,
    taskId = null,
    workPackageId = null,
    operations,
    rationale,
    evidenceRefs = [],
    verificationPlan = null,
    createdBy = 'agent',
    runId = null,
  } = {}) {
    const read = this.docs.read(sessionId);
    if (read.stale) throw new EditError('SESSION_STALE', '会话基础版本已过期。');
    if (!read.format.isText || read.content == null) {
      throw new EditError('UNSUPPORTED_FORMAT', 'M3 只支持文本编辑提案。');
    }
    if (!Array.isArray(operations) || !operations.length) {
      throw new EditError('OPERATIONS_REQUIRED', '提案必须包含至少一个修改操作。');
    }
    if (!String(rationale ?? '').trim()) {
      throw new EditError('RATIONALE_REQUIRED', '编辑提案必须说明修改原因。');
    }
    const normalized = operations.map((operation, index) => normalizeOperation(operation, index, read.content));
    validateNoOverlap(normalized);
    const baseIdentity = captureFileIdentity(
      path.join(this.root, read.document.relPath),
      { contentHash: read.baseVersion.contentHash },
    );
    const plan = verificationPlan ?? { checks: defaultChecks(read.document.relPath) };
    const id = randomUUID();
    const hash = proposalHash({
      taskId,
      workPackageId,
      documentId: read.document.documentId,
      sessionId,
      baseVersionId: read.baseVersion.id,
      baseContentHash: read.baseVersion.contentHash,
      rationale: String(rationale ?? ''),
      evidenceRefs,
      verificationPlan: plan,
      operations: normalized,
    });
    return this._tx(() => {
      this.db.prepare(`
        INSERT INTO edit_proposals
          (id, task_id, work_package_id, document_id, session_id, base_version_id,
           base_content_hash, rationale, evidence_refs, verification_plan, proposal_hash,
           status, created_by, run_id, created_at, expires_at,
           base_identity_scheme, base_volume_id, base_file_id, base_identity_hash, identity_support,
           base_size)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, taskId, workPackageId, read.document.documentId, sessionId, read.baseVersion.id,
        read.baseVersion.contentHash, String(rationale ?? ''), JSON.stringify(evidenceRefs), JSON.stringify(plan),
        hash, createdBy, runId, this.now(), this.now() + 24 * 60 * 60 * 1000,
        baseIdentity.scheme, baseIdentity.volumeId, baseIdentity.fileId,
        identityHash(baseIdentity), identitySupportOf(baseIdentity), baseIdentity.size,
      );
      const insert = this.db.prepare(`
        INSERT INTO edit_operations
          (id, proposal_id, op_index, op, target, before_value, after_value, metadata, review_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `);
      for (const operation of normalized) {
        insert.run(
          operation.id, id, operation.index, operation.op, operation.target,
          operation.before, operation.after, operation.metadata ? JSON.stringify(operation.metadata) : null,
        );
      }
      return this._proposalView(
        this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(id),
        this.db.prepare('SELECT * FROM edit_operations WHERE proposal_id = ? ORDER BY op_index').all(id),
      );
    });
  }

  getProposal(proposalId) {
    const { proposal, operations } = this._proposalRows(proposalId);
    this._verifyProjectHash(proposal, operations);
    return this._proposalView(proposal, operations);
  }

  review(proposalId, { decisions = [], reviewer = 'user' } = {}) {
    const { proposal, operations } = this._proposalRows(proposalId);
    this._verifyProjectHash(proposal, operations);
    if (!['proposed', 'reviewing'].includes(proposal.status)) {
      throw new EditError('PROPOSAL_STATE', `提案不能在此状态审阅：${proposal.status}`);
    }
    const byId = new Map(operations.map((row) => [row.id, row]));
    for (const decision of decisions) {
      const row = byId.get(decision.operationId);
      if (!row) throw new EditError('OPERATION_NOT_FOUND', `操作不存在：${decision.operationId}`);
      if (!['accept', 'reject'].includes(decision.decision)) {
        throw new EditError('REVIEW_DECISION', '审阅决定必须是 accept 或 reject。');
      }
    }
    const result = this._tx(() => {
      const at = this.now();
      for (const decision of decisions) {
        this.db.prepare(`
          UPDATE edit_operations
          SET review_status = ?, reviewed_by = ?, reviewed_at = ?
          WHERE id = ? AND proposal_id = ?
        `).run(decision.decision === 'accept' ? 'accepted' : 'rejected', reviewer, at, decision.operationId, proposalId);
      }
      const rows = this.db.prepare('SELECT review_status FROM edit_operations WHERE proposal_id = ?').all(proposalId);
      const allDecided = rows.every((row) => row.review_status !== 'pending');
      const accepted = rows.some((row) => row.review_status === 'accepted');
      const status = allDecided && !accepted ? 'rejected' : 'reviewing';
      this.db.prepare('UPDATE edit_proposals SET status = ? WHERE id = ?').run(status, proposalId);
      return this._proposalView(
        this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(proposalId),
        this.db.prepare('SELECT * FROM edit_operations WHERE proposal_id = ? ORDER BY op_index').all(proposalId),
      );
    });
    if (result.status === 'rejected') this._notifyProposalTerminal(proposalId);
    return result;
  }

  _existingTransaction(proposalId, idempotencyKey = null) {
    if (idempotencyKey) {
      const byKey = this.db.prepare('SELECT * FROM edit_transactions WHERE idempotency_key = ?').get(idempotencyKey);
      if (byKey) {
        if (byKey.proposal_id !== proposalId) throw new EditError('IDEMPOTENCY_CONFLICT', '幂等键已用于其他提案。');
        return byKey;
      }
    }
    return this.db.prepare('SELECT * FROM edit_transactions WHERE proposal_id = ?').get(proposalId) ?? null;
  }

  _existingApplyResult(row) {
    return {
      transaction: this._transactionView(row),
      idempotent: true,
      inProgress: row.status === 'preparing',
    };
  }

  _applyPlan(proposalId) {
    const { proposal, operations } = this._proposalRows(proposalId);
    this._verifyProjectHash(proposal, operations);
    if (proposal.status === 'rejected') throw new EditError('PROPOSAL_REJECTED', '提案已被拒绝。');
    if (proposal.expires_at && this.now() > proposal.expires_at) {
      throw new EditError('PROPOSAL_EXPIRED', '提案已过期。');
    }
    const accepted = operations.filter((row) => row.review_status === 'accepted');
    if (!accepted.length) throw new EditError('NO_ACCEPTED_OPERATIONS', '没有被接受的修改操作。');
    const document = this._assertBaseCurrent(proposal);
    const base = this._baseContent(proposal);
    const textAfter = applyOperations(base.text, accepted.map((row) => ({
      id: row.id,
      start: operationRange(row).start,
      end: operationRange(row).end,
      before: row.before_value || '',
      after: row.after_value || '',
    })));
    const encoded = normalizeTextForSave(textAfter, base.format);
    const id = randomUUID();
    const relative = path.posix.join('edit-transactions', id, 'working.bin');
    return {
      id,
      proposal,
      document,
      accepted,
      encoded,
      hash: sha256(encoded),
      normalizedText: detectTextFormat(encoded).text,
      relative,
      target: path.join(this.root, '.startnight', relative),
      targetPath: document.rel_path,
    };
  }

  _insertPreparingRow(plan, {
    idempotencyKey = null,
    applyApprovalId = null,
    applyToolCallId = null,
  } = {}) {
    this.db.prepare(`
      INSERT INTO edit_transactions
        (id, proposal_id, document_id, session_id, base_version_id, base_content_hash,
         accepted_operations, working_content_hash, working_snapshot_path, status,
         apply_approval_id, apply_tool_call_id, target_path,
         idempotency_key, created_at, applied_at,
         base_identity_scheme, base_volume_id, base_file_id, base_identity_hash, identity_support,
         base_size)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'preparing', ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
    `).run(
      plan.id, plan.proposal.id, plan.proposal.document_id, plan.proposal.session_id,
      plan.proposal.base_version_id, plan.proposal.base_content_hash,
      JSON.stringify(plan.accepted.map((row) => row.id)), plan.hash, plan.relative,
      applyApprovalId, applyToolCallId, plan.targetPath,
      idempotencyKey, this.now(),
      plan.proposal.base_identity_scheme ?? null,
      plan.proposal.base_volume_id ?? null,
      plan.proposal.base_file_id ?? null,
      plan.proposal.base_identity_hash ?? null,
      plan.proposal.identity_support ?? null,
      plan.proposal.base_size ?? null,
    );
  }

  _markApplyApplied(plan, guard = null) {
    return this._recoveryTx(guard, () => {
      const result = this.db.prepare(`
        UPDATE edit_transactions
        SET status = 'applied', applied_at = ?, error = NULL
        WHERE id = ? AND status = 'preparing'
      `).run(this.now(), plan.id);
      if (Number(result.changes) !== 1) {
        throw new EditError('TRANSACTION_STATE', 'Apply Intent 状态已变化。');
      }
      this.db.prepare("UPDATE edit_proposals SET status = 'applied' WHERE id = ?")
        .run(plan.proposal.id);
    });
  }

  _markApplyFailure(planId, status, message, guard = null) {
    try {
      this._recoveryTx(guard, () => {
        this.db.prepare('UPDATE edit_transactions SET status = ?, error = ? WHERE id = ?')
          .run(status, message, planId);
      });
    } catch (error) {
      // Ownership loss must abort the recovery, not be swallowed.
      if (String(error?.code || '').startsWith('RECOVERY_')) throw error;
    }
  }

  /**
   * Test/legacy helper. Production HTTP paths must use applyWithApproval().
   * The explicit name keeps unapproved execution greppable and prevents an
   * accidental call from looking like the approved path.
   */
  applyUnapproved(proposalId, { idempotencyKey = null, appliedBy = 'user' } = {}) {
    const existing = this._existingTransaction(proposalId, idempotencyKey);
    if (existing) return this._existingApplyResult(existing);

    let plan;
    try {
      plan = this._applyPlan(proposalId);
      this._tx(() => this._insertPreparingRow(plan, { idempotencyKey }));
    } catch (error) {
      const raced = this._existingTransaction(proposalId, idempotencyKey);
      if (raced) return this._existingApplyResult(raced);
      throw error;
    }

    try {
      atomicWrite(plan.target, plan.encoded);
    } catch (error) {
      this._markApplyFailure(plan.id, 'failed', error.message);
      throw error;
    }

    try {
      this._markApplyApplied(plan);
    } catch (error) {
      this._markApplyFailure(plan.id, 'recovery_required', error.message);
      throw error;
    }

    return {
      transaction: this._transactionView(
        this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(plan.id),
      ),
      idempotent: false,
      inProgress: false,
      content: plan.normalizedText,
      appliedBy,
    };
  }

  /**
   * C2.2: authenticated Apply. Approval consumption, ToolCall creation and
   * preparing insert are one SQLite transaction; the working file is written
   * only after that transaction commits.
   */
  applyWithApproval(proposalId, {
    approvalId,
    token,
    identity,
    deviceId = null,
    idempotencyKey = null,
    appliedBy = 'user',
    runId = null,
    traceId = null,
    toolVersion = '1.0.0',
    onIntentCommitted = null,
  } = {}) {
    if (!this.approvalService) {
      throw new EditError('APPROVAL_SERVICE_REQUIRED', 'Apply 需要 ExecutionApprovalService。');
    }
    if (!this.toolGateway) {
      throw new EditError('TOOL_GATEWAY_REQUIRED', 'Apply 需要 ToolGateway 审计。');
    }
    const existing = this._existingTransaction(proposalId, idempotencyKey);
    if (existing) return this._existingApplyResult(existing);

    let prepared;
    try {
      prepared = this._tx(() => {
        const toolCallId = this.toolGateway.beginCall({
          tool: 'document.apply_edit',
          args: { proposalId, idempotencyKey },
          runId,
          traceId,
          risk: 'medium',
          reversibility: 'reversible',
          policy: 'allow',
          decision: 'auto',
          toolVersion,
        });
        this.approvalService.consume({
          approvalId,
          token,
          kind: 'apply',
          identity,
          deviceId,
          proposalId,
          transactionId: null,
          callId: toolCallId,
        });
        const plan = this._applyPlan(proposalId);
        this._insertPreparingRow(plan, {
          idempotencyKey,
          applyApprovalId: approvalId,
          applyToolCallId: toolCallId,
        });
        return { plan, toolCallId };
      });
    } catch (error) {
      const raced = this._existingTransaction(proposalId, idempotencyKey);
      if (raced) return this._existingApplyResult(raced);
      throw error;
    }

    if (typeof onIntentCommitted === 'function') {
      // Test/fault-injection hook: the DB transaction is committed, the
      // working file is not yet written.
      onIntentCommitted({
        transactionId: prepared.plan.id,
        toolCallId: prepared.toolCallId,
      });
    }

    try {
      atomicWrite(prepared.plan.target, prepared.plan.encoded);
    } catch (error) {
      this._markApplyFailure(prepared.plan.id, 'failed', error.message);
      this.toolGateway.finishCall(prepared.toolCallId, {
        status: 'failed',
        error: error.message,
      });
      throw error;
    }

    try {
      this._markApplyApplied(prepared.plan);
    } catch (error) {
      this._markApplyFailure(prepared.plan.id, 'recovery_required', error.message);
      this.toolGateway.finishCall(prepared.toolCallId, {
        status: 'failed',
        error: error.message,
      });
      throw error;
    }

    this.toolGateway.finishCall(prepared.toolCallId, {
      status: 'succeeded',
      resultHash: prepared.plan.hash,
      durationMs: 0,
      taint: null,
    });
    return {
      transaction: this._transactionView(
        this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(prepared.plan.id),
      ),
      idempotent: false,
      inProgress: false,
      content: prepared.plan.normalizedText,
      appliedBy,
      approvalId,
      toolCallId: prepared.toolCallId,
    };
  }

  /**
   * C2.2 basic Apply recovery. Does not create a new transaction, version or
   * receipt. If the working snapshot is missing, Apply is not assumed to have
   * succeeded.
   */
  recoverApply(transactionId, { guard = null } = {}) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (row.status !== 'preparing') {
      return { action: 'none', transaction: this._transactionView(row) };
    }
    if (!row.working_snapshot_path) {
      this._markApplyFailure(transactionId, 'failed', 'Apply Intent 缺少工作副本路径。', guard);
      return {
        action: 'failed',
        transaction: this._transactionView(
          this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
        ),
      };
    }
    const workingPath = path.join(this.root, '.startnight', row.working_snapshot_path);
    if (!existsSync(workingPath)) {
      this._markApplyFailure(transactionId, 'failed', '工作副本不存在，Apply 未被确认完成。', guard);
      return {
        action: 'failed',
        transaction: this._transactionView(
          this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
        ),
      };
    }
    const actualHash = sha256(readFileSync(workingPath));
    if (actualHash !== row.working_content_hash) {
      this._markApplyFailure(transactionId, 'recovery_required', '工作副本 Hash 与 Intent 不一致。', guard);
      return {
        action: 'recovery_required',
        transaction: this._transactionView(
          this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
        ),
      };
    }
    try {
      this._markApplyApplied({
        id: transactionId,
        proposal: { id: row.proposal_id },
      }, guard);
    } catch (error) {
      this._markApplyFailure(transactionId, 'recovery_required', error.message, guard);
      return {
        action: 'recovery_required',
        transaction: this._transactionView(
          this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
        ),
      };
    }
    return {
      action: 'mark_applied',
      transaction: this._transactionView(
        this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
      ),
    };
  }

  _transactionView(row) {
    return {
      transactionId: row.id,
      proposalId: row.proposal_id,
      documentId: row.document_id,
      sessionId: row.session_id,
      baseVersionId: row.base_version_id,
      baseContentHash: row.base_content_hash,
      baseIdentity: row.base_identity_scheme ? {
        scheme: row.base_identity_scheme,
        volumeId: row.base_volume_id ?? null,
        fileId: row.base_file_id ?? null,
        contentHash: row.base_content_hash ?? null,
        identityHash: row.base_identity_hash ?? null,
        support: row.identity_support ?? null,
      } : null,
      acceptedOperations: parseJson(row.accepted_operations, []),
      workingContentHash: row.working_content_hash,
      workingSnapshotPath: row.working_snapshot_path,
      status: row.status,
      verification: parseJson(row.verification, null),
      savedVersionId: row.saved_version_id,
      applyApprovalId: row.apply_approval_id ?? null,
      saveApprovalId: row.save_approval_id ?? null,
      applyToolCallId: row.apply_tool_call_id ?? null,
      saveToolCallId: row.save_tool_call_id ?? null,
      targetPath: row.target_path ?? null,
      saveIntentCreatedAt: row.save_intent_created_at ?? null,
      error: row.error,
      createdAt: row.created_at,
      appliedAt: row.applied_at,
      verifiedAt: row.verified_at,
      savedAt: row.saved_at,
    };
  }

  _evidenceStatus(proposal) {
    const refs = parseJson(proposal.evidence_refs, []);
    const stale = [];
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') {
        stale.push({ ref, reason: 'evidence_ref_invalid' });
        continue;
      }
      if (ref.type === 'document_version') {
        const version = this.db.prepare('SELECT * FROM document_versions WHERE id = ?').get(ref.versionId);
        const document = version ? this._document(version.document_id) : null;
        if (!version || !document || version.content_hash !== ref.contentHash) {
          stale.push({ ref, reason: 'version_missing' });
        } else if (document.current_hash !== ref.contentHash) {
          stale.push({ ref, reason: 'document_changed' });
        }
      } else if (ref.type === 'citation') {
        const citation = this.db.prepare('SELECT * FROM citations WHERE id = ?').get(ref.citationId);
        if (!citation) stale.push({ ref, reason: 'citation_missing' });
        else if (citation.chunk_id) {
          const chunk = this.db.prepare('SELECT content FROM chunks WHERE id = ?').get(citation.chunk_id);
          if (!chunk) stale.push({ ref, reason: 'chunk_missing' });
          else if (citation.quote && !chunk.content.includes(citation.quote)) {
            stale.push({ ref, reason: 'quote_changed' });
          }
        }
      } else {
        stale.push({ ref, reason: 'evidence_type_unsupported' });
      }
    }
    return { ok: stale.length === 0, total: refs.length, stale };
  }

  _verificationFor(row, proposal, verifiedBy) {
    this._assertBaseCurrent(proposal);
    const base = this._baseContent(proposal);
    const accepted = parseJson(row.accepted_operations, []);
    const operationRows = this.db.prepare(
      `SELECT * FROM edit_operations WHERE proposal_id = ? AND id IN (${accepted.map(() => '?').join(',')}) ORDER BY op_index`,
    ).all(proposal.id, ...accepted);
    if (operationRows.length !== accepted.length) throw new EditError('OPERATION_MISSING', '事务缺少已接受操作。');
    const expectedText = applyOperations(base.text, operationRows.map((op) => ({
      id: op.id,
      start: parseJson(op.target, {}).start,
      end: parseJson(op.target, {}).end,
      before: op.before_value || '',
      after: op.after_value || '',
    })));
    const workingBytes = readFileSync(path.join(this.root, '.startnight', row.working_snapshot_path));
    const workingHash = sha256(workingBytes);
    const expectedNormalized = detectTextFormat(normalizeTextForSave(expectedText, base.format)).text;
    const checks = [];
    if (workingHash !== row.working_content_hash) {
      checks.push({ check: 'working_hash', ok: false, error: '工作副本 hash 不一致。' });
    } else {
      checks.push({ check: 'working_hash', ok: true });
    }
    const workingInfo = detectTextFormat(workingBytes);
    if (workingInfo.isText) {
      if (workingInfo.text !== expectedNormalized) {
        checks.push({ check: 'content_matches_operations', ok: false, error: '工作副本内容与接受操作不一致。' });
      } else {
        checks.push({ check: 'content_matches_operations', ok: true });
      }
      if (workingInfo.bom !== base.format.bom || workingInfo.encoding !== base.format.encoding) {
        checks.push({ check: 'format_preserved', ok: false, error: 'BOM/编码未保持。' });
      } else {
        checks.push({ check: 'format_preserved', ok: true });
      }
    }
    const plan = parseJson(proposal.verification_plan, { checks: [] });
    const document = this._document(proposal.document_id);
    const checksToRun = Array.isArray(plan?.checks) && plan.checks.length
      ? plan.checks
      : defaultChecks(document.rel_path);
    // runFormatChecks is synchronous and independent from the proposal text.
    const formatResults = runFormatChecks({
      document: { ...document, root: this.root },
      text: workingInfo.text ?? '',
      checks: checksToRun,
    });
    checks.push(...formatResults);
    const evidence = this._evidenceStatus(proposal);
    checks.push({ check: 'evidence_current', ok: evidence.ok, ...(evidence.ok ? {} : { error: '证据已过期' }) });
    const ok = checks.every((check) => check.ok);
    return {
      ok,
      verification: {
        status: ok ? 'verified' : 'failed',
        checks,
        evidence,
        verifiedBy,
        at: this.now(),
      },
    };
  }

  _recordVerification(transactionId, proposal, verification, ok, previousStatus, guard = null) {
    // saving/save_failed cannot move to verify_failed under the C2.1 trigger;
    // a failed retry-verification becomes `failed` instead.
    const failureStatus = previousStatus === 'save_failed' ? 'failed' : 'verify_failed';
    this._recoveryTx(guard, () => {
      this.db.prepare(`
        INSERT INTO edit_verifications (id, transaction_id, status, evidence, verified_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), transactionId, verification.status, JSON.stringify(verification),
        verification.verifiedBy, this.now(),
      );
      this.db.prepare(`
        UPDATE edit_transactions SET status = ?, verification = ?, verified_at = ?, error = ?
        WHERE id = ?
      `).run(
        ok ? 'verified' : failureStatus, JSON.stringify(verification),
        ok ? this.now() : null, ok ? null : '验证失败', transactionId,
      );
      this.db.prepare('UPDATE edit_proposals SET status = ? WHERE id = ?')
        .run(ok ? 'verified' : 'verify_failed', proposal.id);
    });
  }

  verify(transactionId, { verifiedBy = 'verifier' } = {}) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (row.status === 'verified') return { ...this._transactionView(row), idempotent: true };
    if (!['applied', 'save_failed'].includes(row.status)) {
      throw new EditError('TRANSACTION_STATE', `事务不能验证：${row.status}`);
    }
    const proposal = this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(row.proposal_id);
    const { verification, ok } = this._verificationFor(row, proposal, verifiedBy);
    this._recordVerification(transactionId, proposal, verification, ok, row.status);
    return {
      ...this._transactionView(this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId)),
      verification,
      ok,
      idempotent: false,
    };
  }

  /** Test/legacy helper. Production HTTP paths must use saveWithApproval(). */
  saveUnapproved(transactionId, { sessionId = null } = {}) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (row.status === 'saved') return { ...this._transactionView(row), idempotent: true };
    if (row.status !== 'verified') throw new EditError('TRANSACTION_NOT_VERIFIED', '未通过独立验证，不能保存。');
    const working = readFileSync(path.join(this.root, '.startnight', row.working_snapshot_path));
    this._tx(() => {
      this.db.prepare("UPDATE edit_transactions SET status = 'saving' WHERE id = ?").run(transactionId);
    });
    let saved;
    try {
      saved = this.docs.save({
        sessionId: sessionId || row.session_id,
        content: working,
        expectedVersionId: row.base_version_id,
        expectedHash: row.base_content_hash,
      });
    } catch (error) {
      this._tx(() => {
        this.db.prepare("UPDATE edit_transactions SET status = 'save_failed', error = ? WHERE id = ?")
          .run(error.message, transactionId);
      });
      throw error;
    }
    return this._tx(() => {
      this.db.prepare(`
        UPDATE edit_transactions
        SET status = 'saved', saved_version_id = ?, saved_at = ?, error = NULL
        WHERE id = ?
      `).run(saved.version.id, this.now(), transactionId);
      this.db.prepare("UPDATE edit_proposals SET status = 'saved' WHERE id = ?").run(row.proposal_id);
      return {
        ...this._transactionView(this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId)),
        save: saved,
        idempotent: false,
      };
    });
  }

  _markSaveFailure(transactionId, status, message, guard = null) {
    try {
      this._recoveryTx(guard, () => {
        this.db.prepare('UPDATE edit_transactions SET status = ?, error = ? WHERE id = ?')
          .run(status, message, transactionId);
      });
    } catch (error) {
      // Ownership loss must abort the recovery, not be swallowed.
      if (String(error?.code || '').startsWith('RECOVERY_')) throw error;
    }
  }

  /**
   * C2.3: authenticated Save. Save Approval consumption, ToolCall creation and
   * the `saving` Intent are one SQLite transaction. The user's file is only
   * touched after that transaction commits, and success is only recorded after
   * the file has been re-read and its hash verified.
   */
  saveWithApproval(transactionId, {
    approvalId,
    token,
    identity,
    deviceId = null,
    sessionId = null,
    idempotencyKey = null,
    runId = null,
    traceId = null,
    toolVersion = '1.0.0',
    onIntentCommitted = null,
    hooks = null,
  } = {}) {
    if (!this.approvalService) {
      throw new EditError('APPROVAL_SERVICE_REQUIRED', 'Save 需要 ExecutionApprovalService。');
    }
    if (!this.toolGateway) {
      throw new EditError('TOOL_GATEWAY_REQUIRED', 'Save 需要 ToolGateway 审计。');
    }
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    // The edit transaction is the canonical idempotency boundary for Save.
    // Tool arguments may contain a model-generated idempotencyKey, but that
    // value must not override or conflict with the transaction's persisted key.
    // Replays are resolved below from the durable transaction status (saved /
    // saving); the external key is intentionally not used for this operation.
    if (row.status === 'saved') {
      this._notifyProposalTerminal(row.proposal_id);
      return { transaction: this._transactionView(row), idempotent: true };
    }
    if (row.status === 'saving') {
      return { transaction: this._transactionView(row), idempotent: true, inProgress: true };
    }
    if (row.status !== 'verified') {
      throw new EditError('TRANSACTION_NOT_VERIFIED', '未通过独立验证，不能保存。');
    }
    const workingPath = path.join(this.root, '.startnight', row.working_snapshot_path);
    const proposal = this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(row.proposal_id);

    // C3.1.2: backup from the verified handle BEFORE consuming Save Approval.
    let backup = null;
    if (this.backupService) {
      backup = this.backupService.prepare({ transactionId });
      // C3.1.3: the ready flag is not trusted blindly; re-verify the bytes.
      this.backupService.verify(backup.id);
    }

    let intent;
    try {
      intent = this._tx(() => {
        const toolCallId = this.toolGateway.beginCall({
          tool: 'document.save',
          args: { transactionId, proposalId: row.proposal_id, targetPath: row.target_path ?? null },
          runId,
          traceId,
          risk: 'high',
          reversibility: 'irreversible',
          policy: 'allow',
          decision: 'auto',
          toolVersion,
        });
        this.approvalService.consume({
          approvalId,
          token,
          kind: 'save',
          identity,
          deviceId,
          transactionId,
          callId: toolCallId,
        });
        if (!existsSync(workingPath)) {
          throw new EditError('WORKING_MISSING', '工作副本不存在，不能保存。');
        }
        if (sha256(readFileSync(workingPath)) !== row.working_content_hash) {
          throw new EditError('WORKING_CHANGED', '工作副本 Hash 与执行意图不一致，不能保存。');
        }
        // Re-check the target before touching it: external edits since Apply
        // must block the save inside the same transaction that consumes the
        // approval, so a rejected save never burns the approval.
        this._assertBaseCurrent(proposal);
        const document = this._document(row.document_id);
        const updated = this.db.prepare(`
          UPDATE edit_transactions
          SET status = 'saving', save_approval_id = ?, save_tool_call_id = ?,
              target_path = ?, temp_path = ?, displaced_path = ?, save_intent_created_at = ?, error = NULL
          WHERE id = ? AND status = 'verified'
        `).run(
          approvalId, toolCallId, document.rel_path,
          `${document.rel_path}.${transactionId}.startnight-tmp`,
          path.posix.join('.startnight', 'displaced', transactionId, 'original.bin'),
          this.now(), transactionId,
        );
        if (Number(updated.changes) !== 1) {
          throw new EditError('TRANSACTION_STATE', 'Save Intent 状态已变化。');
        }
        return { toolCallId, document };
      });
    } catch (error) {
      if (backup?.id) this.backupService.abandon(backup.id, error.message);
      throw error;
    }

    if (typeof onIntentCommitted === 'function') {
      onIntentCommitted({ transactionId, toolCallId: intent.toolCallId });
    }

    let saved;
    try {
      const working = readFileSync(workingPath);
      saved = this.docs.save({
        sessionId: sessionId || row.session_id,
        content: working,
        expectedVersionId: row.base_version_id,
        expectedHash: row.base_content_hash,
        transactionId,
        hooks,
        expectedIdentity: identityFromRow(row, 'base'),
        expectedSize: row.base_size ?? null,
        identitySupport: row.identity_support ?? null,
        backupEvidence: backup?.evidence ?? null,
        replacementHooks: hooks,
        onDisplacedReady: ({ displacedPath, displacedIdentity }) => {
          this._recordPlacementEvidence(transactionId, { displacedPath, displacedIdentity });
        },
        onTempReady: ({ tempPath, tempIdentity }) => {
          this._recordPlacementEvidence(transactionId, { tempPath, tempIdentity });
        },
      });
    } catch (error) {
      const status = ['REPLACE_CONFLICT', 'REPLACE_RECOVERY_REQUIRED', 'REPLACE_NON_REGULAR'].includes(error.code)
        ? 'recovery_required'
        : 'save_failed';
      this._markSaveFailure(transactionId, status, error.message);
      this.toolGateway.finishCall(intent.toolCallId, {
        status: 'failed',
        error: error.message,
      });
      throw error;
    }

    try {
      this._tx(() => {
        const replacement = saved.replacement ?? null;
        const updated = this.db.prepare(`
          UPDATE edit_transactions
          SET status = 'saved', saved_version_id = ?, saved_at = ?, error = NULL,
              backup_evidence = ?,
              displaced_path = ?,
              displaced_identity_scheme = ?, displaced_volume_id = ?, displaced_file_id = ?, displaced_content_hash = ?,
              result_identity_scheme = ?, result_volume_id = ?, result_file_id = ?, result_content_hash = ?
          WHERE id = ? AND status = 'saving'
        `).run(
          saved.version.id, this.now(),
          backup?.evidence ?? null,
          replacement?.displacedPath ?? null,
          replacement?.displacedIdentity?.scheme ?? null,
          replacement?.displacedIdentity?.volumeId ?? null,
          replacement?.displacedIdentity?.fileId ?? null,
          replacement?.displacedIdentity?.contentHash ?? null,
          replacement?.resultIdentity?.scheme ?? null,
          replacement?.resultIdentity?.volumeId ?? null,
          replacement?.resultIdentity?.fileId ?? null,
          replacement?.resultIdentity?.contentHash ?? null,
          transactionId,
        );
        if (Number(updated.changes) !== 1) {
          throw new EditError('TRANSACTION_STATE', '保存结果与事务状态不一致。');
        }
        this.db.prepare("UPDATE edit_proposals SET status = 'saved' WHERE id = ?").run(row.proposal_id);
      });
    } catch (error) {
      // The file and receipt exist, but the transaction row could not be
      // advanced. Do not fabricate success; let C2.4/recovery reconcile.
      this._markSaveFailure(transactionId, 'recovery_required', error.message);
      this.toolGateway.finishCall(intent.toolCallId, {
        status: 'failed',
        error: error.message,
      });
      throw error;
    }

    this._notifyProposalTerminal(row.proposal_id);
    this.toolGateway.finishCall(intent.toolCallId, {
      status: 'succeeded',
      resultHash: saved.version.contentHash,
      durationMs: 0,
      taint: null,
    });
    return {
      transaction: this._transactionView(
        this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId),
      ),
      save: saved,
      idempotent: false,
      approvalId,
      toolCallId: intent.toolCallId,
    };
  }

  _recordPlacementEvidence(transactionId, {
    displacedPath = null,
    displacedIdentity = null,
    tempPath = null,
    tempIdentity = null,
  }) {
    const sets = [];
    const params = [];
    const add = (prefix, absolutePath, identity) => {
      if (absolutePath) {
        sets.push(`${prefix}_path = ?`);
        params.push(path.relative(this.root, absolutePath));
      }
      if (identity) {
        sets.push(`${prefix}_identity_scheme = ?`, `${prefix}_volume_id = ?`,
          `${prefix}_file_id = ?`, `${prefix}_content_hash = ?`);
        params.push(identity.scheme ?? null, identity.volumeId ?? null,
          identity.fileId ?? null, identity.contentHash ?? null);
      }
    };
    add('displaced', displacedPath, displacedIdentity);
    add('temp', tempPath, tempIdentity);
    if (!sets.length) return;
    this._tx(() => {
      this.db.prepare(`UPDATE edit_transactions SET ${sets.join(', ')} WHERE id = ?`)
        .run(...params, transactionId);
    });
  }

  /**
   * C3.1.4: decide from file-system evidence whether a save was not started,
   * partially completed, fully placed, or cannot be attributed. Never perform
   * a second replacement; never delete displaced/temp before a terminal state.
   */
  recoverFile(transactionId, { guard = null } = {}) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (!['saving', 'save_failed'].includes(row.status)) {
      return { action: 'none', transaction: this._transactionView(row) };
    }
    const document = this._document(row.document_id);
    if (!document) {
      this._markSaveFailure(transactionId, 'recovery_required', '恢复时找不到目标文档。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const targetPath = path.join(this.root, document.rel_path);
    const displacedPath = this._displacedPathFor(row);
    const tempPath = row.temp_path
      ? path.join(this.root, row.temp_path)
      : `${targetPath}.${row.id}.startnight-tmp`;

    if (existsSync(targetPath)) {
      const buffer = readFileSync(targetPath);
      const hash = sha256(buffer);
      if (hash === row.base_content_hash) {
        return { action: 'resume_pre_placement', ...this.recover(transactionId, { guard }) };
      }
      if (hash !== row.working_content_hash) {
        this._markSaveFailure(transactionId, 'recovery_required', '目标内容既不是 base 也不是工作副本。', guard);
        return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
      }
      let tempIdentity = row.temp_identity_scheme ? identityFromRow(row, 'temp') : null;
      if (!tempIdentity && existsSync(tempPath)) {
        tempIdentity = captureFileIdentity(tempPath, { contentHash: hash });
      }
      const resultIdentity = captureFileIdentity(targetPath, { contentHash: hash });
      const compared = tempIdentity
        ? compareFileIdentity(tempIdentity, resultIdentity)
        : { match: false };
      if (!compared.match) {
        this._markSaveFailure(
          transactionId, 'recovery_required',
          'target 内容相同但不是本事务的 temp 对象。', guard,
        );
        return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
      }
      let displacedIdentity = row.displaced_identity_scheme
        ? identityFromRow(row, 'displaced')
        : null;
      if (!displacedIdentity && displacedPath && existsSync(displacedPath)) {
        displacedIdentity = captureFileIdentity(displacedPath);
      }
      const completed = this.docs.completeSaveFromEvidence({
        transactionId,
        content: buffer,
        expectedHash: row.working_content_hash,
        identitySupport: row.identity_support ?? null,
        backupEvidence: row.backup_evidence ?? null,
        baseIdentityHash: row.base_identity_hash ?? null,
        displacedIdentityHash: displacedIdentity ? identityHash(displacedIdentity) : null,
        resultIdentityHash: identityHash(resultIdentity),
      });
      this._tx(() => {
        const updated = this.db.prepare(`
          UPDATE edit_transactions
          SET status = 'saved', saved_version_id = ?, saved_at = ?, error = NULL,
              result_identity_scheme = ?, result_volume_id = ?, result_file_id = ?, result_content_hash = ?
          WHERE id = ? AND status IN ('saving', 'save_failed')
        `).run(
          completed.version.id, this.now(),
          resultIdentity.scheme, resultIdentity.volumeId, resultIdentity.fileId, resultIdentity.contentHash,
          transactionId,
        );
        if (Number(updated.changes) !== 1) {
          throw new EditError('TRANSACTION_STATE', '恢复完成与事务状态不一致。');
        }
        this.db.prepare("UPDATE edit_proposals SET status = 'saved' WHERE id = ?").run(row.proposal_id);
      });
      return { action: 'complete_saved', transaction: this._recoveryView(transactionId) };
    }

    if (!displacedPath || !existsSync(displacedPath)) {
      this._markSaveFailure(transactionId, 'recovery_required', 'target 缺失且没有 displaced 证据。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const displacedStat = lstatSync(displacedPath);
    if (!displacedStat.isFile()) {
      this._markSaveFailure(transactionId, 'recovery_required', 'displaced 不是普通文件，保留等待人工处理。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const displacedBuffer = readFileSync(displacedPath);
    const displacedHash = sha256(displacedBuffer);
    const expected = identityFromRow(row, 'base');
    const actual = captureFileIdentity(displacedPath, { contentHash: displacedHash });
    const compared = expected
      ? compareFileIdentity(expected, actual)
      : { match: displacedHash === row.base_content_hash };
    const sizeOk = row.base_size == null || displacedBuffer.length === Number(row.base_size);
    if (!compared.match || !sizeOk) {
      this._markSaveFailure(
        transactionId, 'recovery_required',
        'displaced 不是审批绑定的 base 对象，保留证据。', guard,
      );
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    try {
      linkSync(displacedPath, targetPath);
      unlinkSync(displacedPath);
    } catch (error) {
      this._markSaveFailure(
        transactionId, 'recovery_required',
        `恢复 base 到 target 失败：${error.message}`, guard,
      );
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const outcome = this.recover(transactionId, { guard });
    return { ...outcome, action: 'restore_base' };
  }

  _displacedPathFor(row) {
    if (row.displaced_path) return path.join(this.root, row.displaced_path);
    const root = path.join(this.root, '.startnight', 'displaced');
    if (!existsSync(root)) return null;
    const prefix = `${row.id}-`;
    const dir = readdirSync(root).find((name) => name.startsWith(prefix));
    if (!dir) return null;
    const candidate = path.join(root, dir, 'original.bin');
    return existsSync(candidate) ? candidate : null;
  }

  _recoveryView(transactionId) {
    return this._transactionView(this.db.prepare(
      'SELECT * FROM edit_transactions WHERE id = ?',
    ).get(transactionId));
  }

  /**
   * C2.3 basic Save recovery. Success requires Transaction + Version + Receipt
   * to agree; a matching file hash alone is not proof. When the file is still
   * at the base version, verification is re-run before the transaction becomes
   * saveable again — and the retry still needs a new Save Approval.
   */
  recover(transactionId, { guard = null } = {}) {
    const row = this.db.prepare('SELECT * FROM edit_transactions WHERE id = ?').get(transactionId);
    if (!row) throw new EditError('TRANSACTION_NOT_FOUND', '编辑事务不存在。');
    if (!['saving', 'save_failed'].includes(row.status)) {
      return { action: 'none', transaction: this._transactionView(row) };
    }
    const workingPath = path.join(this.root, '.startnight', row.working_snapshot_path);
    if (!existsSync(workingPath)) {
      this._markSaveFailure(transactionId, 'recovery_required', '工作副本不存在，无法确认保存状态。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    if (sha256(readFileSync(workingPath)) !== row.working_content_hash) {
      this._markSaveFailure(transactionId, 'recovery_required', '工作副本 Hash 与执行意图不一致。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const document = this._document(row.document_id);
    const targetPath = path.join(this.root, document.rel_path);
    if (!existsSync(targetPath)) {
      this._markSaveFailure(transactionId, 'recovery_required', '目标文件缺失，等待恢复。', guard);
      return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
    }
    const diskHash = sha256(readFileSync(targetPath));

    if (diskHash === row.working_content_hash) {
      const version = this.db.prepare(
        'SELECT id, content_hash FROM document_versions WHERE document_id = ? AND content_hash = ? ORDER BY version_number DESC LIMIT 1',
      ).get(row.document_id, row.working_content_hash);
      const receipt = this.db.prepare(`
        SELECT id FROM document_save_receipts
        WHERE transaction_id = ? AND status = 'saved' AND content_hash = ?
      `).get(transactionId, row.working_content_hash);
      if (!version || !receipt) {
        this._markSaveFailure(
          transactionId, 'recovery_required',
          '磁盘已是工作副本，但缺少 Version 或 Receipt 证据。', guard,
        );
        return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
      }
      this._recoveryTx(guard, () => {
        this.db.prepare(`
          UPDATE edit_transactions SET status = 'saved', saved_version_id = ?, saved_at = ?, error = NULL
          WHERE id = ?
        `).run(version.id, this.now(), transactionId);
        this.db.prepare("UPDATE edit_proposals SET status = 'saved' WHERE id = ?").run(row.proposal_id);
      });
      return { action: 'mark_saved', transaction: this._recoveryView(transactionId) };
    }

    if (diskHash === row.base_content_hash) {
      const proposal = this.db.prepare('SELECT * FROM edit_proposals WHERE id = ?').get(row.proposal_id);
      let outcome;
      try {
        outcome = this._verificationFor(row, proposal, 'recovery');
      } catch (error) {
        this._markSaveFailure(transactionId, 'recovery_required', `恢复校验失败：${error.message}`, guard);
        return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
      }
      if (!outcome.ok) {
        this._markSaveFailure(transactionId, 'failed', '恢复时重新验证未通过。', guard);
        return { action: 'verify_failed', transaction: this._recoveryView(transactionId) };
      }
      this._recordVerification(transactionId, proposal, outcome.verification, true, row.status, guard);
      return { action: 'resume_pre_placement', transaction: this._recoveryView(transactionId) };
    }

    this._markSaveFailure(transactionId, 'recovery_required', '磁盘版本既不是基础版本也不是工作副本。', guard);
    return { action: 'recovery_required', transaction: this._recoveryView(transactionId) };
  }
}

export function createEditService(options) {
  return new EditService(options);
}
