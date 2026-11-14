import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_CHUNK = 1024 * 1024;

export class SyncTransferError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SyncTransferError';
    this.code = code;
  }
}

const digest = (buffer) => createHash('sha256').update(buffer).digest('hex');

/**
 * SYNC-13: chunked transfer with resume. Chunks are persisted, so a dropped
 * connection can ask for the missing indexes and continue; completion writes
 * the artifact in order and verifies the whole-file hash.
 */
export function startSyncTransfer({
  db,
  projectId,
  kind = 'artifact',
  filename = null,
  totalSize,
  chunkSize = DEFAULT_CHUNK,
  hash = null,
} = {}) {
  const size = Number(totalSize);
  const chunk = Math.max(1, Number(chunkSize) || DEFAULT_CHUNK);
  if (!Number.isFinite(size) || size <= 0) {
    throw new SyncTransferError('SIZE_REQUIRED', '传输需要正数 totalSize。');
  }
  const totalChunks = Math.ceil(size / chunk);
  const id = randomUUID();
  const now = Date.now();
  db.prepare(`
    INSERT INTO sync_transfers
      (id, project_id, kind, filename, total_size, chunk_size, total_chunks,
       hash, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `).run(id, projectId, kind, filename, size, chunk, totalChunks, hash, now, now);
  return {
    id,
    totalSize: size,
    chunkSize: chunk,
    totalChunks,
    missing: Array.from({ length: totalChunks }, (_, index) => index),
  };
}

export function resumeSyncTransfer({ db, transferId } = {}) {
  const transfer = requireTransfer(db, transferId);
  const received = db.prepare(
    'SELECT chunk_index FROM sync_transfer_chunks WHERE transfer_id = ? ORDER BY chunk_index',
  ).all(transferId).map((row) => row.chunk_index);
  const seen = new Set(received);
  return {
    id: transfer.id,
    status: transfer.status,
    totalChunks: transfer.total_chunks,
    received,
    missing: Array.from({ length: transfer.total_chunks }, (_, index) => index)
      .filter((index) => !seen.has(index)),
  };
}

export function putSyncChunk({ db, transferId, index, data } = {}) {
  const transfer = requireTransfer(db, transferId);
  const chunkIndex = Number(index);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= transfer.total_chunks) {
    throw new SyncTransferError('CHUNK_INDEX', '分块索引越界。');
  }
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const expected = chunkIndex === transfer.total_chunks - 1
    ? transfer.total_size - chunkIndex * transfer.chunk_size
    : transfer.chunk_size;
  if (buffer.length !== expected) {
    throw new SyncTransferError(
      'CHUNK_SIZE',
      `分块 ${chunkIndex} 期望 ${expected} 字节，收到 ${buffer.length}。`,
    );
  }
  const chunkHash = digest(buffer);
  db.prepare(`
    INSERT INTO sync_transfer_chunks (transfer_id, chunk_index, data, hash, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(transfer_id, chunk_index) DO UPDATE SET
      data = excluded.data, hash = excluded.hash, created_at = excluded.created_at
  `).run(transferId, chunkIndex, buffer, chunkHash, Date.now());
  db.prepare('UPDATE sync_transfers SET updated_at = ? WHERE id = ?')
    .run(Date.now(), transferId);
  return { index: chunkIndex, hash: chunkHash, size: buffer.length };
}

export function completeSyncTransfer({
  db,
  transferId,
  outputPath,
  expectedHash = null,
} = {}) {
  const transfer = requireTransfer(db, transferId);
  const missing = resumeSyncTransfer({ db, transferId }).missing;
  if (missing.length) {
    throw new SyncTransferError('CHUNKS_MISSING', `还缺 ${missing.length} 个分块。`);
  }
  if (!outputPath) {
    throw new SyncTransferError('OUTPUT_REQUIRED', '完成传输需要 outputPath。');
  }
  mkdirSync(path.dirname(outputPath), { recursive: true });
  rmSync(outputPath, { force: true });
  const rows = db.prepare(`
    SELECT data FROM sync_transfer_chunks WHERE transfer_id = ? ORDER BY chunk_index
  `).all(transferId);
  const fileHash = createHash('sha256');
  for (const row of rows) {
    const buffer = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    appendFileSync(outputPath, buffer);
    fileHash.update(buffer);
  }
  const actual = fileHash.digest('hex');
  const expected = expectedHash || transfer.hash;
  if (expected && actual !== expected) {
    rmSync(outputPath, { force: true });
    throw new SyncTransferError('HASH_MISMATCH', '整包 hash 校验失败，已删除临时文件。');
  }
  const size = statSync(outputPath).size;
  if (size !== transfer.total_size) {
    rmSync(outputPath, { force: true });
    throw new SyncTransferError('SIZE_MISMATCH', '传输大小与声明不一致。');
  }
  db.prepare(`
    UPDATE sync_transfers SET status = 'done', updated_at = ? WHERE id = ?
  `).run(Date.now(), transferId);
  return { id: transferId, path: outputPath, size, hash: actual };
}

function requireTransfer(db, transferId) {
  const row = db.prepare('SELECT * FROM sync_transfers WHERE id = ?').get(transferId);
  if (!row) throw new SyncTransferError('TRANSFER_NOT_FOUND', '找不到传输会话。');
  return row;
}
