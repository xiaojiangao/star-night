/**
 * M5.3-A: provider tool-call normalization.
 *
 * This module only translates between the Runtime's normalized conversation
 * and each provider's wire format. It never executes a tool and never decides
 * whether a tool call is allowed; ToolRuntime owns execution and permissions.
 */

import { ProviderHttpError } from './http.js';

export class ToolAdapterError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ToolAdapterError';
    this.code = code;
    Object.assign(this, details);
  }
}

const WIRE_TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export function toWireToolName(name) {
  return String(name).replace(/\./g, '_');
}

/**
 * Canonical tool names use dots (`file.read`), but Anthropic/OpenAI/DeepSeek
 * only accept [a-zA-Z0-9_-]. Translate at the wire edge and keep the canonical
 * name inside the Runtime.
 */
export function createToolNameMap(tools = []) {
  const toWire = new Map();
  const fromWire = new Map();
  for (const tool of tools) {
    const wire = toWireToolName(tool.name);
    if (!WIRE_TOOL_NAME.test(wire)) {
      throw new ToolAdapterError(
        'TOOL_NAME_INVALID',
        `工具名无法映射为 Provider 合法名称：${tool.name}`,
        { name: tool.name, wire },
      );
    }
    const previous = fromWire.get(wire);
    if (previous && previous !== tool.name) {
      throw new ToolAdapterError(
        'TOOL_NAME_COLLISION',
        `工具名映射冲突：${previous} 与 ${tool.name} 都映射为 ${wire}`,
        { first: previous, second: tool.name, wire },
      );
    }
    toWire.set(tool.name, wire);
    fromWire.set(wire, tool.name);
  }
  return { toWire, fromWire };
}

function encodeMessageToolNames(messages, map) {
  return (messages ?? []).map((message) => {
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) {
      return {
        ...message,
        toolCalls: message.toolCalls.map((call) => ({
          ...call,
          name: map.toWire.get(call.name) ?? toWireToolName(call.name),
        })),
      };
    }
    if (message.role === 'tool' && Array.isArray(message.results)) {
      return {
        ...message,
        results: message.results.map((result) => ({
          ...result,
          tool: result.tool
            ? (map.toWire.get(result.tool) ?? toWireToolName(result.tool))
            : result.tool,
        })),
      };
    }
    return message;
  });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ error: 'unserializable tool result' });
  }
}

function parseArguments(value, { provider, callId = null } = {}) {
  if (value == null) return {};
  if (isPlainObject(value)) return value;
  if (typeof value === 'string') {
    if (!value.trim()) return {};
    try {
      const parsed = JSON.parse(value);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // Fall through to the explicit error below.
    }
  }
  throw new ToolAdapterError(
    'TOOL_CALL_ARGUMENTS',
    `${provider} 工具调用参数不是 JSON 对象。`,
    { provider, callId },
  );
}

function normalizeStopReason(reason, toolCalls) {
  if (toolCalls.length) return 'tool_use';
  if (reason === 'max_tokens' || reason === 'length') return 'max_tokens';
  if (reason === 'refusal' || reason === 'content_filter') return 'refusal';
  return 'end';
}

/**
 * Convert registry definitions into the minimal, model-visible shape. Handler
 * bindings, capabilities, timeouts and approval policy stay inside the host.
 */
export function toolDefinitionsForModel(registry, { names = null, filter = null } = {}) {
  if (!registry || typeof registry.list !== 'function') {
    throw new Error('toolDefinitionsForModel 需要 ToolRegistry。');
  }
  const wanted = names ? new Set(names) : null;
  return registry.list({ enabledOnly: true })
    .filter((definition) => !wanted || wanted.has(definition.name))
    .filter((definition) => (typeof filter === 'function' ? filter(definition) : true))
    .map((definition) => ({
      name: definition.name,
      description: definition.description,
      inputSchema: structuredClone(definition.inputSchema),
    }));
}

export function toolResultPayload(result) {
  return {
    callId: result?.callId ?? null,
    toolCallId: result?.toolCallId ?? result?.callId ?? null,
    tool: result?.tool ?? null,
    status: result?.status ?? 'failed',
    summary: result?.summary ?? '',
    data: result?.data ?? null,
    error: result?.error ?? null,
  };
}

