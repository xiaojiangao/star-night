import { randomUUID } from 'node:crypto';

import { ftsTokens } from './text.js';
import { runInTransaction } from './transaction.js';

const STATUSES = new Set([
  'candidate', 'verified', 'accepted', 'contested', 'overturned', 'deprecated', 'archived',
]);
const TRANSITIONS = {
  candidate: new Set(['verified', 'contested', 'deprecated']),
  verified: new Set(['accepted', 'contested', 'deprecated']),
  accepted: new Set(['contested', 'overturned', 'deprecated']),
  contested: new Set(['verified', 'overturned', 'deprecated']),
  overturned: new Set([]),
  deprecated: new Set(['archived']),
  archived: new Set([]),
};
const CLAIM_TYPES = new Set([
  'fact', 'causal', 'strategy', 'applicability', 'risk', 'verification',
]);

export class ExperienceStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExperienceStoreError';
    this.code = code;
  }
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ExperienceStoreError('EXPERIENCE_FIELD_REQUIRED', `${label} 必须是非空字符串。`);
  }
  return value.trim();
}

function inferSourceType(ref) {
  const text = String(ref ?? '');
  const prefix = text.includes(':') ? text.slice(0, text.indexOf(':')) : '';
  const map = {
    tool_call: 'tool_call',
    observation: 'observation',
    transaction: 'edit_transaction',
    edit_verification: 'edit_verification',
    review_acceptance: 'review_acceptance',
    task_acceptance: 'task_acceptance',
    agent_run: 'agent_run',
    save_receipt: 'save_receipt',
    work_verification: 'work_verification',
  };
  return map[prefix] ?? 'evidence';
}

function normalizeEvidence(ref, fallbackRelation = 'supports') {
  if (typeof ref === 'string') {
    const sourceRef = ref.trim();
    if (!sourceRef) return null;
    return {
      sourceType: inferSourceType(sourceRef),
      sourceRef,
      relation: fallbackRelation,
      observedAt: null,
      limitations: null,
    };
  }
  if (!ref || typeof ref !== 'object') return null;
  const sourceRef = String(ref.sourceRef ?? ref.source_ref ?? '').trim();
  if (!sourceRef) return null;
  return {
    sourceType: String(ref.sourceType ?? ref.source_type ?? inferSourceType(sourceRef)),
    sourceRef,
    relation: String(ref.relation ?? fallbackRelation),
    observedAt: ref.observedAt ?? ref.observed_at ?? null,
    limitations: ref.limitations ?? null,
  };
}

function ftsText(row) {
  return [
    row.title,
    row.summary,
    row.problem_json,
    row.causal_json,
    row.strategy_json,
    row.applicability_json,
    row.exclusions_json,
  ].filter(Boolean).join(' ');
}

