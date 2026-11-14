import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { buildHandoffEnvelope, signHandoffEnvelope } from './handoff-envelope.js';
import { listIndexedFiles } from './indexer.js';
import { createMemoryService } from './memory-service.js';
import { getTrace, listRuns } from './trace.js';

export const EXPORT_SCHEMA_VERSION = 1;

function safeParse(value, fallback) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function fileHash(pathValue) {
  return createHash('sha256').update(readFileSync(pathValue)).digest('hex');
}

function textHash(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

/**
 * CTX-04: handoff context is tied to content hashes. The target must verify
 * them before trusting the transferred working set.
 */
export function verifyHandoffContext({ root, context } = {}) {
  const result = { valid: true, stale: [], missing: [], checked: 0 };
  for (const document of context?.documents ?? []) {
    result.checked += 1;
    const absolute = path.join(root, document.path);
    if (!existsSync(absolute)) {
      result.missing.push(document.path);
      result.valid = false;
      continue;
    }
    try {
      if (document.hash && fileHash(absolute) !== document.hash) {
        result.stale.push(document.path);
        result.valid = false;
      }
    } catch {
      result.missing.push(document.path);
      result.valid = false;
    }
  }
  return result;
}

function buildManifest({ db, projectId, root }) {
  const collections = db.prepare(`
    SELECT id, name, kind, sensitivity FROM kb_collections
    WHERE project_id = ? ORDER BY created_at ASC
  `).all(projectId);
  const jobs = db.prepare(`
    SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at ASC
  `).all(projectId).map((row) => ({
    id: row.id,
    kind: row.kind,
    lane: row.lane,
    status: row.status,
    payload: safeParse(row.payload, {}),
    deps: safeParse(row.deps, []),
    progress: safeParse(row.progress, null),
    result: safeParse(row.result, null),
    verification: safeParse(row.verification, null),
    verifySpec: safeParse(row.verify_spec, null),
    error: row.error,
    attempts: row.attempts,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }));

  const documents = listIndexedFiles(db, projectId, { collectionId: projectId }).map((row) => ({
    path: row.display_path ?? row.rel_path,
    storedPath: row.rel_path,
    collectionId: row.collection_id ?? projectId,
    ext: row.ext,
    size: row.size,
    mtime: row.mtime,
    hash: row.hash,
    status: row.index_status,
    chunkCount: row.chunk_count,
  }));
  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    rootName: path.basename(root),
    collections,
    documents,
  };
}

/**
 * KB-10: compare an exported manifest with the local folder. Missing sources
 * and hash drift are reported, never silently treated as fresh.
 */
export function verifyManifest({ root, manifest } = {}) {
  const result = {
    total: 0,
    matched: 0,
    missing: [],
    drifted: [],
    changed: [],
  };
  for (const document of manifest?.documents ?? []) {
    result.total += 1;
    const absolute = path.join(root, document.path);
    if (!existsSync(absolute)) {
      result.missing.push(document.path);
      continue;
    }
    try {
      const stat = statSync(absolute);
      if (!stat.isFile()) {
        result.missing.push(document.path);
        continue;
      }
      if (document.hash && fileHash(absolute) !== document.hash) {
        result.drifted.push(document.path);
      } else {
        result.matched += 1;
      }
      if (document.hash && fileHash(absolute) !== document.hash) {
        result.changed.push(document.path);
      }
    } catch {
      result.missing.push(document.path);
    }
  }
  return result;
}

function memoryForExport(memory) {
  return {
    id: memory.id,
    type: memory.type,
    scope: memory.scope,
    memKey: memory.memKey,
    content: memory.content,
    confidence: memory.confidence,
    importance: memory.importance,
    sensitivity: memory.sensitivity,
    taint: memory.taint,
    status: memory.status,
    sourceType: memory.sourceType,
    createdAt: memory.createdAt,
    updatedAt: memory.updatedAt,
  };
}

/**
 * A project export is a portable JSON package: rules, conclusions (memories),
 * run traces and a document manifest. Source files are not copied; the index is
 * rebuildable from the folder. Absolute paths and credentials never leave.
 */
function signHandoffPackage({ db, projectId, root, handoff }) {
  const envelope = buildHandoffEnvelope({ db, projectId, root, handoff });
  envelope.signature = signHandoffEnvelope(envelope, handoff.ticketToken);
  return envelope;
}

export function exportProject({
  db,
  projectId,
  root,
  includeRuns = true,
  includeSensitive = false,
  runLimit = 20,
  handoff = null,
} = {}) {
  if (!db) throw new Error('exportProject 需要数据库连接。');
  const memoryService = createMemoryService({ db, projectId });
  let memories = memoryService.list({ status: 'all', limit: 500 });
  const sensitiveExcluded = includeSensitive
    ? 0
    : memories.filter((memory) => memory.sensitivity === 'sensitive').length;
  if (!includeSensitive) {
    memories = memories.filter((memory) => memory.sensitivity !== 'sensitive');
  }

  const rulesPath = path.join(root, '.startnight', 'rules.md');
  const rules = existsSync(rulesPath) ? readFileSync(rulesPath, 'utf8') : '';

  const runs = includeRuns
    ? listRuns(db, projectId, runLimit)
      .map((run) => getTrace(db, run.id))
      .filter(Boolean)
    : [];

  const jobs = db.prepare(`
    SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at ASC
  `).all(projectId).map((row) => ({
    id: row.id,
    kind: row.kind,
    lane: row.lane,
    status: row.status,
    payload: safeParse(row.payload, {}),
    deps: safeParse(row.deps, []),
    progress: safeParse(row.progress, null),
    result: safeParse(row.result, null),
    verification: safeParse(row.verification, null),
    verifySpec: safeParse(row.verify_spec, null),
    error: row.error,
    attempts: row.attempts,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }));

  const documents = listIndexedFiles(db, projectId, { collectionId: projectId }).map((row) => ({
    path: row.rel_path,
    ext: row.ext,
    size: row.size,
    mtime: row.mtime,
    hash: row.hash,
    status: row.index_status,
    chunkCount: row.chunk_count,
  }));

  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    manifest: buildManifest({ db, projectId, root }),
    app: 'StartNight',
    exportedAt: Date.now(),
    project: { name: path.basename(root) },
    rules,
    memories: memories.map(memoryForExport),
    runs,
    jobs,
    documents,
    context: {
      documents: documents
        .filter((document) => !document.path.startsWith('__collections__/'))
        .map((document) => ({ path: document.path, hash: document.hash })),
      rulesHash: textHash(rules),
    },
    sensitiveExcluded,
    handoff,
    envelope: handoff ? signHandoffPackage({
      db, projectId, root, handoff,
    }) : null,
  };
}

