import { createHash, randomUUID } from 'node:crypto';

import { assertNoSecret } from './secrets.js';
import { ftsTokens } from './text.js';
import { runInTransaction } from './transaction.js';

const STATUSES = new Set([
  'candidate', 'verified', 'accepted', 'contested', 'overturned', 'deprecated', 'rejected',
]);
const TRANSITIONS = {
  candidate: new Set(['verified', 'contested', 'deprecated', 'rejected']),
  verified: new Set(['accepted', 'contested', 'overturned', 'deprecated']),
  accepted: new Set(['contested', 'overturned', 'deprecated']),
  contested: new Set(['verified', 'overturned', 'deprecated', 'rejected']),
  overturned: new Set([]),
  deprecated: new Set([]),
  rejected: new Set([]),
};
const CLAIM_TYPES = new Set([
  'fact', 'causal', 'strategy', 'applicability', 'risk', 'verification', 'transfer',
]);
const RELATION_TYPES = new Set([
  'similar_to', 'specializes', 'generalizes', 'contradicts', 'derived_from',
  'supersedes', 'depends_on', 'complements', 'supports',
]);
const USAGE_STAGES = new Set(['retrieved', 'presented', 'adopted', 'executed', 'outcome']);
const SOURCE_TYPES = new Set([
  'agent_run', 'tool_call', 'observation', 'acceptance', 'task_acceptance',
  'experience_usage', 'agent_tool_run', 'edit_transaction', 'edit_verification',
  'review_acceptance', 'save_receipt', 'work_verification', 'evidence',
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
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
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
    agent_run: 'agent_run',
    tool_call: 'tool_call',
    observation: 'observation',
    acceptance: 'acceptance',
    task_acceptance: 'acceptance',
    experience_usage: 'experience_usage',
    agent_tool_run: 'agent_tool_run',
    transaction: 'edit_transaction',
    edit_transaction: 'edit_transaction',
    edit_verification: 'edit_verification',
    review_acceptance: 'review_acceptance',
    save_receipt: 'save_receipt',
    work_verification: 'work_verification',
  };
  return map[prefix] ?? 'evidence';
}

function normalizeSourceType(value, fallbackRef = '') {
  const text = String(value ?? '').trim();
  if (text === 'transaction') return 'edit_transaction';
  if (text === 'task_acceptance') return 'acceptance';
  if (SOURCE_TYPES.has(text)) return text;
  return inferSourceType(fallbackRef);
}

function canonicalEvidenceRef(sourceRef) {
  return String(sourceRef ?? '').trim().replace(
    /^(task_acceptance|transaction):/,
    (prefix) => prefix === 'task_acceptance:' ? 'acceptance:' : 'edit_transaction:',
  );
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
      sourceHash: null,
    };
  }
  if (!ref || typeof ref !== 'object') return null;
  const sourceRef = String(ref.sourceRef ?? ref.source_ref ?? '').trim();
  if (!sourceRef) return null;
  return {
    sourceType: normalizeSourceType(ref.sourceType ?? ref.source_type, sourceRef),
    sourceRef,
    relation: String(ref.relation ?? fallbackRelation),
    observedAt: ref.observedAt ?? ref.observed_at ?? null,
    limitations: ref.limitations ?? null,
    episodeId: ref.episodeId ?? ref.episode_id ?? null,
    sourceHash: ref.sourceHash ?? ref.source_hash ?? null,
  };
}

