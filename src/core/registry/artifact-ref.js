/**
 * Immutable Content-Addressable Artifact Reference (CAS)
 *
 * Implements control-plane / data-plane separation: registry entries,
 * contract sessions, and coordinator tasks exchange lightweight references
 * carrying a SHA-256 digest instead of embedding large file payloads.
 */

import crypto from 'node:crypto';

export function sha256Hex(input) {
  const hash = crypto.createHash('sha256');
  if (typeof input === 'string' || Buffer.isBuffer(input) || input instanceof Uint8Array) {
    hash.update(input);
  } else {
    hash.update(canonicalJson(input));
  }
  return hash.digest('hex');
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Creates a frozen, immutable artifact reference.
 * @param {object} params
 * @param {string} params.uri - Location URI (e.g. file://, s3://, https://, node://worker-1/...)
 * @param {string|Buffer|Uint8Array|object} [params.content] - Optional content to compute sha256 & byte size
 * @param {string} [params.sha256] - Precomputed sha256 hex digest if content is remote
 * @param {number} [params.sizeBytes]
 * @param {string} [params.mediaType]
 * @param {string} [params.name]
 */
export function createArtifactRef({ uri, content, sha256, sizeBytes, mediaType = 'application/octet-stream', name }) {
  if (!uri || typeof uri !== 'string') {
    throw new TypeError('ArtifactRef requires a non-empty uri');
  }

  let computedHash = sha256;
  let computedSize = sizeBytes;

  if (content !== undefined) {
    const buf =
      Buffer.isBuffer(content) || content instanceof Uint8Array
        ? content
        : Buffer.from(typeof content === 'string' ? content : canonicalJson(content), 'utf8');
    computedHash = sha256Hex(buf);
    computedSize = buf.byteLength;
  }

  if (!computedHash || !/^[a-f0-9]{64}$/i.test(computedHash)) {
    throw new TypeError('ArtifactRef requires a valid 64-char sha256 hex digest (or content)');
  }

  return Object.freeze({
    uri,
    sha256: computedHash.toLowerCase(),
    sizeBytes: Number.isFinite(computedSize) ? computedSize : 0,
    mediaType,
    name: name ?? null,
    createdAt: Date.now(),
    immutable: true,
  });
}

export function verifyArtifactHash(artifactRef, content) {
  if (!artifactRef?.sha256) {
    return { ok: false, reason: 'missing_expected_hash' };
  }
  const actual = sha256Hex(content).toLowerCase();
  const expected = String(artifactRef.sha256).toLowerCase();
  return {
    ok: actual === expected,
    expected,
    actual,
    reason: actual === expected ? 'match' : 'hash_mismatch',
  };
}

export function createContractDigest(contractSchema) {
  return `sha256:${sha256Hex(contractSchema)}`;
}
