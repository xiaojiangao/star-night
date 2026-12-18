import {
  ProviderHttpError,
  readSseJson,
  requestJson,
  requestStream,
} from './http.js';
import {
  buildOpenAIToolBody,
  parseOpenAIToolTurn,
} from './tool-adapter.js';

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export function buildOpenAIBody({
  model = DEFAULT_OPENAI_MODEL,
  system = '',
  user = '',
  maxTokens = 8000,
  stream = false,
} = {}) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: String(system) });
  messages.push({ role: 'user', content: String(user ?? '') });
  return {
    model,
    messages,
    max_tokens: maxTokens,
    stream: Boolean(stream),
  };
}

export function parseOpenAIResponse(data) {
  const choice = data?.choices?.[0];
  const text = choice?.message?.content ?? '';
  if (!text.trim()) {
    const finishReason = String(choice?.finish_reason ?? 'unknown');
    const model = String(data?.model ?? 'unknown');
    const completionTokens = Number(data?.usage?.completion_tokens ?? 0);
    throw new ProviderHttpError(
      'PROVIDER_EMPTY',
      `OpenAI 兼容接口返回了空回答（model=${model}, finish_reason=${finishReason}, completion_tokens=${completionTokens}）。`,
      { provider: 'openai' },
    );
  }
  return {
    text,
    usage: {
      provider: 'openai',
      model: data.model,
      inputTokens: data.usage?.prompt_tokens,
      outputTokens: data.usage?.completion_tokens,
    },
    raw: data,
  };
}

/**
 * OpenAI-compatible transport. Works with OpenAI, vLLM, LM Studio, Ollama's
 * `/v1` endpoint, etc. No SDK dependency; the wire mapping stays isolated so a
 * future protocol change does not touch AgentRuntime.
 */
export class OpenAICompatibleTransport {
  constructor({
    apiKey = process.env.OPENAI_API_KEY || '',
    baseUrl = process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL,
    model = process.env.STARTNIGHT_OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
    timeoutMs = 180_000,
    maxTokens = 8000,
    fetchImpl = fetch,
    providerName = 'openai',
  } = {}) {
    this.apiKey = apiKey;
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.maxTokens = maxTokens;
    this.fetchImpl = fetchImpl;
    this.name = providerName;
  }

  headers() {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {};
  }

  async generate({ prompt, model, maxTokens = this.maxTokens, signal = null } = {}) {
    const data = await requestJson({
      url: `${this.baseUrl}/chat/completions`,
      headers: this.headers(),
      body: buildOpenAIBody({
        model: model || this.model,
        system: prompt?.system ?? '',
        user: prompt?.user ?? '',
        maxTokens,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: this.name,
    });
    const parsed = parseOpenAIResponse(data);
    return { ...parsed, usage: { ...parsed.usage, provider: this.name } };
  }

  async generateToolTurn({
    system = '',
    messages = [],
    tools = [],
    model,
    maxTokens = this.maxTokens,
    signal = null,
  } = {}) {
    const limit = maxTokens ?? this.maxTokens;
    const data = await requestJson({
      url: `${this.baseUrl}/chat/completions`,
      headers: this.headers(),
      body: buildOpenAIToolBody({
        model: model || this.model,
        system,
        messages,
        tools,
        maxTokens: limit,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: this.name,
    });
    return parseOpenAIToolTurn(data, { provider: this.name });
  }

  async *generateStream({ prompt, model, maxTokens = this.maxTokens, signal = null } = {}) {
    const response = await requestStream({
      url: `${this.baseUrl}/chat/completions`,
      headers: this.headers(),
      body: buildOpenAIBody({
        model: model || this.model,
        system: prompt?.system ?? '',
        user: prompt?.user ?? '',
        maxTokens,
        stream: true,
      }),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      signal,
      provider: this.name,
    });
    let usage = { provider: this.name, model: model || this.model };
    for await (const event of readSseJson(response)) {
      const choice = event.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) yield { delta };
      if (event.usage) {
        usage = {
          ...usage,
          inputTokens: event.usage.prompt_tokens,
          outputTokens: event.usage.completion_tokens,
        };
      }
      if (choice?.finish_reason) {
        usage = { ...usage, finishReason: choice.finish_reason };
      }
    }
    yield { delta: '', usage };
  }
}

export function createOpenAICompatibleTransport(options) {
  return new OpenAICompatibleTransport(options);
}
