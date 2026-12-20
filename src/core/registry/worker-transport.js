/**
 * Lightweight HTTP Transport for Coordinator-Worker Collaboration (Scenario 2)
 *
 * Designed for LAN / Tailscale deployments with zero external dependencies:
 *   - Control plane: register, heartbeat, query nodes, claim/renew/complete tasks
 *   - Data plane: immutable SHA-256 Content-Addressable Artifact upload/download
 *     (supports optional disk-backed `artifactDir` for persistence across restarts)
 *   - Security: optional Bearer token, payload size cap, strict SHA-256 verification
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  createArtifactRef,
  sha256Hex,
  verifyArtifactHash,
} from './artifact-ref.js';
import { TASK_STATES } from './task-coordinator.js';

const DEFAULT_MAX_ARTIFACT_BYTES = 16 * 1024 * 1024; // 16 MiB

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.byteLength;
      if (total > maxBytes) {
        req.destroy();
        const err = new Error('Payload too large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  if (!buf.byteLength) return {};
  return JSON.parse(buf.toString('utf8'));
}

function checkAuth(req, authToken) {
  if (!authToken) return true;
  const header = req.headers.authorization || '';
  return header === `Bearer ${authToken}`;
}

/**
 * Starts a lightweight Coordinator HTTP server backed by `registry` and `coordinator`.
 * When `artifactDir` is provided, immutable artifacts are persisted to disk.
 */
