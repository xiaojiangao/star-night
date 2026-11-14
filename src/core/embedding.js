import { tokenize } from './text.js';

export const EMBEDDING_MODEL = 'local-hash-v1';
export const EMBEDDING_DIM = 384;

function hashToken(token) {
  // FNV-1a 32-bit, deterministic across runs and machines.
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Local, dependency-free embeddings. Character bigrams give CJK text useful
 * overlap without a network call; Latin words contribute whole tokens. This is
 * deliberately a lexical vector, not a semantic model: it is a hybrid-ranking
 * signal beside BM25, and it can be replaced by bge-m3 later without changing
 * the storage contract.
 */
export function embedText(input) {
  const vector = new Float32Array(EMBEDDING_DIM);
  const tokens = tokenize(input);
  const counts = new Map();
  for (const token of tokens) {
    if (!token) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  for (const [token, count] of counts) {
    const weight = 1 + Math.log(count);
    const hash = hashToken(token);
    const index = hash % EMBEDDING_DIM;
    const sign = (hash & 0x80000000) ? -1 : 1;
    vector[index] += sign * weight;
  }
  let norm = 0;
  for (let i = 0; i < vector.length; i += 1) norm += vector[i] * vector[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
  }
  return vector;
}

export function vectorToBuffer(vector) {
  const values = vector instanceof Float32Array ? vector : Float32Array.from(vector ?? []);
  return Buffer.from(values.buffer, values.byteOffset, values.byteLength);
}

export function bufferToVector(buffer, dim = EMBEDDING_DIM) {
  if (!buffer) return null;
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.byteLength !== dim * 4) return null;
  return new Float32Array(bytes.buffer, bytes.byteOffset, dim);
}

export function cosineSimilarity(a, b) {
  if (!a || !b) return 0;
  const length = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < length; i += 1) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

function normalize(vector) {
  const values = Float32Array.from(vector ?? []);
  let norm = 0;
  for (let i = 0; i < values.length; i += 1) norm += values[i] * values[i];
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < values.length; i += 1) values[i] /= norm;
  return values;
}

/**
 * Pluggable embedder. The hash model stays the zero-network default; local
 * Ollama (bge-m3) or an OpenAI-compatible `/embeddings` endpoint can be
 * enabled without changing the retrieval contract or stored schema.
 */
export function createEmbedder({
  provider = process.env.STARTNIGHT_EMBEDDING || 'hash',
  model = process.env.STARTNIGHT_EMBEDDING_MODEL || '',
  baseUrl = process.env.STARTNIGHT_EMBEDDING_BASE_URL || '',
  apiKey = process.env.STARTNIGHT_EMBEDDING_API_KEY || '',
  fetchImpl = fetch,
  batchSize = 32,
} = {}) {
  if (provider === 'hash') {
    return {
      provider: 'hash',
      model: EMBEDDING_MODEL,
      dim: EMBEDDING_DIM,
      batchSize,
      async embedMany(texts) {
        return texts.map((text) => embedText(text));
      },
    };
  }
  if (provider === 'ollama') {
    const targetModel = model || 'bge-m3';
    const base = (baseUrl || process.env.OLLAMA_HOST || 'http://127.0.0.1:11434')
      .replace(/\/+$/, '');
    return {
      provider: 'ollama',
      model: `ollama:${targetModel}`,
      dim: null,
      batchSize,
      async embedMany(texts) {
        const response = await fetchImpl(`${base}/api/embed`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: targetModel, input: texts }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) throw new Error(`Ollama embed HTTP ${response.status}`);
        const data = await response.json();
        const vectors = data.embeddings ?? [];
        return vectors.map((vector) => normalize(vector));
      },
    };
  }
  if (provider === 'openai') {
    const targetModel = model || 'text-embedding-3-small';
    const base = (baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1')
      .replace(/\/+$/, '');
    return {
      provider: 'openai',
      model: `openai:${targetModel}`,
      dim: null,
      batchSize,
      async embedMany(texts) {
        const response = await fetchImpl(`${base}/embeddings`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({ model: targetModel, input: texts }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) throw new Error(`Embedding HTTP ${response.status}`);
        const data = await response.json();
        return (data.data ?? []).map((item) => normalize(item.embedding));
      },
    };
  }
  throw new Error(`未知 embedding provider：${provider}`);
}
