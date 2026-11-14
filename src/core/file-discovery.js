import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { isIgnoredRelPath, isIndexable } from './indexer.js';

const HASH_CACHE = new Map();
const MAX_HASH_BYTES = 64 * 1024 * 1024;

const FORMAT_NAMES = new Map([
  ['.md', 'Markdown'],
  ['.markdown', 'Markdown'],
  ['.mdx', 'Markdown'],
  ['.txt', 'Text'],
  ['.log', 'Text'],
  ['.json', 'JSON'],
  ['.jsonc', 'JSON'],
  ['.pdf', 'PDF'],
  ['.doc', 'DOC'],
  ['.docx', 'DOCX'],
  ['.xls', 'XLS'],
  ['.xlsx', 'XLSX'],
]);

export class FileDiscoveryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FileDiscoveryError';
    this.code = code;
  }
}

export function formatName(ext) {
  return FORMAT_NAMES.get(String(ext || '').toLowerCase()) || 'Unknown';
}

function normalizeRel(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function fileHash(absPath, stat) {
  if (stat.size > MAX_HASH_BYTES) return null;
  const cached = HASH_CACHE.get(absPath);
  if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) {
    return cached.hash;
  }
  let hash;
  try {
    hash = createHash('sha256').update(readFileSync(absPath)).digest('hex');
  } catch {
    return null;
  }
  if (HASH_CACHE.size > 10000) HASH_CACHE.clear();
  HASH_CACHE.set(absPath, { size: stat.size, mtime: stat.mtimeMs, hash });
  return hash;
}

function normalizeExclude(value) {
  return normalizeRel(String(value ?? '').trim()).replace(/\/+$/, '').toLowerCase();
}

const DEFAULT_EXCLUDE_NAMES = new Set([
  '_setup_tmp', 'tmp', 'temp',
  'test', 'tests', '__tests__', 'fixture', 'fixtures',
]);
const DEFAULT_ARTIFACT_PATTERN = /(^|[-_])evidence([-_]|$)/i;

function isDefaultArtifactPath(relPath) {
  return normalizeRel(relPath).split('/').some((part) => (
    DEFAULT_EXCLUDE_NAMES.has(part.toLowerCase()) || DEFAULT_ARTIFACT_PATTERN.test(part)
  ));
}

