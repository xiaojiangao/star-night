import {
  lstatSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import path from 'node:path';
import { filterTaskDeniedPaths, isTaskPathDenied } from '../task-access-policy.js';

import { resolveWorkspacePath } from '../tool-gateway.js';
import { extractSymbolDefinitions, isJsTsSymbolPath } from '../js-ts-symbols.js';
import {
  documentInfo,
  globToRegExp,
  handlerError,
  hashBuffer,
  indexedPaths,
  isSensitivePath,
  isTextPath,
  normalizeRelPath,
  previewAt,
  readTextFile,
  sourceRefForFile,
} from './common.js';

const EXCLUDED_DIRS = new Set([
  '.git', '.startnight', 'node_modules', 'dist', 'build', 'target',
  '.idea', '.vscode', 'coverage', 'out', 'bin', 'obj',
]);
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;

function checkCursor(cursor) {
  if (cursor == null || cursor === '') return 0;
  if (!/^\d+$/.test(String(cursor))) {
    throw handlerError('INVALID_CURSOR', 'cursor 必须是非负整数。');
  }
  return Number(cursor);
}

function listEntries({ root, relPath, depth, limit, cursor, indexed, deniedPaths = [] }) {
  const baseRel = normalizeRelPath(relPath);
  const base = resolveWorkspacePath(root, baseRel || '.');
  const baseStat = lstatSync(base);
  if (baseStat.isSymbolicLink()) {
    throw handlerError('SYMLINK_NOT_ALLOWED', '不允许列出符号链接。');
  }
  if (!baseStat.isDirectory()) {
    throw handlerError('NOT_A_DIRECTORY', '目标不是目录。');
  }

  const all = [];
  const walk = (absoluteDir, relativeDir, remaining) => {
    const entries = readdirSync(absoluteDir, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || EXCLUDED_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const absolute = path.join(absoluteDir, entry.name);
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      // Prune denied subtrees before stat or recursive enumeration.
      if (isTaskPathDenied(relative, deniedPaths)) continue;
      if (isSensitivePath(relative)) continue;
      let stat;
      try {
        stat = lstatSync(absolute);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        all.push({
          path: relative,
          type: 'dir',
          size: 0,
          mtime: Math.floor(stat.mtimeMs),
          indexed: false,
        });
        if (remaining > 1) walk(absolute, relative, remaining - 1);
      } else if (stat.isFile()) {
        all.push({
          path: relative,
          type: 'file',
          size: stat.size,
          mtime: Math.floor(stat.mtimeMs),
          indexed: indexed.has(relative.toLowerCase()),
        });
      }
    }
  };
  walk(base, baseRel, depth);

  all.sort((left, right) => left.path.localeCompare(right.path));
  const offset = checkCursor(cursor);
  const selected = all.slice(offset, offset + limit);
  const truncated = offset + selected.length < all.length;
  return {
    entries: selected,
    ...(truncated ? { nextCursor: String(offset + selected.length) } : {}),
    truncated,
  };
}

function statPath({ root, db, projectId, relPath }) {
  const rel = normalizeRelPath(relPath);
  if (isSensitivePath(rel)) {
    throw handlerError('SENSITIVE_PATH', '不读取密钥/凭据文件。');
  }
  let absolute;
  try {
    absolute = resolveWorkspacePath(root, rel);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { path: rel, exists: false };
    }
    throw error;
  }
  let stat;
  try {
    stat = lstatSync(absolute);
  } catch (error) {
    if (error.code === 'ENOENT') return { path: rel, exists: false };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    throw handlerError('SYMLINK_NOT_ALLOWED', '不允许读取符号链接。');
  }
  if (stat.isDirectory()) {
    return {
      path: rel,
      exists: true,
      type: 'dir',
      size: 0,
      mtime: Math.floor(stat.mtimeMs),
    };
  }
  if (!stat.isFile()) {
    throw handlerError('UNSUPPORTED_FILE_TYPE', '目标不是普通文件。');
  }
  const doc = documentInfo(db, projectId, rel);
  return {
    path: rel,
    exists: true,
    type: 'file',
    size: stat.size,
    mtime: Math.floor(stat.mtimeMs),
    ...(stat.size <= MAX_HASH_BYTES
      ? { contentHash: hashBuffer(readFileSync(absolute)) }
      : {}),
    ...(doc?.documentId ? { documentId: doc.documentId } : {}),
    ...(doc?.versionId ? { versionId: doc.versionId } : {}),
    ...(doc?.versionNumber != null ? { versionNumber: doc.versionNumber } : {}),
  };
}

async function readFile({ root, db, projectId, args }) {
  const rel = normalizeRelPath(args.path);
  if (isSensitivePath(rel)) {
    throw handlerError('SENSITIVE_PATH', '不读取密钥/凭据文件。');
  }
  const absolute = resolveWorkspacePath(root, rel);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    throw handlerError('SYMLINK_NOT_ALLOWED', '不允许读取符号链接。');
  }
  if (!stat.isFile()) throw handlerError('NOT_A_FILE', '目标不是文件。');
  if (!isTextPath(rel)) {
    throw handlerError('UNSUPPORTED_FORMAT', '当前只读工具只读取文本/代码文件。');
  }
  const maxBytes = args.maxBytes ?? 262144;
  const { text, contentHash } = readTextFile(absolute, maxBytes);
  const lines = text.split('\n');
  let selected = text;
  if (args.lineStart != null || args.lineEnd != null) {
    const start = args.lineStart ?? 1;
    const end = args.lineEnd ?? lines.length;
    if (start < 1 || end < start) {
      throw handlerError('INVALID_RANGE', 'lineEnd 必须大于等于 lineStart。');
    }
    selected = lines.slice(start - 1, end).join('\n');
  }
  const doc = documentInfo(db, projectId, rel);
  return {
    content: {
      path: rel,
      text: selected,
      encoding: 'utf8',
      lineCount: lines.length,
      contentHash,
      ...(doc?.versionId ? { versionId: doc.versionId } : {}),
      truncated: false,
      authority: 'data',
    },
    sourceRef: sourceRefForFile(rel),
    taint: ['untrusted-content'],
  };
}

