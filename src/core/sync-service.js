import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { tokenize } from './text.js';

export const SYNC_SCHEMA_VERSION = 1;

export function markSyncTombstone({
  db, projectId, entityType, entityId, deviceId = null,
} = {}) {
  if (!entityType || !entityId) {
    throw new SyncError('TOMBSTONE_REQUIRED', '删除标记需要 entityType / entityId。');
  }
  db.prepare(`
    INSERT INTO sync_tombstones (project_id, entity_type, entity_id, deleted_at, device_id)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(project_id, entity_type, entity_id) DO UPDATE SET
      deleted_at = excluded.deleted_at,
      device_id = excluded.device_id
  `).run(projectId, entityType, entityId, Date.now(), deviceId);
  return { entityType, entityId, deletedAt: Date.now() };
}

export function revokeSyncDevice({ db, projectId, deviceId } = {}) {
  if (!deviceId) throw new SyncError('DEVICE_REQUIRED', '需要 deviceId。');
  db.prepare(`
    INSERT INTO sync_devices (project_id, device_id, status, created_at, revoked_at)
    VALUES (?, ?, 'revoked', ?, ?)
    ON CONFLICT(project_id, device_id) DO UPDATE SET
      status = 'revoked',
      revoked_at = excluded.revoked_at
  `).run(projectId, deviceId, Date.now(), Date.now());
  return { deviceId, status: 'revoked' };
}

export function isSyncDeviceRevoked({ db, projectId, deviceId }) {
  if (!deviceId) return false;
  const row = db.prepare(
    'SELECT status FROM sync_devices WHERE project_id = ? AND device_id = ?',
  ).get(projectId, deviceId);
  return row?.status === 'revoked';
}

/**
 * SYNC-11: optional end-to-end encryption for the whole package. The
 * passphrase never leaves the caller; the output contains no plaintext.
 */
export function encryptSyncPackage(packageData, passphrase) {
  if (!passphrase) throw new SyncError('PASSPHRASE_REQUIRED', '加密同步需要口令。');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(String(passphrase), salt, 32);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(packageData), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    schemaVersion: SYNC_SCHEMA_VERSION,
    kind: 'startnight.sync.encrypted',
    algorithm: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function decryptSyncPackage(envelope, passphrase) {
  if (!passphrase) throw new SyncError('PASSPHRASE_REQUIRED', '解密同步需要口令。');
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const key = scryptSync(String(passphrase), salt, 32);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new SyncError('DECRYPT_FAILED', '同步包解密失败：口令错误或内容被篡改。');
  }
}

export class SyncError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
  }
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}

function digestOf(payload) {
  const { generatedAt, digest, ...rest } = payload;
  return createHash('sha256').update(JSON.stringify(canonical(rest))).digest('hex');
}

