function normalizePath(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const raw = value.normalize('NFKC').replace(/\\/g, '/').trim();
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const parts = raw.split('/').filter(Boolean);
  if (parts.some((part) => part === '..')) return null;
  const normalized = parts.filter((part) => part !== '.').join('/').replace(/\\/+$/, '');
  return normalized ? normalized.toLocaleLowerCase() : null;
}

/**
 * Task access restrictions are host-owned, restrictive ToolContext data.
 * Paths are normalized conservatively so slash, case and Unicode variants
 * cannot bypass a deny entry. A denied directory also denies all descendants.
 */
export function normalizeDeniedPaths(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 256) {
    throw Object.assign(new TypeError('deniedPaths must be an array of at most 256 paths.'), {
      code: 'TASK_ACCESS_POLICY_INVALID',
    });
  }
  const result = [];
  for (const item of value) {
    const normalized = normalizePath(item);
    if (!normalized) {
      throw Object.assign(new TypeError('deniedPaths contains an invalid project-relative path.'), {
        code: 'TASK_ACCESS_POLICY_INVALID',
      });
    }
    if (!result.includes(normalized)) result.push(normalized);
  }
  return result;
}

export function isTaskPathDenied(target, deniedPaths = []) {
  const normalizedTarget = normalizePath(target);
  if (!normalizedTarget) return false;
  return (Array.isArray(deniedPaths) ? deniedPaths : []).some((item) => {
    const denied = normalizePath(item);
    return Boolean(denied && (
      normalizedTarget === denied || normalizedTarget.startsWith(denied + '/')
    ));
  });
}

export function filterTaskDeniedPaths(items, deniedPaths = [], getPath = (item) => item?.path) {
  return (Array.isArray(items) ? items : []).filter((item) => (
    !isTaskPathDenied(getPath(item), deniedPaths)
  ));
}