async function searchFiles({ root, fileDiscovery, args, context = {} }) {
  if (!fileDiscovery) {
    throw handlerError('FILE_DISCOVERY_REQUIRED', '文件搜索需要 FileDiscoveryService。');
  }
  // Search must observe files created or changed since the last inventory
  // snapshot (including files created by the current task). The cached
  // FileDiscovery snapshot is still reused by other readers until this point.
  fileDiscovery.invalidate?.();
  const query = String(args.query);
  const kind = args.kind ?? 'content';
  const maxResults = args.maxResults ?? 30;
  const glob = globToRegExp(args.glob);
  // Search only needs candidate paths. Prefer the fresh lightweight scan
  // to avoid loading registry rows and hashing every project file first.
  const candidates = typeof fileDiscovery.listPathsAsync === 'function'
    ? await fileDiscovery.listPathsAsync()
    : typeof fileDiscovery.listPaths === 'function'
      ? fileDiscovery.listPaths()
      : fileDiscovery.list();
  const files = candidates
    .filter((file) => !isTaskPathDenied(file.path, context.deniedPaths))
    .filter((file) => !isSensitivePath(file.path))
    .filter((file) => !glob || glob.test(file.path));
  const hits = [];
  let total = 0;

  if (kind === 'symbol') {
    const symbolQuery = query.trim();
    for (const file of files) {
      if (hits.length >= maxResults) break;
      if (!isJsTsSymbolPath(file.path)) continue;
      let absolute;
      try {
        absolute = resolveWorkspacePath(root, file.path);
      } catch {
        continue;
      }
      let text;
      let contentHash;
      try {
        const read = readTextFile(absolute, MAX_SEARCH_FILE_BYTES);
        text = read.text;
        contentHash = read.contentHash;
      } catch {
        continue;
      }
      let definitions;
      try {
        definitions = extractSymbolDefinitions(text, file.path);
      } catch {
        // Malformed or unsupported syntax is skipped for this file; other
        // files in the project remain searchable.
        continue;
      }
      const lines = text.split('\n');
      for (const definition of definitions) {
        if (definition.name !== symbolQuery && definition.qualifiedName !== symbolQuery) continue;
        total += 1;
        if (hits.length >= maxResults) break;
        const lineText = String(lines[definition.line - 1] ?? '').trim();
        hits.push({
          path: file.path,
          line: definition.line,
          preview: lineText.length > 200 ? `${lineText.slice(0, 200)}…` : lineText,
          locator: `L${definition.line}`,
          contentHash,
        });
      }
    }
    return {
      content: {
        hits,
        total,
        truncated: hits.length >= maxResults,
      },
      sourceRef: 'workspace:search',
      taint: ['untrusted-content'],
    };
  }

  for (const file of files) {
    if (hits.length >= maxResults) break;
    if (kind === 'name') {
      if (!file.path.toLowerCase().includes(query.toLowerCase())) continue;
      total += 1;
      hits.push({
        path: file.path,
        line: 0,
        preview: file.path,
        locator: 'name',
      });
      continue;
    }
    if (!isTextPath(file.path)) continue;
    let absolute;
    try {
      absolute = resolveWorkspacePath(root, file.path);
    } catch {
      continue;
    }
    let text;
    let contentHash;
    try {
      const read = readTextFile(absolute, MAX_SEARCH_FILE_BYTES);
      text = read.text;
      contentHash = read.contentHash;
    } catch {
      continue;
    }
    if (!text.toLowerCase().includes(query.toLowerCase())) continue;
    const lines = text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].toLowerCase().includes(query.toLowerCase())) continue;
      total += 1;
      if (hits.length >= maxResults) break;
      const lineStart = index === 0 ? 0 : lines.slice(0, index).join('\n').length + 1;
      hits.push({
        path: file.path,
        line: index + 1,
        preview: previewAt(text, lineStart),
        locator: `L${index + 1}`,
        contentHash,
      });
    }
  }

  return {
    content: {
      hits,
      total,
      truncated: hits.length >= maxResults,
    },
    sourceRef: 'workspace:search',
    taint: ['untrusted-content'],
  };
}

export function createWorkspaceHandlers({
  db,
  projectId,
  root,
  fileDiscovery = null,
}) {
  return {
    'workspace.list': async (args, context = {}) => {
      const limit = args.limit ?? 200;
      const depth = args.depth ?? 1;
      const indexed = indexedPaths(db, projectId);
      const listing = listEntries({
        root,
        relPath: args.path ?? '',
        depth,
        limit,
        cursor: args.cursor,
        indexed,
        deniedPaths: context.deniedPaths,
      });
      return {
        content: {
          ...listing,
          entries: filterTaskDeniedPaths(listing.entries, context.deniedPaths),
        },
        sourceRef: `workspace:${normalizeRelPath(args.path ?? '') || '.'}`,
      };
    },
    'file.stat': async (args) => {
      const content = statPath({ root, db, projectId, relPath: args.path });
      return {
        content,
        sourceRef: sourceRefForFile(args.path),
        taint: content.exists ? ['untrusted-content'] : [],
      };
    },
    'file.read': async (args) => readFile({ root, db, projectId, args }),
    'file.search': async (args, context = {}) => searchFiles({ root, fileDiscovery, args, context }),
  };
}

export { statPath };
