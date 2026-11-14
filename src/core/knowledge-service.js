import path from 'node:path';

import { indexProject, listIndexedFiles } from './indexer.js';
import { search } from './retrieval.js';

export class KnowledgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'KnowledgeError';
    this.code = code;
  }
}

/**
 * KnowledgeService is the domain contract over collections → sources →
 * documents → chunks. M0-A supports exactly one implicit collection: the
 * project folder. Personal collections, versions and feedback arrive in M1;
 * this contract is the seam they will attach to.
 */
export class KnowledgeService {
  constructor({ db, projectId, root, gateway = null }) {
    if (!db) throw new Error('KnowledgeService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.gateway = gateway;
    this.collection = {
      id: projectId,
      kind: 'project',
      name: path.basename(this.root),
      root: this.root,
    };
  }

  stats() {
    const files = this.db.prepare(`
      SELECT
        COUNT(*) AS files,
        SUM(CASE WHEN index_status = 'ready' THEN 1 ELSE 0 END) AS ready,
        SUM(CASE WHEN index_status = 'error' THEN 1 ELSE 0 END) AS errors
      FROM files
      WHERE project_id = ?
    `).get(this.projectId);
    const chunks = this.db.prepare(`
      SELECT COUNT(*) AS count
      FROM chunks c
      JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ?
    `).get(this.projectId).count;
    return {
      collection: this.collection,
      files: files.files ?? 0,
      ready: files.ready ?? 0,
      errors: files.errors ?? 0,
      chunks,
    };
  }

  documents() {
    return listIndexedFiles(this.db, this.projectId).map((row) => ({
      id: row.id,
      path: row.rel_path,
      ext: row.ext,
      size: row.size,
      mtime: row.mtime,
      status: row.index_status,
      error: row.index_error,
      chunkCount: row.chunk_count,
    }));
  }

  index({ onProgress = () => {} } = {}) {
    return indexProject({
      db: this.db,
      projectId: this.projectId,
      root: this.root,
      onProgress,
    });
  }

  search({ query, limit = 8, filePath = null, maxPerFile = 2 } = {}) {
    return search(this.db, {
      query,
      projectId: this.projectId,
      limit,
      filePath,
      maxPerFile,
    }).map((item) => ({ ...item, collectionId: this.projectId }));
  }

  async readDocument(relPath, { runId = null, traceId = null } = {}) {
    if (!this.gateway) {
      throw new KnowledgeError('NO_GATEWAY', '读取原文必须经过 ToolGateway；当前 KnowledgeService 未绑定网关。');
    }
    const document = await this.gateway.readFile(relPath, { runId, traceId });
    return { ...document, collectionId: this.projectId };
  }
}

export function createKnowledgeService(options) {
  return new KnowledgeService(options);
}
