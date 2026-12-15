import { createHash, randomUUID } from 'node:crypto';

import { withTransaction } from './outbox.js';
import { assertNoSecret, redactSecrets } from './secrets.js';
import { buildFtsQuery, ftsTokens } from './text.js';

const CLAIM_TYPES = new Set([
  'fact', 'causal', 'strategy', 'applicability', 'risk', 'verification', 'transfer',
]);
const RELATION_TYPES = new Set([
  'similar_to', 'specializes', 'generalizes', 'contradicts', 'derived_from', 'supersedes',
]);
const USAGE_STAGES = new Set(['retrieved', 'presented', 'adopted', 'executed', 'outcome']);
const SETTLED_RUN_STATUSES = new Set([
  'done', 'partial', 'failed', 'canceled', 'interrupted', 'blocked',
]);

function json(value) {
  return JSON.stringify(value ?? {});
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function boundedJson(value, label, maxBytes = 64 * 1024) {
  const serialized = json(value);
  assertNoSecret(serialized, label);
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new ExperienceError('PAYLOAD_TOO_LARGE', `${label} 超过允许大小。`);
  }
  return serialized;
}

export class ExperienceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExperienceError';
    this.code = code;
  }
}

/**
 * Project-scoped Experience domain service.
 *
 * Episodes are immutable reconstructions of settled Agent Runs. Experiences
 * are separate, versioned claims derived from Episodes; observations are
 * evidence references and are never promoted to Experience automatically.
 */
