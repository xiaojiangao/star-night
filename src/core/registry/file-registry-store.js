/**
 * Persistent File-Backed Registry Store (Scenario 3)
 *
 * Zero-dependency drop-in upgrade over `LocalRegistryStore` that atomically
 * persists registered nodes, trust state, tags, dataKeys, and heartbeat metadata
 * to a local JSON file (`temp -> rename`).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { LocalRegistryStore } from './registry-store.js';

const SCHEMA_VERSION = 1;

export class FileRegistryStore extends LocalRegistryStore {
  /**
   * @param {object} options
   * @param {string} options.filePath - Absolute path to registry state JSON file
   * @param {number} [options.degradedAfterMs=30000]
   * @param {number} [options.offlineAfterMs=90000]
   * @param {() => number} [options.now]
   */
  constructor({ filePath, degradedAfterMs = 30_000, offlineAfterMs = 90_000, now = () => Date.now() }) {
    if (!filePath || typeof filePath !== 'string') {
      throw new TypeError('FileRegistryStore requires a non-empty filePath');
    }
    super({ degradedAfterMs, offlineAfterMs, now });
    this.filePath = filePath;
    this._saveQueue = Promise.resolve();
  }

  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { loaded: 0, initialized: true, recoveredFromCorrupt: false };
      }
      throw err;
    }

    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed?.entries) ? parsed.entries : [];
      this.entries.clear();
      for (const entry of list) {
        if (entry?.id && entry?.kind) {
          this.entries.set(entry.id, { ...entry });
        }
      }
      return { loaded: this.entries.size, initialized: false, recoveredFromCorrupt: false };
    } catch {
      // Preserve corrupt file for inspection instead of crashing startup.
      const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
      try {
        await fs.rename(this.filePath, backupPath);
      } catch {
        // Best-effort backup only.
      }
      this.entries.clear();
      return { loaded: 0, initialized: true, recoveredFromCorrupt: true };
    }
  }

  async save() {
    const run = async () => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
      const snapshot = {
        schemaVersion: SCHEMA_VERSION,
        savedAt: this.now(),
        entries: [...this.entries.values()],
      };
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8');
      await fs.rename(tmpPath, this.filePath);
    };

    // Serialize concurrent saves so temp renames never race.
    this._saveQueue = this._saveQueue.then(run, run);
    return this._saveQueue;
  }

  flush() {
    return this._saveQueue;
  }

  register(input) {
    const entry = super.register(input);
    void this.save().catch(() => {});
    return entry;
  }

  heartbeat(id, stats) {
    const res = super.heartbeat(id, stats);
    if (res.ok) void this.save().catch(() => {});
    return res;
  }

  setTrust(id, trust, meta) {
    const res = super.setTrust(id, trust, meta);
    if (res.ok) void this.save().catch(() => {});
    return res;
  }

  deregister(id) {
    const ok = super.deregister(id);
    if (ok) void this.save().catch(() => {});
    return ok;
  }

  sweepExpired() {
    const changes = super.sweepExpired();
    if (changes.length > 0) void this.save().catch(() => {});
    return changes;
  }
}