/**
 * Human-readable export. JSON is for round-trip; Markdown is the "openable"
 * artifact for reading in any editor.
 */
export function renderProjectMarkdown(pkg = {}) {
  const lines = [
    `# StartNight 导出：${pkg.project?.name ?? '项目'}`,
    '',
    `- 导出时间：${new Date(pkg.exportedAt ?? Date.now()).toISOString()}`,
    `- 记忆：${pkg.memories?.length ?? 0} 条`,
    `- Run：${pkg.runs?.length ?? 0} 条`,
    `- 文档：${pkg.documents?.length ?? 0} 个`,
    '',
  ];
  if (pkg.rules) {
    lines.push('## 项目规则', '', pkg.rules.trim(), '');
  }
  if (pkg.memories?.length) {
    lines.push('## 记忆', '');
    for (const memory of pkg.memories) {
      lines.push(`- [${memory.type}/${memory.status}] ${memory.content}`);
    }
    lines.push('');
  }
  if (pkg.runs?.length) {
    lines.push('## 最近会话', '');
    for (const trace of pkg.runs) {
      lines.push(`### ${trace.run?.question ?? '未命名问题'}`);
      lines.push('');
      lines.push(`- 状态：${trace.run?.status ?? 'unknown'}`);
      lines.push(`- 时间：${new Date(trace.run?.startedAt ?? Date.now()).toISOString()}`);
      if (trace.run?.answer) lines.push('', trace.run.answer);
      const citations = trace.citations ?? [];
      if (citations.length) {
        lines.push('', '引用：');
        for (const citation of citations) {
          lines.push(`- ${citation.file_path ?? citation.file ?? ''}:${citation.locator ?? ''} — ${citation.quote ?? ''}`);
        }
      }
      lines.push('');
    }
  }
  if (pkg.documents?.length) {
    lines.push('## 文档清单', '');
    for (const document of pkg.documents) {
      lines.push('- ' + document.path + '（' + (document.status ?? 'ready') + '，' + (document.chunkCount ?? 0) + ' 片段）');
    }
    lines.push('');
  }
  return `${lines.join(String.fromCharCode(10)).trimEnd()}${String.fromCharCode(10)}`;
}

export function importProject({
  db,
  projectId,
  root,
  packageData,
  actor = 'import',
} = {}) {
  if (!db) throw new Error('importProject 需要数据库连接。');
  if (!packageData || typeof packageData !== 'object') {
    throw new Error('导入包不是合法对象。');
  }
  if (Number(packageData.schemaVersion) !== EXPORT_SCHEMA_VERSION) {
    throw new Error(`不支持的导入包版本：${packageData.schemaVersion}`);
  }

  const result = {
    rulesWritten: false,
    memoriesImported: 0,
    memoriesDuplicate: 0,
    memoriesConflict: 0,
    memoriesActivated: 0,
    memoriesRejected: 0,
    runsSkipped: Array.isArray(packageData.runs) ? packageData.runs.length : 0,
    documentsSeen: Array.isArray(packageData.documents) ? packageData.documents.length : 0,
    manifest: null,
    handoffEnvelope: packageData.envelope
      ? {
        kind: packageData.envelope.kind,
        version: packageData.envelope.version,
        pendingApprovals: packageData.envelope.pendingApprovals?.length ?? 0,
        sideEffects: packageData.envelope.sideEffects?.length ?? 0,
        evidence: packageData.envelope.evidence?.length ?? 0,
        approvalPolicy: packageData.envelope.approvalPolicy,
        sideEffectPolicy: packageData.envelope.sideEffectPolicy,
      }
      : null,
  };

  if (packageData.manifest) {
    result.manifest = verifyManifest({ root, manifest: packageData.manifest });
  }

  if (typeof packageData.rules === 'string') {
    const stateDir = path.join(root, '.startnight');
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(path.join(stateDir, 'rules.md'), packageData.rules, 'utf8');
    result.rulesWritten = true;
  }

  const memoryService = createMemoryService({ db, projectId });
  for (const item of Array.isArray(packageData.memories) ? packageData.memories : []) {
    try {
      const proposed = memoryService.propose({
        content: item.content,
        type: item.type,
        scope: item.scope,
        memKey: item.memKey,
        sourceType: item.sourceType || 'imported',
        confidence: item.confidence,
        importance: item.importance,
        sensitivity: item.sensitivity,
        taint: item.taint,
        confirmedByUser: true,
      });
      if (proposed.duplicate) result.memoriesDuplicate += 1;
      if (proposed.conflict) result.memoriesConflict += 1;
      if (item.status === 'active') {
        memoryService.activate(proposed.memory.id, { actor });
        result.memoriesActivated += 1;
      }
      result.memoriesImported += 1;
    } catch {
      result.memoriesRejected += 1;
    }
  }

  return result;
}
