import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { AuditLog } from './audit-log.js';
import { analyzeImpact } from './impact-analysis.js';

const STATUSES = new Set(['draft', 'reviewed', 'approved', 'rejected']);
const PERMISSION_PATTERN = /approval|authorize|policy|denied|decision|permission|capabilit/i;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class ChangeProposalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChangeProposalError';
    this.code = code;
  }
}

function parse(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function uniqueBy(items, key) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const value = key(item);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(item);
  }
  return out;
}

function impactDirectView(item) {
  return {
    file: item.file,
    line: item.line,
    caller: item.caller,
    callerOwner: item.callerOwner ?? null,
    callee: item.callee,
    kind: item.kind,
    certainty: item.certainty,
    sourceKind: item.sourceKind,
    reason: item.reason ?? null,
  };
}

function impactIndirectView(item) {
  return {
    file: item.file,
    line: item.line,
    caller: item.caller,
    callerOwner: item.callerOwner ?? null,
    callee: item.callee,
    depth: item.depth,
    certainty: item.certainty,
    sourceKind: item.sourceKind,
  };
}

function scanPermissionBoundaries(root, impact) {
  const files = uniqueBy([
    impact.target.file,
    ...impact.direct.filter((item) => item.sourceKind === 'production').map((item) => item.file),
    ...impact.indirect.filter((item) => item.sourceKind === 'production').map((item) => item.file),
  ], (file) => file).slice(0, 12);
  const boundaries = [];
  for (const file of files) {
    const absolute = path.join(root, file);
    try {
      if (!existsSync(absolute) || statSync(absolute).size > MAX_FILE_BYTES) continue;
      const lines = readFileSync(absolute, 'utf8').split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const text = lines[index].trim();
        if (!text || !PERMISSION_PATTERN.test(text)) continue;
        boundaries.push({ file, line: index + 1, text: text.slice(0, 240) });
        if (boundaries.length >= 40) return boundaries;
      }
    } catch {
      // A file may disappear during indexing; the proposal is still useful.
    }
  }
  return boundaries;
}

function buildFilePlan(impact) {
  const plan = new Map();
  const add = (file, role, reason) => {
    if (!file) return;
    const existing = plan.get(file);
    if (existing) {
      if (existing.role !== 'target' && role === 'target') existing.role = role;
      return;
    }
    plan.set(file, { file, role, reason, lines: [], routes: [] });
  };
  add(impact.target.file, 'target', '目标实现');
  for (const item of impact.direct) {
    if (item.sourceKind !== 'production') continue;
    add(item.file, 'direct', '直接依赖或直接调用');
    plan.get(item.file)?.lines.push(item.line);
  }
  for (const item of impact.indirect) {
    if (item.sourceKind !== 'production') continue;
    add(item.file, 'indirect', '间接上层调用');
    plan.get(item.file)?.lines.push(item.line);
  }
  for (const feature of impact.features) {
    plan.get(feature.file)?.routes.push(...feature.routes.map((route) => route.path));
  }
  return [...plan.values()].slice(0, 20).map((item) => ({
    ...item,
    lines: [...new Set(item.lines)].sort((a, b) => a - b).slice(0, 20),
    routes: [...new Set(item.routes)].slice(0, 8),
    suggestedChange: item.role === 'target'
      ? '修改目标实现；保持导出符号、参数/返回值、异常与失败语义。'
      : item.role === 'direct'
        ? '检查并更新直接调用点；确认参数、返回值、异常/取消与审批行为。'
        : '回归上层调用和用户入口；确认行为变化不破坏现有契约。',
  }));
}