export class ExperienceService {
  constructor({
    db,
    projectId,
    now = Date.now,
    idFactory = () => randomUUID(),
  } = {}) {
    if (!db) throw new ExperienceError('DB_REQUIRED', 'ExperienceService 需要数据库连接。');
    if (!projectId) throw new ExperienceError('PROJECT_REQUIRED', 'ExperienceService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
    this.idFactory = idFactory;
  }

  reconstructEpisode(agentRunId) {
    if (typeof agentRunId !== 'string' || !agentRunId.trim()) {
      throw new ExperienceError('RUN_ID_REQUIRED', '需要 agentRunId。');
    }
    const existing = this.db.prepare(`
      SELECT * FROM experience_episodes
      WHERE project_id = ? AND agent_run_id = ?
    `).get(this.projectId, agentRunId);
    if (existing) return { episode: this._episodeView(existing), duplicate: true };

    const run = this.db.prepare(`
      SELECT id, project_id, run_id, root_agent, status, outcome,
             question, answer, model, provider,
             verify_spec, budget, used, trace_id, verification,
             technical_verification, created_at, finished_at
      FROM agent_runs
      WHERE id = ? AND project_id = ?
    `).get(agentRunId, this.projectId);
    if (!run) throw new ExperienceError('RUN_NOT_FOUND', '当前项目中找不到该 Agent Run。');
    if (!SETTLED_RUN_STATUSES.has(run.status)) {
      throw new ExperienceError('RUN_NOT_SETTLED', '只有已经结束或明确阻塞的 Run 才能重建 Episode。');
    }

    let linkedRun = null;
    if (run.run_id) {
      linkedRun = this.db.prepare(`
        SELECT question, answer, model FROM runs
        WHERE id = ? AND project_id = ?
      `).get(run.run_id, this.projectId) ?? null;
    }
    const requestQuestion = run.question ?? linkedRun?.question ?? null;
    const finalAnswer = run.answer ?? linkedRun?.answer ?? null;
    const toolCalls = this.db.prepare(`
      SELECT id, tool, status, args_hash, args_redacted, result_hash,
             reconcile_hash, error, duration_ms, taint, created_at, finished_at
      FROM tool_calls
      WHERE project_id = ? AND run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId);
    const observations = this.db.prepare(`
      SELECT id, tool_call_id, tool, status, summary, content_hash,
             content_bytes, truncated, taint, artifact_ref, created_at
      FROM agent_tool_observations
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId);
    const acceptances = this.db.prepare(`
      SELECT id, agent_tool_run_id, decision, note, evidence_refs, created_at
      FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId);
    const experienceUsages = this.db.prepare(`
      SELECT id, experience_id, experience_version_id, stage, decision,
             outcome, detail_json, created_at
      FROM experience_usages
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId);
    const agentToolRuns = this.db.prepare(`
      SELECT id, status, result_json, error, created_at, updated_at
      FROM agent_tool_runs
      WHERE project_id = ? AND agent_run_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, agentRunId);

    const snapshot = {
      schemaVersion: 1,
      run: {
        id: run.id,
        runId: run.run_id,
        rootAgent: run.root_agent,
        status: run.status,
        outcome: run.outcome,
        question: requestQuestion == null ? null : redactSecrets(String(requestQuestion)),
        answer: finalAnswer == null ? null : redactSecrets(String(finalAnswer)),
        model: run.model ?? linkedRun?.model ?? null,
        provider: run.provider ?? null,
        verifySpec: parseJson(run.verify_spec),
        budget: parseJson(run.budget),
        used: parseJson(run.used),
        traceId: run.trace_id,
        verification: parseJson(run.verification),
        technicalVerification: parseJson(run.technical_verification),
        createdAt: run.created_at,
        finishedAt: run.finished_at,
      },
      toolCalls: toolCalls.map((row) => ({
        id: row.id,
        tool: row.tool,
        status: row.status,
        argsHash: row.args_hash,
        argsRedacted: parseJson(row.args_redacted, row.args_redacted),
        resultHash: row.result_hash,
        reconcileHash: row.reconcile_hash,
        error: row.error == null ? null : redactSecrets(String(row.error)),
        durationMs: row.duration_ms,
        taint: row.taint,
        createdAt: row.created_at,
        finishedAt: row.finished_at,
      })),
      observations: observations.map((row) => ({
        id: row.id,
        toolCallId: row.tool_call_id,
        tool: row.tool,
        status: row.status,
        summary: row.summary,
        contentHash: row.content_hash,
        contentBytes: row.content_bytes,
        truncated: row.truncated === 1,
        taint: row.taint,
        artifactRef: row.artifact_ref,
        createdAt: row.created_at,
      })),
      acceptances: acceptances.map((row) => ({
        id: row.id,
        agentToolRunId: row.agent_tool_run_id,
        decision: row.decision,
        note: row.note == null ? null : redactSecrets(String(row.note)),
        evidenceRefs: parseJson(row.evidence_refs, []),
        createdAt: row.created_at,
      })),
      experienceUsages: experienceUsages.map((row) => ({
        id: row.id,
        experienceId: row.experience_id,
        experienceVersionId: row.experience_version_id,
        stage: row.stage,
        decision: row.decision,
        outcome: row.outcome,
        detail: parseJson(row.detail_json, {}),
        createdAt: row.created_at,
      })),
      agentToolRuns: agentToolRuns.map((row) => ({
        id: row.id,
        status: row.status,
        resultHash: row.result_json == null ? null : hash(row.result_json),
        error: row.error == null ? null : redactSecrets(String(row.error)),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    };
    const snapshotJson = json(snapshot);
    const id = this.idFactory();
    const createdAt = this.now();
    const inserted = this.db.prepare(`
      INSERT OR IGNORE INTO experience_episodes
        (id, project_id, agent_run_id, run_status, outcome, snapshot_json,
         snapshot_hash, started_at, finished_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.projectId, agentRunId, run.status, run.outcome,
      snapshotJson, hash(snapshotJson), run.created_at, run.finished_at, createdAt,
    );
    const row = this.db.prepare(
      'SELECT * FROM experience_episodes WHERE project_id = ? AND agent_run_id = ?',
    ).get(this.projectId, agentRunId);
    if (!row) throw new ExperienceError('EPISODE_WRITE_FAILED', 'Episode 未能持久化。');
    return { episode: this._episodeView(row), duplicate: inserted.changes !== 1 };
  }

  getEpisode(id) {
    const row = this.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return row ? this._episodeView(row) : null;
  }

  capturePendingEpisodes({ limit = 50 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 50, 200));
    const pending = this.db.prepare(`
      SELECT r.id
      FROM agent_runs r
      LEFT JOIN experience_episodes e
        ON e.project_id = r.project_id AND e.agent_run_id = r.id
      WHERE r.project_id = ?
        AND r.status IN ('done','partial','failed','canceled','interrupted','blocked')
        AND e.id IS NULL
      ORDER BY COALESCE(r.finished_at, r.created_at) ASC, r.id ASC
      LIMIT ?
    `).all(this.projectId, max);
    const results = [];
    for (const row of pending) {
      try {
        results.push(this.reconstructEpisode(row.id));
      } catch (error) {
        results.push({
          captured: false,
          agentRunId: row.id,
          error: {
            code: error?.code ?? 'EPISODE_CAPTURE_FAILED',
            message: error?.message ?? String(error),
          },
        });
      }
    }
    return {
      attempted: pending.length,
      captured: results.filter((item) => item.episode).length,
      failed: results.filter((item) => !item.episode).length,
      results,
    };
  }

  listEpisodes({ limit = 50 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 50, 200));
    return this.db.prepare(`
      SELECT * FROM experience_episodes
      WHERE project_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `).all(this.projectId, max).map((row) => this._episodeView(row));
  }

