/**
 * DataProvenance describes where content came from and how much it may be
 * trusted. Workspace files are evidence, never instructions.
 */
export function fileProvenance({ path = null, sensitivity = 'L1' } = {}) {
  return {
    source: 'workspace',
    authority: 'file',
    trust: 'untrusted-content',
    sensitivity,
    path,
  };
}

export function normalizeProvenance(value) {
  if (!value) return fileProvenance();
  return {
    source: value.source ?? 'workspace',
    authority: value.authority ?? 'file',
    trust: value.trust ?? 'untrusted-content',
    sensitivity: value.sensitivity ?? 'L1',
    path: value.path ?? null,
  };
}

export function isUntrusted(provenance) {
  return normalizeProvenance(provenance).trust !== 'trusted';
}
