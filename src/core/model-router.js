import { createProvider } from './provider.js';
import { createResilientProvider } from './provider-limiter.js';

const PROVIDERS = {
  mock: { locality: 'local', label: 'Mock（离线）' },
  ollama: { locality: 'local', label: 'Ollama（本机）' },
  anthropic: { locality: 'cloud', label: 'Anthropic Claude' },
  openai: { locality: 'cloud', label: 'OpenAI 兼容' },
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
    anthropicModel = process.env.STARTNIGHT_ANTHROPIC_MODEL || 'claude-opus-5-5',
    openaiModel = process.env.STARTNIGHT_OPENAI_MODEL || 'gpt-4o-mini',
    anthropicApiKey = process.env.ANTHROPIC_API_KEY || '',
    anthropicBaseUrl = process.env.ANTHROPIC_BASE_URL || '',
    openaiApiKey = process.env.OPENAI_API_KEY || '',
    openaiBaseUrl = process.env.OPENAI_BASE_URL || '',
    localOnly = true,
    resilience = {},
    fetchImpl = null,
  } = {}) {
    this.defaultModel = defaultModel;
    this.anthropicModel = anthropicModel;
    this.openaiModel = openaiModel;
    this.anthropicApiKey = anthropicApiKey;
    this.anthropicBaseUrl = anthropicBaseUrl;
    this.openaiApiKey = openaiApiKey;
    this.openaiBaseUrl = openaiBaseUrl;
    this.localOnly = localOnly;
    this.resilience = resilience;
    this.fetchImpl = fetchImpl;
  }

  providerInfo(name) {
    const base = PROVIDERS[name];
    if (!base) return null;
    if (name === 'openai' && this.openaiBaseUrl && LOOPBACK.test(this.openaiBaseUrl)) {
      return { ...base, locality: 'local', configured: true };
    }
    if (name === 'anthropic') {
      return { ...base, configured: Boolean(this.anthropicApiKey) };
    }
    if (name === 'openai') {
      return { ...base, configured: Boolean(this.openaiApiKey || this.openaiBaseUrl) };
    }
    return { ...base, configured: true };
  }

  listProviders() {
    return Object.keys(PROVIDERS).map((name) => {
      const info = this.providerInfo(name);
      return {
        name,
        locality: info.locality,
        label: info.label,
        configured: info.configured,
        available: info.configured,
      };
    });
  }

  route({
    task = 'chat',
    provider = 'ollama',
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

    const name = String(provider || 'ollama');
    const info = this.providerInfo(name);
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

    const modelDefault = name === 'mock'
      ? 'mock'
      : name === 'anthropic'
        ? this.anthropicModel
        : name === 'openai'
          ? this.openaiModel
          : this.defaultModel;

    return {
      task,
      provider: name,
      model: model || modelDefault,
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
    const resolved = route?.provider ? route : this.route(route);
    return {
      ...resolved,
      client: createResilientProvider(createProvider({
        provider: resolved.provider,
        model: resolved.model,
        apiKey: resolved.provider === 'anthropic'
          ? this.anthropicApiKey
          : resolved.provider === 'openai' ? this.openaiApiKey : undefined,
        baseUrl: resolved.provider === 'anthropic'
          ? this.anthropicBaseUrl || undefined
          : resolved.provider === 'openai' ? this.openaiBaseUrl || undefined : undefined,
        fetchImpl: this.fetchImpl,
        ...options,
      }), this.resilience),
    };
  }
}

export function createDefaultRouter(options = {}) {
  return new ModelRouter(options);
}
