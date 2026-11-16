import { createHash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
} from 'node:fs';

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function bigintOrNull(value) {
  if (value == null) return null;
  const text = String(value);
  return text === '0' ? null : text;
}

/**
 * File object identity, separate from path and content hash.
 *
 * On Windows we use the file index exposed by libuv; on POSIX dev+inode.
 * When the platform/filesystem cannot provide a stable identity we fall back to
 * `hash-only` and never claim "same file object".
 */
export function identityFromStat(stat, { contentHash, path = null, capturedAt = Date.now() } = {}) {
  const volumeId = bigintOrNull(stat.dev);
  const fileId = bigintOrNull(stat.ino);
  const strong = Boolean(volumeId && fileId);
  return {
    scheme: strong
      ? (process.platform === 'win32' ? 'win-volume-fileindex' : 'posix-dev-ino')
      : 'hash-only',
    path,
    volumeId: strong ? volumeId : null,
    fileId: strong ? fileId : null,
    contentHash: contentHash ?? null,
    size: Number(stat.size ?? 0),
    capturedAt,
  };
}

/**
 * Capture identity from an already-open handle. If `contentHash` is omitted the
 * content is read from the same handle; this is the only supported way to bind
 * identity and content to the same object.
 */
export function captureFileIdentityFromHandle(fd, {
  contentHash = null,
  path = null,
  capturedAt = Date.now(),
} = {}) {
  const stat = fstatSync(fd, { bigint: true });
  const hash = contentHash ?? sha256(readFileSync(fd));
  return identityFromStat(stat, { contentHash: hash, path, capturedAt });
}

export function captureFileIdentity(absolutePath, {
  contentHash = null,
  capturedAt = Date.now(),
} = {}) {
  const fd = openSync(absolutePath, 'r');
  try {
    return captureFileIdentityFromHandle(fd, {
      contentHash,
      path: absolutePath,
      capturedAt,
    });
  } finally {
    closeSync(fd);
  }
}

export function identityHash(identity) {
  if (!identity) return null;
  return sha256(JSON.stringify({
    scheme: identity.scheme,
    volumeId: identity.volumeId ?? null,
    fileId: identity.fileId ?? null,
    contentHash: identity.contentHash ?? null,
  }));
}

export function identityFromRow(row, prefix = 'base') {
  if (!row) return null;
  const scheme = row[`${prefix}_identity_scheme`];
  if (!scheme) return null;
  return {
    scheme,
    volumeId: row[`${prefix}_volume_id`] ?? null,
    fileId: row[`${prefix}_file_id`] ?? null,
    contentHash: row[`${prefix}_content_hash`] ?? null,
    path: null,
    size: null,
    capturedAt: null,
  };
}

/**
 * Compare two identities.
 * - `strong: true` means both sides have a stable file object identity.
 * - `hash-only` compares content only and never claims "same file object".
 */
export function compareFileIdentity(expected, actual) {
  if (!expected || !actual) {
    return { match: false, strong: false, reason: 'missing-identity' };
  }
  const expectedHashOnly = expected.scheme === 'hash-only' || !expected.volumeId || !expected.fileId;
  const actualHashOnly = actual.scheme === 'hash-only' || !actual.volumeId || !actual.fileId;
  const contentSame = expected.contentHash != null
    && actual.contentHash != null
    && expected.contentHash === actual.contentHash;
  if (expectedHashOnly || actualHashOnly) {
    return {
      match: contentSame,
      strong: false,
      reason: contentSame ? 'hash-only-content-match' : 'content-mismatch',
    };
  }
  const sameObject = expected.scheme === actual.scheme
    && expected.volumeId === actual.volumeId
    && expected.fileId === actual.fileId;
  return {
    match: sameObject && contentSame,
    strong: true,
    reason: sameObject
      ? (contentSame ? 'same-object' : 'content-mismatch')
      : 'file-object-changed',
  };
}

export function identitySupportOf(identity) {
  if (!identity) return null;
  return identity.scheme === 'hash-only' ? 'hash-only' : 'strong';
}
