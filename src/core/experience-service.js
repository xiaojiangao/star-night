import { assembleExperienceContext } from './experience-context.js';
import { buildFtsQuery } from './text.js';

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * P1: retrieve verified/accepted experiences for the current project and
 * record usage. Candidate/contested/overturned experiences are never injected.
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
      problem: parseJson(row.problem_json, null),
      strategy: parseJson(row.strategy_json, null),
      applicability: parseJson(row.applicability_json, null),
      exclusions: parseJson(row.exclusions_json, null),
      status: row.status,
      scope: row.scope,
      claims: this.db.prepare(`
        SELECT * FROM experience_claims WHERE experience_id = ?
      `).all(row.id).map((claim) => ({
        claimType: claim.claim_type,
        statement: claim.statement,
      })),
    };
  }

  prepare({ task = '', stage = 'understand', budget = {} } = {}) {
    const limit = 20;
    let rows = [];
    const ftsQuery = buildFtsQuery(String(task ?? ''));
    if (ftsQuery) {
      try {
        rows = this.db.prepare(`
          SELECT e.* FROM experiences_fts
          JOIN experiences e ON e.id = experiences_fts.experience_id
          WHERE experiences_fts MATCH ?
            AND e.project_id = ?
            AND e.status IN ('verified', 'accepted')
          ORDER BY bm25(experiences_fts)
          LIMIT ?
        `).all(ftsQuery, this.projectId, limit);
      } catch {
        rows = [];
      }
    }
    if (!rows.length) {
      rows = this.db.prepare(`
        SELECT * FROM experiences
        WHERE project_id = ? AND status IN ('verified', 'accepted')
        ORDER BY updated_at DESC, rowid DESC
        LIMIT ?
      `).all(this.projectId, limit);
    }
    const hydrated = rows.map((row) => this._hydrate(row));
    return assembleExperienceContext(hydrated, { budget, stage });
  }

  recordUsage({
    agentRunId = null,
    experienceIds = [],
    usage = {},
  } = {}) {
    if (!Array.isArray(experienceIds) || !experienceIds.length) return [];
    if (!this.store?.recordUsage) {
      throw new Error('ExperienceService.recordUsage 需要 ExperienceStore。');
    }
    const recorded = [];
    for (const experienceId of experienceIds) {
      const adopted = Array.isArray(usage.adopted)
        ? usage.adopted.includes(experienceId)
        : usage.adopted;
      const executed = Array.isArray(usage.executed)
        ? usage.executed.includes(experienceId)
        : usage.executed;
      recorded.push(this.store.recordUsage({
        agentRunId,
        experienceId,
        stage: usage.stage ?? 'understand',
        retrieved: usage.retrieved ?? true,
        presented: usage.presented ?? false,
        adopted: adopted ?? null,
        executed: executed ?? null,
        outcome: usage.outcome ?? null,
        evidenceRefs: usage.evidenceRefs ?? [],
      }));
    }
    return recorded;
  }
}

export function createExperienceService(options = {}) {
  return new ExperienceService(options);
}