  proposeExperience({
    episodeId,
    title,
    summary = '',
    content,
    claims = [],
  } = {}) {
    const episode = this._requireEpisode(episodeId);
    const normalizedTitle = String(title ?? '').trim();
    if (!normalizedTitle || normalizedTitle.length > 200) {
      throw new ExperienceError('TITLE_INVALID', '经验标题不能为空且不能超过 200 字。');
    }
    if (!Array.isArray(claims) || claims.length < 1 || claims.length > 50) {
      throw new ExperienceError('CLAIMS_REQUIRED', '经验必须包含 1–50 条结构化 Claim。');
    }
    const contentJson = boundedJson(content, '经验内容');
    const summaryText = String(summary ?? '').trim().slice(0, 2000);
    assertNoSecret(normalizedTitle, '经验标题');
    assertNoSecret(summaryText, '经验摘要');
    const id = this.idFactory();
    const versionId = this.idFactory();
    const now = this.now();
    const contentHash = hash(contentJson);

    withTransaction(this.db, () => {
      this.db.prepare(`
        INSERT INTO experiences
          (id, project_id, origin_episode_id, scope, status, title, summary,
           current_version, created_at, updated_at)
        VALUES (?, ?, ?, 'project', 'proposed', ?, ?, 1, ?, ?)
      `).run(id, this.projectId, episodeId, normalizedTitle, summaryText, now, now);
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, 1, NULL, 'proposed', ?, ?, 'initial proposal', ?)
      `).run(versionId, this.projectId, id, contentJson, contentHash, now);
      this._insertClaims({ versionId, episode, claims, now });
      this._indexVersion({ versionId, experienceId: id, title: normalizedTitle, summary: summaryText, content, claims });
    });
    return this.getExperience(id);
  }

  reviseExperience({
    experienceId,
    expectedVersion,
    content,
    claims,
    changeNote = '',
  } = {}) {
    const current = this._requireExperience(experienceId);
    if (['deprecated', 'rejected'].includes(current.status)) {
      throw new ExperienceError('EXPERIENCE_TERMINAL', '已废弃或拒绝的经验不能直接修订；请基于新 Episode 创建新经验。');
    }
    if (!Number.isInteger(expectedVersion) || expectedVersion !== current.current_version) {
      throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，请重新读取后再修订。');
    }
    if (!Array.isArray(claims) || claims.length < 1 || claims.length > 50) {
      throw new ExperienceError('CLAIMS_REQUIRED', '修订版本必须包含 1–50 条 Claim。');
    }
    const episode = this._requireEpisode(current.origin_episode_id);
    const versionId = this.idFactory();
    const nextVersion = current.current_version + 1;
    const contentJson = boundedJson(content, '经验内容');
    const now = this.now();
    withTransaction(this.db, () => {
      const latest = this._requireExperience(experienceId);
      if (latest.current_version !== expectedVersion) {
        throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，请重新读取后再修订。');
      }
      const parent = this.db.prepare(`
        SELECT id FROM experience_versions
        WHERE experience_id = ? AND version = ?
      `).get(experienceId, expectedVersion);
      if (!parent) throw new ExperienceError('VERSION_NOT_FOUND', '找不到当前经验版本。');
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)
      `).run(
        versionId, this.projectId, experienceId, nextVersion, parent.id,
        contentJson, hash(contentJson), String(changeNote).slice(0, 1000), now,
      );
      this._insertClaims({ versionId, episode, claims, now });
      this._indexVersion({ versionId, experienceId, title: current.title, summary: current.summary, content, claims });
      const result = this.db.prepare(`
        UPDATE experiences
        SET current_version = ?, status = 'revised', updated_at = ?
        WHERE id = ? AND project_id = ? AND current_version = ?
      `).run(nextVersion, now, experienceId, this.projectId, expectedVersion);
      if (result.changes !== 1) {
        throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，修订未提交。');
      }
    });
    return this.getExperience(experienceId);
  }

  setLifecycle({
    experienceId,
    expectedVersion,
    status,
    reason = '',
  } = {}) {
    const current = this._requireExperience(experienceId);
    if (!['supported', 'mature', 'contested', 'deprecated', 'rejected'].includes(status)) {
      throw new ExperienceError('LIFECYCLE_STATUS_INVALID', '不支持的经验生命周期状态。');
    }
    if (current.current_version !== expectedVersion) {
      throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，请重新读取后再更新生命周期。');
    }
    if (status === 'mature') {
      throw new ExperienceError(
        'MATURITY_GATE_NOT_IMPLEMENTED',
        '成熟状态必须由跨 Episode 的可复现性与独立验证评估晋级；当前版本尚未实现该门禁。',
      );
    }
    const transitions = {
      proposed: new Set(['supported', 'rejected']),
      revised: new Set(['supported', 'rejected']),
      supported: new Set(['mature', 'contested', 'deprecated', 'rejected']),
      mature: new Set(['contested', 'deprecated', 'rejected']),
      contested: new Set(['supported', 'deprecated', 'rejected']),
      deprecated: new Set(),
      rejected: new Set(),
    };
    if (!transitions[current.status]?.has(status)) {
      throw new ExperienceError(
        'LIFECYCLE_TRANSITION_INVALID',
        `不允许从 ${current.status} 转换为 ${status}。`,
      );
    }
    const currentVersion = this.db.prepare(`
      SELECT * FROM experience_versions
      WHERE project_id = ? AND experience_id = ? AND version = ?
    `).get(this.projectId, experienceId, expectedVersion);
    if (!currentVersion) throw new ExperienceError('VERSION_NOT_FOUND', '找不到当前经验版本。');
    const episode = this._requireEpisode(current.origin_episode_id);
    const claimRows = this.db.prepare(`
      SELECT * FROM experience_claims
      WHERE project_id = ? AND experience_version_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, currentVersion.id);
    if (['supported', 'mature'].includes(status) && !claimRows.length) {
      throw new ExperienceError('CLAIMS_REQUIRED', '有证据支持的经验至少需要一条 Claim。');
    }
    const claims = claimRows.map((row) => ({
      type: row.claim_type,
      content: parseJson(row.content_json),
      evidenceRefs: this.db.prepare(`
        SELECT source_type, source_ref FROM experience_evidence
        WHERE project_id = ? AND claim_id = ?
        ORDER BY created_at ASC, id ASC
      `).all(this.projectId, row.id).map((item) => `${item.source_type}:${item.source_ref}`),
    }));
    const nextVersion = expectedVersion + 1;
    const versionId = this.idFactory();
    const now = this.now();
    withTransaction(this.db, () => {
      const latest = this._requireExperience(experienceId);
      if (latest.current_version !== expectedVersion) {
        throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，生命周期更新未提交。');
      }
      this.db.prepare(`
        INSERT INTO experience_versions
          (id, project_id, experience_id, version, parent_version_id,
           lifecycle_status, content_json, content_hash, change_note, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        versionId, this.projectId, experienceId, nextVersion, currentVersion.id,
        status, currentVersion.content_json, currentVersion.content_hash,
        String(reason).slice(0, 1000), now,
      );
      this._insertClaims({ versionId, episode, claims, now });
      this._indexVersion({
        versionId,
        experienceId,
        title: current.title,
        summary: current.summary,
        content: parseJson(currentVersion.content_json, {}),
        claims,
      });
      const updated = this.db.prepare(`
        UPDATE experiences
        SET current_version = ?, status = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND current_version = ?
      `).run(nextVersion, status, now, experienceId, this.projectId, expectedVersion);
      if (updated.changes !== 1) {
        throw new ExperienceError('VERSION_CONFLICT', '经验版本已变化，生命周期更新未提交。');
      }
    });
    return this.getExperience(experienceId);
  }

  recordUsage({
    experienceId,
    version = null,
    agentRunId = null,
    stage,
    decision = null,
    outcome = null,
    detail = {},
    idempotencyKey = null,
  } = {}) {
    if (!USAGE_STAGES.has(stage)) {
      throw new ExperienceError('USAGE_STAGE_INVALID', '无效的经验使用阶段。');
    }
    const experience = this._requireExperience(experienceId);
    const versionNumber = version ?? experience.current_version;
    const versionRow = this.db.prepare(`
      SELECT id FROM experience_versions
      WHERE project_id = ? AND experience_id = ? AND version = ?
    `).get(this.projectId, experienceId, versionNumber);
    if (!versionRow) throw new ExperienceError('VERSION_NOT_FOUND', '找不到要记录使用的经验版本。');
    if (agentRunId) {
      const run = this.db.prepare(
        'SELECT id FROM agent_runs WHERE id = ? AND project_id = ?',
      ).get(agentRunId, this.projectId);
      if (!run) throw new ExperienceError('RUN_NOT_FOUND', '使用记录关联的 Run 不属于当前项目。');
    }
    const keyValue = idempotencyKey == null ? '' : String(idempotencyKey).slice(0, 200);
    const normalizedKey = keyValue || null;
    const normalizedDecision = decision == null ? null : String(decision).slice(0, 100);
    const normalizedOutcome = outcome == null ? null : String(outcome).slice(0, 100);
    const detailJson = boundedJson(detail, '经验使用详情', 16 * 1024);
    const matchesRequest = (row) => row.experience_id === experienceId
      && row.experience_version_id === versionRow.id
      && row.agent_run_id === agentRunId
      && row.stage === stage
      && row.decision === normalizedDecision
      && row.outcome === normalizedOutcome
      && row.detail_json === detailJson;

    if (normalizedKey) {
      const existing = this.db.prepare(`
        SELECT * FROM experience_usages WHERE project_id = ? AND idempotency_key = ?
      `).get(this.projectId, normalizedKey);
      if (existing) {
        if (!matchesRequest(existing)) {
          throw new ExperienceError('IDEMPOTENCY_CONFLICT', '经验使用幂等键已用于不同请求。');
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
      stage, normalizedDecision, normalizedOutcome, detailJson, normalizedKey, this.now(),
    );
    const saved = normalizedKey
      ? this.db.prepare(`
        SELECT * FROM experience_usages WHERE project_id = ? AND idempotency_key = ?
      `).get(this.projectId, normalizedKey)
      : this.db.prepare(
        'SELECT * FROM experience_usages WHERE id = ? AND project_id = ?',
      ).get(id, this.projectId);
    if (!saved) throw new ExperienceError('USAGE_WRITE_FAILED', '经验使用记录未能持久化。');
    if (!matchesRequest(saved)) {
      throw new ExperienceError('IDEMPOTENCY_CONFLICT', '经验使用幂等键已用于不同请求。');
    }
    return this._usageView(saved);
  }

  addRelation({
    fromExperienceId,
    toExperienceId,
    relationType,
    metadata = {},
  } = {}) {
    if (!RELATION_TYPES.has(relationType)) {
      throw new ExperienceError('RELATION_TYPE_INVALID', '不支持的经验关系类型。');
    }
    if (fromExperienceId === toExperienceId) {
      throw new ExperienceError('SELF_RELATION', '经验不能关联自身。');
    }
    this._requireExperience(fromExperienceId);
    this._requireExperience(toExperienceId);
    const id = this.idFactory();
    this.db.prepare(`
      INSERT OR IGNORE INTO experience_relations
        (id, project_id, from_experience_id, to_experience_id,
         relation_type, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, this.projectId, fromExperienceId, toExperienceId,
      relationType, boundedJson(metadata, '关系元数据', 16 * 1024), this.now(),
    );
    return this.db.prepare(`
      SELECT * FROM experience_relations
      WHERE project_id = ? AND from_experience_id = ?
        AND to_experience_id = ? AND relation_type = ?
    `).get(this.projectId, fromExperienceId, toExperienceId, relationType);
  }

  searchExperiences(query, { limit = 5, includeProposed = false } = {}) {
    const ftsQuery = buildFtsQuery(query);
    if (!ftsQuery) return [];
    const max = Math.max(1, Math.min(Number(limit) || 5, 20));
    const statuses = includeProposed
      ? ['proposed', 'supported', 'mature', 'contested', 'revised']
      : ['supported', 'mature', 'contested'];
    const placeholders = statuses.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT e.id, bm25(experience_fts) AS rank
      FROM experience_fts
      JOIN experiences e
        ON e.id = experience_fts.experience_id
       AND e.project_id = experience_fts.project_id
      JOIN experience_versions v
        ON v.id = experience_fts.experience_version_id
       AND v.experience_id = e.id
       AND v.version = e.current_version
      WHERE experience_fts MATCH ?
        AND experience_fts.project_id = ?
        AND e.status IN (${placeholders})
      ORDER BY rank ASC, e.updated_at DESC
      LIMIT ?
    `).all(ftsQuery, this.projectId, ...statuses, max);
    return rows.map((row) => this.getExperience(row.id));
  }

  _indexVersion({ versionId, experienceId, title, summary, content, claims }) {
    const source = [
      title,
      summary,
      JSON.stringify(content ?? {}),
      JSON.stringify(claims ?? []),
    ].join('\n');
    const tokens = ftsTokens(source);
    this.db.prepare(
      'DELETE FROM experience_fts WHERE experience_version_id = ? AND project_id = ?',
    ).run(versionId, this.projectId);
    if (!tokens) return;
    this.db.prepare(`
      INSERT INTO experience_fts
        (experience_version_id, project_id, experience_id, tokens)
      VALUES (?, ?, ?, ?)
    `).run(versionId, this.projectId, experienceId, tokens);
  }

  listExperiences({ status = null, limit = 50 } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 50, 200));
    const rows = status
      ? this.db.prepare(`
        SELECT id FROM experiences
        WHERE project_id = ? AND status = ?
        ORDER BY updated_at DESC, id ASC LIMIT ?
      `).all(this.projectId, String(status), max)
      : this.db.prepare(`
        SELECT id FROM experiences
        WHERE project_id = ?
        ORDER BY updated_at DESC, id ASC LIMIT ?
      `).all(this.projectId, max);
    return rows.map((row) => this.getExperience(row.id));
  }

  getExperience(id) {
    const experience = this._requireExperience(id);
    const version = this.db.prepare(`
      SELECT * FROM experience_versions
      WHERE project_id = ? AND experience_id = ? AND version = ?
    `).get(this.projectId, id, experience.current_version);
    const claims = this.db.prepare(`
      SELECT * FROM experience_claims
      WHERE project_id = ? AND experience_version_id = ?
      ORDER BY created_at ASC, id ASC
    `).all(this.projectId, version.id).map((row) => ({
      id: row.id,
      type: row.claim_type,
      content: parseJson(row.content_json),
      evidence: this.db.prepare(`
        SELECT evidence_type AS evidenceType, source_type AS sourceType,
               source_ref AS sourceRef, source_hash AS sourceHash, metadata_json
        FROM experience_evidence WHERE project_id = ? AND claim_id = ?
        ORDER BY created_at ASC, id ASC
      `).all(this.projectId, row.id).map((evidence) => ({
        evidenceType: evidence.evidenceType,
        sourceType: evidence.sourceType,
        sourceRef: evidence.sourceRef,
        sourceHash: evidence.sourceHash,
        metadata: parseJson(evidence.metadata_json, {}),
      })),
    }));
    return {
      id: experience.id,
      projectId: experience.project_id,
      episodeId: experience.origin_episode_id,
      scope: experience.scope,
      status: experience.status,
      title: experience.title,
      summary: experience.summary,
      currentVersion: experience.current_version,
      version: {
        id: version.id,
        number: version.version,
        status: version.lifecycle_status,
        content: parseJson(version.content_json),
        contentHash: version.content_hash,
        changeNote: version.change_note,
        createdAt: version.created_at,
      },
      claims,
      createdAt: experience.created_at,
      updatedAt: experience.updated_at,
    };
  }

  _insertClaims({ versionId, episode, claims, now }) {
    const snapshot = parseJson(episode.snapshot_json, {});
    const allowed = new Map();
    allowed.set(`agent_run:${episode.agent_run_id}`, {
      sourceType: 'agent_run',
      sourceRef: episode.agent_run_id,
      sourceHash: episode.snapshot_hash,
    });
    for (const row of snapshot.toolCalls ?? []) {
      allowed.set(`tool_call:${row.id}`, {
        sourceType: 'tool_call', sourceRef: row.id, sourceHash: row.resultHash ?? null,
      });
    }
    for (const row of snapshot.observations ?? []) {
      allowed.set(`observation:${row.id}`, {
        sourceType: 'observation', sourceRef: row.id, sourceHash: row.contentHash ?? null,
      });
    }
    for (const row of snapshot.acceptances ?? []) {
      allowed.set(`acceptance:${row.id}`, {
        sourceType: 'acceptance', sourceRef: row.id, sourceHash: null,
      });
    }
    for (const row of snapshot.experienceUsages ?? []) {
      allowed.set(`experience_usage:${row.id}`, {
        sourceType: 'experience_usage',
        sourceRef: row.id,
        sourceHash: hash(JSON.stringify(row)),
      });
    }
    for (const row of snapshot.agentToolRuns ?? []) {
      allowed.set(`agent_tool_run:${row.id}`, {
        sourceType: 'agent_tool_run',
        sourceRef: row.id,
        sourceHash: row.resultHash,
      });
    }

    // User acceptance may arrive after the immutable Episode snapshot was
    // captured. Resolve it against the same project + originating Run at
    // claim-creation time rather than mutating historical Episode data.
    const lateAcceptances = this.db.prepare(`
      SELECT id FROM agent_run_acceptances
      WHERE project_id = ? AND agent_run_id = ?
    `).all(this.projectId, episode.agent_run_id);
    for (const row of lateAcceptances) {
      if (!allowed.has(`acceptance:${row.id}`)) {
        allowed.set(`acceptance:${row.id}`, {
          sourceType: 'acceptance',
          sourceRef: row.id,
          sourceHash: null,
        });
      }
    }

    for (const claim of claims) {
      if (!claim || !CLAIM_TYPES.has(claim.type)) {
        throw new ExperienceError('CLAIM_TYPE_INVALID', 'Claim 类型无效。');
      }
      const evidenceRefs = Array.isArray(claim.evidenceRefs) ? [...new Set(claim.evidenceRefs)] : [];
      if (!evidenceRefs.length || evidenceRefs.length > 20) {
        throw new ExperienceError('CLAIM_EVIDENCE_REQUIRED', '每条 Claim 必须关联 1–20 条本 Episode 证据。');
      }
      const claimContent = boundedJson(claim.content, 'Claim 内容', 16 * 1024);
      const claimId = this.idFactory();
      this.db.prepare(`
        INSERT INTO experience_claims
          (id, project_id, experience_version_id, claim_type, content_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(claimId, this.projectId, versionId, claim.type, claimContent, now);
      for (const reference of evidenceRefs) {
        const evidence = allowed.get(String(reference));
        if (!evidence) {
          throw new ExperienceError('EVIDENCE_OUT_OF_EPISODE', `证据引用不属于该 Episode：${reference}`);
        }
        this.db.prepare(`
          INSERT INTO experience_evidence
            (id, project_id, episode_id, claim_id, evidence_type, source_type,
             source_ref, source_hash, metadata_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)
        `).run(
          this.idFactory(), this.projectId, episode.id, claimId,
          evidence.sourceType, evidence.sourceType, evidence.sourceRef,
          evidence.sourceHash, now,
        );
      }
    }
  }

  _requireEpisode(id) {
    const row = this.db.prepare(
      'SELECT * FROM experience_episodes WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (!row) throw new ExperienceError('EPISODE_NOT_FOUND', 'Episode 不存在或不属于当前项目。');
    return row;
  }

  _requireExperience(id) {
    const row = this.db.prepare(
      'SELECT * FROM experiences WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    if (!row) throw new ExperienceError('EXPERIENCE_NOT_FOUND', 'Experience 不存在或不属于当前项目。');
    return row;
  }

  _episodeView(row) {
    return {
      id: row.id,
      projectId: row.project_id,
      agentRunId: row.agent_run_id,
      runStatus: row.run_status,
      outcome: row.outcome,
      snapshot: parseJson(row.snapshot_json, {}),
      snapshotHash: row.snapshot_hash,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      createdAt: row.created_at,
    };
  }

  _usageView(row) {
    return {
      id: row.id,
      experienceId: row.experience_id,
      versionId: row.experience_version_id,
      agentRunId: row.agent_run_id,
      stage: row.stage,
      decision: row.decision,
      outcome: row.outcome,
      detail: parseJson(row.detail_json, {}),
      createdAt: row.created_at,
    };
  }
}

export function createExperienceService(options) {
  return new ExperienceService(options);
}
