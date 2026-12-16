import { buildPrompt } from './prompt.js';
import { AnthropicTransport } from './providers/anthropic.js';
import { OpenAICompatibleTransport } from './providers/openai.js';
import { buildOllamaToolBody, parseOllamaToolTurn } from './providers/tool-adapter.js';

const DEFAULT_OLLAMA = 'http://127.0.0.1:11434';
const DEFAULT_MODEL = 'qwen3:30b-a3b';

/**
 * OLLAMA_HOST is a bind address on some Windows installs (e.g. 0.0.0.0 with
 * no port). Normalize it into a client URL: add the scheme and default port,
 * and connect to loopback instead of the wildcard address.
 */
function normalizeBaseUrl(value) {
  const raw = String(value || DEFAULT_OLLAMA).trim().replace(/\/+$/, '');
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  const url = new URL(withScheme);
  if (url.hostname === '0.0.0.0' || url.hostname === '::' || url.hostname === '[::]') {
    url.hostname = '127.0.0.1';
  }
  if (!url.port) url.port = '11434';
  url.pathname = '';
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

/**
 * Deterministic offline provider. It does not "understand" the question; it
 * quotes the top evidence so the indexing → citation → verification → trace
 * loop can be exercised without a model server.
 */
export class MockProvider {
  constructor({ name = 'mock' } = {}) {
    this.name = name;
  }

  async generate({ evidence }) {
    if (!evidence.length) {
      return { text: '未找到：当前项目中没有与问题匹配的资料。', usage: { provider: 'mock' } };
    }
    const picked = [];
    const seenFiles = new Set();
    for (const item of evidence) {
      if (seenFiles.has(item.file)) continue;
      seenFiles.add(item.file);
      picked.push(item);
      if (picked.length >= 3) break;
    }
    if (!picked.length) picked.push(evidence[0]);
    return {
      text: [
        '根据检索到的资料：',
        ...picked.map((item) => `${item.quote} [${item.evidenceId}]`),
        '',
        '（当前为离线 Mock 模型，只展示索引、引用与验证链路；接入 Ollama 后由真实模型归纳回答。）',
      ].join('\n'),
      usage: { provider: 'mock' },
    };
  }

  async *generateStream(options) {
    const { signal } = options;
    const { text, usage } = await this.generate(options);
    const chars = Array.from(text);
    let buffer = '';
    for (let index = 0; index < chars.length; index += 1) {
      if (signal?.aborted) {
        const error = new Error('已停止生成');
        error.name = 'AbortError';
        throw error;
      }
      buffer += chars[index];
      if (buffer.length >= 8 || index === chars.length - 1) {
        yield { delta: buffer };
        buffer = '';
        await new Promise((resolve) => setTimeout(resolve, 4));
      }
    }
    yield { delta: '', usage };
  }
}

/**
 * Deterministic tool-call provider for M5.3 tests. Each script entry is either
 * a turn object or a function receiving { messages, tools, turnIndex }.
 * It never executes tools; the loop must send results through ToolRuntime.
 */
export class MockToolProvider {
  constructor({ name = 'mock-tools', script = [], finalText = '（Mock 工具循环结束）' } = {}) {
    this.name = name;
    this.toolProtocol = 'mock';
    this.script = Array.isArray(script) ? script : [];
    this.finalText = finalText;
    this.turnIndex = 0;
  }

  async generateToolTurn({ system = '', messages = [], tools = [] } = {}) {
    this.lastSystem = system;
    const index = this.turnIndex;
    this.turnIndex += 1;
    const spec = index < this.script.length
      ? this.script[index]
      : { text: this.finalText };
    const turn = typeof spec === 'function'
      ? spec({ system, messages, tools, turnIndex: index })
      : spec;
    if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
      throw new Error('MockToolProvider 的脚本必须返回工具回合对象。');
    }
    const toolCalls = Array.isArray(turn.toolCalls) ? turn.toolCalls : [];
    return {
      text: typeof turn.text === 'string' ? turn.text : '',
      toolCalls,
      stopReason: turn.stopReason ?? (toolCalls.length ? 'tool_use' : 'end'),
      usage: turn.usage ?? { provider: this.name },
      raw: null,
    };
  }
}

export class OllamaProvider {
  constructor({
    baseUrl = process.env.OLLAMA_HOST || DEFAULT_OLLAMA,
    model = process.env.STARTNIGHT_MODEL || DEFAULT_MODEL,
    timeoutMs = 180000,
  } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.model = model;
    this.timeoutMs = timeoutMs;
    this.name = 'ollama';
    this.toolProtocol = 'ollama';
  }