function buildVerificationPlan(impact, permissionBoundaries) {
  const testFiles = uniqueBy(
    impact.direct
      .filter((item) => item.sourceKind === 'test')
      .map((item) => item.file),
    (file) => file,
  );
  const plan = [
    {
      kind: 'test',
      description: testFiles.length
        ? '运行直接关联的测试文件'
        : '运行完整测试套件（未在影响集中发现测试文件）',
      command: testFiles.length
        ? `node --test ${testFiles.join(' ')}`
        : 'npm test',
    },
    {
      kind: 'architecture',
      description: '确认架构边界与 import 规则没有被破坏',
      command: 'npm run arch:lint',
    },
  ];
  for (const feature of impact.features.slice(0, 10)) {
    for (const route of feature.routes.slice(0, 4)) {
      plan.push({
        kind: 'regression',
        description: `回归用户入口 ${route.path}（${feature.file}:${route.line}）`,
      });
    }
  }
  if (permissionBoundaries.length) {
    plan.push({
      kind: 'permission',
      description: '复核提案涉及的策略/审批边界，确认拒绝、待审批、批准和过期语义不变',
      evidence: permissionBoundaries.slice(0, 8),
    });
  }
  plan.push({
    kind: 'manual',
    description: '确认本提案未写入项目文件；批准仅代表计划通过，不代表执行授权。',
  });
  return plan;
}

function buildProposal({ goal, targetFile, impact, root }) {
  const permissionBoundaries = scanPermissionBoundaries(root, impact);
  const directConfirmed = impact.direct.filter((item) => item.certainty === 'confirmed');
  const directPossible = impact.direct.filter((item) => item.certainty === 'possible');
  return {
    schemaVersion: 1,
    goal,
    targetFile: targetFile || impact.target.file,
    target: impact.target,
    status: 'draft',
    currentState: {
      summary: `目标 ${impact.target.file}；确认直接依赖 ${directConfirmed.length} 处，可能直接依赖 ${directPossible.length} 处，间接调用 ${impact.indirect.length} 处，用户入口 ${impact.features.length} 个。`,
      counts: {
        directConfirmed: directConfirmed.length,
        directPossible: directPossible.length,
        indirect: impact.indirect.length,
        features: impact.features.length,
      },
      permissionBoundaries,
      unknowns: impact.blindSpots,
    },
    files: buildFilePlan(impact),
    expectedBehavior: {
      before: `当前行为以 ${impact.target.file} 的现有实现和静态证据为准；本提案未运行代码。`,
      after: `目标：${goal}`,
      diff: null,
      diffStatus: 'not_generated',
    },
    impact: {
      counts: impact.counts,
      direct: [...directConfirmed, ...directPossible].slice(0, 60).map(impactDirectView),
      indirect: impact.indirect.slice(0, 40).map(impactIndirectView),
      features: impact.features.slice(0, 12),
      risks: impact.risks,
      blindSpots: impact.blindSpots,
      evidence: impact.evidence.slice(0, 40).map((item) => ({
        evidenceId: item.id,
        file: item.file,
        locator: item.locator,
        role: item.role,
        relationSummary: item.relationSummary,
      })),
    },
    verificationPlan: buildVerificationPlan(impact, permissionBoundaries),
    decision: {
      writePerformed: false,
      approvedMeans: 'plan_only',
      note: null,
      reviewedAt: null,
      decidedAt: null,
    },
  };
}

