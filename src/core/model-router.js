import { createProvider } from './provider.js';
import { createResilientProvider } from './provider-limiter.js';

const PROVIDERS = {
  mock: { locality: 'local', label: 'Mock（离线）' },
  ollama: { locality: 'local', label: 'Ollama（本机）' },
  anthropic: { locality: 'cloud', label: 'Anthropic Claude' },
  openai: { locality: 'cloud', label: 'OpenAI 兼容' },
  deepseek: { locality: 'cloud', label: 'DeepSeek' },
};

const LOOPBACK = /^(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i;

export class RouterError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RouterError';
    this.code = code;
  }
}

/**
 * ModelRouter is the contract between AgentRuntime and model providers:
 * routing decisions include locality, privacy and budget, and every caller
 * gets the same validation whether it comes from CLI, HTTP or a future Agent.
 */
export class ModelRouter {
  constructor({
    defaultModel = process.env.STARTNIGHT_MODEL || 'qwen3:30b-a3b',
    anthropicModel = process.env.STARTNIGHT_ANTHROPIC_MODEL
      || ((process.env.ANTHROPIC_BASE_URL || '').includes('deepseek')
        ? 'deepseek-chat'
        : 'claude-opus-5-5'),
    openaiModel = process.env.STARTNIGHT_OPENAI_MODEL || 'gpt-4o-mini',
    anthropicApiKey = process.env.ANTHROPIC_API_KEY || '',
    anthropicBaseUrl = process.env.ANTHROPIC_BASE_URL || '',
    anthropicAuthToken = process.env.STARTNIGHT_ANTHROPIC_AUTH_TOKEN
      || ((process.env.ANTHROPIC_BASE_URL || '').includes('deepseek')
        ? process.env.ANTHROPIC_AUTH_TOKEN || ''
        : ''),
    openaiApiKey = process.env.OPENAI_API_KEY || '',
    openaiBaseUrl = process.env.OPENAI_BASE_URL || '',
    deepseekApiKey = process.env.DEEPSEEK_API_KEY || '',
    deepseekBaseUrl = process.env.DEEPSEEK_BASE_URL || '',
    deepseekModel = process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-chat',
    localOnly = true,
    resilience = {},
    fetchImpl = undefined,
    profileStore = null,
  } = {}) {
    this.defaultModel = defaultModel;
    this.anthropicModel = anthropicModel;
    this.openaiModel = openaiModel;
    this.anthropicApiKey = anthropicApiKey;
    this.anthropicBaseUrl = anthropicBaseUrl;
    this.anthropicAuthToken = anthropicAuthToken;
    this.openaiApiKey = openaiApiKey;
    this.openaiBaseUrl = openaiBaseUrl;
    this.deepseekApiKey = deepseekApiKey;
    this.deepseekBaseUrl = deepseekBaseUrl;
    this.deepseekModel = deepseekModel;
    this.localOnly = localOnly;
    this.resilience = resilience;
    this.fetchImpl = fetchImpl;
    this.profileStore = profileStore;
  }

  providerInfo(name) {
    const base = PROVIDERS[name];
    if (!base) return null;
    if (name === 'openai' && this.openaiBaseUrl && LOOPBACK.test(this.openaiBaseUrl)) {
      return { ...base, locality: 'local', configured: true };
    }
    if (name === 'anthropic') {
      return {
        ...base,
        label: this.anthropicBaseUrl.includes('deepseek')
          ? 'DeepSeek（Anthropic 兼容）'
          : base.label,
        configured: Boolean(this.anthropicApiKey || this.anthropicAuthToken),
      };
    }
    if (name === 'openai') {
      return { ...base, configured: Boolean(this.openaiApiKey || this.openaiBaseUrl) };
    }
    if (name === 'deepseek') {
      return { ...base, configured: Boolean(this.deepseekApiKey) };
    }
    return { ...base, configured: true };
  }

  listProfiles() {
    return this.profileStore ? this.profileStore.list() : {
      initialized: false,
      defaultProfileId: null,
      profiles: [],
    };
  }

  listProviders() {
    return Object.keys(PROVIDERS).map((name) => {
      const info = this.providerInfo(name);
      return {
        name,
        locality: info.locality,
        label: info.label,
        defaultModel: name === 'anthropic'
          ? this.anthropicModel
          : name === 'openai'
            ? this.openaiModel
            : name === 'deepseek'
              ? this.deepseekModel
              : name === 'mock' ? 'mock' : this.defaultModel,
        configured: info.configured,
        available: info.configured,
      };
    });
  }

