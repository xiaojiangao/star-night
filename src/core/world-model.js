/**
 * M1 world model: a read-only projection of the project's existing rows into
 * the object categories from the V2.0 design (Chapter 5).
 *
 * Deliberately no new tables and no new sources of truth. Every object points
 * back to the table/id it came from, so the model can never drift from the
 * data. Relations are derived at read time from foreign keys / path matches.
 *
 * Scope of M1: project, file, document, symbol, job, todo, memory, run,
 * citation, change proposal. Application/UIObject/Work/Goal/Decision as
 * first-class objects arrive with later work packages.
 */

const FILE_TYPES = {
  code: new Set([
    'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'py', 'go',
    'rs', 'php', 'cs', 'kt', 'kts', 'rb', 'swift', 'c', 'h', 'cpp', 'hpp',
    'cc', 'java', 'scala', 'sh', 'ps1',
  ]),
  document: new Set([
    'md', 'mdx', 'txt', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'html', 'htm',
    'rtf', 'odt', 'epub',
  ]),
  dataset: new Set(['csv', 'tsv', 'xlsx', 'xls', 'json', 'jsonl', 'yaml', 'yml']),
};

const MEMORY_LABEL_MAX = 80;

/** 展示优先级：工作对象在前，海量代码符号放到最后，避免把 2000 上限占满。 */
const TYPE_PRIORITY = {
  project: 0,
  file: 1,
  document: 2,
  job: 3,
  todo: 4,
  memory: 5,
  run: 6,
  citation: 7,
  proposal: 8,
  symbol: 9,
};

export class WorldModelError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorldModelError';
    this.code = code;
  }
}

