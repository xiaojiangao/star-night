import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

import { deleteCodeRelations, extractCodeRelations, writeCodeRelations } from './code-relations.js';
import { parseDocx } from './docx.js';
import { legacyDocChunks, parseLegacyDoc } from './legacy-doc.js';
import { parseXlsx } from './xlsx.js';
import { parsePptx } from './pptx.js';
import {
  EMBEDDING_DIM,
  EMBEDDING_MODEL,
  embedText,
  vectorToBuffer,
} from './embedding.js';
import { createMemoryService } from './memory-service.js';
import { markCitationsSourceChanged, markCitationsSourceDeleted } from './trace.js';
import { chunkText, tokenize } from './text.js';

const MARKDOWN_EXT = new Set(['.md', '.markdown', '.mdx']);
const TEXT_EXT = new Set(['.txt', '.log', '.rst', '.adoc', '.org', '.tex']);
const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.astro',
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.css', '.scss', '.less', '.html', '.htm', '.xml', '.svg',
  '.sql', '.py', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.h',
  '.cpp', '.hpp', '.cc', '.cs', '.rb', '.php', '.swift', '.sh', '.bash',
  '.zsh', '.ps1', '.lua', '.gradle', '.proto',
]);
const TABLE_EXT = new Set(['.csv', '.tsv']);
const PDF_EXT = new Set(['.pdf']);
const DOCX_EXT = new Set(['.docx']);
const DOC_EXT = new Set(['.doc']);
const XLSX_EXT = new Set(['.xlsx']);
const PPTX_EXT = new Set(['.pptx']);

const IGNORE_DIRS = new Set([
  '.git', '.hg', '.svn', '.startnight',
  'node_modules', 'bower_components', 'vendor',
  'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.output',
  'target', 'bin', 'obj', '__pycache__', '.venv', 'venv', 'env',
  '.idea', '.vscode', '.vs', '.pytest_cache', '.mypy_cache',
  'Library', 'AppData', '$RECYCLE.BIN', 'System Volume Information',
]);

const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_DOC_BYTES = 200 * 1024 * 1024;

export function classifyExt(ext) {
  const lower = String(ext || '').toLowerCase();
  if (MARKDOWN_EXT.has(lower)) return 'markdown';
  if (TEXT_EXT.has(lower)) return 'text';
  if (CODE_EXT.has(lower)) return 'code';
  if (TABLE_EXT.has(lower)) return 'table';
  if (PDF_EXT.has(lower)) return 'pdf';
  if (DOC_EXT.has(lower)) return 'doc';
  if (DOCX_EXT.has(lower)) return 'docx';
  if (XLSX_EXT.has(lower)) return 'xlsx';
  if (PPTX_EXT.has(lower)) return 'pptx';
  return null;
}

export function isIndexable(ext) {
  return classifyExt(ext) !== null;
}

const IGNORE_FILE_PATTERNS = [/\.swp$/i, /~$/, /^4913$/, /\.tmp$/i, /^~\$/];

/**
 * Shared by the folder walker and the file watcher so both agree on what is
 * project content versus tooling noise.
 */
export function isIgnoredRelPath(relPath) {
  const normalized = String(relPath ?? '').replace(/\\/g, '/');
  if (!normalized) return true;
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length) return true;
  const name = parts[parts.length - 1];
  if (IGNORE_FILE_PATTERNS.some((pattern) => pattern.test(name))) return true;
  return parts.some((part) => part.startsWith('.') || IGNORE_DIRS.has(part));
}

function toRelPath(root, absPath) {
  return path.relative(root, absPath).split(path.sep).join('/');
}

export function walkFiles(root) {
  const files = [];

  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absPath = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        visit(absPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const relPath = toRelPath(root, absPath);
      if (isIgnoredRelPath(relPath)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      let stat;
      try {
        stat = statSync(absPath);
      } catch {
        continue;
      }
      files.push({
        absPath,
        relPath: toRelPath(root, absPath),
        ext,
        size: stat.size,
        mtime: Math.floor(stat.mtimeMs),
      });
    }
  };

  visit(root);
  return files;
}

