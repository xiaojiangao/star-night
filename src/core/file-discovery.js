import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';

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
  ['.pptx', 'PPTX'],
  ['.ppt', 'PPT'],
  ['.pptm', 'PPTM'],
  ['.docm', 'DOCM'],
  ['.xlsm', 'XLSM'],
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

/**
 * Candidate / listing order is deterministic and independent of mtime:
 * shorter relative paths first, then lexical order. "第一个" must not depend
 * on which file happened to be scanned or modified last.
 */
export function compareByPathLength(a, b) {
  const left = normalizeRel(a?.path ?? a?.relPath ?? '');
  const right = normalizeRel(b?.path ?? b?.relPath ?? '');
  if (left.length !== right.length) return left.length - right.length;
  return left.localeCompare(right);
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

const DEFAULT_EXCLUDE_NAMES = new Set(['_setup_tmp', 'tmp', 'temp']);

function exclusionFor(relPath, scope = {}) {
  const rel = normalizeRel(relPath).toLowerCase();
  const prefixes = scope.excludes ?? [];
  const prefix = prefixes.find((item) => rel === item || rel.startsWith(`${item}/`));
  if (prefix) {
    return { excluded: true, reason: `用户 Scope 排除前缀：${prefix}` };
  }
  const names = new Set((scope.excludeNames ?? []).map((name) => String(name).toLowerCase()));
  const named = normalizeRel(relPath).split('/').find((part) => names.has(part.toLowerCase()));
  if (named) {
    return { excluded: true, reason: `用户 Scope 排除目录名：${named}` };
  }
  if (scope.includeDefaultExcludes !== false) {
    const part = normalizeRel(relPath).split('/').find((item) => DEFAULT_EXCLUDE_NAMES.has(item.toLowerCase()));
    if (part) {
      return { excluded: true, reason: `默认排除临时目录：${part}` };
    }
  }
  return { excluded: false, reason: null };
}

function isExcluded(relPath, scope = {}) {
  return exclusionFor(relPath, scope).excluded;
}

/**
 * Physical scan only. Scope exclusions are evaluated later so the service can
 * report "filesystem found / scope allowed / scope excluded" separately.
 */
function scan(root) {
  const files = [];
  const errors = [];
  const visit = (dir, prefix) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      errors.push({
        path: prefix || '.',
        code: err.code ?? 'READ_ERROR',
        message: err.message,
      });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isIgnoredRelPath(rel)) continue;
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
      } catch (err) {
        errors.push({
          path: rel,
          code: err.code ?? 'STAT_ERROR',
          message: err.message,
        });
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
  return {
    files,
    errors,
    scanComplete: errors.length === 0,
  };
}

/**
 * Async path-only scan for latency-sensitive search. It avoids per-file stat
 * calls and periodically yields so large workspaces do not monopolize the
 * Electron main process / Node event loop.
 */