function view(row) {
  if (!row) return null;
  const proposal = parse(row.proposal_json, {});
  return {
    ...proposal,
    id: row.id,
    goal: row.goal,
    targetFile: row.target_file,
    status: row.status,
    decision: {
      ...(proposal.decision ?? {}),
      writePerformed: false,
      approvedMeans: 'plan_only',
      note: row.decision_note,
      reviewedAt: row.reviewed_at,
      decidedAt: row.decided_at,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class ChangeProposalService {
  constructor({ db, projectId, root }) {
    if (!db) throw new Error('ChangeProposalService 需要数据库连接。');
    if (!projectId) throw new Error('ChangeProposalService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root || process.cwd());
  }

  list(limit = 50) {
    return this.db.prepare(`
      SELECT * FROM change_proposals
      WHERE project_id = ?
      ORDER BY updated_at DESC
      LIMIT ?
    `).all(this.projectId, Math.max(1, Math.min(200, Number(limit) || 50))).map(view);
  }

  get(id) {
    return view(this.db.prepare(
      'SELECT * FROM change_proposals WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId));
  }

  create({ goal, targetFile = null } = {}) {
    const cleanGoal = String(goal ?? '').trim();
    if (!cleanGoal) {
      throw new ChangeProposalError('CHANGE_GOAL_REQUIRED', '变更提案需要修改目标。');
    }
    if (cleanGoal.length > 4000) {
      throw new ChangeProposalError('CHANGE_GOAL_TOO_LARGE', '修改目标不能超过 4000 字符。');
    }
    const cleanTarget = targetFile ? String(targetFile).trim() : '';
    const question = cleanTarget
      ? `修改 ${cleanTarget} 会影响哪些模块、函数和用户功能？目标：${cleanGoal}`
      : cleanGoal;
    const impact = analyzeImpact(this.db, {
      projectId: this.projectId,
      question,
    });
    if (!impact) {
      throw new ChangeProposalError(
        'CHANGE_TARGET_NOT_FOUND',
        '无法从修改目标中解析出代码文件或符号；请指定项目内文件路径，或先完成代码索引。',
      );
    }
    if (impact.target.sourceKind !== 'production') {
      throw new ChangeProposalError(
        'CHANGE_TARGET_NOT_PRODUCTION',
        '变更提案只能针对生产代码；测试代码或设计文档不能作为修改目标。',
      );
    }
    const proposal = buildProposal({
      goal: cleanGoal,
      targetFile: cleanTarget || impact.target.file,
      impact,
      root: this.root,
    });
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO change_proposals
        (id, project_id, goal, target_file, status, proposal_json,
         created_at, updated_at, reviewed_at, decided_at, decision_note)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, NULL, NULL, NULL)
    `).run(
      id,
      this.projectId,
      cleanGoal,
      proposal.targetFile,
      JSON.stringify(proposal),
      now,
      now,
    );
    this._audit('change-proposal.create', {
      id,
      targetFile: proposal.targetFile,
      status: 'draft',
    });
    return this.get(id);
  }

  review(id) {
    const row = this._row(id);
    if (row.status !== 'draft') {
      throw new ChangeProposalError('CHANGE_STATE', `当前状态不能标记审阅：${row.status}`);
    }
    const now = Date.now();
    this.db.prepare(`
      UPDATE change_proposals
      SET status = 'reviewed', reviewed_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(now, now, id, this.projectId);
    this._audit('change-proposal.review', { id });
    return this.get(id);
  }

  approve(id, { note = null } = {}) {
    const row = this._row(id);
    if (row.status !== 'reviewed') {
      throw new ChangeProposalError('CHANGE_STATE', '提案必须先标记为 reviewed 才能批准。');
    }
    const now = Date.now();
    this.db.prepare(`
      UPDATE change_proposals
      SET status = 'approved', decided_at = ?, decision_note = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(now, note == null ? null : String(note).slice(0, 2000), now, id, this.projectId);
    this._audit('change-proposal.approve', { id, note: note ?? null });
    return this.get(id);
  }

  reject(id, { note = null } = {}) {
    const row = this._row(id);
    if (!['draft', 'reviewed'].includes(row.status)) {
      throw new ChangeProposalError('CHANGE_STATE', `当前状态不能拒绝：${row.status}`);
    }
    const now = Date.now();
    this.db.prepare(`
      UPDATE change_proposals
      SET status = 'rejected', decided_at = ?, decision_note = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(now, note == null ? null : String(note).slice(0, 2000), now, id, this.projectId);
    this._audit('change-proposal.reject', { id, note: note ?? null });
    return this.get(id);
  }

  _row(id) {
    const row = this.db.prepare(
      'SELECT * FROM change_proposals WHERE id = ? AND project_id = ?',
    ).get(String(id ?? ''), this.projectId);
    if (!row) throw new ChangeProposalError('CHANGE_NOT_FOUND', '找不到变更提案。');
    if (!STATUSES.has(row.status)) {
      throw new ChangeProposalError('CHANGE_STATE', `未知提案状态：${row.status}`);
    }
    return row;
  }

  _audit(action, payload) {
    try {
      new AuditLog({ db: this.db, projectId: this.projectId }).append(action, payload);
    } catch {
      // Proposal persistence is the authority; audit is best effort.
    }
  }
}

export function createChangeProposalService(options) {
  return new ChangeProposalService(options);
}
