import path from 'node:path';

const UNSUPPORTED_OFFICE_BINARY = new Set([
  '.ppt', '.pptm', '.pps', '.ppsx', '.pot', '.potx',
  '.doc', '.docm', '.dot', '.dotx',
  '.xls', '.xlsm', '.xlsb', '.xlt', '.xltx',
  '.one', '.vsd', '.vsdx',
]);

export function unsupportedOfficeBinary(relPath) {
  const ext = path.extname(String(relPath ?? '')).toLowerCase();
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