function normalizeProviderTurn(raw, { provider, nextCallId, usedIds }) {
  if (!isPlainObject(raw)) {
    throw new ToolAdapterError('TOOL_TURN_INVALID', `${provider} 返回了非对象结果。`, { provider });
  }
  if (raw.toolCalls != null && !Array.isArray(raw.toolCalls)) {
    throw new ToolAdapterError('TOOL_TURN_INVALID', `${provider} 的 toolCalls 必须是数组。`, {
      provider,
    });
  }
  const text = typeof raw.text === 'string' ? raw.text : '';
  const sourceCalls = Array.isArray(raw.toolCalls) ? raw.toolCalls : [];
  const toolCalls = sourceCalls.map((call, index) => {
    if (!isPlainObject(call)) {
      throw new ToolAdapterError('TOOL_CALL_INVALID', `${provider} 返回了非法工具调用。`, {
        provider,
        index,
      });
    }
    const name = typeof call.name === 'string' ? call.name.trim() : '';
    if (!name) {
      throw new ToolAdapterError('TOOL_CALL_INVALID', `${provider} 工具调用缺少名称。`, {
        provider,
        index,
      });
    }
    const providerCallId = typeof call.callId === 'string' && call.callId.trim()
      ? call.callId.trim()
      : null;
    let callId = providerCallId;
    let duplicateCallId = false;
    if (!callId || usedIds.has(callId)) {
      duplicateCallId = Boolean(callId && usedIds.has(callId));
      callId = nextCallId();
    }
    usedIds.add(callId);
    return {
      callId,
      providerCallId,
      duplicateCallId,
      name,
      arguments: parseArguments(call.arguments, { provider, callId }),
    };
  });
  return {
    text,
    toolCalls,
    stopReason: normalizeStopReason(raw.stopReason, toolCalls),
    usage: isPlainObject(raw.usage) ? raw.usage : null,
    raw: raw.raw ?? null,
  };
}

/**
 * Wraps a provider that implements generateToolTurn(). The wrapper enforces a
 * stable shape and unique call IDs before the loop touches ToolRuntime.
 */
export function createToolAdapter(provider, { model = null, maxTokens = null } = {}) {
  if (!provider || typeof provider.generateToolTurn !== 'function') {
    return {
      supportsTools: false,
      protocol: 'none',
      async turn() {
        throw new ToolAdapterError(
          'TOOL_PROTOCOL_UNSUPPORTED',
          `Provider ${provider?.name ?? 'unknown'} 不支持工具调用。`,
          { provider: provider?.name ?? null },
        );
      },
    };
  }
  const protocol = provider.toolProtocol ?? 'native';
  const usedIds = new Set();
  let sequence = 0;
  const nextCallId = () => {
    let callId;
    do {
      sequence += 1;
      callId = `call_${sequence}`;
    } while (usedIds.has(callId));
    return callId;
  };
  return {
    supportsTools: true,
    protocol,
    async turn({ system = '', messages = [], tools = [], signal = null } = {}) {
      const nameMap = createToolNameMap(tools);
      const wireTools = tools.map((tool) => ({
        ...tool,
        name: nameMap.toWire.get(tool.name) ?? toWireToolName(tool.name),
      }));
      const wireMessages = encodeMessageToolNames(messages, nameMap);
      const request = {
        system,
        messages: wireMessages,
        tools: wireTools,
        model,
        signal,
      };
      if (maxTokens != null) request.maxTokens = maxTokens;
      const raw = await provider.generateToolTurn(request);
      const turn = normalizeProviderTurn(raw, {
        provider: provider.name ?? protocol,
        nextCallId,
        usedIds,
      });
      return {
        ...turn,
        toolCalls: turn.toolCalls.map((call) => ({
          ...call,
          name: nameMap.fromWire.get(call.name) ?? call.name,
        })),
      };
    },
  };
}

function mergeUserBlocks(messages, blocks) {
  const last = messages[messages.length - 1];
  if (last?.role === 'user' && Array.isArray(last.content)) {
    last.content.push(...blocks);
  } else {
    messages.push({ role: 'user', content: blocks });
  }
}

export function toAnthropicMessages(messages) {
  const result = [];
  for (const message of messages ?? []) {
    if (message.role === 'user') {
      mergeUserBlocks(result, [{ type: 'text', text: String(message.content ?? '') }]);
    } else if (message.role === 'assistant') {
      const content = [];
      if (message.content) content.push({ type: 'text', text: String(message.content) });
      for (const call of message.toolCalls ?? []) {
        content.push({
          type: 'tool_use',
          id: call.callId,
          name: call.name,
          input: call.arguments ?? {},
        });
      }
      if (content.length) result.push({ role: 'assistant', content });
    } else if (message.role === 'tool') {
      const blocks = (message.results ?? []).map((item) => {
        const result = toolResultPayload(item);
        return {
          type: 'tool_result',
          tool_use_id: result.toolCallId ?? result.callId,
          content: asJson(result),
          ...(result.status === 'succeeded' ? {} : { is_error: true }),
        };
      });
      if (blocks.length) mergeUserBlocks(result, blocks);
    }
  }
  return result;
}

export function buildAnthropicToolBody({
  model,
  system = '',
  messages = [],
  tools = [],
  maxTokens = 16000,
} = {}) {
  const body = {
    model,
    max_tokens: maxTokens,
    messages: toAnthropicMessages(messages),
  };
  if (system) body.system = system;
  if (tools.length) {
    body.tools = tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputSchema,
    }));
  }
  return body;
}

