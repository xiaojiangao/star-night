export class ProviderHttpError extends Error {
  constructor(code, message, { status = null, body = '', provider = null } = {}) {
    super(message);
    this.name = 'ProviderHttpError';
    this.code = code;
    this.status = status;
    this.body = body;
    this.provider = provider;
  }
}

export function combineSignals(signal, timeoutMs) {
  const signals = [];
  if (signal) signals.push(signal);
  if (timeoutMs) signals.push(AbortSignal.timeout(timeoutMs));
  if (!signals.length) return undefined;
  if (signals.length === 1) return signals[0];
  return AbortSignal.any(signals);
}

function mapStatus(status, provider, body) {
  if (status === 401 || status === 403) {
    return 'PROVIDER_AUTH';
  }
  if (status === 429) return 'PROVIDER_RATE_LIMIT';
  if (status >= 500) return 'PROVIDER_SERVER';
  if (status === 404) return 'PROVIDER_NOT_FOUND';
  return 'PROVIDER_API';
}

export async function requestJson({
  url,
  headers = {},
  body,
  fetchImpl = fetch,
  timeoutMs = 120_000,
  signal = null,
  provider = 'provider',
}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: combineSignals(signal, timeoutMs),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ProviderHttpError(
      'PROVIDER_UNREACHABLE',
      `无法连接 ${provider}：${err.message}`,
      { provider },
    );
  }
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new ProviderHttpError(
      mapStatus(response.status, provider, text),
      `${provider} 返回 HTTP ${response.status}：${text.slice(0, 500)}`,
      { status: response.status, body: text, provider },
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderHttpError('PROVIDER_BAD_JSON', `${provider} 返回了非 JSON 响应。`, {
      status: response.status,
      body: text,
      provider,
    });
  }
}

export async function requestStream({
  url,
  headers = {},
  body,
  fetchImpl = fetch,
  timeoutMs = 180_000,
  signal = null,
  provider = 'provider',
}) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: combineSignals(signal, timeoutMs),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ProviderHttpError(
      'PROVIDER_UNREACHABLE',
      `无法连接 ${provider}：${err.message}`,
      { provider },
    );
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new ProviderHttpError(
      mapStatus(response.status, provider, text),
      `${provider} 返回 HTTP ${response.status}：${text.slice(0, 500)}`,
      { status: response.status, body: text, provider },
    );
  }
  return response;
}

/** Parse Server-Sent Events into JSON `data:` payloads. */
export async function* readSseJson(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      const dataLines = event.split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim());
      if (!dataLines.length) continue;
      const data = dataLines.join('\n');
      if (data === '[DONE]') return;
      try {
        yield JSON.parse(data);
      } catch {
        // Ignore keep-alive / non-JSON event payloads.
      }
    }
  }
}