  async generateToolTurn({
    system = '',
    messages = [],
    tools = [],
    model,
    maxTokens = null,
    signal = null,
  } = {}) {
    const targetModel = model || this.model;
    let response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(buildOllamaToolBody({
          model: targetModel,
          system,
          messages,
          tools,
          maxTokens,
        })),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
          : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const hint = err.name === 'TimeoutError'
        ? `请求超过 ${Math.round(this.timeoutMs / 1000)} 秒`
        : err.message;
      throw new Error(
        `无法连接 Ollama（${this.baseUrl}）：${hint}。请确认已运行 ollama serve 并已拉取 ${targetModel}，或改用 --mock。`,
      );
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Ollama 返回 HTTP ${response.status}：${body.slice(0, 500)}`);
    }
    const data = await response.json();
    if (data.error) throw new Error(`Ollama 错误：${data.error}`);
    return parseOllamaToolTurn(data);
  }

  async generate({ question, evidence, model, prompt, signal = null }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    const targetModel = model || this.model;

    let response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: targetModel,
          stream: false,
          messages: [
            { role: 'system', content: built.system },
            { role: 'user', content: built.user },
          ],
          options: {
            temperature: 0.1,
            num_ctx: 8192,
          },
          keep_alive: '5m',
        }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
          : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const hint = err.name === 'TimeoutError'
        ? `请求超过 ${Math.round(this.timeoutMs / 1000)} 秒`
        : err.message;
      throw new Error(
        `无法连接 Ollama（${this.baseUrl}）：${hint}。请确认已运行 ollama serve 并已拉取 ${targetModel}，或改用 --mock。`,
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Ollama 返回 HTTP ${response.status}：${body.slice(0, 500)}`);
    }

    const data = await response.json();
    if (data.error) throw new Error(`Ollama 错误：${data.error}`);
    const text = data.message?.content ?? '';
    if (!text.trim()) {
      throw new Error('Ollama 返回了空回答。');
    }

    return {
      text,
      usage: {
        provider: 'ollama',
        model: data.model ?? targetModel,
        promptEvalCount: data.prompt_eval_count,
        evalCount: data.eval_count,
        totalDuration: data.total_duration,
      },
      raw: data,
    };
  }

  async *generateStream({ question, evidence, model, prompt, signal }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    const targetModel = model || this.model;

    let response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: targetModel,
          stream: true,
          messages: [
            { role: 'system', content: built.system },
            { role: 'user', content: built.user },
          ],
          options: {
            temperature: 0.1,
            num_ctx: 8192,
          },
          keep_alive: '5m',
        }),
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])
          : AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const hint = err.name === 'TimeoutError'
        ? `请求超过 ${Math.round(this.timeoutMs / 1000)} 秒`
        : err.message;
      throw new Error(
        `无法连接 Ollama（${this.baseUrl}）：${hint}。请确认已运行 ollama serve 并已拉取 ${targetModel}，或改用 --mock。`,
      );
    }

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Ollama 返回 HTTP ${response.status}：${body.slice(0, 500)}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let usage = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        let data;
        try {
          data = JSON.parse(line);
        } catch {
          continue;
        }
        if (data.error) throw new Error(`Ollama 错误：${data.error}`);
        if (data.message?.content) yield { delta: data.message.content };
        if (data.done) {
          usage = {
            provider: 'ollama',
            model: data.model ?? targetModel,
            promptEvalCount: data.prompt_eval_count,
            evalCount: data.eval_count,
            totalDuration: data.total_duration,
          };
        }
      }
    }

    if (usage) yield { delta: '', usage };
  }
}

export class AnthropicProvider {
  constructor(options = {}) {
    this.transport = new AnthropicTransport(options);
    this.name = 'anthropic';
    this.toolProtocol = 'anthropic';
    this.model = this.transport.model;
  }

  async generate({ question, evidence, model, prompt, signal, responseFormat = null }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    return this.transport.generate({ prompt: built, model, signal, responseFormat });
  }

  async generateToolTurn(options) {
    return this.transport.generateToolTurn(options);
  }

  async *generateStream({ question, evidence, model, prompt, signal }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    yield* this.transport.generateStream({ prompt: built, model, signal });
  }
}

export class OpenAICompatibleProvider {
  constructor({ providerName = 'openai', ...options } = {}) {
    this.transport = new OpenAICompatibleTransport({ providerName, ...options });
    this.name = providerName;
    this.toolProtocol = 'openai';
    this.model = this.transport.model;
  }

  async generate({ question, evidence, model, prompt, signal, responseFormat = null }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    return this.transport.generate({ prompt: built, model, signal, responseFormat });
  }

  async generateToolTurn(options) {
    return this.transport.generateToolTurn(options);
  }

  async *generateStream({ question, evidence, model, prompt, signal }) {
    const built = prompt ?? buildPrompt({ question, evidence });
    yield* this.transport.generateStream({ prompt: built, model, signal });
  }
}

export function createProvider({
  provider = 'ollama',
  baseUrl,
  model,
  timeoutMs,
  apiKey,
  authToken,
  fetchImpl,
  maxTokens,
} = {}) {
  if (provider === 'mock') return new MockProvider();
  if (provider === 'mock-tools') return new MockToolProvider();
  if (provider === 'ollama') {
    return new OllamaProvider({ baseUrl, model, timeoutMs });
  }
  if (provider === 'anthropic') {
    return new AnthropicProvider({
      baseUrl, model, timeoutMs, apiKey, authToken, fetchImpl, maxTokens,
    });
  }
  if (provider === 'openai') {
    return new OpenAICompatibleProvider({
      baseUrl, model, timeoutMs, apiKey, authToken, fetchImpl, maxTokens,
    });
  }
  if (provider === 'deepseek') {
    return new OpenAICompatibleProvider({
      providerName: 'deepseek',
      baseUrl: baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com',
      apiKey: apiKey || process.env.DEEPSEEK_API_KEY || '',
      model: model || process.env.STARTNIGHT_DEEPSEEK_MODEL || 'deepseek-flash',
      timeoutMs,
      fetchImpl,
      maxTokens,
    });
  }
  throw new Error(`未知的 provider：${provider}（支持 mock / ollama / anthropic / openai / deepseek）`);
}

export async function listOllamaModels({ baseUrl = process.env.OLLAMA_HOST || DEFAULT_OLLAMA } = {}) {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/api/tags`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
  const data = await response.json();
  return (data.models ?? []).map((item) => item.name);
}