function memoryView(row) {
  return {
    id: row.id,
    type: row.type,
    scope: row.scope,
    chatId: row.chat_id,
    memKey: row.mem_key,
    content: row.content,
    structured: parseJson(row.structured),
    confidence: row.confidence,
    importance: row.importance,
    sensitivity: row.sensitivity,
    taint: row.taint ?? 'trusted',
    status: row.status,
    sourceType: row.source_type,
    sourceChunkId: row.source_chunk_id,
    supersedesId: row.supersedes_id,
    version: row.version,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function runView(row) {
  return {
    id: row.id,
    question: row.question,
    model: row.model,
    status: row.status,
    verifySpec: parseJson(row.verify_spec),
    resumeCount: row.resume_count,
    answer: row.answer,
    verification: parseJson(row.verification),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function stepView(row) {
  return {
    id: row.id,
    ordinal: row.ordinal,
    kind: row.kind,
    input: parseJson(row.input),
    output: parseJson(row.output),
    checkpoint: parseJson(row.checkpoint),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function citationView(row) {
  return {
    id: row.id,
    chunkId: row.chunk_id,
    fileId: row.file_id,
    filePath: row.file_path,
    locator: row.locator,
    quote: row.quote,
    supported: row.supported,
    reason: row.reason,
  };
}

function jobView(row) {
  return {
    id: row.id,
    kind: row.kind,
    lane: row.lane,
    status: row.status,
    payload: parseJson(row.payload, {}),
    deps: parseJson(row.deps, []),
    timeoutMs: row.timeout_ms,
    idempotencyKey: row.idempotency_key,
    progress: parseJson(row.progress),
    result: parseJson(row.result),
    error: row.error,
    attempts: row.attempts,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function fileView(row) {
  return {
    path: row.rel_path,
    ext: row.ext,
    size: row.size,
    mtime: row.mtime,
    hash: row.hash,
    indexStatus: row.index_status,
    indexError: row.index_error,
  };
}

/**
 * SYNC-02/03: snapshot the selected project (and only that project) as portable
 * JSON. The package deliberately excludes SQLite, chunks and embeddings: the
 * target rebuilds its own index. Entity ids are preserved so digests match after
 * import; `project_id` and absolute roots are local details and never travel.
 */
export function exportProjectSync({
  db,
  projectId,
  root,
  recentDays = null,
  entity = null,
  deviceId = null,
} = {}) {
  if (!db) throw new SyncError('DB_REQUIRED', '同步导出需要数据库连接。');
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw new SyncError('PROJECT_NOT_FOUND', '找不到要同步的项目。');
  const cutoff = recentDays ? Date.now() - Number(recentDays) * 24 * 60 * 60 * 1000 : 0;

  let memories = db.prepare(`
    SELECT * FROM memories WHERE project_id = ? ORDER BY id
  `).all(projectId).map(memoryView);

  let runs = db.prepare(`
    SELECT * FROM runs WHERE project_id = ? ORDER BY id
  `).all(projectId).map((run) => ({
    run: runView(run),
    steps: db.prepare('SELECT * FROM steps WHERE run_id = ? ORDER BY ordinal')
      .all(run.id).map(stepView),
    citations: db.prepare('SELECT * FROM citations WHERE run_id = ? ORDER BY id')
      .all(run.id).map(citationView),
  }));

  let jobs = db.prepare(`
    SELECT * FROM jobs WHERE project_id = ? ORDER BY id
  `).all(projectId).map(jobView);

  let files = db.prepare(`
    SELECT * FROM files
    WHERE project_id = ? AND (collection_id IS NULL OR collection_id = ?)
    ORDER BY rel_path
  `).all(projectId, projectId).map(fileView);

  if (recentDays) {
    memories = memories.filter((memory) => (memory.updatedAt ?? 0) >= cutoff);
    runs = runs.filter((item) => (item.run.startedAt ?? 0) >= cutoff);
    jobs = jobs.filter((job) => (job.createdAt ?? 0) >= cutoff);
  }

  if (entity?.type && entity?.id) {
    if (entity.type === 'memory') {
      memories = memories.filter((memory) => memory.id === entity.id);
      runs = [];
      jobs = [];
    } else if (entity.type === 'run') {
      memories = [];
      runs = runs.filter((item) => item.run.id === entity.id);
      jobs = [];
    } else if (entity.type === 'job') {
      memories = [];
      runs = [];
      const byId = new Map(jobs.map((job) => [job.id, job]));
      const selected = new Set();
      const visit = (id) => {
        if (selected.has(id) || !byId.has(id)) return;
        selected.add(id);
        for (const dep of byId.get(id).deps ?? []) visit(dep);
      };
      visit(entity.id);
      jobs = jobs.filter((job) => selected.has(job.id));
    } else {
      throw new SyncError('ENTITY_TYPE', `不支持的同步实体类型：${entity.type}`);
    }
    if (!memories.length && !runs.length && !jobs.length) {
      throw new SyncError('ENTITY_NOT_FOUND', '找不到要同步的实体。');
    }
  }

  // Dependency closure: keep only files cited by the selected runs; when no
  // run is selected, keep the manifest needed for rebuild.
  if (entity?.type === 'run') {
    const cited = new Set(runs.flatMap((item) => item.citations.map((citation) => citation.filePath)));
    files = files.filter((file) => cited.has(file.path));
  }

  const rulesPath = path.join(root, '.startnight', 'rules.md');
  const rules = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : '';

  const counts = {
    projects: 1,
    memories: memories.length,
    runs: runs.length,
    sessions: runs.length,
    steps: runs.reduce((sum, item) => sum + item.steps.length, 0),
    citations: runs.reduce((sum, item) => sum + item.citations.length, 0),
    tasks: jobs.length,
    artifacts: files.length,
  };

  const tombstones = db.prepare(`
    SELECT entity_type, entity_id, deleted_at, device_id FROM sync_tombstones
    WHERE project_id = ? ORDER BY deleted_at ASC
  `).all(projectId).map((row) => ({
    entityType: row.entity_type,
    entityId: row.entity_id,
    deletedAt: row.deleted_at,
    deviceId: row.device_id,
  }));
  const selection = {
    mode: entity ? 'entity' : recentDays ? 'recent' : 'full',
    entity,
    recentDays,
    cutoff: cutoff || null,
    counts: {
      memories: memories.length,
      runs: runs.length,
      jobs: jobs.length,
      files: files.length,
      tombstones: tombstones.length,
    },
  };
  const payload = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    kind: 'startnight.sync',
    scope: 'project',
    selection,
    deviceId,
    tombstones,
    project: { name: project.name },
    rules,
    memories,
    runs,
    jobs,
    files,
    counts,
    generatedAt: Date.now(),
  };
  return { ...payload, digest: digestOf(payload) };
}

function entityHash(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function recordConflict(db, {
  projectId, entityType, entityId, local, remote, reason,
}) {
  db.prepare(`
    INSERT INTO sync_conflicts
      (project_id, entity_type, entity_id, local_hash, remote_hash, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    projectId,
    entityType,
    entityId,
    entityHash(local),
    entityHash(remote),
    reason,
    Date.now(),
  );
}

export function importProjectSync({
  db,
  projectId,
  root,
  packageData,
  policy = 'conflict',
  deviceId = null,
  resurrect = false,
} = {}) {
  if (!db) throw new SyncError('DB_REQUIRED', '同步导入需要数据库连接。');
  if (!packageData || typeof packageData !== 'object') {
    throw new SyncError('PACKAGE_INVALID', '同步包不是合法对象。');
  }
  if (packageData.kind !== 'startnight.sync') {
    throw new SyncError('PACKAGE_KIND', '不是 StartNight 同步包。');
  }
  if (Number(packageData.schemaVersion) !== SYNC_SCHEMA_VERSION) {
    throw new SyncError('PACKAGE_VERSION', `不支持的同步包版本：${packageData.schemaVersion}`);
  }
  if (packageData.digest) {
    const actual = digestOf(packageData);
    if (actual !== packageData.digest) {
      throw new SyncError('PACKAGE_DIGEST', '同步包校验失败，内容可能被修改。');
    }
  }
  if (deviceId && isSyncDeviceRevoked({ db, projectId, deviceId })) {
    throw new SyncError('DEVICE_REVOKED', '该设备已被吊销，不能导入同步包。');
  }
  const tombstones = new Set(
    (packageData.tombstones ?? []).map((item) => `${item.entityType}:${item.entityId}`),
  );

  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) throw new SyncError('PROJECT_NOT_FOUND', '找不到目标项目。');

  const result = {
    memories: 0,
    runs: 0,
    steps: 0,
    citations: 0,
    tasks: 0,
    artifacts: 0,
    rulesWritten: false,
    conflicts: 0,
    tombstoneSkipped: 0,
  };

  db.exec('BEGIN');
  try {
    if (packageData.project?.name) {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?')
        .run(String(packageData.project.name), projectId);
    }

    for (const memory of packageData.memories ?? []) {
      if (!resurrect && tombstones.has(`memory:${memory.id}`)) {
        result.tombstoneSkipped += 1;
        continue;
      }
      const existing = db.prepare(`
        SELECT content, status, updated_at FROM memories WHERE id = ? AND project_id = ?
      `).get(memory.id, projectId);
      if (existing) {
        const local = {
          content: existing.content,
          status: existing.status,
          updatedAt: existing.updated_at,
        };
        const remote = {
          content: memory.content,
          status: memory.status ?? 'proposed',
          updatedAt: memory.updatedAt ?? null,
        };
        if (entityHash(local) !== entityHash(remote) && policy !== 'remote-wins') {
          recordConflict(db, {
            projectId,
            entityType: 'memory',
            entityId: memory.id,
            local,
            remote,
            reason: '记忆内容或状态与本地不一致',
          });
          result.conflicts += 1;
          continue;
        }
      }
      db.prepare(`
        INSERT INTO memories
          (id, scope, project_id, chat_id, type, mem_key, content, structured,
           confidence, importance, sensitivity, taint, status, source_type, source_chunk_id,
           supersedes_id, version, last_used_at, use_count, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          scope = excluded.scope,
          chat_id = excluded.chat_id,
          type = excluded.type,
          mem_key = excluded.mem_key,
          content = excluded.content,
          structured = excluded.structured,
          confidence = excluded.confidence,
          importance = excluded.importance,
          sensitivity = excluded.sensitivity,
          taint = excluded.taint,
          status = excluded.status,
          source_type = excluded.source_type,
          source_chunk_id = excluded.source_chunk_id,
          supersedes_id = excluded.supersedes_id,
          version = excluded.version,
          last_used_at = excluded.last_used_at,
          use_count = excluded.use_count,
          updated_at = excluded.updated_at
      `).run(
        memory.id,
        memory.scope ?? 'project',
        projectId,
        memory.chatId ?? null,
        memory.type,
        memory.memKey ?? null,
        memory.content,
        memory.structured == null ? null : JSON.stringify(memory.structured),
        memory.confidence ?? 0.8,
        memory.importance ?? 1,
        memory.sensitivity ?? 'normal',
        memory.taint ?? 'trusted',
        memory.status ?? 'proposed',
        memory.sourceType ?? null,
        memory.sourceChunkId ?? null,
        memory.supersedesId ?? null,
        memory.version ?? 1,
        memory.lastUsedAt ?? null,
        memory.useCount ?? 0,
        memory.createdAt ?? Date.now(),
        memory.updatedAt ?? Date.now(),
      );
      db.prepare('DELETE FROM memories_fts WHERE memory_id = ?').run(memory.id);
      db.prepare('INSERT INTO memories_fts (memory_id, tokens) VALUES (?, ?)')
        .run(memory.id, tokenize(`${memory.content} ${memory.memKey ?? ''}`).join(' '));
      result.memories += 1;
    }

    for (const item of packageData.runs ?? []) {
      const run = item.run ?? {};
      if (!resurrect && tombstones.has(`run:${run.id}`)) {
        result.tombstoneSkipped += 1;
        continue;
      }
      const existingRun = db.prepare(`
        SELECT answer, status, verification FROM runs WHERE id = ? AND project_id = ?
      `).get(run.id, projectId);
      if (existingRun) {
        const local = {
          answer: existingRun.answer,
          status: existingRun.status,
          verification: existingRun.verification,
        };
        const remote = {
          answer: run.answer ?? null,
          status: run.status,
          verification: run.verification == null ? null : JSON.stringify(run.verification),
        };
        if (entityHash(local) !== entityHash(remote) && policy !== 'remote-wins') {
          recordConflict(db, {
            projectId,
            entityType: 'run',
            entityId: run.id,
            local,
            remote,
            reason: '会话结果与本地不一致',
          });
          result.conflicts += 1;
          continue;
        }
      }
      db.prepare(`
        INSERT INTO runs
          (id, project_id, question, model, status, verify_spec, resume_count,
           answer, verification, started_at, finished_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          question = excluded.question,
          model = excluded.model,
          status = excluded.status,
          verify_spec = excluded.verify_spec,
          resume_count = excluded.resume_count,
          answer = excluded.answer,
          verification = excluded.verification,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at
      `).run(
        run.id,
        projectId,
        run.question,
        run.model ?? null,
        run.status,
        run.verifySpec == null ? null : JSON.stringify(run.verifySpec),
        run.resumeCount ?? 0,
        run.answer ?? null,
        run.verification == null ? null : JSON.stringify(run.verification),
        run.startedAt ?? Date.now(),
        run.finishedAt ?? null,
      );
      result.runs += 1;

      for (const step of item.steps ?? []) {
        db.prepare(`
          INSERT INTO steps
            (id, run_id, ordinal, kind, input, output, checkpoint, started_at, finished_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            ordinal = excluded.ordinal,
            kind = excluded.kind,
            input = excluded.input,
            output = excluded.output,
            checkpoint = excluded.checkpoint,
            started_at = excluded.started_at,
            finished_at = excluded.finished_at
        `).run(
          step.id,
          run.id,
          step.ordinal,
          step.kind,
          step.input == null ? null : JSON.stringify(step.input),
          step.output == null ? null : JSON.stringify(step.output),
          step.checkpoint == null ? null : JSON.stringify(step.checkpoint),
          step.startedAt ?? Date.now(),
          step.finishedAt ?? null,
        );
        result.steps += 1;
      }

      for (const citation of item.citations ?? []) {
        db.prepare(`
          INSERT INTO citations
            (id, run_id, chunk_id, file_id, file_path, locator, quote, supported, reason)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            chunk_id = excluded.chunk_id,
            file_id = excluded.file_id,
            file_path = excluded.file_path,
            locator = excluded.locator,
            quote = excluded.quote,
            supported = excluded.supported,
            reason = excluded.reason
        `).run(
          citation.id,
          run.id,
          citation.chunkId ?? null,
          citation.fileId ?? null,
          citation.filePath ?? null,
          citation.locator ?? null,
          citation.quote ?? null,
          citation.supported ? 1 : 0,
          citation.reason ?? null,
        );
        result.citations += 1;
      }
    }

    for (const job of packageData.jobs ?? []) {
      const now = Date.now();
      if (!resurrect && tombstones.has(`job:${job.id}`)) {
        result.tombstoneSkipped += 1;
        continue;
      }
      const existingJob = db.prepare(`
        SELECT status, verification, attempts FROM jobs WHERE id = ? AND project_id = ?
      `).get(job.id, projectId);
      if (existingJob) {
        const local = {
          status: existingJob.status,
          verification: existingJob.verification,
          attempts: existingJob.attempts,
        };
        const remote = {
          status: job.status,
          verification: job.verification == null ? null : JSON.stringify(job.verification),
          attempts: job.attempts ?? 1,
        };
        if (entityHash(local) !== entityHash(remote) && policy !== 'remote-wins') {
          recordConflict(db, {
            projectId,
            entityType: 'job',
            entityId: job.id,
            local,
            remote,
            reason: '任务状态或验收与本地不一致',
          });
          result.conflicts += 1;
          continue;
        }
      }
      db.prepare(`
        INSERT INTO jobs
          (id, project_id, kind, lane, status, payload, deps, timeout_ms,
           idempotency_key, progress, result, error, attempts, created_at,
           started_at, finished_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          kind = excluded.kind,
          lane = excluded.lane,
          status = excluded.status,
          payload = excluded.payload,
          deps = excluded.deps,
          timeout_ms = excluded.timeout_ms,
          idempotency_key = excluded.idempotency_key,
          progress = excluded.progress,
          result = excluded.result,
          error = excluded.error,
          attempts = excluded.attempts,
          started_at = excluded.started_at,
          finished_at = excluded.finished_at,
          updated_at = excluded.updated_at
      `).run(
        job.id,
        projectId,
        job.kind,
        job.lane ?? 'index',
        job.status,
        JSON.stringify(job.payload ?? {}),
        JSON.stringify(job.deps ?? []),
        job.timeoutMs ?? null,
        job.idempotencyKey ?? null,
        job.progress == null ? null : JSON.stringify(job.progress),
        job.result == null ? null : JSON.stringify(job.result),
        job.error ?? null,
        job.attempts ?? 1,
        job.createdAt ?? now,
        job.startedAt ?? null,
        job.finishedAt ?? null,
        now,
      );
      result.tasks += 1;
    }

    for (const file of packageData.files ?? []) {
      db.prepare(`
        INSERT INTO files
          (id, project_id, rel_path, ext, size, mtime, hash, index_status, index_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, rel_path) DO UPDATE SET
          ext = excluded.ext,
          size = excluded.size,
          mtime = excluded.mtime,
          hash = excluded.hash,
          index_status = excluded.index_status,
          index_error = excluded.index_error
      `).run(
        `${projectId}:sync:${file.path}`,
        projectId,
        file.path,
        file.ext ?? null,
        file.size ?? null,
        file.mtime ?? null,
        file.hash ?? null,
        file.indexStatus ?? 'pending',
        file.indexError ?? null,
      );
      result.artifacts += 1;
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }

  if (typeof packageData.rules === 'string') {
    const stateDir = path.join(root, '.startnight');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(path.join(stateDir, 'rules.md'), packageData.rules, 'utf8');
    result.rulesWritten = true;
  }

  return result;
}