function mapStatusForVersion(status) {
  return STATUSES.has(status) ? status : 'candidate';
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
    if (!row) throw new ExperienceStoreError('EXPERIENCE_NOT_FOUND', '找不到该经验。');
    return row;
  }

  _currentVersion(experienceId, currentVersion) {
    return this.db.prepare(`
      SELECT * FROM experience_versions
      WHERE project_id = ? AND experience_id = ? AND version = ?
    `).get(this.projectId, experienceId, currentVersion) ?? null;
  }

  _claimViews(versionId) {
    const claims = this.db.prepare(`
      SELECT * FROM experience_claims
      WHERE experience_version_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(versionId);
    return claims.map((claim) => {
      const content = parseJson(claim.content_json, {}) ?? {};
      return {
        id: claim.id,
        experienceId: null,
        version: null,
        claimType: claim.claim_type,
        statement: String(content.statement ?? content.text ?? JSON.stringify(content)),
        scope: content.scope ?? null,
        status: content.status ?? 'proposed',
        confidence: content.confidence ?? null,
        evidence: this.db.prepare(`
          SELECT * FROM experience_evidence
          WHERE claim_id = ?
          ORDER BY created_at ASC, id ASC
        `).all(claim.id).map((evidence) => {
          const metadata = parseJson(evidence.metadata_json, {}) ?? {};
          return {
            id: evidence.id,
            sourceType: evidence.source_type,
            sourceRef: evidence.source_ref,
            sourceHash: evidence.source_hash ?? null,
            relation: metadata.relation ?? 'supports',
            observedAt: metadata.observedAt ?? null,
            limitations: metadata.limitations ?? null,
            episodeId: evidence.episode_id ?? null,
          };
        }),
      };
    });
  }

  _eventViews(experienceId) {
    return this.db.prepare(`
      SELECT * FROM experience_events
      WHERE project_id = ? AND experience_id = ?
      ORDER BY created_at ASC, rowid ASC
    `).all(this.projectId, experienceId).map((row) => ({
      id: row.id,
      experienceId: row.experience_id,
      version: row.version,
      eventType: row.event_type,
      status: row.status,
      reason: row.reason,
      evidenceRefs: parseJson(row.evidence_refs_json, []),
      impact: parseJson(row.impact_json, null),
      actor: row.actor,
      createdAt: row.created_at,
    }));
  }

  _relationViews(experienceId) {
    return this.db.prepare(`
      SELECT * FROM experience_relations
      WHERE project_id = ?
        AND (from_experience_id = ? OR to_experience_id = ?)
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, experienceId, experienceId).map((row) => ({
      id: row.id,
      projectId: row.project_id,
      fromId: row.from_experience_id,
      toId: row.to_experience_id,
      relationType: row.relation_type,
      reason: row.reason,
      evidenceRefs: parseJson(row.evidence_refs_json, []),
      confidence: row.confidence,
      createdAt: row.created_at,
    }));
  }


  _usageView(row) {
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      experienceId: row.experience_id,
      experienceVersionId: row.experience_version_id,
      versionId: row.experience_version_id,
      agentRunId: row.agent_run_id,
      stage: row.stage,
      decision: row.decision,
      outcome: row.outcome,
      detail: parseJson(row.detail_json, {}),
      idempotencyKey: row.idempotency_key,
      createdAt: row.created_at,
    };
  }

  _versionViews(experienceId) {
    return this.db.prepare(`
      SELECT * FROM experience_versions
      WHERE project_id = ? AND experience_id = ?
      ORDER BY version ASC, created_at ASC, id ASC
    `).all(this.projectId, experienceId).map((row) => ({
      id: row.id,
      number: row.version,
      status: row.lifecycle_status,
      content: parseJson(row.content_json, {}) ?? {},
      contentHash: row.content_hash,
      changeNote: row.change_note,
      createdAt: row.created_at,
      claims: this._claimViews(row.id),
    }));
  }

  _view(row) {
    if (!row) return null;
    const version = this._currentVersion(row.id, row.current_version);
    const content = parseJson(version?.content_json, {}) ?? {};
    const originEpisodeId = row.origin_episode_id ?? null;
    return {
      id: row.id,
      projectId: row.project_id,
      originEpisodeId,
      type: content.type ?? 'atom',
      title: row.title,
      summary: row.summary,
      problem: content.problem ?? null,
      causal: content.causal ?? null,
      strategy: content.strategy ?? null,
      applicability: content.applicability ?? null,
      exclusions: content.exclusions ?? null,
      qualityAssessment: content.qualityAssessment ?? null,
      sourceEpisodeIds: Array.isArray(content.sourceEpisodeIds)
        ? content.sourceEpisodeIds
        : (originEpisodeId ? [originEpisodeId] : []),
      scope: row.scope,
      status: row.status,
      current_version: row.current_version,
      currentVersion: row.current_version,
      version: version ? {
        id: version.id,
        number: version.version,
        status: version.lifecycle_status,
        content,
        contentHash: version.content_hash,
        changeNote: version.change_note,
        createdAt: version.created_at,
      } : null,
      claims: version ? this._claimViews(version.id) : [],
      versions: this._versionViews(row.id),
      events: this._eventViews(row.id),
      relations: this._relationViews(row.id),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  _indexVersion({ versionId, experienceId, title, summary, contentJson, claims = [] }) {
    const tokens = ftsTokens([
      title,
      summary,
      contentJson,
      ...claims.map((claim) => claim.contentJson ?? ''),
    ].join('\n'));
    if (!tokens) return;
    this.db.prepare('DELETE FROM experience_fts WHERE experience_version_id = ?').run(versionId);
    this.db.prepare(`
      INSERT INTO experience_fts
        (experience_version_id, project_id, experience_id, tokens)
      VALUES (?, ?, ?, ?)
    `).run(versionId, this.projectId, experienceId, tokens);
  }

  _resolveOriginEpisode(originEpisodeId, sourceEpisodeIds = []) {
    const candidate = originEpisodeId ?? (Array.isArray(sourceEpisodeIds) ? sourceEpisodeIds[0] : null);
    if (!candidate) return null;
    const row = this.db.prepare(`
      SELECT id FROM experience_episodes WHERE id = ? AND project_id = ?
    `).get(String(candidate), this.projectId);
    if (!row) {
      throw new ExperienceStoreError(
        'EXPERIENCE_EPISODE_NOT_FOUND',
        `找不到来源 Episode：${String(candidate)}`,
      );
    }
    return row.id;
  }

  _insertClaimsAndEvidence({
    versionId,
    experienceId,
    episodeId,
    claims,
    evidence,
    at,
  }) {
    const insertedClaims = [];
    for (const claim of claims ?? []) {
      if (!CLAIM_TYPES.has(claim?.claimType)) {
        throw new ExperienceStoreError(
          'EXPERIENCE_CLAIM_TYPE',
          `未知 claim 类型：${String(claim?.claimType)}`,
        );
      }
      const statement = requiredText(claim.statement, 'claim.statement');
      const claimContent = {
        statement,
        scope: claim.scope ?? null,
        status: claim.status ?? 'proposed',
        confidence: Number.isFinite(Number(claim.confidence)) ? Number(claim.confidence) : null,
      };
      const contentJson = JSON.stringify(claimContent);
      assertNoSecret(contentJson, 'Claim 内容');
      const claimId = this.idFactory();
      this.db.prepare(`
        INSERT INTO experience_claims
          (id, project_id, experience_version_id, claim_type, content_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(claimId, this.projectId, versionId, claim.claimType, contentJson, at);
      const refs = Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : [];
      const seen = new Map();
      for (const rawRef of refs) {
        const ev = normalizeEvidence(rawRef, 'supports');
        if (!ev) continue;
        const uniqueKey = `${ev.sourceType}:${canonicalEvidenceRef(ev.sourceRef)}`;
        const evidenceEpisodeId = ev.episodeId == null
          ? episodeId
          : this._resolveOriginEpisode(ev.episodeId);
        const provenance = {
          episodeId: evidenceEpisodeId,
          sourceHash: ev.sourceHash ?? null,
          relation: ev.relation,
          observedAt: ev.observedAt ?? null,
          limitations: ev.limitations ?? null,
        };
        const previous = seen.get(uniqueKey);
        if (previous) {
          const sameProvenance = previous.episodeId === provenance.episodeId
            && previous.sourceHash === provenance.sourceHash
            && previous.relation === provenance.relation
            && previous.observedAt === provenance.observedAt
            && JSON.stringify(previous.limitations) === JSON.stringify(provenance.limitations);
          if (!sameProvenance) {
            throw new ExperienceStoreError(
              'EXPERIENCE_EVIDENCE_DUPLICATE_CONFLICT',
              `同一 Claim 的重复证据引用具有冲突的来源或溯源信息：${uniqueKey}`,
            );
          }
          continue;
        }
        seen.set(uniqueKey, provenance);
        const metadataJson = JSON.stringify({
          relation: ev.relation,
          observedAt: ev.observedAt,
          limitations: ev.limitations,
        });
        assertNoSecret(metadataJson, '证据元数据');
        this.db.prepare(`
          INSERT OR IGNORE INTO experience_evidence
            (id, project_id, experience_id, episode_id, claim_id, evidence_type,
             source_type, source_ref, source_hash, metadata_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          this.idFactory(), this.projectId, experienceId, evidenceEpisodeId, claimId,
          ev.sourceType, ev.sourceType, ev.sourceRef, ev.sourceHash, metadataJson, at,
        );
      }
      insertedClaims.push({ id: claimId, contentJson });
    }
    for (const rawRef of evidence ?? []) {
      const ev = normalizeEvidence(rawRef, 'supports');
      if (!ev) continue;
      const evidenceEpisodeId = ev.episodeId == null
        ? episodeId
        : this._resolveOriginEpisode(ev.episodeId);
      const metadataJson = JSON.stringify({
        relation: ev.relation,
        observedAt: ev.observedAt,
        limitations: ev.limitations,
      });
      assertNoSecret(metadataJson, '证据元数据');
      this.db.prepare(`
        INSERT OR IGNORE INTO experience_evidence
          (id, project_id, experience_id, episode_id, claim_id, evidence_type,
           source_type, source_ref, source_hash, metadata_json, created_at)
        VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)
      `).run(
        this.idFactory(), this.projectId, experienceId, evidenceEpisodeId,
        ev.sourceType, ev.sourceType, ev.sourceRef, ev.sourceHash, metadataJson, at,
      );
    }
    return insertedClaims;
  }

  create({
    originEpisodeId = null,
    type = 'atom',
    title,
    summary,
    problem = null,
    causal = null,
    strategy = null,
    applicability = null,
    exclusions = null,
    qualityAssessment = null,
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
    const normalizedSourceEpisodeIds = Array.isArray(sourceEpisodeIds)
      ? [...new Set(sourceEpisodeIds
        .filter((id) => typeof id === 'string' && id.trim())
        .map((id) => id.trim()))]
      : [];
    for (const sourceEpisodeId of normalizedSourceEpisodeIds) {
      this._resolveOriginEpisode(sourceEpisodeId);
    }
    const origin = this._resolveOriginEpisode(originEpisodeId, normalizedSourceEpisodeIds);
    const content = {
      type,
      title: cleanTitle,
      summary: cleanSummary,
      problem,
      causal,
      strategy,
      applicability,
      exclusions,
      qualityAssessment,
      scope,
      sourceEpisodeIds: normalizedSourceEpisodeIds,
    };
    const contentJson = JSON.stringify(content);
    assertNoSecret(cleanTitle, '经验标题');
    assertNoSecret(cleanSummary, '经验摘要');
    assertNoSecret(contentJson, '经验内容');

    const id = this.idFactory();
    const versionId = this.idFactory();
    const at = this.now();
    let insertedClaims = [];

    runInTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO experiences
          (id, project_id, origin_episode_id, scope, status, title, summary,
           current_version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(id, this.projectId, origin, scope, status, cleanTitle, cleanSummary, at, at);
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, 1, NULL, ?, ?, ?, 'create', ?)
      `).run(versionId, this.projectId, id, status, contentJson, hash(contentJson), at);
      insertedClaims = this._insertClaimsAndEvidence({
        versionId,
        experienceId: id,
        episodeId: origin,
        claims,
        evidence,
        at,
      });
      this._indexVersion({
        versionId,
        experienceId: id,
        title: cleanTitle,
        summary: cleanSummary,
        contentJson,
        claims: insertedClaims,
      });
    });
    return this.get(id);
  }

  _copyCurrentClaimsToVersion({ fromVersionId, toVersionId, experienceId, episodeId, at }) {
    const oldClaims = this.db.prepare(
      'SELECT * FROM experience_claims WHERE experience_version_id = ? ORDER BY created_at ASC, id ASC',
    ).all(fromVersionId);
    const claims = oldClaims.map((claim) => {
      const oldEvidence = this.db.prepare(
        'SELECT * FROM experience_evidence WHERE claim_id = ? ORDER BY created_at ASC, id ASC',
      ).all(claim.id).map((row) => {
        const metadata = parseJson(row.metadata_json, {}) ?? {};
        return {
          sourceType: row.source_type,
          sourceRef: row.source_ref,
          sourceHash: row.source_hash ?? null,
          relation: metadata.relation ?? 'supports',
          observedAt: metadata.observedAt ?? null,
          limitations: metadata.limitations ?? null,
          episodeId: row.episode_id ?? null,
        };
      });
      const content = parseJson(claim.content_json, {}) ?? {};
      return {
        claimType: claim.claim_type,
        statement: content.statement ?? JSON.stringify(content),
        scope: content.scope ?? null,
        status: content.status ?? 'proposed',
        confidence: content.confidence ?? null,
        evidenceRefs: oldEvidence,
      };
    });
    return this._insertClaimsAndEvidence({
      versionId: toVersionId,
      experienceId,
      episodeId,
      claims,
      evidence: [],
      at,
    });
  }

  addVersion(experienceId, snapshot, { reason = null, actor = null } = {}) {
    const row = this._requireRow(experienceId);
    if (['deprecated', 'rejected', 'overturned'].includes(row.status)) {
      throw new ExperienceStoreError('EXPERIENCE_TERMINAL', '终态经验不能直接修订。');
    }
    if (!snapshot || typeof snapshot !== 'object') {
      throw new ExperienceStoreError('EXPERIENCE_SNAPSHOT_INVALID', '版本快照必须是对象。');
    }
    const current = this._currentVersion(experienceId, row.current_version);
    if (!current) throw new ExperienceStoreError('EXPERIENCE_VERSION_NOT_FOUND', '找不到当前版本。');
    const currentContent = parseJson(current.content_json, {}) ?? {};
    const nextContent = {
      ...currentContent,
      ...snapshot,
    };
    const sourceEpisodeIds = [...new Set([
      ...(Array.isArray(currentContent.sourceEpisodeIds)
        ? currentContent.sourceEpisodeIds
        : (row.origin_episode_id ? [row.origin_episode_id] : [])),
      ...(Array.isArray(snapshot.sourceEpisodeIds) ? snapshot.sourceEpisodeIds : []),
    ].filter((id) => typeof id === 'string' && id.trim()))];
    for (const sourceEpisodeId of sourceEpisodeIds) {
      this._resolveOriginEpisode(sourceEpisodeId);
    }
    nextContent.sourceEpisodeIds = sourceEpisodeIds;
    const title = nextContent.title == null ? row.title : requiredText(nextContent.title, 'title');
    const summary = nextContent.summary == null ? row.summary : requiredText(nextContent.summary, 'summary');
    nextContent.title = title;
    nextContent.summary = summary;
    const contentJson = JSON.stringify(nextContent);
    assertNoSecret(title, '经验标题');
    assertNoSecret(summary, '经验摘要');
    assertNoSecret(contentJson, '经验内容');

    const nextVersion = Number(row.current_version) + 1;
    const versionId = this.idFactory();
    const at = this.now();
    let insertedClaims = [];
    runInTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        versionId, this.projectId, experienceId, nextVersion, current.id,
        mapStatusForVersion(snapshot.status ?? row.status),
        contentJson, hash(contentJson), reason == null ? null : String(reason), at,
      );
      if (Array.isArray(snapshot.claims)) {
        insertedClaims = this._insertClaimsAndEvidence({
          versionId,
          experienceId,
          episodeId: row.origin_episode_id ?? null,
          claims: snapshot.claims,
          evidence: Array.isArray(snapshot.evidence) ? snapshot.evidence : [],
          at,
        });
      } else {
        insertedClaims = this._copyCurrentClaimsToVersion({
          fromVersionId: current.id,
          toVersionId: versionId,
          experienceId,
          episodeId: row.origin_episode_id ?? null,
          at,
        });
      }
      this.db.prepare(`
        UPDATE experiences
        SET title = ?, summary = ?, current_version = ?, updated_at = ?
        WHERE id = ? AND project_id = ?
      `).run(title, summary, nextVersion, at, experienceId, this.projectId);
      this._indexVersion({
        versionId,
        experienceId,
        title,
        summary,
        contentJson,
        claims: insertedClaims,
      });
    });
    return this.get(experienceId);
  }

  accept(experienceId, {
    reviewerId,
    reason,
    evidenceRefs = [],
    expectedVersion,
  } = {}) {
    const row = this._requireRow(experienceId);
    if (row.status !== 'verified') {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_STATUS',
        '只有 Verified 经验可以进入 Accepted。',
      );
    }
    const reviewer = typeof reviewerId === 'string' ? reviewerId.trim() : '';
    if (!reviewer || reviewer === 'system' || reviewer.length > 256) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_REVIEWER_REQUIRED',
        'Accepted 必须由明确的审核者身份发起。',
      );
    }
    const rationale = typeof reason === 'string' ? reason.trim() : '';
    if (!rationale || rationale.length > 2000) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_REASON_REQUIRED',
        'Accepted 必须记录审核理由。',
      );
    }
    if (!Number.isInteger(expectedVersion) || expectedVersion !== Number(row.current_version)) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_VERSION_CONFLICT',
        '审核版本已过期；请基于当前 Verified 版本重新审核。',
      );
    }
    const refs = [...new Set((Array.isArray(evidenceRefs) ? evidenceRefs : [])
      .filter((ref) => typeof ref === 'string' && ref.trim())
      .map((ref) => ref.trim()))];
    if (!refs.length) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_EVIDENCE_REQUIRED',
        'Accepted 必须引用至少一条当前 Claim 版本中的证据。',
      );
    }
    const current = this._currentVersion(experienceId, row.current_version);
    if (!current) throw new ExperienceStoreError('EXPERIENCE_VERSION_NOT_FOUND', '找不到当前版本。');
    const groundedRefs = new Set(this._claimViews(current.id)
      .flatMap((claim) => claim.evidence.map((evidence) => evidence.sourceRef)));
    const ungroundedRefs = refs.filter((ref) => !groundedRefs.has(ref));
    if (ungroundedRefs.length) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_EVIDENCE_INVALID',
        '审核证据必须来自当前 Claim 版本。',
      );
    }
    return this.setStatus(experienceId, 'accepted', {
      reason: rationale,
      evidenceRefs: refs,
      actor: reviewer,
      acceptanceReview: {
        reviewerId: reviewer,
        reviewedVersion: expectedVersion,
      },
    });
  }

  setStatus(experienceId, status, {
    reason = null,
    evidenceRefs = [],
    actor = 'system',
    acceptanceReview = null,
  } = {}) {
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
    if (status === 'accepted'
      && (!acceptanceReview
        || acceptanceReview.reviewerId !== actor
        || acceptanceReview.reviewedVersion !== Number(row.current_version))) {
      throw new ExperienceStoreError(
        'EXPERIENCE_ACCEPTANCE_REVIEW_REQUIRED',
        'Accepted 必须通过 accept() 提交当前版本的明确审核。',
      );
    }
    const current = this._currentVersion(experienceId, row.current_version);
    if (!current) throw new ExperienceStoreError('EXPERIENCE_VERSION_NOT_FOUND', '找不到当前版本。');
    if (['verified', 'accepted'].includes(status)) {
      const unresolvedContradiction = this._claimViews(current.id).some((claim) => (
        claim.evidence.some((evidence) => evidence.relation === 'contradicts')
      ));
      if (unresolvedContradiction) {
        throw new ExperienceStoreError(
          'EXPERIENCE_UNRESOLVED_CONTRADICTION',
          '当前 Claim 版本仍包含相反证据，必须先修订 Claim 版本并明确处置。',
        );
      }
    }
    const nextVersion = Number(row.current_version) + 1;
    const versionId = this.idFactory();
    const at = this.now();
    const contentJson = current.content_json;
    const eventType = status === 'overturned' ? 'overturn'
      : status === 'accepted' ? 'acceptance'
        : status === 'contested' ? 'contest'
          : 'validation';
    const riskRefs = Array.isArray(evidenceRefs) ? evidenceRefs : [];
    let impact = null;
    if (status === 'overturned') {
      const usages = this.db.prepare(`
        SELECT agent_run_id FROM experience_usages
        WHERE project_id = ? AND experience_id = ?
      `).all(this.projectId, experienceId);
      const affectedRunIds = [...new Set(
        usages.map((usage) => usage.agent_run_id).filter((id) => id != null && String(id).trim()),
      )];
      impact = {
        affectedRunIds,
        usageCount: usages.length,
        distinctRunCount: affectedRunIds.length,
      };
    }
    if (status === 'accepted') {
      impact = {
        reviewedVersion: Number(row.current_version),
        reviewerId: actor,
      };
    }
    const eventId = this.idFactory();
    let insertedClaims = [];
    runInTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        versionId, this.projectId, experienceId, nextVersion, current.id,
        status, contentJson, current.content_hash,
        reason == null ? `status:${status}` : String(reason), at,
      );
      insertedClaims = this._copyCurrentClaimsToVersion({
        fromVersionId: current.id,
        toVersionId: versionId,
        experienceId,
        episodeId: row.origin_episode_id ?? null,
        at,
      });
      this.db.prepare(`
        UPDATE experiences
        SET status = ?, current_version = ?, updated_at = ?
        WHERE id = ? AND project_id = ?
      `).run(status, nextVersion, at, experienceId, this.projectId);
      this.db.prepare(`
        INSERT INTO experience_events
          (id, project_id, experience_id, version, event_type, status, reason,
           evidence_refs_json, impact_json, actor, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        eventId, this.projectId, experienceId, nextVersion, eventType, status,
        reason, JSON.stringify(riskRefs),
        impact == null ? null : JSON.stringify(impact), actor, at,
      );
      const content = parseJson(contentJson, {}) ?? {};
      this._indexVersion({
        versionId,
        experienceId,
        title: row.title,
        summary: row.summary,
        contentJson,
        claims: insertedClaims,
      });
      // Keep content metadata accessible to consumers.
      void content;
    });
    return this.get(experienceId);
  }

  addRelation(fromId, toId, relationType, {
    reason = null,
    evidenceRefs = [],
    confidence = null,
  } = {}) {
    requiredText(relationType, 'relationType');
    if (!RELATION_TYPES.has(relationType)) {
      throw new ExperienceStoreError('EXPERIENCE_RELATION_TYPE', `未知关系类型：${relationType}`);
    }
    if (fromId === toId) {
      throw new ExperienceStoreError('EXPERIENCE_SELF_RELATION', '经验不能关联自身。');
    }
    this._requireRow(fromId);
    this._requireRow(toId);
    const id = this.idFactory();
    const at = this.now();
    const evidenceRefsJson = JSON.stringify(Array.isArray(evidenceRefs) ? evidenceRefs : []);
    assertNoSecret(evidenceRefsJson, '关系证据');
    if (reason != null) assertNoSecret(String(reason), '关系说明');
    this.db.prepare(`
      INSERT OR IGNORE INTO experience_relations
        (id, project_id, from_experience_id, to_experience_id, relation_type,
         reason, evidence_refs_json, confidence, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
    `).run(
      id, this.projectId, fromId, toId, relationType, reason,
      evidenceRefsJson, confidence == null ? null : Number(confidence), at,
    );
    const row = this.db.prepare(`
      SELECT * FROM experience_relations
      WHERE project_id = ? AND from_experience_id = ? AND to_experience_id = ? AND relation_type = ?
    `).get(this.projectId, fromId, toId, relationType);
    return {
      id: row?.id ?? id,
      projectId: this.projectId,
      fromId,
      toId,
      relationType,
      reason: row?.reason ?? reason,
      evidenceRefs: parseJson(row?.evidence_refs_json, []),
      confidence: row?.confidence ?? confidence,
      createdAt: row?.created_at ?? at,
    };
  }

  recordUsage({
    agentRunId = null,
    experienceId,
    version = null,
    stage,
    decision = null,
    outcome = null,
    detail = {},
    idempotencyKey = null,
  } = {}) {
    if (!USAGE_STAGES.has(stage)) {
      throw new ExperienceStoreError(
        'EXPERIENCE_USAGE_STAGE_INVALID',
        `未知经验使用阶段：${String(stage)}`,
      );
    }
    const experience = this._requireRow(experienceId);
    const versionNumber = version ?? experience.current_version;
    const versionRow = this._currentVersion(experienceId, versionNumber);
    if (!versionRow) {
      throw new ExperienceStoreError('EXPERIENCE_VERSION_NOT_FOUND', '找不到要记录使用的经验版本。');
    }
    if (agentRunId) {
      const run = this.db.prepare(
        'SELECT id FROM agent_runs WHERE id = ? AND project_id = ?',
      ).get(agentRunId, this.projectId);
      if (!run) {
        throw new ExperienceStoreError('EXPERIENCE_USAGE_RUN_NOT_FOUND', '使用记录关联的 Run 不属于当前项目。');
      }
    }
    const key = idempotencyKey == null ? null : String(idempotencyKey).slice(0, 200) || null;
    const normalizedDecision = decision == null ? null : String(decision).slice(0, 100);
    const normalizedOutcome = outcome == null ? null : String(outcome).slice(0, 100);
    const detailJson = JSON.stringify(detail ?? {});
    assertNoSecret(detailJson, '经验使用详情');
    assertNoSecret(normalizedDecision ?? '', '经验使用决策');
    assertNoSecret(normalizedOutcome ?? '', '经验使用结果');

    const matches = (row) => row.experience_id === experienceId
      && row.experience_version_id === versionRow.id
      && (row.agent_run_id ?? null) === (agentRunId ?? null)
      && row.stage === stage
      && (row.decision ?? null) === normalizedDecision
      && (row.outcome ?? null) === normalizedOutcome
      && row.detail_json === detailJson;

    if (key) {
      const existing = this.db.prepare(`
        SELECT * FROM experience_usages WHERE project_id = ? AND idempotency_key = ?
      `).get(this.projectId, key);
      if (existing) {
        if (!matches(existing)) {
          throw new ExperienceStoreError(
            'EXPERIENCE_USAGE_IDEMPOTENCY_CONFLICT',
            '经验使用幂等键已用于不同请求。',
          );
        }
        return this._usageView(existing);
      }
    }
    const id = this.idFactory();
    this.db.prepare(`
      INSERT OR IGNORE INTO experience_usages
        (id, project_id, experience_id, experience_version_id, agent_run_id,
         stage, decision, outcome, detail_json, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.projectId, experienceId, versionRow.id, agentRunId,
      stage, normalizedDecision, normalizedOutcome, detailJson, key, this.now(),
    );
    const saved = key
      ? this.db.prepare(
        'SELECT * FROM experience_usages WHERE project_id = ? AND idempotency_key = ?',
      ).get(this.projectId, key)
      : this.db.prepare(
        'SELECT * FROM experience_usages WHERE id = ? AND project_id = ?',
      ).get(id, this.projectId);
    if (!saved) {
      throw new ExperienceStoreError('EXPERIENCE_USAGE_WRITE_FAILED', '经验使用记录未能持久化。');
    }
    if (!matches(saved)) {
      throw new ExperienceStoreError(
        'EXPERIENCE_USAGE_IDEMPOTENCY_CONFLICT',
        '经验使用幂等键已用于不同请求。',
      );
    }
    return this._usageView(saved);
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