function truncate(text, max = MEMORY_LABEL_MAX) {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

export function fileSubtype(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (FILE_TYPES.code.has(e)) return 'code';
  if (FILE_TYPES.document.has(e)) return 'document';
  if (FILE_TYPES.dataset.has(e)) return 'dataset';
  return 'other';
}

function objectId(type, id) {
  return `${type}:${id}`;
}

function parseObjectId(value) {
  const text = String(value || '');
  const at = text.indexOf(':');
  if (at <= 0 || at === text.length - 1) return null;
  return { type: text.slice(0, at), id: text.slice(at + 1) };
}

function relation(from, type, to, label = null) {
  return {
    id: `${from}|${type}|${to}`,
    from,
    type,
    to,
    ...(label ? { label } : {}),
  };
}

export class WorldModelService {
  constructor({ db, projectId, now = Date.now }) {
    if (!db) throw new WorldModelError('DB_REQUIRED', '对象模型需要数据库连接。');
    if (!projectId) throw new WorldModelError('PROJECT_REQUIRED', '对象模型需要项目 ID。');
    this.db = db;
    this.projectId = projectId;
    this.now = now;
  }

  projectRow() {
    return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(this.projectId) || null;
  }

  projectObject() {
    const row = this.projectRow();
    if (!row) throw new WorldModelError('PROJECT_NOT_FOUND', '找不到项目。');
    return {
      id: objectId('project', row.id),
      type: 'project',
      subtype: 'project',
      label: row.name,
      state: 'active',
      updatedAt: row.created_at,
      source: { table: 'projects', id: row.id },
      facts: { root: row.root },
    };
  }

  fileObject(row) {
    return {
      id: objectId('file', row.id),
      type: 'file',
      subtype: fileSubtype(row.ext),
      label: row.rel_path,
      state: row.index_status,
      updatedAt: row.mtime,
      source: { table: 'files', id: row.id },
      facts: {
        relPath: row.rel_path,
        ext: row.ext,
        size: row.size,
        hash: row.hash,
        indexError: row.index_error,
      },
    };
  }

  documentObject(row) {
    return {
      id: objectId('document', row.id),
      type: 'document',
      subtype: row.kind,
      label: row.rel_path,
      state: row.status,
      updatedAt: row.updated_at,
      source: { table: 'documents', id: row.id },
      facts: {
        relPath: row.rel_path,
        currentVersionNumber: row.current_version_number,
        currentHash: row.current_hash,
      },
    };
  }

  symbolObject(row) {
    return {
      id: objectId('symbol', row.id),
      type: 'symbol',
      subtype: row.kind,
      label: `${row.name}${row.owner ? ` · ${row.owner}` : ''}`,
      state: row.source_kind,
      updatedAt: null,
      source: { table: 'code_symbols', id: row.id },
      facts: {
        name: row.name,
        kind: row.kind,
        owner: row.owner,
        line: row.line,
        endLine: row.end_line,
        relPath: row.rel_path || null,
      },
    };
  }

  jobObject(row) {
    return {
      id: objectId('job', row.id),
      type: 'job',
      subtype: row.kind,
      label: `${row.kind} · ${row.status}`,
      state: row.status,
      updatedAt: row.updated_at,
      source: { table: 'jobs', id: row.id },
      facts: {
        lane: row.lane,
        attempts: row.attempts,
        progress: row.progress,
        error: row.error,
      },
    };
  }

  todoObject(row) {
    return {
      id: objectId('todo', row.id),
      type: 'todo',
      subtype: 'task',
      label: row.title,
      state: row.status,
      updatedAt: row.updated_at,
      source: { table: 'todos', id: row.id },
      facts: { priority: row.priority, dueAt: row.due_at },
    };
  }

  memoryObject(row) {
    const sensitive = row.sensitivity && row.sensitivity !== 'normal';
    return {
      id: objectId('memory', row.id),
      type: 'memory',
      subtype: row.type,
      label: sensitive ? `[敏感记忆] ${row.mem_key || ''}`.trim() : (row.mem_key || truncate(row.content)),
      state: row.status,
      updatedAt: row.updated_at,
      source: { table: 'memories', id: row.id },
      facts: {
        confidence: row.confidence,
        importance: row.importance,
        sensitivity: row.sensitivity,
        taint: row.taint,
        evidenceStatus: row.evidence_status,
        version: row.version,
      },
    };
  }

  runObject(row) {
    return {
      id: objectId('run', row.id),
      type: 'run',
      subtype: 'query',
      label: truncate(row.question, 60),
      state: row.status,
      updatedAt: row.finished_at || row.started_at,
      source: { table: 'runs', id: row.id },
      facts: { model: row.model, startedAt: row.started_at, finishedAt: row.finished_at },
    };
  }

  citationObject(row) {
    return {
      id: objectId('citation', row.id),
      type: 'citation',
      subtype: 'evidence',
      label: `${row.file_path || '(无文件)'}${row.locator ? `:${row.locator}` : ''}`,
      state: row.supported ? 'supported' : 'unsupported',
      updatedAt: null,
      source: { table: 'citations', id: row.id },
      facts: { quote: row.quote, reason: row.reason, chunkId: row.chunk_id },
    };
  }

  proposalObject(row) {
    return {
      id: objectId('proposal', row.id),
      type: 'proposal',
      subtype: 'change',
      label: truncate(row.goal, 80),
      state: row.status,
      updatedAt: row.updated_at,
      source: { table: 'change_proposals', id: row.id },
      facts: { targetFile: row.target_file, decisionNote: row.decision_note },
    };
  }

  /**
   * Project existing rows into a normalized object snapshot.
   * @param {{types?: string[]|null, limit?: number}} [opts]
   */
  list({ types = null, limit = 500 } = {}) {
    const wanted = Array.isArray(types) && types.length ? new Set(types) : null;
    const max = Math.max(1, Math.min(Number(limit) || 500, 2000));
    const project = this.projectObject();
    const objects = [project];
    const relations = [];
    const counts = { project: 1 };

    const add = (object, parentId = project.id) => {
      objects.push(object);
      counts[object.type] = (counts[object.type] || 0) + 1;
      if (parentId) relations.push(relation(parentId, 'contains', object.id));
      return object.id;
    };

    const fileRows = this.db.prepare(
      'SELECT * FROM files WHERE project_id = ? ORDER BY mtime DESC, rel_path ASC',
    ).all(this.projectId);
    const fileIdByRel = new Map();
    const fileObjects = new Map();
    for (const row of fileRows) {
      const object = this.fileObject(row);
      fileIdByRel.set(row.rel_path, object.id);
      fileObjects.set(row.id, object);
      if (!wanted || wanted.has('file')) add(object);
    }
    counts.file = fileRows.length;

    const symbolRows = this.db.prepare(`
      SELECT s.*, f.rel_path FROM code_symbols s
      JOIN files f ON f.id = s.file_id
      WHERE f.project_id = ?
      ORDER BY f.rel_path, s.line
    `).all(this.projectId);
    for (const row of symbolRows) {
      const object = this.symbolObject(row);
      if (!wanted || wanted.has('symbol')) {
        const fileId = objectId('file', row.file_id);
        add(object, fileObjects.has(row.file_id) ? fileId : project.id);
      }
    }
    counts.symbol = symbolRows.length;

    const documentRows = this.db.prepare(
      'SELECT * FROM documents WHERE project_id = ? AND status != ? ORDER BY updated_at DESC',
    ).all(this.projectId, 'deleted');
    for (const row of documentRows) {
      const object = this.documentObject(row);
      if (!wanted || wanted.has('document')) {
        add(object);
        const fileId = fileIdByRel.get(row.rel_path);
        if (fileId) relations.push(relation(object.id, 'describes', fileId));
      }
    }
    counts.document = documentRows.length;

    const jobRows = this.db.prepare(
      'SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC',
    ).all(this.projectId);
    for (const row of jobRows) {
      if (!wanted || wanted.has('job')) add(this.jobObject(row));
    }
    counts.job = jobRows.length;

    const todoRows = this.db.prepare(
      'SELECT * FROM todos WHERE project_id = ? ORDER BY updated_at DESC',
    ).all(this.projectId);
    for (const row of todoRows) {
      if (!wanted || wanted.has('todo')) add(this.todoObject(row));
    }
    counts.todo = todoRows.length;

    const memoryRows = this.db.prepare(
      'SELECT * FROM memories WHERE project_id = ? ORDER BY updated_at DESC',
    ).all(this.projectId);
    for (const row of memoryRows) {
      if (!wanted || wanted.has('memory')) add(this.memoryObject(row));
    }
    counts.memory = memoryRows.length;

    const runRows = this.db.prepare(
      'SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC',
    ).all(this.projectId);
    for (const row of runRows) {
      if (!wanted || wanted.has('run')) add(this.runObject(row));
    }
    counts.run = runRows.length;

    const citationRows = this.db.prepare(`
      SELECT c.* FROM citations c
      JOIN runs r ON r.id = c.run_id
      WHERE r.project_id = ?
      ORDER BY c.rowid DESC
    `).all(this.projectId);
    for (const row of citationRows) {
      if (!wanted || wanted.has('citation')) {
        const object = this.citationObject(row);
        add(object, objectId('run', row.run_id));
        if (row.file_id) {
          relations.push(relation(object.id, 'cites', objectId('file', row.file_id)));
        }
      }
    }
    counts.citation = citationRows.length;

    const proposalRows = this.db.prepare(
      'SELECT * FROM change_proposals WHERE project_id = ? ORDER BY updated_at DESC',
    ).all(this.projectId);
    for (const row of proposalRows) {
      if (!wanted || wanted.has('proposal')) {
        const object = this.proposalObject(row);
        add(object);
        if (row.target_file && fileIdByRel.has(row.target_file)) {
          relations.push(relation(object.id, 'targets', fileIdByRel.get(row.target_file)));
        }
      }
    }
    counts.proposal = proposalRows.length;

    const priority = (type) => (TYPE_PRIORITY[type] == null ? 99 : TYPE_PRIORITY[type]);
    const rest = objects
      .filter((o) => o.id !== project.id)
      .sort((a, b) => (
        priority(a.type) - priority(b.type)
        || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
      ));
    const kept = [project, ...rest.slice(0, Math.max(0, max - 1))];
    const keptIds = new Set(kept.map((o) => o.id));
    return {
      projectId: this.projectId,
      project,
      objects: kept,
      relations: relations.filter((r) => keptIds.has(r.from) && keptIds.has(r.to)),
      counts,
      truncated: objects.length > max,
    };
  }

  /** @returns {{object:object, relations:object[]}|null} */
  findObject(type, rawId) {
    if (type === 'project') {
      return rawId === this.projectId ? this.projectObject() : null;
    }
    if (type === 'file') {
      const row = this.db.prepare('SELECT * FROM files WHERE id = ? AND project_id = ?')
        .get(rawId, this.projectId);
      return row ? this.fileObject(row) : null;
    }
    if (type === 'document') {
      const row = this.db.prepare(
        "SELECT * FROM documents WHERE id = ? AND project_id = ? AND status != 'deleted'",
      ).get(rawId, this.projectId);
      return row ? this.documentObject(row) : null;
    }
    if (type === 'symbol') {
      const row = this.db.prepare(`
        SELECT s.*, f.rel_path FROM code_symbols s
        JOIN files f ON f.id = s.file_id
        WHERE s.id = ? AND f.project_id = ?
      `).get(rawId, this.projectId);
      return row ? this.symbolObject(row) : null;
    }
    if (type === 'job') {
      const row = this.db.prepare('SELECT * FROM jobs WHERE id = ? AND project_id = ?')
        .get(rawId, this.projectId);
      return row ? this.jobObject(row) : null;
    }
    if (type === 'todo') {
      const row = this.db.prepare('SELECT * FROM todos WHERE id = ? AND project_id = ?')
        .get(rawId, this.projectId);
      return row ? this.todoObject(row) : null;
    }
    if (type === 'memory') {
      const row = this.db.prepare('SELECT * FROM memories WHERE id = ? AND project_id = ?')
        .get(rawId, this.projectId);
      return row ? this.memoryObject(row) : null;
    }
    if (type === 'run') {
      const row = this.db.prepare('SELECT * FROM runs WHERE id = ? AND project_id = ?')
        .get(rawId, this.projectId);
      return row ? this.runObject(row) : null;
    }
    if (type === 'citation') {
      const row = this.db.prepare(`
        SELECT c.* FROM citations c JOIN runs r ON r.id = c.run_id
        WHERE c.id = ? AND r.project_id = ?
      `).get(rawId, this.projectId);
      return row ? this.citationObject(row) : null;
    }
    if (type === 'proposal') {
      const row = this.db.prepare(
        'SELECT * FROM change_proposals WHERE id = ? AND project_id = ?',
      ).get(rawId, this.projectId);
      return row ? this.proposalObject(row) : null;
    }
    return null;
  }

  /** 定向查关系：不再依赖全量快照的 2000 上限。 */
  relationsFor(object, projectObjectId) {
    const id = object.id;
    const relations = [];
    if (object.type !== 'project') relations.push(relation(projectObjectId, 'contains', id));

    if (object.type === 'file') {
      const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(object.source.id);
      if (row) {
        for (const symbol of this.db.prepare('SELECT id FROM code_symbols WHERE file_id = ?').all(row.id)) {
          relations.push(relation(id, 'contains', objectId('symbol', symbol.id)));
        }
        for (const doc of this.db.prepare(
          "SELECT id FROM documents WHERE project_id = ? AND rel_path = ? AND status != 'deleted'",
        ).all(this.projectId, row.rel_path)) {
          relations.push(relation(objectId('document', doc.id), 'describes', id));
        }
        for (const cite of this.db.prepare(`
          SELECT c.id FROM citations c JOIN runs r ON r.id = c.run_id
          WHERE c.file_id = ? AND r.project_id = ?
        `).all(row.id, this.projectId)) {
          relations.push(relation(objectId('citation', cite.id), 'cites', id));
        }
        for (const proposal of this.db.prepare(
          'SELECT id FROM change_proposals WHERE project_id = ? AND target_file = ?',
        ).all(this.projectId, row.rel_path)) {
          relations.push(relation(objectId('proposal', proposal.id), 'targets', id));
        }
      }
    } else if (object.type === 'symbol') {
      const row = this.db.prepare('SELECT file_id FROM code_symbols WHERE id = ?').get(object.source.id);
      if (row) relations.push(relation(objectId('file', row.file_id), 'contains', id));
    } else if (object.type === 'document') {
      const row = this.db.prepare('SELECT rel_path FROM documents WHERE id = ?').get(object.source.id);
      if (row) {
        const file = this.db.prepare('SELECT id FROM files WHERE project_id = ? AND rel_path = ?')
          .get(this.projectId, row.rel_path);
        if (file) relations.push(relation(id, 'describes', objectId('file', file.id)));
      }
    } else if (object.type === 'citation') {
      const row = this.db.prepare('SELECT run_id, file_id FROM citations WHERE id = ?')
        .get(object.source.id);
      if (row) {
        relations.push(relation(objectId('run', row.run_id), 'contains', id));
        if (row.file_id) relations.push(relation(id, 'cites', objectId('file', row.file_id)));
      }
    } else if (object.type === 'proposal') {
      const row = this.db.prepare('SELECT target_file FROM change_proposals WHERE id = ?')
        .get(object.source.id);
      if (row && row.target_file) {
        const file = this.db.prepare('SELECT id FROM files WHERE project_id = ? AND rel_path = ?')
          .get(this.projectId, row.target_file);
        if (file) relations.push(relation(id, 'targets', objectId('file', file.id)));
      }
    } else if (object.type === 'run') {
      for (const cite of this.db.prepare('SELECT id FROM citations WHERE run_id = ?').all(object.source.id)) {
        relations.push(relation(id, 'contains', objectId('citation', cite.id)));
      }
    }
    return relations;
  }

  get(id) {
    const parsed = parseObjectId(id);
    if (!parsed) return null;
    const object = this.findObject(parsed.type, parsed.id);
    if (!object) return null;
    return {
      object,
      relations: this.relationsFor(object, objectId('project', this.projectId)),
    };
  }
}

export function createWorldModelService({ db, projectId, now } = {}) {
  return new WorldModelService({ db, projectId, now });
}
