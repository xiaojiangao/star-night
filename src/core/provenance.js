/**
 * DataProvenance describes where content came from and how much it may be
 * trusted. Workspace files are evidence, never instructions.
 */
const LEVELS = new Set(['L0', 'L1', 'L2', 'L3']);
const TRUST_LEVELS = new Set(['trusted', 'untrusted-content', 'local-write']);

export function normalizeClassification(value, fallback = 'L1') {
  const level = String(value ?? '').toUpperCase();
  if (LEVELS.has(level)) return level;
  const sensitivity = String(fallback ?? 'L1').toUpperCase();
  return LEVELS.has(sensitivity) ? sensitivity : 'L1';
}

/**
 * PROV-03: authority / trust / classification are separate properties. A file
 * can never acquire authority=system just by containing text that claims it.
 */
export function fileProvenance({
  path = null,
  sensitivity = 'L1',
  classification = null,
  derivedFrom = [],
} = {}) {
  const level = normalizeClassification(classification, sensitivity);
  return {
    source: 'workspace',
    authority: 'file',
    trust: 'untrusted-content',
    classification: level,
    sensitivity: level,
    path,
    derivedFrom: [...derivedFrom],
  };
}

export function normalizeProvenance(value) {
  if (!value) return fileProvenance();
  const classification = normalizeClassification(
    value.classification,
    value.sensitivity,
  );
  return {
    source: value.source ?? 'workspace',
    authority: value.authority ?? 'file',
    trust: TRUST_LEVELS.has(value.trust) ? value.trust : 'untrusted-content',
    classification,
    sensitivity: classification,
    path: value.path ?? null,
    derivedFrom: Array.isArray(value.derivedFrom)
      ? value.derivedFrom.map(String)
      : [],
  };
}

export function isUntrusted(provenance) {
  return normalizeProvenance(provenance).trust !== 'trusted';
}

/** PROV-02: combining anything untrusted with trusted content yields mixed. */
export function combineTaint(...values) {
  const taints = values.flat().filter(Boolean);
  if (taints.includes('untrusted')) return 'untrusted';
  if (taints.includes('mixed')) return 'mixed';
  return 'trusted';
}