export class ExperienceStore {
  constructor({
    db,
    projectId,
    now = Date.now,
    idFactory = () => randomUUID(),
  } = {}) {
    if (!db) throw new Error('ExperienceStore 需要数据库连接。');
    if (!projectId) throw new Error('ExperienceStore 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
  }

  _requireRow(experienceId) {
    const row = this.db.prepare(
      'SELECT * FROM experiences WHERE id = ? AND project_id = ?',
    ).get(experienceId, this.projectId);
    if (!row) {
      throw new ExperienceStoreError('EXPERIENCE_NOT_FOUND', '找不到该经验。');
    }
    return row;
  }

  _syncFts(row) {
    this.db.prepare('DELETE FROM experiences_fts WHERE experience_id = ?').run(row.id);
    this.db.prepare(
      'INSERT INTO experiences_fts (experience_id, tokens) VALUES (?, ?)',
    ).run(row.id, ftsTokens(ftsText(row)));
  }

  _claimViews(experienceId) {
    const claims = this.db.prepare(`
      SELECT * FROM experience_claims
      WHERE experience_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(experienceId);
    return claims.map((claim) => ({
      id: claim.id,
      experienceId: claim.experience_id,
      version: claim.version,
      claimType: claim.claim_type,
      statement: claim.statement,
      scope: parseJson(claim.scope_json, null),
      status: claim.status,
      confidence: claim.confidence,
      evidence: this.db.prepare(`
        SELECT * FROM experience_evidence
        WHERE claim_id = ?
        ORDER BY created_at ASC, rowid ASC
      `).all(claim.id).map((evidence) => ({
        id: evidence.id,
        sourceType: evidence.source_type,
        sourceRef: evidence.source_ref,
        relation: evidence.relation,
        observedAt: evidence.observed_at,
        limitations: parseJson(evidence.limitations_json, null),
      })),
    }));
  }

  _view(row) {
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      type: row.type,
      title: row.title,
      summary: row.summary,
      problem: parseJson(row.problem_json, null),
      causal: parseJson(row.causal_json, null),
      strategy: parseJson(row.strategy_json, null),
      applicability: parseJson(row.applicability_json, null),
      exclusions: parseJson(row.exclusions_json, null),
      sourceEpisodeIds: parseJson(row.source_episode_ids_json, []),
      scope: row.scope,
      status: row.status,
      current_version: row.current_version,
      claims: this._claimViews(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  create({
    type = 'atom',
    title,
    summary,
    problem = null,
    causal = null,
    strategy = null,
    applicability = null,
    exclusions = null,
    scope = 'project',
    status = 'candidate',
    claims = [],
    evidence = [],
    sourceEpisodeIds = [],
  } = {}) {
    const cleanTitle = requiredText(title, 'title');
    const cleanSummary = requiredText(summary, 'summary');
    if (!STATUSES.has(status)) {
      throw new ExperienceStoreError('EXPERIENCE_STATUS_INVALID', `未知经验状态：${status}`);
    }
    if (!Array.isArray(claims)) {
      throw new ExperienceStoreError('EXPERIENCE_CLAIMS_INVALID', 'claims 必须是数组。');
    }
    if (!Array.isArray(evidence)) {
      throw new ExperienceStoreError('EXPERIENCE_EVIDENCE_INVALID', 'evidence 必须是数组。');
    }
    const id = this.idFactory();
    const at = this.now();
    const snapshot = {
      type,
      title: cleanTitle,
      summary: cleanSummary,
      problem,
      causal,
      strategy,
      applicability,
      exclusions,
      scope,
      status,
      sourceEpisodeIds: Array.isArray(sourceEpisodeIds) ? sourceEpisodeIds : [],
      claims,
      evidence,
    };

    runInTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO experiences
          (id, project_id, type, title, summary, problem_json, causal_json,
           strategy_json, applicability_json, exclusions_json,
           source_episode_ids_json, scope, status, current_version,
           created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        id,
        this.projectId,
        type,
        cleanTitle,
        cleanSummary,
        problem == null ? null : JSON.stringify(problem),
        causal == null ? null : JSON.stringify(causal),
        strategy == null ? null : JSON.stringify(strategy),
        applicability == null ? null : JSON.stringify(applicability),
        exclusions == null ? null : JSON.stringify(exclusions),
        JSON.stringify(snapshot.sourceEpisodeIds),
        scope,
        status,
        at,
        at,
      );
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, experience_id, version, snapshot_json, reason, created_by, created_at)
        VALUES (?, ?, 1, ?, 'create', 'system', ?)
      `).run(this.idFactory(), id, JSON.stringify(snapshot), at);

      for (const claim of claims) {
        if (!CLAIM_TYPES.has(claim?.claimType)) {
          throw new ExperienceStoreError(
            'EXPERIENCE_CLAIM_TYPE',
            `未知 claim 类型：${String(claim?.claimType)}`,
          );
        }
        const statement = requiredText(claim.statement, 'claim.statement');
        const claimId = this.idFactory();
        this.db.prepare(`
          INSERT INTO experience_claims
            (id, experience_id, version, claim_type, statement, scope_json,
             status, confidence, created_at, updated_at)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          claimId,
          id,
          claim.claimType,
          statement,
          claim.scope == null ? null : JSON.stringify(claim.scope),
          claim.status ?? 'proposed',
          Number.isFinite(Number(claim.confidence)) ? Number(claim.confidence) : null,
          at,
          at,
        );
        for (const rawRef of claim.evidenceRefs ?? []) {
          const ev = normalizeEvidence(rawRef, 'supports');
          if (!ev) continue;
          this.db.prepare(`
            INSERT INTO experience_evidence
              (id, claim_id, experience_id, source_type, source_ref, relation,
               observed_at, limitations_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            this.idFactory(),
            claimId,
            id,
            ev.sourceType,
            ev.sourceRef,
            ev.relation,
            ev.observedAt,
            ev.limitations == null ? null : JSON.stringify(ev.limitations),
            at,
          );
        }
      }

      for (const rawRef of evidence) {
        const ev = normalizeEvidence(rawRef, 'supports');
        if (!ev) continue;
        this.db.prepare(`
          INSERT INTO experience_evidence
            (id, claim_id, experience_id, source_type, source_ref, relation,
             observed_at, limitations_json, created_at)
          VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          this.idFactory(),
          id,
          ev.sourceType,
          ev.sourceRef,
          ev.relation,
          ev.observedAt,
          ev.limitations == null ? null : JSON.stringify(ev.limitations),
          at,
        );
      }

      const row = this.db.prepare('SELECT * FROM experiences WHERE id = ?').get(id);
      this._syncFts(row);
    });

    return this.get(id);
  }

  addVersion(experienceId, snapshot, { reason = null, actor = null } = {}) {
    const row = this._requireRow(experienceId);
    if (!snapshot || typeof snapshot !== 'object') {
      throw new ExperienceStoreError('EXPERIENCE_SNAPSHOT_INVALID', '版本快照必须是对象。');
    }
    const nextVersion = Number(row.current_version) + 1;
    const at = this.now();
    const next = {
      type: snapshot.type ?? row.type,
      title: snapshot.title == null ? row.title : requiredText(snapshot.title, 'title'),
      summary: snapshot.summary == null ? row.summary : requiredText(snapshot.summary, 'summary'),
      problem: snapshot.problem === undefined ? parseJson(row.problem_json, null) : snapshot.problem,
      causal: snapshot.causal === undefined ? parseJson(row.causal_json, null) : snapshot.causal,
      strategy: snapshot.strategy === undefined ? parseJson(row.strategy_json, null) : snapshot.strategy,
      applicability: snapshot.applicability === undefined
        ? parseJson(row.applicability_json, null) : snapshot.applicability,
      exclusions: snapshot.exclusions === undefined
        ? parseJson(row.exclusions_json, null) : snapshot.exclusions,
      scope: snapshot.scope ?? row.scope,
      sourceEpisodeIds: snapshot.sourceEpisodeIds === undefined
        ? parseJson(row.source_episode_ids_json, []) : snapshot.sourceEpisodeIds,
      claims: snapshot.claims,
      evidence: snapshot.evidence,
    };
    runInTransaction(this.db, () => {
      this.db.prepare(`
        UPDATE experiences
        SET type = ?, title = ?, summary = ?, problem_json = ?, causal_json = ?,
            strategy_json = ?, applicability_json = ?, exclusions_json = ?,
            source_episode_ids_json = ?, scope = ?, current_version = ?, updated_at = ?
        WHERE id = ? AND project_id = ?
      `).run(
        next.type,
        next.title,
        next.summary,
        next.problem == null ? null : JSON.stringify(next.problem),
        next.causal == null ? null : JSON.stringify(next.causal),
        next.strategy == null ? null : JSON.stringify(next.strategy),
        next.applicability == null ? null : JSON.stringify(next.applicability),
        next.exclusions == null ? null : JSON.stringify(next.exclusions),
        JSON.stringify(Array.isArray(next.sourceEpisodeIds) ? next.sourceEpisodeIds : []),
        next.scope,
        nextVersion,
        at,
        experienceId,
        this.projectId,
      );
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, experience_id, version, snapshot_json, reason, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        this.idFactory(),
        experienceId,
        nextVersion,
        JSON.stringify(snapshot),
        reason,
        actor,
        at,
      );
      const updated = this.db.prepare('SELECT * FROM experiences WHERE id = ?').get(experienceId);
      this._syncFts(updated);
    });
    return this.get(experienceId);
  }

  setStatus(experienceId, status, { reason = null, evidenceRefs = [] } = {}) {
    if (!STATUSES.has(status)) {
      throw new ExperienceStoreError('EXPERIENCE_STATUS_INVALID', `未知经验状态：${status}`);
    }
    const row = this._requireRow(experienceId);
    if (!TRANSITIONS[row.status]?.has(status)) {
      throw new ExperienceStoreError(
        'EXPERIENCE_STATUS_TRANSITION',
        `经验状态不能从 ${row.status} 变为 ${status}。`,
      );
    }
    const at = this.now();
    runInTransaction(this.db, () => {
      this.db.prepare(`
        UPDATE experiences SET status = ?, updated_at = ?
        WHERE id = ? AND project_id = ?
      `).run(status, at, experienceId, this.projectId);
      if (reason != null || (Array.isArray(evidenceRefs) && evidenceRefs.length)) {
        this.db.prepare(`
          INSERT INTO experience_versions
            (id, experience_id, version, snapshot_json, reason, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, 'system', ?)
        `).run(
          this.idFactory(),
          experienceId,
          Number(row.current_version) + 1,
          JSON.stringify({ status, reason, evidenceRefs }),
          reason == null ? `status:${status}` : String(reason),
          at,
        );
        this.db.prepare(`
          UPDATE experiences SET current_version = ?, updated_at = ?
          WHERE id = ? AND project_id = ?
        `).run(Number(row.current_version) + 1, at, experienceId, this.projectId);
      }
    });
    return this.get(experienceId);
  }

  addRelation(fromId, toId, relationType, {
    reason = null,
    evidenceRefs = [],
    confidence = null,
  } = {}) {
    requiredText(relationType, 'relationType');
    this._requireRow(fromId);
    this._requireRow(toId);
    const at = this.now();
    this.db.prepare(`
      INSERT OR REPLACE INTO experience_relations
        (from_id, to_id, relation_type, reason, evidence_refs_json, confidence, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      fromId,
      toId,
      relationType,
      reason,
      JSON.stringify(Array.isArray(evidenceRefs) ? evidenceRefs : []),
      confidence == null ? null : Number(confidence),
      at,
    );
    return {
      fromId,
      toId,
      relationType,
      reason,
      evidenceRefs: Array.isArray(evidenceRefs) ? evidenceRefs : [],
      confidence,
      createdAt: at,
    };
  }

  recordUsage({
    agentRunId = null,
    experienceId,
    stage = 'understand',
    retrieved = false,
    presented = false,
    adopted = null,
    executed = null,
    outcome = null,
    evidenceRefs = [],
  } = {}) {
    this._requireRow(experienceId);
    const id = this.idFactory();
    const at = this.now();
    const flag = (value) => (value == null ? null : value ? 1 : 0);
    this.db.prepare(`
      INSERT INTO experience_usage
        (id, project_id, agent_run_id, experience_id, stage, retrieved, presented,
         adopted, executed, outcome, evidence_refs_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      this.projectId,
      agentRunId,
      experienceId,
      stage,
      flag(retrieved) ?? 0,
      flag(presented) ?? 0,
      flag(adopted),
      flag(executed),
      outcome,
      JSON.stringify(Array.isArray(evidenceRefs) ? evidenceRefs : []),
      at,
    );
    return {
      id,
      agentRunId,
      experienceId,
      stage,
      retrieved: Boolean(retrieved),
      presented: Boolean(presented),
      adopted: adopted == null ? null : Boolean(adopted),
      executed: executed == null ? null : Boolean(executed),
      outcome,
      evidenceRefs: Array.isArray(evidenceRefs) ? evidenceRefs : [],
      createdAt: at,
    };
  }

  get(experienceId) {
    const row = this.db.prepare(
      'SELECT * FROM experiences WHERE id = ? AND project_id = ?',
    ).get(experienceId, this.projectId);
    return this._view(row);
  }

  list({ status = null, scope = null, limit = 100 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 100, 1000));
    const clauses = ['project_id = ?'];
    const params = [this.projectId];
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    if (scope) {
      clauses.push('scope = ?');
      params.push(scope);
    }
    params.push(max);
    return this.db.prepare(`
      SELECT * FROM experiences
      WHERE ${clauses.join(' AND ')}
      ORDER BY updated_at DESC, rowid DESC
      LIMIT ?
    `).all(...params).map((row) => this._view(row));
  }
}

export function createExperienceStore(options = {}) {
  return new ExperienceStore(options);
}
