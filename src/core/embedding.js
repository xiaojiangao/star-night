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
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function bufferToVector(buffer) {
  if (!buffer) return null;
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.byteLength !== EMBEDDING_DIM * 4) return null;
  return new Float32Array(bytes.buffer, bytes.byteOffset, EMBEDDING_DIM);
}

export function cosineSimilarity(a, b) {
  if (!a || !b) return 0;
  let dot = 0;
  for (let i = 0; i < EMBEDDING_DIM; i += 1) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}
