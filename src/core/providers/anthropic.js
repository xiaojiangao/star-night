import {
  ProviderHttpError,
  readSseJson,
  requestJson,
  requestStream,
} from './http.js';
import {
  buildAnthropicToolBody,
  parseAnthropicToolTurn,
} from './tool-adapter.js';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_VERSION = '2023-06-01';
export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/**
 * Anthropic Messages transport. This module only knows the wire format; the
 * app-side provider adapter owns prompt construction and routing. Keeping the
 * request/response mapping here makes a later SDK or tool-use migration local.
 */
export function buildAnthropicBody({
  model = DEFAULT_ANTHROPIC_MODEL,
  system = '',
  user = '',
  maxTokens = 16000,
  stream = false,
} = {}) {
  const body = {
    model,
    max_tokens: maxTokens,
    messages: [{ role: 'user', content: String(user ?? '') }],
    stream: Boolean(stream),
  };
  if (system) body.system = String(system);
  return body;
}

export function parseAnthropicResponse(data) {
  if (data?.stop_reason === 'refusal') {
    throw new ProviderHttpError(
      'PROVIDER_REFUSAL',
      `Claude 拒绝了请求：${data.stop_details?.category ?? 'unknown'}`,
      { provider: 'anthropic', body: JSON.stringify(data.stop_details ?? {}) },
    );
  }
  const text = (data?.content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
  if (!text.trim()) {
    throw new ProviderHttpError('PROVIDER_EMPTY', 'Anthropic 返回了空回答。', {
      provider: 'anthropic',
    });
  }
  return {
    text,
    usage: {
      provider: 'anthropic',
      model: data.model,
      inputTokens: data.usage?.input_tokens,
      outputTokens: data.usage?.output_tokens,
      cacheReadTokens: data.usage?.cache_read_input_tokens,
      cacheWriteTokens: data.usage?.cache_creation_input_tokens,
    },
    raw: data,
  };
}

export class AnthropicTransport {
  constructor({
    apiKey = process.env.ANTHROPIC_API_KEY || '',
    baseUrl = process.env.ANTHROPIC_BASE_URL || ANTHROPIC_BASE_URL,
    model = process.env.STARTNIGHT_ANTHROPIC_MODEL || '',
    timeoutMs = 180_000,
    maxTokens = 16000,
    authToken = process.env.STARTNIGHT_ANTHROPIC_AUTH_TOKEN
      || process.env.ANTHROPIC_AUTH_TOKEN
      || '',
    fetchImpl = fetch,
  } = {}) {
    this.apiKey = apiKey;
    this.authToken = authToken;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model || (this.baseUrl.includes('deepseek')
      ? 'deepseek-flash'
      : DEFAULT_ANTHROPIC_MODEL);
    this.timeoutMs = timeoutMs;
    this.maxTokens = maxTokens;
    this.fetchImpl = fetchImpl;
    this.name = 'anthropic';
  }

  hasCredentials() {
    return Boolean(this.apiKey || this.authToken);
  }

  headers() {
    const headers = { 'anthropic-version': ANTHROPIC_VERSION };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    else if (this.authToken) headers.authorization = `Bearer ${this.authToken}`;
    return headers;
  }

  async generate({ prompt, model, maxTokens = this.maxTokens, signal = null } = {}) {
    if (!this.hasCredentials()) {
      throw new ProviderHttpError('PROVIDER_AUTH', '缺少 ANTHROPIC_API_KEY。', {
        provider: 'anthropic',
      });
    }
    const data = await requestJson({
      url: `${this.baseUrl}/v1/messages`,
      headers: this.headers(),
      body: buildAnthropicBody({
        model: model || this.model,
        system: prompt?.system ?? '',
        user: prompt?.user ?? '',
        maxTokens,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: 'anthropic',
    });
    return parseAnthropicResponse(data);
  }

  async generateToolTurn({
    system = '',
    messages = [],
    tools = [],
    model,
    maxTokens = this.maxTokens,
    signal = null,
  } = {}) {
    if (!this.hasCredentials()) {
      throw new ProviderHttpError('PROVIDER_AUTH', '缺少 ANTHROPIC_API_KEY。', {
        provider: 'anthropic',
      });
    }
    const limit = maxTokens ?? this.maxTokens;
    const data = await requestJson({
      url: `${this.baseUrl}/v1/messages`,
      headers: this.headers(),
      body: buildAnthropicToolBody({
        model: model || this.model,
        system,
        messages,
        tools,
        maxTokens: limit,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: 'anthropic',
    });
    return parseAnthropicToolTurn(data);
  }

  async *generateStream({ prompt, model, maxTokens = this.maxTokens, signal = null } = {}) {
    if (!this.hasCredentials()) {
      throw new ProviderHttpError('PROVIDER_AUTH', '缺少 ANTHROPIC_API_KEY。', {
        provider: 'anthropic',
      });
    }
    const response = await requestStream({
      url: `${this.baseUrl}/v1/messages`,
      headers: this.headers(),
      body: buildAnthropicBody({
        model: model || this.model,
        system: prompt?.system ?? '',
        user: prompt?.user ?? '',
        maxTokens,
        stream: true,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: 'anthropic',
    });
    let usage = { provider: 'anthropic', model: model || this.model };
    for await (const event of readSseJson(response)) {
      if (event.type === 'message_start') {
        usage = {
          ...usage,
          model: event.message?.model ?? usage.model,
          inputTokens: event.message?.usage?.input_tokens,
          outputTokens: event.message?.usage?.output_tokens,
        };
      } else if (event.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta' && event.delta.text) {
          yield { delta: event.delta.text };
        }
      } else if (event.type === 'message_delta') {
        usage = {
          ...usage,
          outputTokens: event.usage?.output_tokens ?? usage.outputTokens,
        };
        if (event.delta?.stop_reason === 'refusal') {
          throw new ProviderHttpError('PROVIDER_REFUSAL', 'Claude 拒绝了请求。', {
            provider: 'anthropic',
          });
        }
      } else if (event.type === 'error') {
        throw new ProviderHttpError(
          'PROVIDER_API',
          `Anthropic 流错误：${event.error?.message ?? 'unknown'}`,
          { provider: 'anthropic' },
        );
      }
    }
    yield { delta: '', usage };
  }
}

export function createAnthropicTransport(options) {
  return new AnthropicTransport(options);
}
