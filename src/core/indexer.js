import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import path from 'node:path';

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

export function classifyExt(ext) {
  const lower = String(ext || '').toLowerCase();
  if (MARKDOWN_EXT.has(lower)) return 'markdown';
  if (TEXT_EXT.has(lower)) return 'text';
  if (CODE_EXT.has(lower)) return 'code';
  if (TABLE_EXT.has(lower)) return 'table';
  if (PDF_EXT.has(lower)) return 'pdf';
  return null;
}

export function isIndexable(ext) {
  return classifyExt(ext) !== null;
}

const IGNORE_FILE_PATTERNS = [/\.swp$/i, /~$/, /^4913$/, /\.tmp$/i];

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
      const ext = path.extname(entry.name).toLowerCase();
      if (!isIndexable(ext)) continue;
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

function extractChunks({ absPath, category, buffer }) {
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

function deleteChunksForFile(db, fileId) {
  const rows = db.prepare('SELECT rowid FROM chunks WHERE file_id = ?').all(fileId);
  const deleteFts = db.prepare('DELETE FROM chunks_fts WHERE rowid = ?');
  for (const row of rows) deleteFts.run(row.rowid);
  db.prepare('DELETE FROM chunks WHERE file_id = ?').run(fileId);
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

function upsertFile(db, projectId, file, { hash, status, error = null, existing }) {
  const id = existing?.id ?? randomUUID();
  db.prepare(`
    INSERT INTO files (id, project_id, rel_path, ext, size, mtime, hash, index_status, index_error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(project_id, rel_path) DO UPDATE SET
      ext = excluded.ext,
      size = excluded.size,
      mtime = excluded.mtime,
      hash = excluded.hash,
      index_status = excluded.index_status,
      index_error = excluded.index_error
  `).run(id, projectId, file.relPath, file.ext, file.size, file.mtime, hash, status, error);
  return id;
}

function insertChunks(db, fileId, chunks) {
  const insertChunk = db.prepare(`
    INSERT INTO chunks
      (id, file_id, ordinal, kind, heading, start_line, end_line, page, content, token_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFts = db.prepare(
    'INSERT INTO chunks_fts (rowid, chunk_id, tokens) VALUES (?, ?, ?)',
  );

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
      chunk.content,
      tokens.length,
    );
    insertFts.run(result.lastInsertRowid, id, tokens.join(' '));
  }
}

/**
 * Index a folder into the project's SQLite database. Files whose hash did not
 * change are skipped; changed files have their old chunks replaced atomically;
 * files that disappeared have their rows removed.
 */
export function indexProject({ db, projectId, root, onProgress = () => {} }) {
  const started = Date.now();
  const files = walkFiles(root);
  const existingRows = db.prepare('SELECT * FROM files WHERE project_id = ?').all(projectId);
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
      continue;
    }

    const maxBytes = category === 'pdf' ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
    if (file.size > maxBytes) {
      stats.skipped++;
      clearFileChunks(db, existing?.id);
      upsertFile(db, projectId, file, {
        hash: existing?.hash ?? null,
        status: 'skipped',
        error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`,
        existing,
      });
      continue;
    }

    let buffer;
    try {
      buffer = readFileSync(file.absPath);
    } catch (err) {
      stats.errors++;
      stats.errorDetails.push({ file: file.relPath, error: err.message });
      clearFileChunks(db, existing?.id);
      upsertFile(db, projectId, file, {
        hash: existing?.hash ?? null,
        status: 'error',
        error: err.message,
        existing,
      });
      continue;
    }

    const hash = createHash('sha256').update(buffer).digest('hex');
    if (existing && existing.hash === hash && existing.index_status === 'ready') {
      stats.skipped++;
      continue;
    }

    const fileId = upsertFile(db, projectId, file, {
      hash,
      status: 'indexing',
      existing,
    });

    try {
      const chunks = extractChunks({ absPath: file.absPath, category, buffer });
      db.exec('BEGIN');
      try {
        deleteChunksForFile(db, fileId);
        insertChunks(db, fileId, chunks);
        db.prepare(`
          UPDATE files SET index_status = 'ready', index_error = NULL WHERE id = ?
        `).run(fileId);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      stats.indexed++;
      stats.chunks += chunks.length;
    } catch (err) {
      stats.errors++;
      stats.errorDetails.push({ file: file.relPath, error: err.message });
      clearFileChunks(db, fileId);
      db.prepare(`
        UPDATE files SET index_status = 'error', index_error = ? WHERE id = ?
      `).run(err.message, fileId);
    }
  }

  for (const row of existingRows) {
    if (seen.has(row.rel_path)) continue;
    db.exec('BEGIN');
    try {
      deleteChunksForFile(db, row.id);
      db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
      db.exec('COMMIT');
      stats.removed++;
    } catch {
      db.exec('ROLLBACK');
    }
  }

  stats.durationMs = Date.now() - started;
  onProgress({ phase: 'done', ...stats });
  return stats;
}

export function listIndexedFiles(db, projectId) {
  return db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.id) AS chunk_count
    FROM files f
    WHERE f.project_id = ?
    ORDER BY f.rel_path
  `).all(projectId);
}