export function extractPdfPages(absPath) {
  let output;
  try {
    output = execFileSync(
      'pdftotext',
      ['-layout', '-enc', 'UTF-8', absPath, '-'],
      { maxBuffer: MAX_PDF_BYTES * 2, windowsHide: true },
    ).toString('utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new Error('未找到 pdftotext。请安装 Poppler，或先把 PDF 转成文本再索引。');
    }
    throw new Error(`PDF 解析失败：${err.message}`);
  }

  const pages = output
    .split('\f')
    .map((text, index) => ({ page: index + 1, text }))
    .filter((page) => page.text.trim());

  if (!pages.length) {
    throw new Error('PDF 未提取到文本，可能是扫描件；M0-A 暂不做 OCR。');
  }
  return pages;
}

export function parseContent({ absPath, category, buffer }) {
  if (category === 'docx') {
    const parsed = parseDocx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`DOCX 没有可索引正文：${parsed.warnings.join('；') || 'empty'}`);
    }
    return parsed.chunks;
  }

  if (category === 'xlsx') {
    const parsed = parseXlsx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`XLSX 没有可索引单元格：${parsed.warnings.join('；') || 'empty'}`);
    }
    return parsed.chunks;
  }

  if (category === 'pptx') {
    const parsed = parsePptx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`PPTX 没有可索引文本：${parsed.warnings.join('；') || 'empty'}`);
    }
    return parsed.chunks;
  }

  if (category === 'pdf') {
    const pages = extractPdfPages(absPath);
    const chunks = [];
    for (const page of pages) {
      chunks.push(...chunkText(page.text, {
        kind: 'pdf',
        page: page.page,
        maxChars: 1600,
        overlapLines: 4,
      }));
    }
    return chunks;
  }

  if (buffer.includes(0)) {
    throw new Error('文件看起来是二进制，已跳过。');
  }

  const text = buffer.toString('utf8');
  if (!text.trim()) return [];

  const options = category === 'code'
    ? { kind: 'code', maxChars: 1600, overlapLines: 4 }
    : category === 'markdown'
      ? { kind: 'markdown', maxChars: 1400, overlapLines: 8 }
      : { kind: category, maxChars: 1200, overlapLines: 6 };

  return chunkText(text, options);
}

/**
 * Async parse entry used by the index worker and async callers. Only legacy
 * .doc needs to yield; all other formats stay synchronous inside this call.
 */
export async function parseContentWithMetaAsync({ absPath, category, buffer }) {
  if (category === 'doc') {
    const parsed = await parseLegacyDoc(buffer);
    return {
      chunks: legacyDocChunks(parsed.text),
      status: 'ready',
      warnings: parsed.warnings,
    };
  }
  return parseContentWithMeta({ absPath, category, buffer });
}

export function parseContentWithMeta({ absPath, category, buffer }) {
  if (category === 'docx') {
    const parsed = parseDocx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`DOCX 没有可索引正文：${parsed.warnings.join('；') || 'empty'}`);
    }
    return {
      chunks: parsed.chunks,
      status: parsed.status,
      warnings: parsed.warnings,
    };
  }
  if (category === 'xlsx') {
    const parsed = parseXlsx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`XLSX 没有可索引单元格：${parsed.warnings.join('；') || 'empty'}`);
    }
    return {
      chunks: parsed.chunks,
      status: parsed.status,
      warnings: parsed.warnings,
    };
  }
  if (category === 'pptx') {
    const parsed = parsePptx(buffer);
    if (parsed.status === 'unsupported') {
      throw new Error(`PPTX 没有可索引文本：${parsed.warnings.join('；') || 'empty'}`);
    }
    return {
      chunks: parsed.chunks,
      status: parsed.status,
      warnings: parsed.warnings,
    };
  }
  return {
    chunks: parseContent({ absPath, category, buffer }),
    status: 'ready',
    warnings: [],
  };
}

