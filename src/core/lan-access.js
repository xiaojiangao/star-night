import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOKEN_PREFIX = 'snlan_';

export function defaultLanTokenPath() {
  const home = process.env.STARTNIGHT_HOME || path.join(os.homedir(), '.startnight');
  return path.join(home, 'lan-token');
}

export function loadOrCreateLanToken({ filePath = defaultLanTokenPath() } = {}) {
  if (existsSync(filePath)) {
    const token = readFileSync(filePath, 'utf8').trim();
    if (token.length >= 32) return token;
  }
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows may ignore POSIX modes.
  }
  return token;
}

export function tokenFingerprint(token) {
  return createHash('sha256').update(String(token ?? '')).digest('hex').slice(0, 12);
}

export function verifyLanToken(expected, provided) {
  if (!expected || !provided) return false;
  const left = Buffer.from(String(expected));
  const right = Buffer.from(String(provided));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function extractLanToken(req = {}) {
  const header = String(req.headers?.authorization ?? '');
  if (/^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim();
  const explicit = req.headers?.['x-startnight-token'];
  return explicit ? String(explicit) : '';
}

export function lanAddresses(port) {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      addresses.push(`http://${entry.address}:${port}`);
    }
  }
  return [...new Set(addresses)];
}

export const LAN_ALLOWED_PREFIXES = ['/api/sync/', '/api/lan/ping'];
