import { closeSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

const UNSUPPORTED_OFFICE_BINARY = new Set([
  '.ppt', '.pptm', '.pps', '.ppsx', '.pot', '.potx',
  '.doc', '.docm', '.dot', '.dotx',
  '.xls', '.xlsm', '.xlsb', '.xlt', '.xltx',
  '.one', '.vsd', '.vsdx',
]);

function normalizeExt(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  if (raw.startsWith('.')) return raw;
  if (raw.includes('/') || raw.includes('\\')) return path.extname(raw);
  if (raw.includes('.')) return path.extname(raw);
  return `.${raw}`;
}

export function unsupportedOfficeBinary(value) {
  const ext = normalizeExt(value);
  return UNSUPPORTED_OFFICE_BINARY.has(ext) ? ext : null;
}

/**
 * Only reject content that is clearly a ZIP container when no parser handled
 * it. Do not classify UTF-16 text as binary just because it contains NULs.
 */
export function looksLikeZip(buffer) {
  return Buffer.isBuffer(buffer)
    && buffer.length >= 4
    && buffer[0] === 0x50
    && buffer[1] === 0x4b
    && buffer[2] === 0x03
    && buffer[3] === 0x04;
}

export function hasZipHeader(filePath) {
  if (!filePath) return false;
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const buffer = Buffer.alloc(4);
    const count = readSync(fd, buffer, 0, 4, 0);
    return count >= 4 && looksLikeZip(buffer);
  } catch {
    return false;
  } finally {
    if (fd != null) {
      try { closeSync(fd); } catch { /* noop */ }
    }
  }
}