function deleteChunksForFile(db, fileId) {
  const rows = db.prepare('SELECT id, rowid FROM chunks WHERE file_id = ?').all(fileId);
  const deleteFts = db.prepare('DELETE FROM chunks_fts WHERE rowid = ?');
  const deleteVector = db.prepare('DELETE FROM chunk_vectors WHERE chunk_id = ?');
  for (const row of rows) {
    deleteFts.run(row.rowid);
    deleteVector.run(row.id);
  }
  db.prepare('DELETE FROM chunks WHERE file_id = ?').run(fileId);
  deleteCodeRelations(db, fileId);
}

/**
 * A file that changed but can no longer be parsed must not keep serving its
 * previous chunks as evidence. Clear them in their own transaction so the
 * failure path cannot leave stale text behind.
 */
function clearFileChunks(db, fileId) {
  if (!fileId) return;
  try {
    db.exec('BEGIN');
    deleteChunksForFile(db, fileId);
    db.exec('COMMIT');
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
  }
}

function upsertFile(db, projectId, file, {
  hash, status, error = null, warnings = [], existing,
}) {
  const id = existing?.id ?? randomUUID();
  const warningJson = warnings.length ? JSON.stringify(warnings) : null;
  db.prepare(`
    INSERT INTO files
      (id, project_id, collection_id, rel_path, display_path, ext, size, mtime,
       hash, index_status, index_error, index_warnings)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, rel_path) DO UPDATE SET
      collection_id = excluded.collection_id,
      display_path = excluded.display_path,
      ext = excluded.ext,
      size = excluded.size,
      mtime = excluded.mtime,
      hash = excluded.hash,
      index_status = excluded.index_status,
      index_error = excluded.index_error,
      index_warnings = excluded.index_warnings
  `).run(
    id,
    projectId,
    file.collectionId ?? null,
    file.relPath,
    file.displayPath ?? file.relPath,
    file.ext,
    file.size,
    file.mtime,
    hash,
    status,
    error,
    warningJson,
  );
  const row = db.prepare(
    'SELECT id FROM files WHERE project_id = ? AND rel_path = ?',
  ).get(projectId, file.relPath);
  return row?.id ?? id;
}

