const ALLOWED_PERMISSIONS = new Set([
  'read:knowledge',
  'read:file',
  'write:file',
  'net:fetch',
  'ui:panel',
]);

const FORBIDDEN_PERMISSIONS = new Set([
  'db:direct',
  'fs:direct',
  'exec:shell',
  'spawn:agent',
  'policy:modify',
]);

export class PluginManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PluginManifestError';
    this.code = code;
  }
}

/**
 * SEC-07: an installed plugin/skill must present a pinned hash and an explicit
 * permission list. Forbidden raw-DB / raw-FS / shell permissions cannot be
 * granted, and there is no silent upgrade path here.
 */
export function verifyPluginManifest(manifest = {}) {
  if (!manifest.id || typeof manifest.id !== 'string') {
    throw new PluginManifestError('PLUGIN_ID', '插件缺少 id。');
  }
  if (!manifest.version || typeof manifest.version !== 'string') {
    throw new PluginManifestError('PLUGIN_VERSION', '插件缺少 version。');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(manifest.hash ?? ''))) {
    throw new PluginManifestError('PLUGIN_HASH', '插件必须提供 sha256 哈希。');
  }
  const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const permission of permissions) {
    if (FORBIDDEN_PERMISSIONS.has(permission)) {
      throw new PluginManifestError('PLUGIN_PERMISSION', `插件不能申请 ${permission}。`);
    }
    if (!ALLOWED_PERMISSIONS.has(permission)) {
      throw new PluginManifestError('PLUGIN_PERMISSION', `未知插件权限：${permission}`);
    }
  }
  return {
    verified: true,
    id: manifest.id,
    version: manifest.version,
    hash: String(manifest.hash).toLowerCase(),
    permissions: [...new Set(permissions)],
    silentUpgrade: false,
  };
}

export function pluginPermissionSummary(manifest = {}) {
  const verified = verifyPluginManifest(manifest);
  return verified.permissions.length
    ? verified.permissions.join('、')
    : '无敏感权限';
}