export function createCoordinatorServer({
  registry,
  coordinator,
  authToken = null,
  artifactDir = null,
  maxArtifactBytes = DEFAULT_MAX_ARTIFACT_BYTES,
}) {
  if (!registry || !coordinator) {
    throw new TypeError('createCoordinatorServer requires registry and coordinator instances');
  }

  /** @type {Map<string, { buf: Buffer, mediaType: string, createdAt: number }>} */
  const artifactStore = new Map();

  async function putArtifact(hash, buf, mediaType) {
    if (artifactDir) {
      await fs.mkdir(artifactDir, { recursive: true });
      const dataPath = path.join(artifactDir, hash);
      const metaPath = path.join(artifactDir, `${hash}.meta.json`);
      try {
        await fs.access(dataPath);
        return; // Immutable CAS: already stored.
      } catch {
        // Proceed to write.
      }
      const tmpData = `${dataPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpData, buf);
      await fs.rename(tmpData, dataPath);
      await fs.writeFile(
        metaPath,
        JSON.stringify({ sha256: hash, sizeBytes: buf.byteLength, mediaType, createdAt: Date.now() }),
        'utf8',
      );
      return;
    }

    if (!artifactStore.has(hash)) {
      artifactStore.set(hash, { buf, mediaType, createdAt: Date.now() });
    }
  }

  async function getArtifact(hash) {
    if (artifactDir) {
      const dataPath = path.join(artifactDir, hash);
      const metaPath = path.join(artifactDir, `${hash}.meta.json`);
      try {
        const buf = await fs.readFile(dataPath);
        let mediaType = 'application/octet-stream';
        try {
          const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
          if (meta?.mediaType) mediaType = String(meta.mediaType);
        } catch {
          // Optional metadata fallback.
        }
        return { buf, mediaType };
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw err;
      }
    }
    return artifactStore.get(hash) ?? null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!checkAuth(req, authToken)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const { pathname } = url;
      const method = (req.method || 'GET').toUpperCase();

      // --- Unified cluster snapshot for dashboard UI ---
      if (method === 'GET' && pathname === '/cluster/snapshot') {
        registry.sweepExpired();
        coordinator.reclaimExpiredLeases();
        const entries = registry.query({ excludeBlocked: false });
        const tasks = [...coordinator.tasks.values()].map((t) => ({
          ...t,
          artifacts: [...(t.artifacts || [])],
        }));
        const leases = [...coordinator.leases.entries()].map(([resourceKey, lease]) => ({
          resourceKey,
          ...lease,
        }));
        sendJson(res, 200, { ok: true, entries, tasks, leases });
        return;
      }

      // --- Registry endpoints ---
      if (method === 'POST' && pathname === '/registry/register') {
        const body = await readJsonBody(req);
        const entry = registry.register(body);
        sendJson(res, 200, { ok: true, entry });
        return;
      }

      if (method === 'POST' && pathname === '/registry/heartbeat') {
        const body = await readJsonBody(req);
        const { id, ...rest } = body;
        const result = registry.heartbeat(id, rest);
        sendJson(res, result.ok ? 200 : 404, result);
        return;
      }

      if (method === 'GET' && pathname === '/registry/nodes') {
        const kind = url.searchParams.get('kind') || null;
        const status = url.searchParams.get('status') || null;
        const tags = url.searchParams.getAll('tag').filter(Boolean);
        const preferredDataKeys = url.searchParams.getAll('dataKey').filter(Boolean);
        const entries = registry.query({ kind, status, tags, preferredDataKeys });
        sendJson(res, 200, { ok: true, entries });
        return;
      }

      // --- Immutable CAS artifact endpoints ---
      const artifactMatch = pathname.match(/^\/artifacts\/([a-f0-9]{64})$/i);
      if (artifactMatch) {
        const hash = artifactMatch[1].toLowerCase();
        if (method === 'PUT') {
          const buf = await readRawBody(req, maxArtifactBytes);
          const actual = sha256Hex(buf).toLowerCase();
          if (actual !== hash) {
            sendJson(res, 422, {
              ok: false,
              error: 'sha256_mismatch',
              expected: hash,
              actual,
            });
            return;
          }
          const mediaType = String(req.headers['content-type'] || 'application/octet-stream');
          await putArtifact(hash, buf, mediaType);
          const ref = createArtifactRef({
            uri: `artifact://${hash}`,
            sha256: hash,
            sizeBytes: buf.byteLength,
            mediaType,
          });
          sendJson(res, 201, { ok: true, artifactRef: ref });
          return;
        }
        if (method === 'GET') {
          const stored = await getArtifact(hash);
          if (!stored) {
            sendJson(res, 404, { ok: false, error: 'artifact_not_found' });
            return;
          }
          res.writeHead(200, {
            'content-type': stored.mediaType,
            'content-length': stored.buf.byteLength,
            'x-artifact-sha256': hash,
          });
          res.end(stored.buf);
          return;
        }
      }

      // --- Task coordination endpoints ---
      if (method === 'POST' && pathname === '/tasks/submit') {
        const body = await readJsonBody(req);
        const result = coordinator.submitTask(body);
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      if (method === 'POST' && pathname === '/tasks/claim') {
        const body = await readJsonBody(req);
        const workerId = body.workerId;
        if (!workerId) {
          sendJson(res, 400, { ok: false, error: 'workerId_required' });
          return;
        }
        coordinator.reclaimExpiredLeases();
        let claimed = null;
        for (const task of coordinator.tasks.values()) {
          if (task.assignedWorkerId === workerId && task.state === TASK_STATES.WORKING) {
            claimed = { ...task, artifacts: [...task.artifacts] };
            break;
          }
        }
        sendJson(res, 200, { ok: true, task: claimed });
        return;
      }

      const renewMatch = pathname.match(/^\/tasks\/([^/]+)\/renew$/);
      if (method === 'POST' && renewMatch) {
        const body = await readJsonBody(req);
        const result = coordinator.renewLease(renewMatch[1], body.workerId, body.leaseMs);
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      const completeMatch = pathname.match(/^\/tasks\/([^/]+)\/complete$/);
      if (method === 'POST' && completeMatch) {
        const body = await readJsonBody(req);
        const nextState = body.error ? TASK_STATES.FAILED : TASK_STATES.COMPLETED;
        const result = coordinator.transition(completeMatch[1], nextState, {
          artifacts: Array.isArray(body.artifacts) ? body.artifacts : [],
          error: body.error ?? null,
        });
        sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (err?.code === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { ok: false, error: 'payload_too_large' });
        return;
      }
      sendJson(res, 500, { ok: false, error: err?.message || 'internal_error' });
    }
  });

  return {
    server,
    artifactStore,
    artifactDir,
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve) => server.listen(port, host, resolve));
      const addr = server.address();
      return {
        host: addr.address,
        port: addr.port,
        baseUrl: `http://${addr.address}:${addr.port}`,
      };
    },
    async close() {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

/**
 * Minimal HTTP client for a remote `worker-node` connecting to the Coordinator.
 */
export function createWorkerClient({
  baseUrl,
  workerId,
  name = workerId,
  tags = [],
  dataKeys = [],
  authToken = null,
}) {
  const root = String(baseUrl).replace(/\/+$/, '');
  const baseHeaders = () => {
    const h = {};
    if (authToken) h.authorization = `Bearer ${authToken}`;
    return h;
  };

  async function postJson(reqPath, body) {
    const res = await fetch(`${root}${reqPath}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...baseHeaders() },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  }

  return {
    async register(extra = {}) {
      return postJson('/registry/register', {
        id: workerId,
        kind: 'worker-node',
        name,
        protocol: 'local-worker',
        tags,
        dataKeys,
        ...extra,
      });
    },
    async sendHeartbeat(stats = {}) {
      return postJson('/registry/heartbeat', { id: workerId, ...stats });
    },
    async claimTask() {
      return postJson('/tasks/claim', { workerId });
    },
    async renewLease(taskId, leaseMs) {
      return postJson(`/tasks/${encodeURIComponent(taskId)}/renew`, { workerId, leaseMs });
    },
    async completeTask(taskId, { artifacts = [], error = null } = {}) {
      return postJson(`/tasks/${encodeURIComponent(taskId)}/complete`, { artifacts, error });
    },
    async uploadArtifact(content, { mediaType = 'application/octet-stream', declaredHash = null } = {}) {
      const buf =
        Buffer.isBuffer(content) || content instanceof Uint8Array
          ? content
          : Buffer.from(String(content), 'utf8');
      const hash = (declaredHash || sha256Hex(buf)).toLowerCase();
      const res = await fetch(`${root}/artifacts/${hash}`, {
        method: 'PUT',
        headers: { 'content-type': mediaType, ...baseHeaders() },
        body: buf,
      });
      return { status: res.status, data: await res.json() };
    },
    async downloadArtifact(artifactRef) {
      const hash = String(artifactRef.sha256).toLowerCase();
      const res = await fetch(`${root}/artifacts/${hash}`, {
        method: 'GET',
        headers: baseHeaders(),
      });
      if (!res.ok) {
        return { ok: false, status: res.status, reason: 'download_failed' };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const check = verifyArtifactHash(artifactRef, buf);
      if (!check.ok) {
        return { ok: false, status: res.status, reason: check.reason, expected: check.expected, actual: check.actual };
      }
      return { ok: true, status: res.status, content: buf, sha256: check.actual };
    },
  };
}