function isExcluded(relPath, scope = {}) {
  const rel = normalizeRel(relPath).toLowerCase();
  const prefixes = scope.excludes ?? [];
  if (prefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`))) return true;
  const names = new Set((scope.excludeNames ?? []).map((name) => String(name).toLowerCase()));
  if (names.size && normalizeRel(relPath).split('/').some((part) => names.has(part.toLowerCase()))) {
    return true;
  }
  return scope.includeDefaultExcludes !== false && isDefaultArtifactPath(relPath);
}

function walk(root, scope = {}) {
  const files = [];
  const visit = (dir, prefix) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isIgnoredRelPath(rel) || isExcluded(rel, scope)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      let stat;
      try {
        stat = statSync(abs);
      } catch {
        continue;
      }
      files.push({
        absPath: abs,
        relPath: rel,
        ext: path.extname(entry.name).toLowerCase(),
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
        mtimeMs: stat.mtimeMs,
      });
    }
  };
  visit(root, '');
  return files;
}

/**
 * P0-1: the file inventory is the filesystem, not the index table. The index
 * registry only contributes status and chunk counts. This is what lets a
 * .docx/.xyz file be reported as NOT_INDEXED instead of silently disappearing.
 */
export class FileDiscoveryService {
  constructor({
    db,
    projectId,
    root,
    collectionId = null,
    hash = true,
  }) {
    if (!db) throw new FileDiscoveryError('DB_REQUIRED', '文件发现需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.collectionId = collectionId || projectId;
    this.hash = hash;
    this._snapshot = null;
    this._scope = null;
  }

  _loadScope() {
    if (this._scope) return this._scope;
    const excludes = [];
    const excludeNames = [];
    let includeDefaultExcludes = true;
    const configPath = path.join(this.root, '.startnight', 'scope.json');
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      if (Array.isArray(parsed?.exclude)) {
        for (const item of parsed.exclude) {
          const normalized = normalizeExclude(item);
          if (normalized) excludes.push(normalized);
        }
      }
      if (Array.isArray(parsed?.excludeNames)) {
        for (const item of parsed.excludeNames) {
          const name = String(item ?? '').trim().toLowerCase();
          if (name) excludeNames.push(name);
        }
      }
      if (parsed?.includeDefaultExcludes === false) includeDefaultExcludes = false;
    } catch {
      // Scope config is optional; absence is the default.
    }
    const envExcludes = String(process.env.STARTNIGHT_SCOPE_EXCLUDES || '')
      .split(/[;,]/)
      .map(normalizeExclude)
      .filter(Boolean);
    excludes.push(...envExcludes);
    this._scope = {
      root: this.root,
      collectionId: this.collectionId,
      excludes: [...new Set(excludes)],
      excludeNames: [...new Set(excludeNames)],
      includeDefaultExcludes,
      defaultExcludeNames: [...DEFAULT_EXCLUDE_NAMES, '*evidence*'],
      includeUnindexed: true,
      configPath,
    };
    return this._scope;
  }

  scope() {
    const scope = this._loadScope();
    return {
      ...scope,
      excludes: [...scope.excludes],
      excludeNames: [...scope.excludeNames],
      defaultExcludeNames: [...scope.defaultExcludeNames],
    };
  }

  _registry() {
    const rows = this.db.prepare(`
      SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
      FROM files f
      WHERE f.project_id = ?
        AND (f.collection_id IS NULL OR f.collection_id = ?)
    `).all(this.projectId, this.collectionId);
    return new Map(rows.map((row) => [normalizeRel(row.display_path || row.rel_path), row]));
  }

  _row(relPath) {
    const rel = normalizeRel(relPath);
    return this.db.prepare(`
      SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
      FROM files f
      WHERE f.project_id = ?
        AND (f.collection_id IS NULL OR f.collection_id = ?)
        AND (LOWER(COALESCE(f.display_path, f.rel_path)) = LOWER(?)
          OR LOWER(f.rel_path) = LOWER(?))
      LIMIT 1
    `).get(this.projectId, this.collectionId, rel, rel);
  }

  _evaluateDisk(relPath, registryRow) {
    const rel = normalizeRel(relPath);
    const absolute = path.resolve(this.root, rel);
    const relative = path.relative(this.root, absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new FileDiscoveryError('PATH_ESCAPE', '文件路径越界。');
    }
    if (!existsSync(absolute)) {
      return registryRow ? this._deleted(registryRow) : null;
    }
    let stat;
    try {
      stat = statSync(absolute);
    } catch {
      return registryRow ? this._deleted(registryRow) : null;
    }
    if (!stat.isFile()) return null;
    return this._evaluate({
      absPath: absolute,
      relPath: registryRow ? normalizeRel(registryRow.display_path || registryRow.rel_path) : rel,
      ext: path.extname(absolute).toLowerCase(),
      size: stat.size,
      mtime: Math.floor(stat.mtimeMs),
      mtimeMs: stat.mtimeMs,
    }, registryRow);
  }

  _evaluate(file, registryRow) {
    const ext = file.ext;
    const indexable = isIndexable(ext);
    let status = 'NOT_INDEXED';
    let reason = indexable ? '尚未建立内容索引' : `当前索引器不支持 ${ext || '无扩展名'} 格式`;
    let diskHash = null;
    if (this.hash) diskHash = fileHash(file.absPath, file);

    if (registryRow) {
      if (registryRow.index_status === 'error') {
        status = 'FAILED';
        reason = registryRow.index_error || '索引失败';
      } else if (registryRow.index_status === 'pending' || registryRow.index_status === 'indexing') {
        status = 'INDEXING';
        reason = '正在建立索引';
      } else if (this.hash && diskHash && registryRow.hash) {
        if (diskHash !== registryRow.hash) {
          status = 'MODIFIED';
          reason = '文件内容已修改，索引尚未更新';
        } else {
          status = 'CURRENT';
          reason = '文件内容 hash 与索引一致';
        }
      } else if (
        registryRow.size != null && registryRow.size !== file.size
      ) {
        status = 'MODIFIED';
        reason = '文件大小已变化，索引尚未更新';
      } else if (
        registryRow.mtime != null && registryRow.mtime !== file.mtime
      ) {
        status = 'MODIFIED';
        reason = '文件修改时间已变化，索引尚未更新';
      } else {
        status = 'CURRENT';
        reason = '文件与索引一致';
      }
    }

    return {
      path: file.relPath,
      canonicalPath: file.relPath,
      absolutePath: file.absPath,
      exists: true,
      format: formatName(ext),
      ext,
      size: file.size,
      mtime: file.mtime,
      contentHash: diskHash,
      indexed: Boolean(registryRow),
      indexedHash: registryRow?.hash ?? null,
      indexable,
      indexStatus: registryRow?.index_status ?? null,
      chunkCount: registryRow?.chunk_count ?? 0,
      fileId: registryRow?.id ?? null,
      collectionId: registryRow?.collection_id ?? this.collectionId,
      status,
      reason,
    };
  }

  _deleted(row) {
    const rel = normalizeRel(row.display_path || row.rel_path);
    return {
      path: rel,
      canonicalPath: rel,
      absolutePath: path.join(this.root, rel),
      exists: false,
      format: formatName(row.ext),
      ext: row.ext,
      size: row.size ?? null,
      mtime: row.mtime ?? null,
      contentHash: null,
      indexed: true,
      indexedHash: row.hash ?? null,
      indexable: isIndexable(row.ext),
      indexStatus: row.index_status ?? null,
      chunkCount: row.chunk_count ?? 0,
      fileId: row.id,
      collectionId: row.collection_id ?? this.collectionId,
      status: 'DELETED',
      reason: '文件已从磁盘删除，旧索引不能作为当前证据',
    };
  }

  snapshot() {
    if (this._snapshot) return this._snapshot;
    const registry = this._registry();
    const diskFiles = walk(this.root, this._loadScope());
    const seen = new Set();
    const files = diskFiles.map((file) => {
      const rel = normalizeRel(file.relPath);
      seen.add(rel.toLowerCase());
      return this._evaluate(file, registry.get(rel) ?? registry.get(file.relPath));
    });
    const deleted = [];
    for (const row of registry.values()) {
      const rel = normalizeRel(row.display_path || row.rel_path);
      if (!seen.has(rel.toLowerCase())) deleted.push(this._deleted(row));
    }
    this._snapshot = { root: this.root, files, deleted, scannedAt: Date.now() };
    return this._snapshot;
  }

  inventory({ extensions = null, includeDeleted = false } = {}) {
    const snapshot = this.snapshot();
    const wanted = extensions
      ? new Set([...extensions].map((ext) => (ext.startsWith('.') ? ext : `.${ext}`).toLowerCase()))
      : null;
    const files = wanted
      ? snapshot.files.filter((file) => wanted.has(file.ext))
      : snapshot.files;
    return includeDeleted ? [...files, ...snapshot.deleted] : files;
  }

  list(extensions = null) {
    return this.inventory({ extensions });
  }

  count() {
    return this.snapshot().files.length;
  }

  get(relPath) {
    const wanted = normalizeRel(relPath);
    if (!wanted) return null;
    if (isExcluded(wanted, this._loadScope())) return null;
    const row = this._row(wanted);
    try {
      return this._evaluateDisk(wanted, row);
    } catch {
      return null;
    }
  }

  findByName(name) {
    const resolved = this.resolveCandidates(name);
    return resolved.status === 'resolved' ? resolved.file : null;
  }

  /**
   * Resolve a user-supplied filename without guessing. Exact relative paths
   * win; a unique basename is safe; multiple matches are returned as candidates.
   */
  resolveCandidates(name, { preferredPath = null } = {}) {
    const raw = normalizeRel(name);
    if (!raw) return { status: 'not_found', candidates: [] };

    const exact = this.get(raw);
    if (exact) return { status: 'resolved', file: exact, candidates: [exact], resolution: 'exact-path' };

    const wanted = raw.replace(/^.*\//, '').toLowerCase();
    const scope = this._loadScope();
    const matches = walk(this.root, scope).filter(
      (file) => file.relPath.split('/').pop().toLowerCase() === wanted,
    );
    const candidates = matches.map((file) => this._evaluate(file, this._row(file.relPath)));
    const deleted = this._deletedCandidates(wanted)
      .filter((file) => !candidates.some((item) => item.path === file.path));
    const all = [...candidates, ...deleted];

    if (preferredPath) {
      const preferred = normalizeRel(preferredPath).toLowerCase();
      const preferredMatch = all.filter((file) => file.path.toLowerCase() === preferred);
      if (preferredMatch.length === 1) {
        return {
          status: 'resolved',
          file: preferredMatch[0],
          candidates: all,
          resolution: 'active-file-context',
        };
      }
    }

    if (all.length === 0) return { status: 'not_found', candidates: [] };
    if (all.length === 1) {
      return { status: 'resolved', file: all[0], candidates: all, resolution: 'unique-name' };
    }
    return {
      status: 'ambiguous',
      file: null,
      candidates: all.slice(0, 20),
      candidateCount: all.length,
    };
  }

  _deletedCandidates(basename) {
    const rows = this.db.prepare(`
      SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
      FROM files f
      WHERE f.project_id = ?
        AND (f.collection_id IS NULL OR f.collection_id = ?)
        AND (LOWER(f.rel_path) LIKE ? OR LOWER(f.rel_path) = ?)
    `).all(this.projectId, this.collectionId, `%/${basename}`, basename);
    return rows
      .filter((row) => normalizeRel(row.display_path || row.rel_path).split('/').pop().toLowerCase() === basename)
      .filter((row) => !existsSync(path.join(this.root, normalizeRel(row.display_path || row.rel_path))))
      .filter((row) => !isExcluded(normalizeRel(row.display_path || row.rel_path), this._loadScope()))
      .map((row) => this._deleted(row));
  }

  invalidate() {
    this._snapshot = null;
  }

  readCurrent(relPath) {
    const file = this.get(relPath);
    if (!file || !file.exists) {
      throw new FileDiscoveryError('FILE_NOT_FOUND', `文件不存在：${relPath}`);
    }
    if (!isIndexable(file.ext) && !['.md', '.markdown', '.mdx', '.txt', '.log', '.json', '.jsonc', '.pdf'].includes(file.ext)) {
      throw new FileDiscoveryError('UNSUPPORTED_FORMAT', `当前不支持读取 ${file.format} 文件。`);
    }
    const absolute = path.resolve(this.root, file.path);
    const relative = path.relative(this.root, absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new FileDiscoveryError('PATH_ESCAPE', '文件路径越界。');
    }
    if (!existsSync(absolute)) {
      throw new FileDiscoveryError('FILE_NOT_FOUND', `文件不存在：${relPath}`);
    }
    return { ...file, absolutePath: absolute };
  }
}

export function createFileDiscoveryService(options) {
  return new FileDiscoveryService(options);
}
