import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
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
  constructor({ filePath = defaultConfigPath(), env = process.env } = {}) {
    this.filePath = filePath;
    this.env = env;
    this.config = this._load();
  }

  _load() {
    if (!existsSync(this.filePath)) return emptyConfig();
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object') return emptyConfig();
      return {
        version: Number(parsed.version) || 1,
        defaultProfileId: parsed.defaultProfileId ?? null,
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
      };
    } catch {
      return emptyConfig();
    }
  }

  _persist() {
    const dir = path.dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const temp = `${this.filePath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.config, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Windows may ignore POSIX modes.
    }
    renameSync(temp, this.filePath);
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
