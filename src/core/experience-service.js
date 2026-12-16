import { assembleExperienceContext } from './experience-context.js';
import { buildFtsQuery } from './text.js';
import { createExperienceModelAdapter } from './experience-model-adapter.js';
import { matchExperienceFingerprints } from './experience-fingerprint.js';
import { deriveExperienceFingerprint } from './experience-fingerprint-builder.js';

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

  /**
   * Local-only Round 12 shadow path. Candidate generation remains project-
   * scoped FTS; applicability ranking is deterministic and has no provider,
   * usage, tool, or lifecycle side effects. The caller must supply a structured
   * Task Fingerprint; missing dimensions intentionally contribute no evidence.
   */
  prepareShadowMatch({
    task = '',
    taskFingerprint,
    limit = 20,
    now = this.now(),
    maxAgeMs = 180 * 24 * 60 * 60 * 1000,
    threshold = 0.9,
  } = {}) {
    if (!taskFingerprint || typeof taskFingerprint !== 'object' || Array.isArray(taskFingerprint)) {
      throw new TypeError('Experience shadow matching requires a structured task fingerprint.');
    }
    const candidates = this.searchExperiences(task, {
      limit: Math.max(1, Math.min(Number(limit) || 20, 50)),
    });
    const fingerprinted = candidates.map((experience) => ({
      id: experience.id,
      projectId: experience.projectId,
      status: experience.status,
      updatedAt: experience.updatedAt,
      fingerprint: experience.fingerprint ?? deriveExperienceFingerprint(experience),
      requiredConstraints: Array.isArray(experience.applicability)
        ? experience.applicability : [],
      excludedConstraints: Array.isArray(experience.exclusions)
        ? experience.exclusions : [],
    }));
    const decisions = matchExperienceFingerprints({
      taskFingerprint,
      experiences: fingerprinted,
      projectId: this.projectId,
      now,
      maxAgeMs,
      threshold,
      limit,
    });
    return {
      mode: 'shadow',
      providerCalls: 0,
      sideEffects: false,
      candidateExperienceIds: candidates.map((item) => item.id),
      decisions,
      matchedExperienceIds: decisions
        .filter((item) => item.decision === 'shadow_candidate')
        .map((item) => item.experienceId),
    };
  }

  /**
   * Production retrieval: lexical recall is only candidate generation. A
   * provider-backed semantic/applicability pass decides which mature
   * experiences may enter the Agent context. If matching fails, callers must
   * fail closed rather than inject an unfiltered lexical pool.
   */
  async prepareForTask({
    task = '',
    stage = 'understand',
    budget = {},
    provider,
    model = null,
    signal = null,
    limit = 20,
    resultLimit = 5,
    includeUnverified = false,
  } = {}) {
    const candidates = this.searchExperiences(task, {
      limit: Math.max(1, Math.min(Number(limit) || 20, 50)),
      includeUnverified: includeUnverified === true,
    });
    if (!candidates.length) {
      return {
        ...this.prepare({ task, stage, budget }),
        retrievalDiagnostics: {
          candidateIds: [],
          matchDecisions: [],
          selectedIds: [],
          contextItemIds: [],
          contextRejectedIds: [],
          skippedReason: 'no_lexical_candidates',
        },
      };
    }
    if (!provider || typeof provider.generate !== 'function') {
      return {
        ...assembleExperienceContext([], { budget, stage }),
        matchDecisions: [],
        rejectedByApplicability: [],
        skippedReason: 'semantic_matcher_unavailable',
        retrievalDiagnostics: {
          candidateIds: candidates.map((item) => item.id),
          matchDecisions: [],
          selectedIds: [],
          contextItemIds: [],
          contextRejectedIds: [],
          skippedReason: 'semantic_matcher_unavailable',
        },
      };
    }
    const adapter = createExperienceModelAdapter({ provider, model });
    // Supply the structured, capability-safe Experience fingerprint to the
    // semantic judge. It is evidence for facet-by-facet reasoning, not an
    // independent selector and never bypasses the model or applicability floor.
    const ranked = await adapter.matchExperiences({
      task,
      candidates: candidates.map((experience) => ({
        ...experience,
        fingerprint: experience.fingerprint ?? deriveExperienceFingerprint(experience),
      })),
      signal,
    });
    const allowed = new Map(candidates.map((item) => [item.id, item]));
    const seen = new Set();
    const decisions = [];
    for (const match of ranked.matches) {
      const id = String(match?.experienceId ?? '');
      const experience = allowed.get(id);
      if (!experience || seen.has(id)) continue;
      seen.add(id);
      let decision = String(match.decision ?? '');
      if (!['direct', 'adaptable', 'reference', 'warning', 'rejected'].includes(decision)) continue;
      if (['contested', 'overturned', 'deprecated', 'rejected'].includes(experience.status)) {
        decision = 'rejected';
      } else if (experience.status === 'candidate' && ['direct', 'adaptable'].includes(decision)) {
        decision = 'reference';
      }
      const score = (value) => Number.isFinite(Number(value))
        ? Math.max(0, Math.min(1, Number(value)))
        : 0;
      decisions.push({
        experienceId: id,
        decision,
        relevance: score(match.relevance),
        applicability: score(match.applicability),
        risk: score(match.risk),
        reason: String(match.reason ?? '').slice(0, 500),
        differences: Array.isArray(match.differences) ? match.differences.slice(0, 8) : [],
        requiredChecks: Array.isArray(match.requiredChecks) ? match.requiredChecks.slice(0, 8) : [],
      });
    }
    // Warning is risk metadata, never operational guidance and never a
    // bypass around the applicability threshold. Only direct/adaptable
    // decisions may be presented as actionable experience. Reference remains
    // low-authority context; rejected and warning are excluded from injection.
    const selected = decisions
      .filter((item) => ['direct', 'adaptable', 'reference'].includes(item.decision))
      .filter((item) => item.relevance >= 0.35)
      .filter((item) => item.applicability >= 0.4)
      .sort((a, b) => (
        (b.relevance * b.applicability - b.risk * 0.5)
        - (a.relevance * a.applicability - a.risk * 0.5)
      ))
      .slice(0, Math.max(1, Math.min(Number(resultLimit) || 5, 10)));
    const rows = selected.map((item) => ({
      ...allowed.get(item.experienceId),
      retrievalDecision: item.decision,
      retrievalPriority: item.relevance * item.applicability - item.risk * 0.5,
      retrievalReason: item.reason,
      retrievalDifferences: item.differences,
      retrievalChecks: item.requiredChecks,
    }));
    const context = assembleExperienceContext(rows, { budget, stage });
    return {
      ...context,
      matchDecisions: decisions,
      rejectedByApplicability: decisions
        .filter((item) => item.decision === 'rejected')
        .map((item) => item.experienceId),
      warningMatches: decisions
        .filter((item) => item.decision === 'warning')
        .map((item) => ({
          experienceId: item.experienceId,
          reason: item.reason,
          risk: item.risk,
          differences: item.differences,
          requiredChecks: item.requiredChecks,
        })),
      retrievalDiagnostics: {
        candidateIds: candidates.map((item) => item.id),
        matchDecisions: decisions.map((item) => ({
          experienceId: item.experienceId,
          decision: item.decision,
          relevance: item.relevance,
          applicability: item.applicability,
          risk: item.risk,
          reason: item.reason,
        })),
        selectedIds: selected.map((item) => item.experienceId),
        contextItemIds: context.experienceIds,
        contextRejectedIds: context.rejected,
        skippedReason: null,
      },
    };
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
