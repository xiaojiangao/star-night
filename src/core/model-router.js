import { createProvider } from './provider.js';
import { createResilientProvider } from './provider-limiter.js';

const PROVIDERS = {
  mock: { locality: 'local', label: 'Mock（离线）' },
  ollama: { locality: 'local', label: 'Ollama（本机）' },
};

// Cloud providers are deliberately not wired in M0-A. The router refuses them
// rather than silently falling back, so "local first" stays an enforced rule.
const CLOUD_PROVIDERS = new Set(['openai', 'anthropic', 'deepseek', 'azure', 'gemini']);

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
    localOnly = true,
    resilience = {},
  } = {}) {
    this.defaultModel = defaultModel;
    this.localOnly = localOnly;
    this.resilience = resilience;
  }

  listProviders() {
    return Object.entries(PROVIDERS).map(([name, info]) => ({
      name,
      locality: info.locality,
      label: info.label,
      available: true,
    }));
  }

  route({
    task = 'chat',
    provider = 'ollama',
    model = null,
    sensitivity = 'L1',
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
    if (CLOUD_PROVIDERS.has(name)) {
      throw new RouterError(
        'CLOUD_NOT_CONFIGURED',
        `M0-A 只支持本地模型；${name} 尚未配置，也不会自动回退到云端。`,
      );
    }

    const info = PROVIDERS[name];
    if (!info) {
      throw new RouterError('UNKNOWN_PROVIDER', `未知 Provider：${name}（支持 mock / ollama）`);
    }

    if (localOnly && info.locality !== 'local') {
      throw new RouterError('LOCAL_ONLY', `${name} 不是本地 Provider。`);
    }
    if (sensitivity === 'L3' && info.locality !== 'local') {
      throw new RouterError('L3_EGRESS_DENIED', 'L3 数据禁止出站，只能使用本地模型。');
    }

    return {
      task,
      provider: name,
      model: name === 'mock' ? 'mock' : (model || this.defaultModel),
      locality: info.locality,
      sensitivity,
      reason: name === 'mock'
        ? '显式选择离线 Mock'
        : `本机 ${info.label}`,
    };
  }

  create(route, options = {}) {
    const resolved = route?.provider ? route : this.route(route);
    return {
      ...resolved,
      client: createResilientProvider(createProvider({
        provider: resolved.provider,
        model: resolved.model,
        ...options,
      }), this.resilience),
    };
  }
}

export function createDefaultRouter(options = {}) {
  return new ModelRouter(options);
}