async function scanPaths(root) {
  const files = [];
  const errors = [];
  let visited = 0;
  const visit = async (dir, prefix) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push({ path: prefix || '.', code: err.code ?? 'READ_ERROR', message: err.message });
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      visited += 1;
      if (visited % 256 === 0) await yieldToEventLoop();
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isIgnoredRelPath(rel) || entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(abs, rel);
      } else if (entry.isFile()) {
        files.push({ relPath: rel });
      }
    }
  };
  await visit(root, '');
  return { files, errors, scanComplete: errors.length === 0 };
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
    scanner = scan,
    pathScanner = scanPaths,
  }) {
    if (!db) throw new FileDiscoveryError('DB_REQUIRED', '文件发现需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.collectionId = collectionId || projectId;
    this.hash = hash;
    this.scanner = scanner;
    this.pathScanner = pathScanner;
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
      defaultExcludeNames: [...DEFAULT_EXCLUDE_NAMES],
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

  _evaluate(file, registryRow, scope = this._loadScope()) {
    const ext = file.ext;
    const indexable = isIndexable(ext);
    const exclusion = exclusionFor(file.relPath, scope);
    let status = 'NOT_INDEXED';
    let reason = indexable ? '尚未建立内容索引' : `当前索引器不支持 ${ext || '无扩展名'} 格式`;
    let diskHash = null;
    if (this.hash) diskHash = fileHash(file.absPath, file);

    if (registryRow) {
      if (registryRow.index_status === 'error') {
        status = 'FAILED';
        reason = registryRow.index_error || '索引失败';
      } else if (registryRow.index_status === 'skipped') {
        status = 'SKIPPED';
        reason = registryRow.index_error || '当前索引器不支持该格式';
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

    let indexWarnings = [];
    try {
      const parsedWarnings = registryRow?.index_warnings
        ? JSON.parse(registryRow.index_warnings)
        : [];
      indexWarnings = Array.isArray(parsedWarnings) ? parsedWarnings : [];
    } catch {
      indexWarnings = [];
    }
    if (indexWarnings.length) reason = `${reason}；部分内容未索引`;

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
      indexed: Boolean(registryRow && registryRow.index_status !== 'skipped'),
      indexedHash: registryRow?.hash ?? null,
      indexable,
      indexStatus: registryRow?.index_status ?? null,
      indexWarnings,
      chunkCount: registryRow?.chunk_count ?? 0,
      fileId: registryRow?.id ?? null,
      collectionId: registryRow?.collection_id ?? this.collectionId,
      status,
      reason,
      inScope: !exclusion.excluded,
      excluded: exclusion.excluded,
      excludeReason: exclusion.reason,
    };
  }

  _deleted(row, scope = this._loadScope()) {
    const rel = normalizeRel(row.display_path || row.rel_path);
    const exclusion = exclusionFor(rel, scope);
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
      inScope: !exclusion.excluded,
      excluded: exclusion.excluded,
      excludeReason: exclusion.reason,
    };
  }

  snapshot() {
    if (this._snapshot) return this._snapshot;
    const registry = this._registry();
    const scope = this._loadScope();
    const scanned = this.scanner(this.root);
    const seen = new Set();
    const files = scanned.files.map((file) => {
      const rel = normalizeRel(file.relPath);
      seen.add(rel.toLowerCase());
      return this._evaluate(file, registry.get(rel) ?? registry.get(file.relPath), scope);
    });
    const deleted = [];
    for (const row of registry.values()) {
      const rel = normalizeRel(row.display_path || row.rel_path);
      if (!seen.has(rel.toLowerCase())) deleted.push(this._deleted(row, scope));
    }
    const inScope = files.filter((file) => file.inScope);
    const excluded = files.filter((file) => !file.inScope);
    this._snapshot = {
      root: this.root,
      files,
      inScope,
      excluded,
      deleted,
      scanComplete: scanned.scanComplete,
      scanErrors: scanned.errors,
      scannedAt: Date.now(),
    };
    return this._snapshot;
  }

  inventory({ extensions = null, includeDeleted = false, includeExcluded = false } = {}) {
    const snapshot = this.snapshot();
    const wanted = extensions
      ? new Set([...extensions].map((ext) => (ext.startsWith('.') ? ext : `.${ext}`).toLowerCase()))
      : null;
    const source = includeExcluded
      ? snapshot.files
      : snapshot.inScope;
    const files = (wanted
      ? source.filter((file) => wanted.has(file.ext))
      : source).slice().sort(compareByPathLength);
    if (!includeDeleted) return files;
    const deleted = (wanted
      ? snapshot.deleted.filter((file) => wanted.has(file.ext))
      : snapshot.deleted).slice().sort(compareByPathLength);
    return [...files, ...deleted.filter((file) => includeExcluded || file.inScope)];
  }

  inventoryStats({ extensions = null } = {}) {
    const snapshot = this.snapshot();
    const wanted = extensions
      ? new Set([...extensions].map((ext) => (ext.startsWith('.') ? ext : `.${ext}`).toLowerCase()))
      : null;
    const matches = (file) => !wanted || wanted.has(file.ext);
    const filesystem = snapshot.files.filter(matches).length;
    const inScope = snapshot.inScope.filter(matches).length;
    const excluded = snapshot.excluded.filter(matches).length;
    return {
      filesystem,
      inScope,
      excluded,
      scanComplete: snapshot.scanComplete,
      scanErrors: snapshot.scanErrors,
    };
  }

  /**
   * Fresh, lightweight filesystem paths for tools that only need candidate
   * names. Unlike inventory(), this avoids registry queries and per-file
   * content hashing while preserving current-disk visibility and Scope rules.
   */
  async listPathsAsync() {
    const scope = this._loadScope();
    const scanned = await this.pathScanner(this.root);
    if (!scanned.scanComplete) {
      throw new FileDiscoveryError(
        'SCAN_INCOMPLETE',
        '项目文件扫描不完整，不能把部分结果当作完整搜索结果。',
      );
    }
    return scanned.files
      .filter((file) => !exclusionFor(file.relPath, scope).excluded)
      .map((file) => ({ path: normalizeRel(file.relPath) }));
  }

  listPaths() {
    const scope = this._loadScope();
    const scanned = this.scanner(this.root);
    if (!scanned.scanComplete) {
      throw new FileDiscoveryError(
        'SCAN_INCOMPLETE',
        '项目文件扫描不完整，不能把部分结果当作完整搜索结果。',
        { errors: scanned.errors ?? [] },
      );
    }
    return scanned.files
      .filter((file) => !exclusionFor(file.relPath, scope).excluded)
      .map((file) => ({ path: normalizeRel(file.relPath) }));
  }

  list(extensions = null) {
    return this.inventory({ extensions });
  }

  count() {
    return this.snapshot().inScope.length;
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
    return resolved.status === 'found' ? resolved.file : null;
  }

  /**
   * Resolve a user-supplied filename without guessing. Exact relative paths
   * win; a unique basename is safe; multiple matches are returned as candidates.
   */
  resolveCandidates(name, { preferredPath = null, allowScopeExtension = true } = {}) {
    const raw = normalizeRel(name);
    if (!raw) return { status: 'not_found', candidates: [], filesystemCandidates: 0, inScopeCandidates: 0, excludedCandidates: 0 };
    const scope = this._loadScope();
    const scanned = this.scanner(this.root);
    const physical = scanned.files;
    const explicitPath = raw.includes('/') || raw.includes('\\');

    // Exact relative path: read-only scope extension is allowed because the
    // user explicitly named the path; the workspace root boundary still holds.
    if (explicitPath) {
      const abs = path.resolve(this.root, raw);
      const relative = path.relative(this.root, abs);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        return {
          status: 'access_denied',
          target: raw,
          candidates: [],
          filesystemCandidates: 0,
          inScopeCandidates: 0,
          excludedCandidates: 0,
          reason: '目标路径超出授权 Workspace。',
          scanComplete: scanned.scanComplete,
        };
      }
      const exactFile = physical.find((file) => normalizeRel(file.relPath).toLowerCase() === raw.toLowerCase());
      if (exactFile) {
        const evaluated = this._evaluate(exactFile, this._row(exactFile.relPath), scope);
        if (evaluated.excluded && !allowScopeExtension) {
          return {
            status: 'out_of_scope',
            file: null,
            target: raw,
            candidates: [evaluated],
            inScopeCandidates: [],
            excludedCandidates: [evaluated],
            candidateCount: 1,
            filesystemCandidates: 1,
            scanComplete: scanned.scanComplete,
            scanErrors: scanned.errors,
          };
        }
        return {
          status: 'found',
          file: evaluated,
          candidates: [evaluated],
          resolution: evaluated.excluded ? 'explicit-path-scope-extension' : 'exact-path',
          scopeExtended: evaluated.excluded,
          filesystemCandidates: 1,
          inScopeCandidates: evaluated.excluded ? 0 : 1,
          excludedCandidates: evaluated.excluded ? 1 : 0,
          scanComplete: scanned.scanComplete,
          scanErrors: scanned.errors,
        };
      }
      const row = this._row(raw);
      if (row && !existsSync(abs)) {
        const deleted = this._deleted(row, scope);
        return {
          status: 'not_found',
          file: deleted,
          candidates: [deleted],
          resolution: 'deleted',
          filesystemCandidates: 0,
          inScopeCandidates: 0,
          excludedCandidates: 0,
          scanComplete: scanned.scanComplete,
          scanErrors: scanned.errors,
        };
      }
      if (!scanned.scanComplete) {
        return {
          status: 'scan_incomplete',
          target: raw,
          candidates: [],
          filesystemCandidates: 0,
          inScopeCandidates: 0,
          excludedCandidates: 0,
          reason: '无法完成文件扫描，不能确认文件是否存在。',
          scanComplete: false,
          scanErrors: scanned.errors,
        };
      }
      return {
        status: 'not_found',
        target: raw,
        candidates: [],
        filesystemCandidates: 0,
        inScopeCandidates: 0,
        excludedCandidates: 0,
        scanComplete: true,
      };
    }

    const wanted = raw.toLowerCase();
    const matches = physical.filter(
      (file) => file.relPath.split('/').pop().toLowerCase() === wanted,
    );
    const all = matches
      .map((file) => this._evaluate(file, this._row(file.relPath), scope))
      .sort(compareByPathLength);
    const deleted = this._deletedCandidates(wanted, scope)
      .filter((file) => !all.some((item) => item.path === file.path))
      .sort(compareByPathLength);
    const inScope = all.filter((file) => file.inScope).sort(compareByPathLength);
    const excluded = all.filter((file) => !file.inScope).sort(compareByPathLength);
    const candidates = [...all, ...deleted];

    if (preferredPath) {
      const preferred = normalizeRel(preferredPath).toLowerCase();
      const preferredMatch = inScope.filter((file) => file.path.toLowerCase() === preferred);
      if (preferredMatch.length === 1) {
        return {
          status: 'found',
          file: preferredMatch[0],
          candidates,
          inScopeCandidates: inScope,
          excludedCandidates: excluded,
          resolution: 'active-file-context',
          filesystemCandidates: all.length + deleted.length,
          scanComplete: scanned.scanComplete,
          scanErrors: scanned.errors,
        };
      }
    }

    if (inScope.length === 1) {
      return {
        status: 'found',
        file: inScope[0],
        candidates,
        inScopeCandidates: inScope,
        excludedCandidates: excluded,
        resolution: 'unique-name',
        filesystemCandidates: all.length + deleted.length,
        scanComplete: scanned.scanComplete,
        scanErrors: scanned.errors,
      };
    }
    if (inScope.length > 1) {
      return {
        status: 'ambiguous',
        file: null,
        candidates: inScope.slice(0, 20),
        inScopeCandidates: inScope,
        excludedCandidates: excluded,
        candidateCount: inScope.length,
        filesystemCandidates: all.length + deleted.length,
        scanComplete: scanned.scanComplete,
        scanErrors: scanned.errors,
      };
    }
    if (excluded.length) {
      return {
        status: 'out_of_scope',
        file: null,
        target: raw,
        candidates: excluded.slice(0, 20),
        inScopeCandidates: [],
        excludedCandidates: excluded,
        candidateCount: excluded.length,
        filesystemCandidates: all.length + deleted.length,
        scanComplete: scanned.scanComplete,
        scanErrors: scanned.errors,
      };
    }
    if (!scanned.scanComplete) {
      return {
        status: 'scan_incomplete',
        target: raw,
        candidates: [],
        inScopeCandidates: [],
        excludedCandidates: [],
        filesystemCandidates: all.length,
        scanComplete: false,
        scanErrors: scanned.errors,
      };
    }
    return {
      status: 'not_found',
      target: raw,
      candidates: deleted,
      inScopeCandidates: [],
      excludedCandidates: [],
      filesystemCandidates: deleted.length,
      scanComplete: true,
      scanErrors: scanned.errors,
    };
  }

  _deletedCandidates(basename, scope = this._loadScope()) {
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
      .map((row) => this._deleted(row, scope));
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
