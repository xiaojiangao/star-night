import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { AuditLog } from './audit-log.js';

const KINDS = new Set(['memory', 'rule', 'skill', 'route', 'retrieval', 'prompt']);
const RISKS = new Set(['low', 'medium', 'high']);
const FORBIDDEN = /(^|_)(code|security|permission|audit|sandbox|egress|policy|auth)(_|$)/i;

export class EvolutionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'EvolutionError';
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

function view(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    risk: row.risk,
    status: row.status,
    title: row.title,
    sourceSamples: parse(row.source_samples, []),
    diff: parse(row.diff, null),
    evaluation: parse(row.evaluation, null),
    metrics: parse(row.metrics, null),
    artifact: parse(row.artifact, null),
    version: row.version,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    approvedAt: row.approved_at,
    deployedAt: row.deployed_at,
    rolledBackAt: row.rolled_back_at,
  };
}

/**
 * EVO-01..06: proposals are auditable artifacts, never silent behavior
 * changes. Code/security/permission/audit/egress objects are not evolvable.
 */
export class EvolutionService {
  constructor({ db, projectId, root }) {
    if (!db) throw new Error('EvolutionService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
  }

  list() {
    return this.db.prepare(`
      SELECT * FROM evolution_proposals WHERE project_id = ?
      ORDER BY updated_at DESC
    `).all(this.projectId).map(view);
  }

  get(id) {
    return view(this.db.prepare(
      'SELECT * FROM evolution_proposals WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId));
  }

  propose({
    kind,
    risk,
    title,
    sourceSamples = [],
    diff,
    evaluation = null,
    artifact = null,
    autoDeploy = false,
  } = {}) {
    if (!KINDS.has(kind)) {
      throw new EvolutionError('EVO_KIND', `未知进化对象：${kind}`);
    }
    if (FORBIDDEN.test(String(kind))) {
      throw new EvolutionError('EVO_FORBIDDEN', '安全 / 权限 / 审计 / 代码对象不可进化。');
    }
    if (!RISKS.has(risk)) {
      throw new EvolutionError('EVO_RISK', `未知风险等级：${risk}`);
    }
    if (['rule', 'skill', 'prompt'].includes(kind) && risk === 'low') {
      throw new EvolutionError(
        'EVO_RISK_FLOOR',
        `${kind} 至少是 medium 风险，不能自动部署。`,
      );
    }
    if (!title || !String(title).trim()) {
      throw new EvolutionError('EVO_TITLE', '提案需要标题。');
    }
    if (!Array.isArray(sourceSamples) || !sourceSamples.length) {
      throw new EvolutionError('EVO_SOURCE', '提案必须保留来源样本。');
    }
    if (!diff || (typeof diff === 'string' && !diff.trim())) {
      throw new EvolutionError('EVO_DIFF', '提案必须包含 diff。');
    }
    if (
      !evaluation
      || typeof evaluation !== 'object'
      || !evaluation.regressionSet
      || !Number.isFinite(Number(evaluation.score))
    ) {
      throw new EvolutionError('EVO_EVAL', '提案必须附固定回归集与评测分数。');
    }
    if (artifact && FORBIDDEN.test(String(artifact.kind ?? ''))) {
      throw new EvolutionError('EVO_FORBIDDEN', '该工件类型不可进化。');
    }
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO evolution_proposals
        (id, project_id, kind, risk, status, title, source_samples, diff,
         evaluation, artifact, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'proposed', ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      this.projectId,
      kind,
      risk,
      String(title).trim(),
      JSON.stringify(sourceSamples),
      JSON.stringify(diff),
      JSON.stringify(evaluation),
      artifact == null ? null : JSON.stringify(artifact),
      now,
      now,
    );
    this._audit('evolution.propose', { id, kind, risk });
    if (autoDeploy && risk === 'low') {
      return this.deploy(id, { activate: true, reason: 'low-risk-auto' });
    }
    return this.get(id);
  }

  approve(id, { actor = 'user' } = {}) {
    const proposal = this.require(id);
    if (!proposal.evaluation) {
      throw new EvolutionError('EVO_EVAL', '没有评测结果，不能进入审批。');
    }
    if (!['proposed', 'shadow'].includes(proposal.status)) {
      throw new EvolutionError('EVO_STATE', `当前状态不能审批：${proposal.status}`);
    }
    this.db.prepare(`
      UPDATE evolution_proposals SET status = 'approved', approved_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), Date.now(), id, this.projectId);
    this._audit('evolution.approve', { id, actor });
    return this.get(id);
  }

  reject(id, { actor = 'user', reason = 'rejected' } = {}) {
    this.require(id);
    this.db.prepare(`
      UPDATE evolution_proposals SET status = 'rejected', error = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(reason, Date.now(), id, this.projectId);
    this._audit('evolution.reject', { id, actor, reason });
    return this.get(id);
  }

  shadow(id) {
    const proposal = this.require(id);
    if (proposal.risk === 'low' && proposal.status === 'proposed') {
      // Low-risk proposals may enter shadow without a separate approval.
    } else if (proposal.status !== 'approved') {
      throw new EvolutionError('EVO_APPROVAL', '中高风险提案必须先批准才能进入 shadow。');
    }
    this.db.prepare(`
      UPDATE evolution_proposals SET status = 'shadow', updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), id, this.projectId);
    this._audit('evolution.shadow', { id });
    return this.get(id);
  }

  /**
   * EVO-04: shadow metrics are compared with the baseline. A >5% regression
   * rolls back automatically; otherwise the caller can activate explicitly.
   */
  recordMetric(id, { baseline, candidate } = {}) {
    const proposal = this.require(id);
    const before = Number(baseline);
    const after = Number(candidate);
    if (!Number.isFinite(before) || !Number.isFinite(after)) {
      throw new EvolutionError('EVO_METRIC', '需要 baseline / candidate 数字。');
    }
    const metrics = { baseline: before, candidate: after, recordedAt: Date.now() };
    this.db.prepare(`
      UPDATE evolution_proposals SET metrics = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(JSON.stringify(metrics), Date.now(), id, this.projectId);
    if (proposal.status === 'shadow' && before > 0 && after < before * 0.95) {
      return this.rollback(id, { reason: `指标回退 ${(((before - after) / before) * 100).toFixed(1)}%` });
    }
    return this.get(id);
  }

  deploy(id, { activate = false, reason = 'deploy' } = {}) {
    const proposal = this.require(id);
    if (proposal.status === 'rolled_back' || proposal.status === 'rejected') {
      throw new EvolutionError('EVO_STATE', `当前状态不能部署：${proposal.status}`);
    }
    if (proposal.risk !== 'low' && proposal.status !== 'approved' && !activate) {
      throw new EvolutionError('EVO_APPROVAL', '中高风险提案必须先批准。');
    }
    if (proposal.risk !== 'low' && proposal.status === 'proposed') {
      throw new EvolutionError('EVO_APPROVAL', '中高风险提案必须先批准。');
    }
    const applied = this._applyArtifact(proposal);
    this.db.prepare(`
      UPDATE evolution_proposals
      SET status = 'deployed', artifact = ?, deployed_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(
      applied == null ? null : JSON.stringify(applied),
      Date.now(),
      Date.now(),
      id,
      this.projectId,
    );
    this._audit('evolution.deploy', { id, reason });
    return this.get(id);
  }

  activate(id) {
    const proposal = this.require(id);
    if (proposal.status !== 'shadow') {
      throw new EvolutionError('EVO_STATE', '只有 shadow 状态可以激活。');
    }
    return this.deploy(id, { activate: true, reason: 'shadow-activated' });
  }

  rollback(id, { reason = 'user-rollback' } = {}) {
    const proposal = this.require(id);
    if (!['deployed', 'shadow'].includes(proposal.status)) {
      throw new EvolutionError('EVO_STATE', `当前状态不能回滚：${proposal.status}`);
    }
    this._restoreArtifact(proposal);
    this.db.prepare(`
      UPDATE evolution_proposals
      SET status = 'rolled_back', rolled_back_at = ?, error = ?, updated_at = ?
      WHERE id = ? AND project_id = ?
    `).run(Date.now(), reason, Date.now(), id, this.projectId);
    this._audit('evolution.rollback', { id, reason });
    return this.get(id);
  }

  _applyArtifact(proposal) {
    const artifact = proposal.artifact;
    if (!artifact) return null;
    if (artifact.kind === 'rules' || proposal.kind === 'rule') {
      const target = path.join(this.root, '.startnight', 'rules.md');
      const before = existsSync(target) ? readFileSync(target, 'utf8') : '';
      const content = String(artifact.content ?? '');
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, 'utf8');
      return { ...artifact, target: path.relative(this.root, target), before };
    }
    if (artifact.kind === 'skill' || proposal.kind === 'skill') {
      const dir = path.join(this.root, '.startnight', 'evolution', 'skills', proposal.id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'skill.md'), String(artifact.content ?? ''), 'utf8');
      writeFileSync(
        path.join(dir, 'manifest.json'),
        `${JSON.stringify(artifact.manifest ?? {}, null, 2)}\n`,
        'utf8',
      );
      return { ...artifact, target: path.relative(this.root, dir) };
    }
    const dir = path.join(this.root, '.startnight', 'evolution', proposal.kind);
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${proposal.id}.json`);
    writeFileSync(target, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');
    return { ...artifact, target: path.relative(this.root, target) };
  }

  _restoreArtifact(proposal) {
    const artifact = proposal.artifact;
    if (!artifact) return;
    if (artifact.target) {
      const target = path.join(this.root, artifact.target);
      if (artifact.before !== undefined) {
        writeFileSync(target, String(artifact.before ?? ''), 'utf8');
        return;
      }
      try {
        rmSync(target, { recursive: true, force: true });
      } catch {
        // best effort
      }
    }
  }

  require(id) {
    const proposal = this.get(id);
    if (!proposal) throw new EvolutionError('EVO_NOT_FOUND', '找不到进化提案。');
    return proposal;
  }

  _audit(action, payload) {
    try {
      new AuditLog({ db: this.db, projectId: this.projectId }).append(action, payload);
    } catch {
      // Audit must not block evolution operations.
    }
  }
}

export function createEvolutionService(options) {
  return new EvolutionService(options);
}
