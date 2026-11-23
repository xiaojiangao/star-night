import { parentPort, workerData } from 'node:worker_threads';

import { extractCodeRelations } from './code-relations.js';
import {
  classifyExt,
  maxBytesFor,
  parseContentWithMeta,
  parseContentWithMetaAsync,
  readAndHashFile,
  walkFiles,
} from './indexer.js';

/**
 * Indexing runs in a worker, but the worker is a *parser only*: it never opens
 * SQLite. Parsed files are sent to the main thread, which owns the single
 * DatabaseWriter connection for the project (DBW-01).
 */
const { root, manifest = [] } = workerData;
const existingByRel = new Map(manifest.map((row) => [row.rel_path, row]));
const seen = [];
const stats = {
  files: 0,
  indexed: 0,
  skipped: 0,
  errors: 0,
  removed: 0,
  chunks: 0,
  errorDetails: [],
};
const startedAt = Date.now();

const files = walkFiles(root);
stats.files = files.length;

const publicFile = (file) => ({
  relPath: file.relPath,
  ext: file.ext,
  size: file.size,
  mtime: file.mtime,
});

async function run() {
for (let index = 0; index < files.length; index += 1) {
  const file = files[index];
  seen.push(file.relPath);
  const existing = existingByRel.get(file.relPath);
  parentPort.postMessage({
    type: 'progress',
    progress: {
      phase: 'index',
      index: index + 1,
      total: files.length,
      file: file.relPath,
    },
  });

  const category = classifyExt(file.ext);
  if (!category) {
    stats.skipped += 1;
    parentPort.postMessage({
      type: 'skipped',
      file: publicFile(file),
      error: `当前索引器不支持 ${file.ext || '无扩展名'} 格式`,
    });
    continue;
  }

  const maxBytes = maxBytesFor(category);
  if (file.size > maxBytes) {
    stats.skipped += 1;
    parentPort.postMessage({
      type: 'skipped',
      file: publicFile(file),
      error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`,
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
      stats.skipped += 1;
      parentPort.postMessage({ type: 'skip', relPath: file.relPath });
      continue;
    }
    const parsed = category === 'doc'
      ? await parseContentWithMetaAsync({
        absPath: file.absPath,
        category,
        buffer: read.buffer,
      })
      : parseContentWithMeta({
        absPath: file.absPath,
        category,
        buffer: read.buffer,
      });
    const chunks = parsed.chunks;
    const codeRelations = category === 'code'
      ? extractCodeRelations(read.buffer.toString('utf8'), file.relPath)
      : null;
    stats.indexed += 1;
    stats.chunks += chunks.length;
    parentPort.postMessage({
      type: 'indexed',
      file: publicFile(file),
      hash,
      chunks,
      codeRelations,
      indexStatus: parsed.status,
      warnings: parsed.warnings,
    });
  } catch (err) {
    stats.errors += 1;
    stats.errorDetails.push({ file: file.relPath, error: err.message });
    parentPort.postMessage({
      type: 'parse-error',
      file: publicFile(file),
      hash,
      error: err.message,
    });
  }
}
}

await run();
parentPort.postMessage({
  type: 'done',
  seen,
  stats: { ...stats, durationMs: Date.now() - startedAt },
});
