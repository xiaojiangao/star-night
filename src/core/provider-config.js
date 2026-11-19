import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROVIDER_TYPES = new Set(['mock', 'ollama', 'anthropic', 'openai', 'deepseek']);

export class ProviderConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ProviderConfigError';
    this.code = code;
  }
}

export function defaultConfigPath() {
  const home = process.env.STARTNIGHT_HOME || path.join(os.homedir(), '.startnight');
  return path.join(home, 'providers.json');
}

function envOllamaBase(env = process.env) {
  return env.OLLAMA_HOST || 'http://127.0.0.1:11434';
}

function emptyConfig() {
  return {
    version: 1,
    defaultProfileId: null,
    profiles: [],
  };
}

function sanitize(profile) {
  if (!profile) return null;
  const { apiKey, authToken, ...rest } = profile;
  return {
    ...rest,
    configured: profile.provider === 'mock'
      || profile.provider === 'ollama'
      || Boolean(apiKey || authToken),
    hasKey: Boolean(apiKey),
    hasAuthToken: Boolean(authToken),
    keyMasked: apiKey ? `••••${apiKey.slice(-4)}` : null,
    keyError: profile.keyError ?? null,
  };
}

function normalizeProfile(input = {}, existing = null) {
  const provider = String(input.provider || existing?.provider || '');
  if (!PROVIDER_TYPES.has(provider)) {
    throw new ProviderConfigError('PROVIDER_TYPE', `未知 Provider 类型：${provider}`);
  }
  const id = existing?.id || input.id || `${provider}-${randomUUID().slice(0, 8)}`;
  const name = String(input.name || existing?.name || provider).trim();
  if (!name) throw new ProviderConfigError('PROVIDER_NAME', 'Provider 需要名称。');
  const model = String(
    input.model || existing?.model || (provider === 'mock' ? 'mock' : ''),
  ).trim();
  if (!model) throw new ProviderConfigError('PROVIDER_MODEL', 'Provider 需要模型名。');
  const baseUrl = String(input.baseUrl ?? existing?.baseUrl ?? '').trim();
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
    throw new ProviderConfigError('PROVIDER_URL', 'Base URL 必须以 http:// 或 https:// 开头。');
  }
  const apiKey = input.apiKey !== undefined
    ? String(input.apiKey)
    : (existing?.apiKey ?? '');
  const authToken = input.authToken !== undefined
    ? String(input.authToken)
    : (existing?.authToken ?? '');
  if (
    ['anthropic', 'openai', 'deepseek'].includes(provider)
    && !apiKey
    && !authToken
    && input.clearKey !== true
  ) {
    const previous = existing ? (existing.apiKey || existing.authToken) : '';
    if (!previous) {
      throw new ProviderConfigError('PROVIDER_KEY', '云端 Provider 需要 API Key 或 Auth Token。');
    }
  }
  const now = Date.now();
  return {
    id,
    name,
    provider,
    model,
    baseUrl,
    apiKey,
    authToken,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

/**
 * Provider profiles are global app settings, never project data. They live
 * outside the repository and never enter project export/sync packages.
 */
export class ProviderConfigStore {
  constructor({
    filePath = defaultConfigPath(),
    keyPath = null,
    env = process.env,
    masterKey = null,
    secretBackend = null,
    migrateLegacy = false,
    renameConfigFile = renameSync,
  } = {}) {
    this.filePath = filePath;
    this.keyPath = keyPath || path.join(path.dirname(filePath), 'provider.key');
    this.env = env;
    this.secretBackend = secretBackend;
    this.renameConfigFile = renameConfigFile;
    this.migrationStatus = 'none';
    this.migrationError = null;
    this.masterKey = masterKey
      ? (Buffer.isBuffer(masterKey) ? masterKey : Buffer.from(String(masterKey), 'base64'))
      : this._loadMasterKey();
    this.config = this._load();
    if (migrateLegacy) {
      // _migrateLegacy performs one in-memory conversion and one atomic write.
      // Do not run the plaintext-persist path afterwards.
      this._migrateLegacy();
      this.config = this._load();
    } else if (this.config.needsMigration) {
      delete this.config.needsMigration;
      this._persist();
    }
  }

  _secretBackendAvailable() {
    return Boolean(
      this.secretBackend
      && typeof this.secretBackend.available === 'function'
      && this.secretBackend.available(),
    );
  }

  _loadMasterKey() {
    if (this.env.STARTNIGHT_PROVIDER_KEY) {
      const key = Buffer.from(this.env.STARTNIGHT_PROVIDER_KEY, 'base64');
      if (key.length === 32) return key;
      throw new ProviderConfigError(
        'PROVIDER_KEY_FILE',
        'STARTNIGHT_PROVIDER_KEY 必须是 32 字节 base64。',
      );
    }
    if (existsSync(this.keyPath)) {
      const key = Buffer.from(readFileSync(this.keyPath, 'utf8').trim(), 'base64');
      if (key.length !== 32) {
        throw new ProviderConfigError('PROVIDER_KEY_FILE', '本机 Provider 主密钥损坏。');
      }
      return key;
    }
    const key = randomBytes(32);
    const dir = path.dirname(this.keyPath);
    mkdirSync(dir, { recursive: true });
    const temp = `${this.keyPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${key.toString('base64')}\n`, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Windows may ignore POSIX modes.
    }
    renameSync(temp, this.keyPath);
    return key;
  }

  _encodeLegacySecret(value) {
    if (!value) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.masterKey, iv);
    const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
    return {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    };
  }

  _decodeLegacySecret(encrypted) {
    if (!encrypted) return { value: '', error: null };
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.masterKey,
        Buffer.from(encrypted.iv, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(encrypted.tag, 'base64'));
      const value = Buffer.concat([
        decipher.update(Buffer.from(encrypted.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      return { value, error: null };
    } catch {
      return { value: '', error: 'KEY_DECRYPT_FAILED' };
    }
  }

  _encodeSecret(value) {
    if (!value) return null;
    if (this.secretBackend) {
      if (!this._secretBackendAvailable()) {
        throw new ProviderConfigError(
          'SECRET_BACKEND_UNAVAILABLE',
          '安全存储后端不可用，拒绝保存凭据。',
        );
      }
      const encoded = this.secretBackend.encrypt(String(value));
      if (
        !encoded
        || encoded.v !== 2
        || encoded.backend !== this.secretBackend.id
        || typeof encoded.data !== 'string'
      ) {
        throw new ProviderConfigError(
          'SECRET_BACKEND_INVALID',
          '安全存储后端返回了无效密文。',
        );
      }
      return encoded;
    }
    return this._encodeLegacySecret(value);
  }

  _decodeSecret(encrypted) {
    if (!encrypted) return { value: '', error: null };
    if (encrypted.v === 1) {
      // In Electron mode the legacy AES key is not a runtime fallback. It may
      // only be read by the explicit migration path.
      if (this.secretBackend) {
        return { value: '', error: 'LEGACY_MIGRATION_REQUIRED' };
      }
      return this._decodeLegacySecret(encrypted);
    }
    if (encrypted.v === 2) {
      if (!this.secretBackend) {
        return { value: '', error: 'SECRET_BACKEND_UNAVAILABLE' };
      }
      if (encrypted.backend !== this.secretBackend.id) {
        return { value: '', error: 'SECRET_BACKEND_MISMATCH' };
      }
      if (!this._secretBackendAvailable()) {
        return { value: '', error: 'SECRET_BACKEND_UNAVAILABLE' };
      }
      try {
        const value = this.secretBackend.decrypt(encrypted);
        if (typeof value !== 'string') {
          return { value: '', error: 'KEY_DECRYPT_FAILED' };
        }
        return { value, error: null };
      } catch {
        return { value: '', error: 'KEY_DECRYPT_FAILED' };
      }
    }
    return { value: '', error: 'KEY_FORMAT_UNSUPPORTED' };
  }

  _load() {
    if (!existsSync(this.filePath)) return emptyConfig();
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return emptyConfig();
      let needsMigration = false;
      const profiles = (Array.isArray(parsed.profiles) ? parsed.profiles : []).map((row) => {
        const key = row.apiKeyEnc
          ? this._decodeSecret(row.apiKeyEnc)
          : { value: row.apiKey || '', error: null };
        const token = row.authTokenEnc
          ? this._decodeSecret(row.authTokenEnc)
          : { value: row.authToken || '', error: null };
        if (!row.apiKeyEnc && row.apiKey) needsMigration = true;
        if (!row.authTokenEnc && row.authToken) needsMigration = true;
        const { apiKeyEnc, authTokenEnc, apiKey, authToken, ...rest } = row;
        return {
          ...rest,
          apiKey: key.value,
          authToken: token.value,
          keyError: key.error || token.error || null,
        };
      });
      return {
        version: Math.max(2, Number(parsed.version) || 1),
        defaultProfileId: parsed.defaultProfileId ?? null,
        profiles,
        needsMigration,
      };
    } catch {
      return emptyConfig();
    }
  }

  _writeConfig(serialized) {
    const dir = path.dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(serialized, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Windows may ignore POSIX modes.
    }
    try {
      const fd = openSync(temp, 'r');
      try {
        try {
          fsyncSync(fd);
        } catch (error) {
          // Windows can reject fsync on files opened through some filters.
          // On other platforms a failed fsync must abort the write.
          if (
            process.platform !== 'win32'
            || !['EPERM', 'EISDIR', 'EBADF'].includes(error.code)
          ) {
            throw error;
          }
        }
      } finally {
        closeSync(fd);
      }
      this.renameConfigFile(temp, this.filePath);
    } catch (error) {
      try {
        renameSync(temp, `${temp}.failed`);
      } catch {
        // Keep the original file untouched; temp remains for diagnosis.
      }
      throw error;
    }
  }

  _persist() {
    const profiles = this.config.profiles.map((profile) => {
      const { apiKey, authToken, keyError, ...rest } = profile;
      return {
        ...rest,
        apiKeyEnc: this._encodeSecret(apiKey),
        authTokenEnc: this._encodeSecret(authToken),
      };
    });
    this._writeConfig({
      version: 2,
      defaultProfileId: this.config.defaultProfileId,
      profiles,
    });
  }

  _migrateLegacy() {
    if (!existsSync(this.filePath)) {
      this.migrationStatus = 'none';
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
    } catch (error) {
      this.migrationStatus = 'failed';
      this.migrationError = error.code || error.message;
      throw new ProviderConfigError(
        'LEGACY_SECRET_MIGRATION_FAILED',
        'Provider 配置文件无法读取，迁移中止。',
      );
    }
    if (!parsed || !Array.isArray(parsed.profiles)) {
      this.migrationStatus = 'none';
      return;
    }

    const secretFields = [
      ['apiKeyEnc', 'apiKey'],
      ['authTokenEnc', 'authToken'],
    ];
    const hasPendingMigration = parsed.profiles.some((row) => secretFields.some(([
      encryptedKey,
      plainKey,
    ]) => row?.[encryptedKey]?.v === 1 || Boolean(row?.[plainKey])));
    if (!hasPendingMigration) {
      this.migrationStatus = 'none';
      return;
    }

    const requiresBackend = parsed.profiles.some((row) => secretFields.some(([
      encryptedKey,
      plainKey,
    ]) => row?.[encryptedKey]?.v === 1 || (!row?.[encryptedKey] && Boolean(row?.[plainKey]))));
    if (this.secretBackend && requiresBackend && !this._secretBackendAvailable()) {
      this.migrationStatus = 'unavailable';
      this.migrationError = 'SECRET_BACKEND_UNAVAILABLE';
      throw new ProviderConfigError(
        'SECRET_BACKEND_UNAVAILABLE',
        '存在待迁移的旧凭据，但安全存储后端不可用。',
      );
    }

    try {
      let changed = false;
      const profiles = parsed.profiles.map((row) => {
        const next = { ...row };
        for (const [encryptedKey, plainKey] of secretFields) {
          const encrypted = row[encryptedKey];
          const plain = row[plainKey] ? String(row[plainKey]) : '';
          if (encrypted?.v === 1) {
            if (!this.secretBackend) {
              // CLI keeps reading v1 with the legacy AES key. Only remove a
              // stale plaintext copy; do not rewrite the v1 ciphertext.
              if (plain) {
                delete next[plainKey];
                changed = true;
              }
              continue;
            }
            const legacy = this._decodeLegacySecret(encrypted);
            if (legacy.error || !legacy.value) {
              throw new ProviderConfigError(
                'LEGACY_SECRET_MIGRATION_FAILED',
                '旧凭据无法解密，迁移中止。',
              );
            }
            const migrated = this._encodeSecret(legacy.value);
            const verified = this._decodeSecret(migrated);
            if (verified.error || verified.value !== legacy.value) {
              throw new ProviderConfigError(
                'LEGACY_SECRET_MIGRATION_FAILED',
                '迁移后的凭据校验失败。',
              );
            }
            next[encryptedKey] = migrated;
            if (plain) delete next[plainKey];
            changed = true;
            continue;
          }
          if (!plain) continue;
          if (encrypted) {
            // Do not treat "ciphertext exists" as "ciphertext is valid".
            // Verify through the currently allowed decryption path first;
            // otherwise the plaintext copy is the only recoverable value.
            const decoded = this._decodeSecret(encrypted);
            if (decoded.error || !decoded.value) {
              throw new ProviderConfigError(
                'LEGACY_SECRET_MIGRATION_FAILED',
                '已有密文无法验证，保留原配置并中止迁移。',
              );
            }
            delete next[plainKey];
            changed = true;
            continue;
          }
          const migrated = this._encodeSecret(plain);
          const verified = this._decodeSecret(migrated);
          if (verified.error || verified.value !== plain) {
            throw new ProviderConfigError(
              'LEGACY_SECRET_MIGRATION_FAILED',
              '迁移后的凭据校验失败。',
            );
          }
          next[encryptedKey] = migrated;
          delete next[plainKey];
          changed = true;
        }
        return next;
      });
      if (!changed) {
        this.migrationStatus = 'none';
        return;
      }
      this._writeConfig({
        version: 2,
        defaultProfileId: parsed.defaultProfileId ?? null,
        profiles,
      });
      this.migrationStatus = 'migrated';
    } catch (error) {
      this.migrationStatus = 'failed';
      this.migrationError = error.code || error.message;
      if (error instanceof ProviderConfigError) throw error;
      throw new ProviderConfigError(
        'LEGACY_SECRET_MIGRATION_FAILED',
        `旧凭据迁移写入失败：${error.message}`,
      );
    }
  }

  _envProfiles() {
    const profiles = [];
    const baseUrl = this.env.ANTHROPIC_BASE_URL || '';
    const authToken = this.env.STARTNIGHT_ANTHROPIC_AUTH_TOKEN
      || (baseUrl.includes('deepseek') ? this.env.ANTHROPIC_AUTH_TOKEN || '' : '');
    if (baseUrl.includes('deepseek') && authToken) {
      profiles.push({
        id: 'env-deepseek',
        name: 'DeepSeek（环境变量）',
        provider: 'anthropic',
        model: this.env.STARTNIGHT_ANTHROPIC_MODEL || 'deepseek-chat',
        baseUrl,
        apiKey: '',
        authToken,
        env: true,
        configured: true,
      });
    }
    if (this.env.ANTHROPIC_API_KEY) {
      profiles.push({
        id: 'env-anthropic',
        name: 'Anthropic（环境变量）',
        provider: 'anthropic',
        model: this.env.STARTNIGHT_ANTHROPIC_MODEL || 'claude-opus-5-5',
        baseUrl: baseUrl || '',
        apiKey: this.env.ANTHROPIC_API_KEY,
        authToken: '',
        env: true,
        configured: true,
      });
    }
    if (this.env.DEEPSEEK_API_KEY) {
      profiles.push({
        id: 'env-deepseek-direct',
        name: 'DeepSeek 直连（环境变量）',
        provider: 'deepseek',
        model: this.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
        baseUrl: this.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
        apiKey: this.env.DEEPSEEK_API_KEY,
        authToken: '',
        env: true,
        configured: true,
      });
    }
    return profiles;
  }

  initialized() {
    return this.config.profiles.length > 0 || this._envProfiles().length > 0;
  }

  list() {
    return {
      initialized: this.initialized(),
      defaultProfileId: this.config.defaultProfileId,
      profiles: [
        ...this._builtins(),
        ...this._envProfiles().map((profile) => ({
          ...sanitize(profile),
          builtin: true,
          env: true,
        })),
        ...this.config.profiles.map((profile) => ({
          ...sanitize(profile),
          builtin: false,
        })),
      ],
    };
  }

  _builtins() {
    return [
      {
        id: 'mock',
        name: 'Mock（离线）',
        provider: 'mock',
        model: 'mock',
        baseUrl: '',
        configured: true,
        builtin: true,
        hasKey: false,
      },
      {
        id: 'ollama',
        name: 'Ollama（本机）',
        provider: 'ollama',
        model: this.env.STARTNIGHT_MODEL || 'qwen3:30b-a3b',
        baseUrl: envOllamaBase(this.env),
        configured: true,
        builtin: true,
        hasKey: false,
      },
      {
        id: 'deepseek',
        name: 'DeepSeek 直连（需 API Key）',
        provider: 'deepseek',
        model: this.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
        baseUrl: this.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
        configured: Boolean(this.env.DEEPSEEK_API_KEY),
        builtin: true,
        hasKey: Boolean(this.env.DEEPSEEK_API_KEY),
        keyMasked: this.env.DEEPSEEK_API_KEY
          ? `••••${this.env.DEEPSEEK_API_KEY.slice(-4)}`
          : null,
      },
    ];
  }

  resolve(id) {
    if (!id) return null;
    if (id === 'mock') {
      return { id: 'mock', name: 'Mock', provider: 'mock', model: 'mock', baseUrl: '' };
    }
    if (id === 'ollama') {
      return {
        id: 'ollama',
        name: 'Ollama',
        provider: 'ollama',
        model: this.env.STARTNIGHT_MODEL || 'qwen3:30b-a3b',
        baseUrl: envOllamaBase(this.env),
      };
    }
    if (id === 'deepseek') {
      return {
        id: 'deepseek',
        name: 'DeepSeek',
        provider: 'deepseek',
        model: this.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
        baseUrl: this.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
        apiKey: this.env.DEEPSEEK_API_KEY || '',
        authToken: '',
      };
    }
    const envProfile = this._envProfiles().find((item) => item.id === id);
    if (envProfile) return { ...envProfile };
    const profile = this.config.profiles.find((item) => item.id === id);
    if (!profile) return null;
    return { ...profile };
  }

  save(input = {}) {
    const existing = input.id
      ? this.config.profiles.find((profile) => profile.id === input.id)
      : null;
    if (input.id && !existing) {
      throw new ProviderConfigError('PROVIDER_NOT_FOUND', '找不到要更新的 Provider。');
    }
    const normalized = normalizeProfile(input, existing);
    if (existing) {
      const index = this.config.profiles.indexOf(existing);
      this.config.profiles[index] = normalized;
    } else {
      this.config.profiles.push(normalized);
    }
    if (!this.config.defaultProfileId) this.config.defaultProfileId = normalized.id;
    this._persist();
    return sanitize(normalized);
  }

  remove(id) {
    const index = this.config.profiles.findIndex((profile) => profile.id === id);
    if (index < 0) {
      throw new ProviderConfigError('PROVIDER_NOT_FOUND', '找不到要删除的 Provider。');
    }
    this.config.profiles.splice(index, 1);
    if (this.config.defaultProfileId === id) {
      this.config.defaultProfileId = this.config.profiles[0]?.id ?? null;
    }
    this._persist();
    return { removed: id };
  }

  setDefault(id) {
    if (id !== 'mock' && id !== 'ollama' && !this.config.profiles.some((p) => p.id === id)) {
      throw new ProviderConfigError('PROVIDER_NOT_FOUND', '找不到要设为默认的 Provider。');
    }
    this.config.defaultProfileId = id;
    this._persist();
    return { defaultProfileId: id };
  }
}

export function createProviderConfigStore(options) {
  return new ProviderConfigStore(options);
}
