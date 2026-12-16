const FACETS = Object.freeze([
  'target', 'object', 'relations', 'mechanism', 'constraints', 'capabilities', 'outcomes',
]);
const FORBIDDEN_KEYS = new Set([
  'args', 'arguments', 'params', 'parameters', 'toolarguments', 'toolargumentsjson',
  'inputschema', 'parameterschema', 'argumentschema', 'argumentmapping', 'parametermapping',
  'toolparams', 'toolparameters',
]);
const DEFAULT_WEIGHTS = Object.freeze({
  target: 2.2,
  object: 1.5,
  relations: 1.2,
  mechanism: 2,
  constraints: 2.5,
  capabilities: 1,
  outcomes: 0.8,
});

function keyOf(value) {
  return String(value).replace(/[^a-z]/gi, '').toLowerCase();
}

function containsForbiddenField(value, path = '$') {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = containsForbiddenField(value[index], `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(keyOf(key))) return `${path}.${key}`;
    const found = containsForbiddenField(child, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

function values(value) {
  const source = Array.isArray(value) ? value : value == null ? [] : [value];
  return [...new Set(source
    .map((item) => String(item ?? '').normalize('NFKC').trim().toLocaleLowerCase())
    .filter(Boolean))].sort();
}

function normalizeFingerprint(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('Experience fingerprint must be an object.');
  }
  const forbiddenPath = containsForbiddenField(input);
  if (forbiddenPath) {
    const error = new TypeError(`Capability-owned field is forbidden in Experience fingerprint: ${forbiddenPath}`);
    error.code = 'EXPERIENCE_FINGERPRINT_CAPABILITY_FIELD';
    throw error;
  }
  const fingerprint = { schemaVersion: 1 };
  for (const facet of FACETS) fingerprint[facet] = values(input[facet]);
  return fingerprint;
}

function overlap(left, right) {
  if (!left.length && !right.length) return { score: 0, shared: [], missing: [], unobserved: true };
  if (!left.length || !right.length) return { score: 0, shared: [], missing: left };
  const rightSet = new Set(right);
  const shared = left.filter((item) => rightSet.has(item));
  return {
    score: shared.length / new Set([...left, ...right]).size,
    shared,
    missing: left.filter((item) => !rightSet.has(item)),
  };
}

function hardConstraintDecision(task, experience) {
  const taskConstraints = new Set(task.constraints);
  const required = values(experience.requiredConstraints);
  const excluded = values(experience.excludedConstraints);
  const missing = required.filter((item) => !taskConstraints.has(item));
  const violated = excluded.filter((item) => taskConstraints.has(item));
  return { missing, violated };
}

/**
 * Deterministic, local-only candidate matching. This function is intentionally
 * shadow-only: it returns decisions and an explainable trace; it never executes
 * tools, calls a provider, writes usage, or changes Experience state.
 */
export function matchExperienceFingerprints({
  taskFingerprint,
  experiences = [],
  projectId,
  now = Date.now(),
  maxAgeMs = 180 * 24 * 60 * 60 * 1000,
  threshold = 0.9,
  limit = 10,
} = {}) {
  const task = normalizeFingerprint(taskFingerprint);
  if (!Array.isArray(experiences)) throw new TypeError('experiences must be an array.');
  const decisions = experiences.map((experience) => {
    const trace = [];
    const reject = (reason, details = {}) => ({
      experienceId: experience?.id ?? null,
      decision: 'rejected',
      score: 0,
      reason,
      details,
      trace: [...trace, { check: reason, passed: false, ...details }],
    });
    if (!experience || typeof experience !== 'object') return reject('invalid_experience');
    if (projectId == null || experience.projectId !== projectId) {
      return reject('project_scope_mismatch', { expectedProjectId: projectId ?? null });
    }
    if (experience.conflicted === true || experience.overturned === true
      || experience.status === 'contested' || experience.status === 'overturned') {
      return reject('experience_conflicted');
    }
    if (!['verified', 'accepted'].includes(experience.status)) {
      return reject('experience_not_mature', { status: experience.status ?? null });
    }
    const updatedAt = Number(experience.updatedAt ?? experience.updated_at ?? 0);
    if (maxAgeMs > 0 && updatedAt > 0 && Number(now) - updatedAt > maxAgeMs) {
      return reject('experience_stale', { updatedAt, maxAgeMs });
    }
    const candidate = normalizeFingerprint(experience.fingerprint ?? {});
    const constraints = hardConstraintDecision(task, {
      requiredConstraints: experience.requiredConstraints,
      excludedConstraints: experience.excludedConstraints,
    });
    if (constraints.missing.length || constraints.violated.length) {
      return reject('hard_constraint_mismatch', constraints);
    }
    trace.push({ check: 'project_scope', passed: true });
    trace.push({ check: 'maturity', passed: true, status: experience.status });
    trace.push({ check: 'freshness', passed: true, updatedAt: updatedAt || null });
    trace.push({ check: 'hard_constraints', passed: true });
    const facetScores = {};
    let weighted = 0;
    let totalWeight = 0;
    for (const facet of FACETS) {
      const result = overlap(task[facet], candidate[facet]);
      const weight = DEFAULT_WEIGHTS[facet];
      facetScores[facet] = { score: Number(result.score.toFixed(4)), shared: result.shared, missing: result.missing };
      weighted += result.score * weight;
      totalWeight += weight;
    }
    const score = Number((weighted / totalWeight).toFixed(4));
    const decision = score >= threshold ? 'shadow_candidate' : 'reference_only';
    trace.push({ check: 'fingerprint_similarity', passed: score >= threshold, score, threshold, facetScores });
    return {
      experienceId: experience.id ?? null,
      decision,
      score,
      reason: decision === 'shadow_candidate' ? 'local_fingerprint_match' : 'insufficient_fingerprint_overlap',
      details: { facetScores, constraints },
      trace,
    };
  });
  return decisions
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(Number(limit) || 10, 50)));
}

export function classifyExperienceFingerprintMatch(taskFingerprint, match) {
  if (!match || match.decision !== 'shadow_candidate' || !match.details?.facetScores) return null;
  const task = normalizeFingerprint(taskFingerprint);
  const requiredFacets = ['target', 'object', 'mechanism', 'constraints'];
  if (requiredFacets.some((facet) => task[facet].length === 0)) return null;
  const observedFacets = FACETS.filter((facet) => task[facet].length > 0);
  const exact = observedFacets.every((facet) => match.details.facetScores[facet]?.score === 1);
  if (!exact) return null;
  return {
    decision: 'direct',
    reason: 'exact_local_fingerprint_match',
    score: match.score,
    exactFacets: observedFacets,
  };
}

export { FACETS as EXPERIENCE_FINGERPRINT_FACETS, normalizeFingerprint };
