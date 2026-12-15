import { assembleExperienceContext } from './experience-context.js';
import { buildFtsQuery } from './text.js';

const RETRIEVABLE_STATUSES = ['verified', 'accepted'];

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * P1: retrieve verified/accepted experiences for the current project and
 * expose stage-based usage recording. Callers must record only stages backed
 * by observable evidence; adopted/executed are never inferred from retrieval,
 * presentation, or unrelated tool activity.
 * Candidates, contested and overturned experiences are never injected.
 */
export class ExperienceService {
  constructor({
    db,
    projectId,
    store = null,
    now = Date.now,
  } = {}) {
    if (!db) throw new Error('ExperienceService 需要数据库连接。');
    if (!projectId) throw new Error('ExperienceService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.store = store;
    this.now = now;
  }

  _hydrate(row) {
    if (this.store?.get) {
      const view = this.store.get(row.id);
      if (view) return view;
    }
    return {
      id: row.id,
      title: row.title,
      summary: row.summary,
      problem: null,
      strategy: null,
      applicability: null,
      exclusions: null,
      status: row.status,
      scope: row.scope,
      claims: [],
    };
  }

  searchExperiences(query, { limit = 5, includeUnverified = false } = {}) {
    const max = Math.max(1, Math.min(Number(limit) || 5, 20));
    const statuses = includeUnverified
      ? ['candidate', 'verified', 'accepted', 'contested']
      : RETRIEVABLE_STATUSES;
    const placeholders = statuses.map(() => '?').join(', ');
    const ftsQuery = buildFtsQuery(String(query ?? ''));
    let rows = [];
    if (ftsQuery) {
      try {
        rows = this.db.prepare(`
          SELECT e.*, bm25(experience_fts) AS rank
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
      } catch {
        rows = [];
      }
    }
    // No lexical match means no reliable retrieval result. Never substitute
    // recently updated experiences: recency is not relevance.
    return rows.map((row) => this._hydrate(row));
  }

  prepare({ task = '', stage = 'understand', budget = {} } = {}) {
    const matches = this.searchExperiences(task, { limit: 20 });
    return assembleExperienceContext(matches, { budget, stage });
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
    if (!this.store?.recordUsage) {
      throw new Error('ExperienceService.recordUsage 需要 ExperienceStore。');
    }
    return this.store.recordUsage({
      experienceId,
      version,
      agentRunId,
      stage,
      decision,
      outcome,
      detail,
      idempotencyKey,
    });
  }
}

export function createExperienceService(options = {}) {
  return new ExperienceService(options);
}

export { parseJson as _parseExperienceJson };
