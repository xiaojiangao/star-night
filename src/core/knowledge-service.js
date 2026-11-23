import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { createEmbedder } from './embedding.js';
import { indexProject, listIndexedFiles } from './indexer.js';
import { search, searchAsync } from './retrieval.js';
import { createToolGateway } from './tool-gateway.js';

export class KnowledgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'KnowledgeError';
    this.code = code;
  }
}

const COLLECTION_KINDS = new Set(['project', 'personal', 'topic', 'session']);

/**
 * KnowledgeService is the domain contract over collections → sources →
 * documents → chunks. The project folder is one collection; personal/topic
 * collections are explicitly selected and never searched by default.
 */
export class KnowledgeService {
  constructor({ db, projectId, root, gateway = null, embedder = null }) {
    if (!db) throw new Error('KnowledgeService 需要数据库连接。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root);
    this.gateway = gateway;
    this.embedder = embedder || createEmbedder();
    this.collection = {
      id: projectId,
      kind: 'project',
      name: path.basename(this.root),
      root: this.root,
    };
    this._ensureProjectCollection();
  }

  _ensureProjectCollection() {
    const now = Date.now();
    this.db.prepare(`
      INSERT OR IGNORE INTO kb_collections
        (id, project_id, name, kind, sensitivity, root, created_at)
      VALUES (?, ?, ?, 'project', 'L1', ?, ?)
    `).run(this.projectId, this.projectId, path.basename(this.root), this.root, now);
    this.db.prepare(`
      INSERT OR IGNORE INTO kb_sources
        (id, collection_id, type, uri, sensitivity, status, created_at)
      VALUES (?, ?, 'folder', ?, 'L1', 'active', ?)
    `).run(`${this.projectId}:folder`, this.projectId, this.root, now);
  }

  collections() {
    return this.db.prepare(`
      SELECT c.*,
        (SELECT COUNT(*) FROM files f WHERE f.collection_id = c.id) AS document_count,
        (SELECT COUNT(*) FROM chunks ch
          JOIN files f ON f.id = ch.file_id WHERE f.collection_id = c.id) AS chunk_count
      FROM kb_collections c
      WHERE c.project_id = ?
      ORDER BY CASE c.kind WHEN 'project' THEN 0 ELSE 1 END, c.created_at ASC
    `).all(this.projectId).map((row) => this._collectionView(row));
  }

  getCollection(id) {
    const row = this.db.prepare(
      'SELECT * FROM kb_collections WHERE id = ? AND project_id = ?',
    ).get(id, this.projectId);
    return row ? this._collectionView(row) : null;
  }

  createCollection({
    name,
    kind = 'personal',
    sensitivity = 'L1',
    root = null,
  } = {}) {
    if (!name || !String(name).trim()) {
      throw new KnowledgeError('NAME_REQUIRED', '集合需要名称。');
    }
    if (!COLLECTION_KINDS.has(kind) || kind === 'project') {
      throw new KnowledgeError('INVALID_KIND', '集合类型只能是 personal / topic / session。');
    }
    const id = randomUUID();
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO kb_collections
        (id, project_id, name, kind, sensitivity, root, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, this.projectId, String(name).trim(), kind, sensitivity, root, now);
    if (root) {
      this.db.prepare(`
        INSERT INTO kb_sources
          (id, collection_id, type, uri, sensitivity, status, created_at)
        VALUES (?, ?, 'folder', ?, ?, 'active', ?)
      `).run(`${id}:folder`, id, path.resolve(root), sensitivity, now);
    }
    return this.getCollection(id);
  }

  async indexCollection(collectionId, { onProgress = () => {} } = {}) {
    const collection = this.getCollection(collectionId);
    if (!collection) throw new KnowledgeError('COLLECTION_NOT_FOUND', '找不到集合。');
    if (collection.kind === 'project') {
      return this.index({ onProgress });
    }
    if (!collection.root) {
      throw new KnowledgeError('ROOT_REQUIRED', '该集合没有可索引的文件夹。');
    }
    const stats = await indexProject({
      db: this.db,
      projectId: this.projectId,
      root: collection.root,
      collectionId,
      relPrefix: `__collections__/${collectionId}/`,
      onProgress,
    });
    this.db.prepare(`
      UPDATE kb_sources SET last_ingested_at = ? WHERE collection_id = ?
    `).run(Date.now(), collectionId);
    return stats;
  }

  stats(collectionId = null) {
    const scope = collectionId ? 'AND f.collection_id = ?' : '';
    const params = collectionId ? [this.projectId, collectionId] : [this.projectId];
    const files = this.db.prepare(`
      SELECT
        COUNT(*) AS files,
        SUM(CASE WHEN index_status = 'ready' THEN 1 ELSE 0 END) AS ready,
        SUM(CASE WHEN index_status = 'error' THEN 1 ELSE 0 END) AS errors
      FROM files f
      WHERE f.project_id = ? ${scope}
    `).get(...params);
    const chunks = this.db.prepare(`
      SELECT COUNT(*) AS count
      FROM chunks c
      JOIN files f ON f.id = c.file_id
      WHERE f.project_id = ? ${scope}
    `).get(...params).count;
    return {
      collection: collectionId ? this.getCollection(collectionId) : this.collection,
      collections: this.collections().length,
      files: files.files ?? 0,
      ready: files.ready ?? 0,
      errors: files.errors ?? 0,
      chunks,
    };
  }

  documents(collectionId = null) {
    return listIndexedFiles(this.db, this.projectId, { collectionId }).map((row) => ({
      id: row.id,
      path: row.display_path ?? row.rel_path,
      storedPath: row.rel_path,
      collectionId: row.collection_id,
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
      collectionId: this.projectId,
      onProgress,
    });
  }

  search({ query, limit = 8, filePath = null, maxPerFile = 2, collectionIds = null } = {}) {
    const selected = Array.isArray(collectionIds) && collectionIds.length
      ? [...new Set(collectionIds.map(String))]
      : [this.projectId];
    for (const id of selected) {
      if (!this.getCollection(id)) {
        throw new KnowledgeError('COLLECTION_NOT_FOUND', `集合不存在：${id}`);
      }
    }
    return search(this.db, {
      query,
      projectId: this.projectId,
      limit,
      filePath,
      maxPerFile,
      collectionIds: selected,
    }).map((item) => ({
      ...item,
      collectionId: item.collectionId ?? this.projectId,
      collectionName: item.collectionName ?? (item.collectionId === this.projectId
        ? path.basename(this.root)
        : this.getCollection(item.collectionId)?.name ?? null),
    }));
  }

  async searchAsync({
    query, limit = 8, filePath = null, maxPerFile = 2, collectionIds = null,
  } = {}) {
    const selected = this._selectedCollections(collectionIds);
    const results = await searchAsync(this.db, {
      query,
      projectId: this.projectId,
      limit,
      filePath,
      maxPerFile,
      collectionIds: selected,
      embedder: this.embedder,
    });
    return this._annotateCollections(results);
  }

  _selectedCollections(collectionIds) {
    const selected = Array.isArray(collectionIds) && collectionIds.length
      ? [...new Set(collectionIds.map(String))]
      : [this.projectId];
    for (const id of selected) {
      if (!this.getCollection(id)) {
        throw new KnowledgeError('COLLECTION_NOT_FOUND', `集合不存在：${id}`);
      }
    }
    return selected;
  }

  _annotateCollections(results) {
    return results.map((item) => ({
      ...item,
      collectionId: item.collectionId ?? this.projectId,
      collectionName: item.collectionName ?? (item.collectionId === this.projectId
        ? path.basename(this.root)
        : this.getCollection(item.collectionId)?.name ?? null),
    }));
  }

  async readDocument(relPath, { runId = null, traceId = null, collectionId = null } = {}) {
    const collection = collectionId ? this.getCollection(collectionId) : this.collection;
    const gateway = collection?.kind === 'project' || !collection?.root
      ? this.gateway
      : createToolGateway({
        db: this.db,
        projectId: this.projectId,
        root: collection.root,
      });
    if (!gateway) {
      throw new KnowledgeError('NO_GATEWAY', '读取原文必须经过 ToolGateway；当前 KnowledgeService 未绑定网关。');
    }
    const document = await gateway.readFile(relPath, { runId, traceId });
    return {
      ...document,
      collectionId: collection?.id ?? this.projectId,
      collectionName: collection?.name ?? path.basename(this.root),
    };
  }

  _collectionView(row) {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      sensitivity: row.sensitivity,
      root: row.root,
      documentCount: row.document_count ?? undefined,
      chunkCount: row.chunk_count ?? undefined,
      createdAt: row.created_at,
    };
  }
}

export function createKnowledgeService(options) {
  return new KnowledgeService(options);
}