  route({
    task = 'chat',
    provider = 'ollama',
    profileId = null,
    model = null,
    sensitivity = 'L1',
    confirmed = false,
    localOnly = this.localOnly,
    ownership = null,
    deviceId = null,
    fencingToken = null,
  } = {}) {
    if (!['chat', 'index', 'batch'].includes(task)) {
      throw new RouterError('UNKNOWN_TASK', `未知任务类型：${task}`);
    }
    // OWN-03: callers that bind model execution to a device must prove they
    // still hold the project lease. A stale owner is refused before any call.
    if (ownership) {
      try {
        ownership.assertFencing({ deviceId, token: fencingToken });
      } catch (err) {
        throw new RouterError('OWNERSHIP_FENCED', `所有权校验失败：${err.message}`);
      }
    }

    const profile = profileId && this.profileStore
      ? this.profileStore.resolve(profileId)
      : null;
    if (profileId && this.profileStore && !profile) {
      throw new RouterError('UNKNOWN_PROFILE', `找不到 Provider 配置：${profileId}`);
    }
    const name = String(profile?.provider || provider || 'ollama');
    const baseInfo = PROVIDERS[name];
    if (!baseInfo) {
      throw new RouterError(
        'UNKNOWN_PROVIDER',
        `未知 Provider：${name}（支持 mock / ollama / anthropic / openai / deepseek）`,
      );
    }
    let info = this.providerInfo(name);
    if (profile) {
      const local = profile.provider === 'mock'
        || profile.provider === 'ollama'
        || (profile.baseUrl && LOOPBACK.test(profile.baseUrl));
      info = {
        ...baseInfo,
        locality: local ? 'local' : 'cloud',
        label: profile.name || baseInfo.label,
        configured: Boolean(
          profile.provider === 'mock'
          || profile.provider === 'ollama'
          || profile.apiKey
          || profile.authToken,
        ),
      };
    }
    if (!info) {
      throw new RouterError(
        'UNKNOWN_PROVIDER',
        `未知 Provider：${name}（支持 mock / ollama / anthropic / openai）`,
      );
    }
    if (!info.configured) {
      throw new RouterError(
        'CLOUD_NOT_CONFIGURED',
        `${name} 尚未配置；请设置 API Key 或 Base URL，不会自动回退。`,
      );
    }
    if (localOnly && info.locality !== 'local') {
      throw new RouterError('LOCAL_ONLY', `${name} 不是本地 Provider；请显式允许云端。`);
    }
    if (sensitivity === 'L3' && info.locality !== 'local') {
      throw new RouterError('L3_EGRESS_DENIED', 'L3 数据禁止出站，只能使用本地模型。');
    }
    if (sensitivity === 'L2' && info.locality !== 'local' && !confirmed) {
      throw new RouterError('CONFIRM_REQUIRED', 'L2 数据使用云端模型需要确认范围与目标。');
    }

    let chosenModel = model;
    if (
      name === 'anthropic'
      && this.anthropicBaseUrl.includes('deepseek')
      && chosenModel
      && !String(chosenModel).startsWith('deepseek')
    ) {
      // A Claude model id does not exist on DeepSeek's compatible endpoint.
      chosenModel = null;
    }
    const modelDefault = profile
      ? profile.model
      : name === 'mock'
        ? 'mock'
        : name === 'anthropic'
        ? this.anthropicModel
        : name === 'openai'
          ? this.openaiModel
          : name === 'deepseek'
            ? this.deepseekModel
            : this.defaultModel;

    return {
      task,
      profileId: profile?.id ?? null,
      provider: name,
      model: chosenModel || modelDefault,
      locality: info.locality,
      sensitivity,
      reason: name === 'mock'
        ? '显式选择离线 Mock'
        : info.locality === 'local'
          ? `本机 ${info.label}`
          : `已确认的云端 ${info.label}`,
    };
  }

  create(route, options = {}) {
    const { resilient = true, ...providerOptions } = options;
    const resolved = route?.provider ? route : this.route(route);
    const profile = resolved.profileId && this.profileStore
      ? this.profileStore.resolve(resolved.profileId)
      : null;
    const credentials = profile
      ? {
        apiKey: profile.apiKey,
        authToken: profile.authToken,
        baseUrl: profile.baseUrl || undefined,
        model: profile.model,
      }
      : {
        apiKey: resolved.provider === 'anthropic'
          ? this.anthropicApiKey
          : resolved.provider === 'openai'
            ? this.openaiApiKey
            : resolved.provider === 'deepseek' ? this.deepseekApiKey : undefined,
        authToken: resolved.provider === 'anthropic'
          ? this.anthropicAuthToken || undefined
          : undefined,
        baseUrl: resolved.provider === 'anthropic'
          ? this.anthropicBaseUrl || undefined
          : resolved.provider === 'openai'
            ? this.openaiBaseUrl || undefined
            : resolved.provider === 'deepseek' ? this.deepseekBaseUrl || undefined : undefined,
      };
    const provider = createProvider({
      provider: resolved.provider,
      ...credentials,
      ...providerOptions,
      fetchImpl: providerOptions.fetchImpl || this.fetchImpl || undefined,
    });
    return {
      ...resolved,
      client: resilient ? createResilientProvider(provider, this.resilience) : provider,
    };
  }
}

export function createDefaultRouter(options = {}) {
  return new ModelRouter(options);
}