function insertChunks(db, fileId, chunks) {
  const insertChunk = db.prepare(`
    INSERT INTO chunks
      (id, file_id, ordinal, kind, heading, start_line, end_line, page,
       anchor, block_kind, heading_path, content, token_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFts = db.prepare(
    'INSERT INTO chunks_fts (rowid, chunk_id, tokens) VALUES (?, ?, ?)',
  );
  const insertVector = db.prepare(`
    INSERT INTO chunk_vectors (chunk_id, model, dim, vector, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  for (const chunk of chunks) {
    const id = randomUUID();
    const tokens = tokenize(chunk.content);
    const result = insertChunk.run(
      id,
      fileId,
      chunk.ordinal,
      chunk.kind,
      chunk.heading ?? null,
      chunk.startLine ?? null,
      chunk.endLine ?? null,
      chunk.page ?? null,
      chunk.anchor ?? null,
      chunk.blockKind ?? null,
      chunk.headingPath ?? null,
      chunk.content,
      tokens.length,
    );
    insertFts.run(result.lastInsertRowid, id, tokens.join(' '));
    insertVector.run(
      id,
      EMBEDDING_MODEL,
      EMBEDDING_DIM,
      vectorToBuffer(embedText(chunk.content)),
      Date.now(),
    );
  }
}

/**
 * Chunks indexed before vectors existed (or imported from an older database)
 * are embedded lazily. Index can always be rebuilt; vectors are local-only.
 */
export function ensureChunkVectors(db, projectId) {
  const rows = db.prepare(`
    SELECT c.id, c.content
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    LEFT JOIN chunk_vectors v ON v.chunk_id = c.id
    WHERE f.project_id = ? AND v.chunk_id IS NULL
  `).all(projectId);
  if (!rows.length) return 0;
  const insert = db.prepare(`
    INSERT OR REPLACE INTO chunk_vectors (chunk_id, model, dim, vector, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  db.exec('BEGIN');
  try {
    for (const row of rows) {
      insert.run(
        row.id,
        EMBEDDING_MODEL,
        EMBEDDING_DIM,
        vectorToBuffer(embedText(row.content)),
        Date.now(),
      );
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
  return rows.length;
}

export function maxBytesFor(category) {
  if (category === 'doc') return MAX_DOC_BYTES;
  return ['pdf', 'docx', 'xlsx', 'pptx'].includes(category) ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
}

/**
 * Read a file and hash it. The parse step is deliberately separate so indexing
 * workers never need a database connection.
 */
export function readAndHashFile(file, { allowBinary = false } = {}) {
  const buffer = readFileSync(file.absPath);
  if (!allowBinary && buffer.includes(0)) {
    throw new Error('文件看起来是二进制，已跳过。');
  }
  return {
    buffer,
    hash: createHash('sha256').update(buffer).digest('hex'),
  };
}

export function existingManifest(db, projectId, collectionId = null) {
  const rows = collectionId
    ? db.prepare(`
        SELECT id, rel_path, hash, index_status FROM files
        WHERE project_id = ? AND collection_id = ?
      `).all(projectId, collectionId)
    : db.prepare(`
        SELECT id, rel_path, hash, index_status FROM files WHERE project_id = ?
      `).all(projectId);
  return rows;
}

/** Write one parsed file on the main-thread DatabaseWriter connection. */
export function writeParsedFile({
  db, projectId, file, hash, chunks, existing, codeRelations = null,
  warnings = [],
}) {
  const fileId = upsertFile(db, projectId, file, {
    hash,
    status: 'indexing',
    warnings,
    existing,
  });
  if (existing?.hash && existing.hash !== hash) {
    try {
      markCitationsSourceChanged(db, { projectId, filePath: file.relPath });
      const oldChunks = db.prepare('SELECT id FROM chunks WHERE file_id = ?').all(fileId);
      createMemoryService({ db, projectId }).markNeedsReviewByChunkIds(
        oldChunks.map((row) => row.id),
      );
    } catch {
      // Citation / memory invalidation must not block re-indexing.
    }
  }
  try {
    db.exec('BEGIN');
    deleteChunksForFile(db, fileId);
    insertChunks(db, fileId, chunks);
    writeCodeRelations(db, fileId, codeRelations);
    db.prepare(`
      UPDATE files
      SET index_status = 'ready', index_error = NULL, index_warnings = ?
      WHERE id = ?
    `).run(warnings.length ? JSON.stringify(warnings) : null, fileId);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
  return { fileId, chunkCount: chunks.length };
}

export function writeParseError({
  db, projectId, file, hash = null, error, existing,
}) {
  const fileId = upsertFile(db, projectId, file, {
    hash,
    status: 'error',
    error,
    existing,
  });
  clearFileChunks(db, fileId);
  db.prepare(`
    UPDATE files SET index_status = 'error', index_error = ? WHERE id = ?
  `).run(error, fileId);
  return fileId;
}

export function writeSkippedFile({
  db, projectId, file, error, existing,
}) {
  const fileId = upsertFile(db, projectId, file, {
    hash: existing?.hash ?? null,
    status: 'skipped',
    error,
    existing,
  });
  clearFileChunks(db, fileId);
  return fileId;
}

export function removeMissingFiles({ db, projectId, seen, collectionId = null }) {
  const rows = collectionId
    ? db.prepare('SELECT id, rel_path FROM files WHERE project_id = ? AND collection_id = ?')
      .all(projectId, collectionId)
    : db.prepare('SELECT id, rel_path FROM files WHERE project_id = ?').all(projectId);
  let removed = 0;
  for (const row of rows) {
    if (seen.has(row.rel_path)) continue;
    const chunkIds = db.prepare('SELECT id FROM chunks WHERE file_id = ?').all(row.id);
    try {
      markCitationsSourceDeleted(db, { projectId, filePath: row.rel_path });
      createMemoryService({ db, projectId }).markNeedsReviewByChunkIds(
        chunkIds.map((chunk) => chunk.id),
      );
    } catch {
      // Invalidation is best-effort; deletion still proceeds.
    }
    db.exec('BEGIN');
    try {
      deleteChunksForFile(db, row.id);
      db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
      db.exec('COMMIT');
      removed++;
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

/**
 * Synchronous indexing path for CLI / tests. The HTTP server uses the worker
 * parser plus the same write functions so the DB stays single-writer.
 */
export async function indexProject({
  db,
  projectId,
  root,
  collectionId = null,
  relPrefix = '',
  onProgress = () => {},
}) {
  const started = Date.now();
  const effectiveCollectionId = collectionId ?? projectId;
  const walked = walkFiles(root);
  const files = walked.map((file) => ({
    ...file,
    displayPath: file.relPath,
    relPath: relPrefix ? `${relPrefix}${file.relPath}` : file.relPath,
    collectionId: effectiveCollectionId,
  }));
  const existingRows = existingManifest(db, projectId, effectiveCollectionId);
  const existingByRel = new Map(existingRows.map((row) => [row.rel_path, row]));
  const seen = new Set();

  const stats = {
    files: files.length,
    indexed: 0,
    skipped: 0,
    errors: 0,
    removed: 0,
    chunks: 0,
    durationMs: 0,
    errorDetails: [],
  };

  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    seen.add(file.relPath);
    const existing = existingByRel.get(file.relPath);
    onProgress({ phase: 'index', index: index + 1, total: files.length, file: file.relPath });

    const category = classifyExt(file.ext);
    if (!category) {
      stats.skipped++;
      writeSkippedFile({
        db,
        projectId,
        file,
        error: `当前索引器不支持 ${file.ext || '无扩展名'} 格式`,
        existing,
      });
      continue;
    }

    const maxBytes = maxBytesFor(category);
    if (file.size > maxBytes) {
      stats.skipped++;
      writeSkippedFile({
        db,
        projectId,
        file,
        error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`,
        existing,
      });
      continue;
    }

    let hash = null;
    try {
      const read = readAndHashFile(file, {
        allowBinary: ['pdf', 'doc', 'docx', 'xlsx', 'pptx'].includes(category),
      });
      hash = read.hash;
      if (existing && existing.hash === hash && existing.index_status === 'ready') {
        stats.skipped++;
        continue;
      }
      const parsed = category === 'doc'
        ? await parseContentWithMetaAsync({
          absPath: file.absPath, category, buffer: read.buffer,
        })
        : parseContentWithMeta({
          absPath: file.absPath, category, buffer: read.buffer,
        });
      const chunks = parsed.chunks;
      const codeRelations = category === 'code'
        ? extractCodeRelations(read.buffer.toString('utf8'), file.relPath)
        : null;
      const written = writeParsedFile({
        db,
        projectId,
        file,
        hash,
        chunks,
        existing,
        codeRelations,
        warnings: parsed.warnings,
      });
      stats.indexed++;
      stats.chunks += written.chunkCount;
    } catch (err) {
      stats.errors++;
      stats.errorDetails.push({ file: file.relPath, error: err.message });
      writeParseError({
        db, projectId, file, hash, error: err.message, existing,
      });
    }
  }

  stats.removed = removeMissingFiles({
    db, projectId, seen, collectionId: effectiveCollectionId,
  });
  stats.durationMs = Date.now() - started;
  onProgress({ phase: 'done', ...stats });
  return stats;
}

export function listIndexedFiles(db, projectId, { collectionId = null } = {}) {
  const rows = collectionId
    ? db.prepare(`
        SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
        FROM files f WHERE f.project_id = ? AND f.collection_id = ?
        ORDER BY f.rel_path
      `).all(projectId, collectionId)
    : db.prepare(`
        SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
        FROM files f WHERE f.project_id = ?
        ORDER BY f.rel_path
      `).all(projectId);
  return rows;
}