export function parseAnthropicToolTurn(data, { provider = 'anthropic' } = {}) {
  if (data?.stop_reason === 'refusal') {
    throw new ProviderHttpError(
      'PROVIDER_REFUSAL',
      `Claude 拒绝了请求：${data.stop_details?.category ?? 'unknown'}`,
      { provider, body: JSON.stringify(data.stop_details ?? {}) },
    );
  }
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const text = blocks
    .filter((block) => block?.type === 'text')
    .map((block) => block.text ?? '')
    .join('');
  const toolCalls = blocks
    .filter((block) => block?.type === 'tool_use')
    .map((block) => ({
      callId: block.id,
      name: block.name,
      arguments: block.input,
    }));
  return {
    text,
    toolCalls,
    stopReason: normalizeStopReason(data?.stop_reason, toolCalls),
    usage: {
      provider,
      model: data?.model,
      inputTokens: data?.usage?.input_tokens,
      outputTokens: data?.usage?.output_tokens,
      cacheReadTokens: data?.usage?.cache_read_input_tokens,
      cacheWriteTokens: data?.usage?.cache_creation_input_tokens,
    },
    raw: data,
  };
}

export function toOpenAIMessages(messages, { system = '' } = {}) {
  const result = [];
  if (system) result.push({ role: 'system', content: String(system) });
  for (const message of messages ?? []) {
    if (message.role === 'user') {
      result.push({ role: 'user', content: String(message.content ?? '') });
    } else if (message.role === 'assistant') {
      const calls = message.toolCalls ?? [];
      result.push({
        role: 'assistant',
        content: message.content ? String(message.content) : null,
        ...(calls.length
          ? {
            tool_calls: calls.map((call) => ({
              id: call.callId,
              type: 'function',
              function: {
                name: call.name,
                arguments: JSON.stringify(call.arguments ?? {}),
              },
            })),
          }
          : {}),
      });
    } else if (message.role === 'tool') {
      for (const item of message.results ?? []) {
        const payload = toolResultPayload(item);
        result.push({
          role: 'tool',
          tool_call_id: payload.toolCallId ?? payload.callId,
          content: asJson(payload),
        });
      }
    }
  }
  return result;
}

export function buildOpenAIToolBody({
  model,
  system = '',
  messages = [],
  tools = [],
  maxTokens = 8000,
} = {}) {
  const body = {
    model,
    messages: toOpenAIMessages(messages, { system }),
    max_tokens: maxTokens,
  };
  if (tools.length) {
    body.tools = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }
  return body;
}

export function parseOpenAIToolTurn(data, { provider = 'openai' } = {}) {
  const choice = data?.choices?.[0];
  const message = choice?.message ?? {};
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return {
    text: typeof message.content === 'string' ? message.content : '',
    toolCalls: toolCalls.map((call) => ({
      callId: call.id,
      name: call.function?.name,
      arguments: parseArguments(call.function?.arguments, {
        provider,
        callId: call.id ?? null,
      }),
    })),
    stopReason: normalizeStopReason(choice?.finish_reason, toolCalls),
    usage: {
      provider,
      model: data?.model,
      inputTokens: data?.usage?.prompt_tokens,
      outputTokens: data?.usage?.completion_tokens,
    },
    raw: data,
  };
}

export function toOllamaMessages(messages, { system = '' } = {}) {
  const result = [];
  if (system) result.push({ role: 'system', content: String(system) });
  for (const message of messages ?? []) {
    if (message.role === 'user') {
      result.push({ role: 'user', content: String(message.content ?? '') });
    } else if (message.role === 'assistant') {
      const calls = message.toolCalls ?? [];
      result.push({
        role: 'assistant',
        content: message.content ? String(message.content) : '',
        ...(calls.length
          ? {
            tool_calls: calls.map((call) => ({
              function: { name: call.name, arguments: call.arguments ?? {} },
            })),
          }
          : {}),
      });
    } else if (message.role === 'tool') {
      for (const item of message.results ?? []) {
        const payload = toolResultPayload(item);
        result.push({
          role: 'tool',
          content: asJson(payload),
          tool_name: payload.tool,
        });
      }
    }
  }
  return result;
}

export function buildOllamaToolBody({
  model,
  system = '',
  messages = [],
  tools = [],
  maxTokens = 8000,
} = {}) {
  const body = {
    model,
    stream: false,
    messages: toOllamaMessages(messages, { system }),
    options: { temperature: 0.1, num_ctx: 8192 },
  };
  if (tools.length) {
    body.tools = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }
  if (maxTokens) body.options.num_predict = maxTokens;
  return body;
}

export function parseOllamaToolTurn(data, { provider = 'ollama' } = {}) {
  const message = data?.message ?? {};
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return {
    text: typeof message.content === 'string' ? message.content : '',
    toolCalls: calls.map((call) => ({
      callId: call.id,
      name: call.function?.name,
      arguments: parseArguments(call.function?.arguments, { provider }),
    })),
    stopReason: normalizeStopReason(data?.done_reason, calls),
    usage: {
      provider,
      model: data?.model,
      inputTokens: data?.prompt_eval_count,
      outputTokens: data?.eval_count,
    },
    raw: data,
  };
}
