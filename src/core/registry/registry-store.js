/**
 * Unified Registry Store (Nacos / Consul-inspired lightweight implementation)
 *
 * Keeps a clean pluggable contract (`register`, `heartbeat`, `deregister`,
 * `get`, `query`, `setTrust`, `sweepExpired`, `subscribe`) so StarNight can
 * start zero-ops in-process today and swap in SQLite / HTTP / Nacos later
 * without changing callers.
 *
 * Security default: newly registered entries ALWAYS start with `trust: 'unverified'`.
 */

const VALID_KINDS = new Set(['tool', 'peer-agent', 'worker-node']);
const VALID_TRUST = new Set(['unverified', 'verified', 'trusted', 'blocked']);

export class LocalRegistryStore {
  /**
   * @param {object} [options]
   * @param {number} [options.degradedAfterMs=30000]
   * @param {number} [options.offlineAfterMs=90000]
   * @param {() => number} [options.now]
   */
  constructor({ degradedAfterMs = 30_000, offlineAfterMs = 90_000, now = () => Date.now() } = {}) {
    this.degradedAfterMs = degradedAfterMs;
    this.offlineAfterMs = offlineAfterMs;
    this.now = now;
    /** @type {Map<string, object>} */
    this.entries = new Map();
    /** @type {Set<(event: object) => void>} */
    this.listeners = new Set();
  }

  _emit(type, entry, extra = {}) {
    const event = Object.freeze({
      type,
      entryId: entry?.id ?? null,
      status: entry?.status ?? null,
      trust: entry?.trust ?? null,
      timestamp: this.now(),
      ...extra,
    });
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Subscriber errors must never break registry updates.
      }
    }
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('subscribe requires a listener function');
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  register(input = {}) {
    const {
      id,
      kind,
      name,
      group = 'default',
      version = '0.0.0',
      protocol = 'mcp-http',
      endpoint = null,
      tags = [],
      dataKeys = [],
      capabilities = [],
      metadata = {},
    } = input;

    if (!id || typeof id !== 'string') {
      throw new TypeError('RegistryEntry requires a non-empty string id');
    }
    if (!VALID_KINDS.has(kind)) {
      throw new TypeError(`RegistryEntry kind must be one of: ${[...VALID_KINDS].join(', ')}`);
    }

    const existing = this.entries.get(id);
    const ts = this.now();

    // Always default new registrations to `unverified` regardless of caller claims.
    const trust = existing ? existing.trust : 'unverified';

    const entry = {
      id,
      kind,
      name: name ?? id,
      group,
      version,
      protocol,
      endpoint,
      tags: [...new Set(tags)],
      dataKeys: [...new Set(dataKeys)], // Data locality hints (HDFS-inspired)
      capabilities: [...capabilities],
      metadata: { ...metadata },
      trust,
      status: 'online',
      latencyMs: existing?.latencyMs ?? null,
      activeTaskCount: existing?.activeTaskCount ?? 0,
      lastError: null,
      registeredAt: existing?.registeredAt ?? ts,
      lastHeartbeatAt: ts,
    };

    this.entries.set(id, entry);
    this._emit(existing ? 'updated' : 'registered', entry);
    return { ...entry };
  }

  heartbeat(id, { latencyMs = null, activeTaskCount = null, lastError = null, dataKeys = null } = {}) {
    const entry = this.entries.get(id);
    if (!entry) {
      return { ok: false, reason: 'not_found' };
    }
    entry.lastHeartbeatAt = this.now();
    const prevStatus = entry.status;
    entry.status = lastError ? 'degraded' : 'online';
    if (latencyMs !== null) entry.latencyMs = latencyMs;
    if (activeTaskCount !== null) entry.activeTaskCount = activeTaskCount;
    if (lastError !== undefined) entry.lastError = lastError;
    if (Array.isArray(dataKeys)) entry.dataKeys = [...new Set(dataKeys)];

    if (prevStatus !== entry.status) {
      this._emit('status_changed', entry, { prevStatus });
    } else {
      this._emit('heartbeat', entry);
    }
    return { ok: true, entry: { ...entry } };
  }

  setTrust(id, trust, { reason = null, verifiedBy = null } = {}) {
    const entry = this.entries.get(id);
    if (!entry) return { ok: false, reason: 'not_found' };
    if (!VALID_TRUST.has(trust)) {
      return { ok: false, reason: 'invalid_trust' };
    }
    const prevTrust = entry.trust;
    entry.trust = trust;
    entry.trustReason = reason;
    entry.verifiedBy = verifiedBy;
    this._emit('trust_changed', entry, { prevTrust });
    return { ok: true, entry: { ...entry } };
  }

  deregister(id) {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    this._emit('deregistered', entry);
    return true;
  }

  get(id) {
    const entry = this.entries.get(id);
    return entry ? { ...entry } : null;
  }

  sweepExpired() {
    const ts = this.now();
    const changes = [];
    for (const entry of this.entries.values()) {
      const age = ts - entry.lastHeartbeatAt;
      const nextStatus =
        age > this.offlineAfterMs ? 'offline' : age > this.degradedAfterMs ? 'degraded' : entry.status;
      if (nextStatus !== entry.status) {
        const prevStatus = entry.status;
        entry.status = nextStatus;
        changes.push({ id: entry.id, prevStatus, status: nextStatus });
        this._emit('status_changed', entry, { prevStatus });
      }
    }
    return changes;
  }

  /**
   * Filter entries by kind, group, status, trust, required tags, and optional
   * data locality hints (preferredDataKeys sorts matching nodes first).
   */
  query({
    kind = null,
    group = null,
    status = null,
    trust = null,
    tags = [],
    preferredDataKeys = [],
    excludeBlocked = true,
  } = {}) {
    const preferredSet = new Set(preferredDataKeys);
    const matches = [];

    for (const entry of this.entries.values()) {
      if (excludeBlocked && entry.trust === 'blocked') continue;
      if (kind && entry.kind !== kind) continue;
      if (group && entry.group !== group) continue;
      if (status && entry.status !== status) continue;
      if (trust && entry.trust !== trust) continue;
      if (tags.length && !tags.every((t) => entry.tags.includes(t))) continue;

      const localityScore = entry.dataKeys.reduce(
        (acc, key) => (preferredSet.has(key) ? acc + 1 : acc),
        0,
      );
      matches.push({ entry, localityScore });
    }

    matches.sort((a, b) => {
      if (b.localityScore !== a.localityScore) return b.localityScore - a.localityScore;
      if (a.entry.activeTaskCount !== b.entry.activeTaskCount) {
        return a.entry.activeTaskCount - b.entry.activeTaskCount;
      }
      return (a.entry.latencyMs ?? Infinity) - (b.entry.latencyMs ?? Infinity);
    });

    return matches.map((m) => ({ ...m.entry }));
  }
}
