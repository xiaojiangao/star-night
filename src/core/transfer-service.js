import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { listIndexedFiles } from './indexer.js';
import { createMemoryService } from './memory-service.js';
import { getTrace, listRuns } from './trace.js';

export const EXPORT_SCHEMA_VERSION = 1;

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

  const documents = listIndexedFiles(db, projectId).map((row) => ({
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
    app: 'StartNight',
    exportedAt: Date.now(),
    project: { name: path.basename(root) },
    rules,
    memories: memories.map(memoryForExport),
    runs,
    documents,
    sensitiveExcluded,
    handoff,
  };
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
  };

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
