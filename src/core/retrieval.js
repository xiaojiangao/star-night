import { classifyEvidenceSource, searchCodeRelations } from './code-relations.js';
import {
  bufferToVector,
  cosineSimilarity,
  createEmbedder,
  embedText,
  vectorToBuffer,
} from './embedding.js';
import { ensureChunkVectors } from './indexer.js';
import { scanForInjection } from './injection.js';
import { fileProvenance } from './provenance.js';
import {
  buildFtsQuery,
  extractPhrases,
  locatorFor,
  snippetFor,
  tokenize,
} from './text.js';

function rowToEvidence(row, query, evidenceId) {
  const locator = locatorFor({
    page: row.page,
    startLine: row.start_line,
    endLine: row.end_line,
    anchor: row.anchor,
  });
  return {
    evidenceId,
    chunkId: row.chunk_id,
    fileId: row.file_id,
    file: row.rel_path,
    ext: row.ext,
    kind: row.kind,
    heading: row.heading,
    startLine: row.start_line,
    endLine: row.end_line,
    page: row.page,
    anchor: row.anchor ?? null,
    blockKind: row.block_kind ?? null,
    headingPath: row.heading_path ?? null,
    indexWarnings: (() => {
      try {
        const warnings = row.index_warnings ? JSON.parse(row.index_warnings) : [];
        return Array.isArray(warnings) ? warnings : [];
      } catch {
        return [];
      }
    })(),
    locator,
    quote: snippetFor(row.content, query),
    content: row.content,
    rank: row.final_score,
    bm25: row.bm25_score,
    vectorScore: row.vector_score ?? 0,
    injection: row.injection ?? scanForInjection(row.content),
    provenance: row.provenance ?? fileProvenance({ path: row.rel_path }),
    collectionId: row.collection_id ?? null,
    collectionName: row.collection_name ?? null,
    sources: row.sources ?? [{
      file: row.rel_path,
      locator,
      chunkId: row.chunk_id,
    }],
    dedupedCount: row.dedupedCount ?? 0,
    conflictsWith: row.conflictsWith ?? [],
    version: row.version ?? null,
    staleVersion: row.staleVersion === true,
    sourceKind: row.codeSourceKind ?? classifyEvidenceSource(row.rel_path),
    evidenceType: row.evidenceType ?? null,
    relations: row.relations ?? [],
    relationSummary: row.relationSummary ?? '',
  };
}

function contentSignature(content) {
  return String(content ?? '').replace(/\s+/g, ' ').trim();
}

function versionInfo(relPath) {
  const name = String(relPath ?? '').split('/').pop().replace(/\.[^.]+$/, '');
  const date = name.match(/(?:[._-])(\d{4})[-_.](\d{2})[-_.](\d{2})$/);
  const numbered = name.match(/(?:[._-])v(\d+(?:\.\d+)*)$/i)
    ?? name.match(/(?:[._-])(\d+)$/);
  if (date) {
    return {
      key: name.slice(0, date.index).toLowerCase(),
      version: `${date[1]}-${date[2]}-${date[3]}`,
    };
  }
  if (numbered) {
    return {
      key: name.slice(0, numbered.index).toLowerCase(),
      version: numbered[1],
    };
  }
  return { key: null, version: null };
}

function compareVersions(a, b) {
  const left = String(a ?? '').split(/[.]/).map((part) => Number(part) || 0);
  const right = String(b ?? '').split(/[.]/).map((part) => Number(part) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const delta = (left[i] ?? 0) - (right[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return String(a).localeCompare(String(b));
}

function numericValues(content) {
  return new Set([...String(content ?? '').matchAll(/\d+(?:\.\d+)?/g)].map((match) => match[0]));
}

function topicTerms(content) {
  return new Set(
    tokenize(content).filter((token) => (
      Array.from(token).length >= 2 && !/^[\d.%-]+$/.test(token)
    )),
  );
}

function markConflicts(rows) {
  for (let i = 0; i < rows.length; i += 1) {
    const left = rows[i];
    const leftNumbers = numericValues(left.content);
    const leftTerms = topicTerms(left.content);
    for (let j = i + 1; j < rows.length; j += 1) {
      const right = rows[j];
      if (left.file_id === right.file_id) continue;
      const rightNumbers = numericValues(right.content);
      if (!leftNumbers.size || !rightNumbers.size) continue;
      const shared = [...leftNumbers].filter((value) => rightNumbers.has(value)).length;
      if (shared === leftNumbers.size && shared === rightNumbers.size) continue;
      const rightTerms = topicTerms(right.content);
      let overlap = 0;
      for (const term of leftTerms) if (rightTerms.has(term)) overlap += 1;
      if (overlap < 2) continue;
      left.conflictsWith = [...(left.conflictsWith ?? []), right.chunk_id];
      right.conflictsWith = [...(right.conflictsWith ?? []), left.chunk_id];
    }
  }
}

function authorityWeight(relPath) {
  const rel = relPath.toLowerCase();
  let weight = 1;
  if (rel === 'readme.md' || rel.startsWith('docs/')) weight *= 1.15;

  // Product/spec docs describe intended behaviour; test fixtures, demos and
  // comparison notes are useful but secondary when answering a project question.
  if (/(^|\/)(readme|prd|spec|requirements|architecture|tech[_-]?design|design[_-]?doc|rfc)\.(md|txt)$/.test(rel)) {
    weight *= 1.35;
  }
  if (/(^|\/)(competitive|comparison|analysis|review|market|research)/.test(rel)) {
    weight *= 0.8;
  }
  if (
    /(^|\/)(tests?|__tests__|specs?|fixtures?|mocks?|prototype|demo|examples?)(\/|$)/.test(rel)
    || /\.(test|spec)\.[^.]+$/.test(rel)
  ) {
    weight *= 0.55;
  }
  return weight;
}

function countOccurrences(haystack, needle, cap = 3) {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0 && count < cap) {
    count++;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

function rerankScore(row, phrases) {
  const base = Math.max(0.0001, -row.bm25_score) * authorityWeight(row.rel_path);
  if (!phrases.length) return base;

  const content = row.content.toLowerCase();
  const heading = String(row.heading ?? '').toLowerCase();
  const fileName = row.rel_path.split('/').pop().toLowerCase();
  let bonus = 0;

  for (const phrase of phrases) {
    const needle = phrase.toLowerCase();
    const length = Array.from(needle).length;
    if (heading.includes(needle)) bonus += 0.45 * length;
    if (fileName.includes(needle)) bonus += 0.25 * length;
    const occurrences = countOccurrences(content, needle);
    if (occurrences) bonus += 0.3 * length * length * occurrences;
  }

  return base + Math.min(24, bonus);
}

function overlaps(a, b) {
  if (a.file_id !== b.file_id) return false;
  if (a.page != null && b.page != null && a.page !== b.page) return false;
  if (a.start_line == null || b.start_line == null) {
    return a.page != null && b.page != null && a.page === b.page;
  }
  return a.start_line <= b.end_line && b.start_line <= a.end_line;
}

const CODE_EXTS = new Set([
  '.java', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte',
  '.py', '.go', '.rs', '.php', '.cs', '.kt', '.kts', '.rb', '.swift',
  '.c', '.h', '.cpp', '.hpp', '.cc',
]);
const CONTROL_WORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'try', 'else', 'do', 'return',
]);

function latinQueryTerms(query) {
  return [...new Set(
    String(query ?? '').toLowerCase().match(/[a-z_$][\w$]*/g) ?? [],
  )].filter((term) => term.length >= 3).slice(0, 16);
}

function lineMapForFile(db, fileId) {
  const rows = db.prepare(`
    SELECT start_line, content FROM chunks
    WHERE file_id = ? ORDER BY ordinal
  `).all(fileId);
  const lines = new Map();
  for (const row of rows) {
    const parts = String(row.content ?? '').split(/\r?\n/);
    for (let index = 0; index < parts.length; index += 1) {
      lines.set(Number(row.start_line) + index, parts[index]);
    }
  }
  return lines;
}

function methodSignatureName(line) {
  const text = String(line ?? '').trim();
  if (!text) return null;
  if (/^(?:@|if\b|for\b|while\b|switch\b|catch\b|try\b|else\b|do\b|return\b)/.test(text)) {
    return null;
  }
  const match = text.match(
    /^(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|async)\s+)*([A-Za-z_$][\w$<>\[\],.?]*)\s+([A-Za-z_$][\w$]*)\s*\(([^;]*)\)\s*(?:throws\s+[^{]+)?\{?\s*$/,
  );
  if (!match) return null;
  const name = match[2];
  if (CONTROL_WORDS.has(name)) return null;
  return name;
}

function detectMethodRange(db, item) {
  if (!CODE_EXTS.has(String(item.ext ?? '').toLowerCase())) return null;
  const lines = lineMapForFile(db, item.fileId);
  const start = Math.max(1, Number(item.startLine) || 1);
  const end = Math.max(start, Number(item.endLine) || start);
  const candidates = [];
  for (let line = start; line <= end; line += 1) {
    const name = methodSignatureName(lines.get(line));
    if (name) candidates.push({ line, name });
  }
  if (!candidates.length) {
    const from = Math.max(1, start - 120);
    for (let line = start - 1; line >= from; line -= 1) {
      const name = methodSignatureName(lines.get(line));
      if (name) {
        candidates.push({ line, name });
        break;
      }
    }
  }
  if (!candidates.length) {
    for (let line = end + 1; line <= end + 120; line += 1) {
      const name = methodSignatureName(lines.get(line));
      if (name) {
        candidates.push({ line, name });
        break;
      }
    }
  }
  for (const candidate of candidates) {
    let depth = 0;
    let opened = false;
    let endLine = null;
    for (let line = candidate.line; line <= end + 400; line += 1) {
      const text = lines.get(line);
      if (text == null) break;
      for (const char of text) {
        if (char === '{') {
          depth += 1;
          opened = true;
        } else if (char === '}') {
          depth -= 1;
        }
      }
      if (opened && depth === 0) {
        endLine = line;
        break;
      }
    }
    if (endLine && endLine > candidate.line) {
      return {
        name: candidate.name,
        kind: 'method',
        line: candidate.line,
        end_line: endLine,
        detected: true,
      };
    }
  }
  return null;
}

function methodSymbolsForItem(db, item, query) {
  let symbols = db.prepare(`
    SELECT name, kind, owner, line, end_line
    FROM code_symbols
    WHERE file_id = ?
      AND kind IN ('method', 'function', 'constructor')
      AND line <= ? AND end_line >= ?
    ORDER BY line ASC
    LIMIT 2
  `).all(item.fileId, item.endLine, item.startLine);

  if (!symbols.length) {
    const tokens = latinQueryTerms(query);
    for (const token of tokens) {
      const rows = db.prepare(`
        SELECT name, kind, owner, line, end_line
        FROM code_symbols
        WHERE file_id = ?
          AND kind IN ('method', 'function', 'constructor')
          AND (LOWER(name) LIKE '%' || ? || '%' OR LOWER(owner) LIKE '%' || ? || '%')
        ORDER BY line ASC
        LIMIT 2
      `).all(item.fileId, token, token);
      if (rows.length) {
        symbols = rows;
        break;
      }
    }
  }

  if (!symbols.length) {
    const detected = detectMethodRange(db, item);
    if (detected) symbols = [detected];
  }
  return symbols;
}

function evidenceFromChunk(chunk, sourceItem, query, method) {
  const locator = locatorFor({
    startLine: chunk.start_line,
    endLine: chunk.end_line,
    anchor: chunk.anchor,
  });
  return {
    evidenceId: null,
    chunkId: chunk.id,
    fileId: chunk.file_id,
    file: sourceItem.file,
    ext: sourceItem.ext,
    kind: chunk.kind,
    heading: chunk.heading,
    startLine: chunk.start_line,
    endLine: chunk.end_line,
    page: chunk.page,
    anchor: chunk.anchor ?? null,
    blockKind: chunk.block_kind ?? null,
    headingPath: chunk.heading_path ?? null,
    indexWarnings: sourceItem.indexWarnings ?? [],
    locator,
    quote: snippetFor(chunk.content, query),
    content: chunk.content,
    rank: 0,
    bm25: null,
    vectorScore: 0,
    injection: scanForInjection(chunk.content),
    provenance: sourceItem.provenance,
    collectionId: sourceItem.collectionId,
    collectionName: sourceItem.collectionName,
    sources: [{ file: sourceItem.file, locator, chunkId: chunk.id }],
    dedupedCount: 0,
    conflictsWith: [],
    version: null,
    staleVersion: false,
    sourceKind: 'code',
    evidenceType: 'method-expansion',
    relations: [],
    relationSummary: '',
    methodExpansion: {
      symbol: method.name,
      kind: method.kind,
      startLine: method.line,
      endLine: method.end_line,
    },
  };
}

function expandMethodEvidence(db, evidence, { query }) {
  if (!evidence.length) return evidence;
  const selected = new Set(evidence.map((item) => item.chunkId));
  const extra = [];
  let remaining = 6;

  for (const item of evidence) {
    if (remaining <= 0) break;
    if (!item.fileId || !CODE_EXTS.has(String(item.ext ?? '').toLowerCase())) continue;
    const symbols = methodSymbolsForItem(db, item, query);
    for (const method of symbols) {
      if (remaining <= 0) break;
      const chunks = db.prepare(`
        SELECT c.* FROM chunks c
        WHERE c.file_id = ?
          AND c.start_line <= ?
          AND c.end_line >= ?
        ORDER BY c.ordinal ASC
      `).all(item.fileId, method.end_line, method.line);
      for (const chunk of chunks) {
        if (remaining <= 0) break;
        if (selected.has(chunk.id)) continue;
        selected.add(chunk.id);
        extra.push(evidenceFromChunk(chunk, item, query, method));
        remaining -= 1;
      }
    }
  }

  if (!extra.length) return evidence;
  return [...evidence, ...extra].map((item, index) => ({
    ...item,
    evidenceId: `E${index + 1}`,
  }));
}

/**
 * FTS5 BM25 search over the project's chunks. Returns an evidence pack:
 * every hit carries a chunkId, file, locator and a verbatim quote.
 */
function finalizeEvidence(ranked, { query, limit, maxPerFile }) {
  // KB-07: within a versioned document family the newest mtime wins; older
    // versions remain resolvable but are labelled and ranked lower.
    const families = new Map();
    for (const row of ranked) {
      const info = versionInfo(row.rel_path);
      row.version = info.version;
      if (!info.key || !info.version) continue;
      if (!families.has(info.key)) families.set(info.key, []);
      families.get(info.key).push(row);
    }
    for (const family of families.values()) {
      if (family.length < 2) continue;
      const latest = family.reduce((best, row) => {
        if (row.mtime !== best.mtime) return row.mtime > best.mtime ? row : best;
        return compareVersions(row.version, best.version) > 0 ? row : best;
      }, family[0]);
      for (const row of family) {
        if (row === latest) continue;
        row.staleVersion = true;
        row.final_score *= 0.85;
      }
    }
    ranked.sort((a, b) => b.final_score - a.final_score);
    markConflicts(ranked);

    const selected = [];
    const bySignature = new Map();
    for (const row of ranked) {
      // Neighbouring chunks overlap by design; cite the best one only.
      if (selected.some((chosen) => overlaps(row, chosen))) continue;
      const signature = contentSignature(row.content);
      const duplicate = signature.length >= 40 ? bySignature.get(signature) : null;
      if (duplicate) {
        // KB-06: identical content from another path is folded into the primary
        // hit, while every source path is retained.
        duplicate.sources.push({
          file: row.rel_path,
          locator: locatorFor({
            page: row.page,
            startLine: row.start_line,
            endLine: row.end_line,
          }),
          chunkId: row.chunk_id,
        });
        duplicate.dedupedCount = (duplicate.dedupedCount ?? 0) + 1;
        continue;
      }
      const fileCount = selected.filter((chosen) => chosen.file_id === row.file_id).length;
      if (fileCount >= maxPerFile) continue;
      selected.push(row);
      if (signature.length >= 40) bySignature.set(signature, row);
      if (selected.length >= limit) break;
    }

    return selected.map((row, index) => rowToEvidence(row, query, `E${index + 1}`));
}

export function search(db, {
  query,
  projectId,
  limit = 8,
  maxPerFile = 2,
  filePath = null,
  collectionIds = null,
  hybrid = true,
}) {
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  // Local embeddings are lazy: existing databases get vectors on first search.
  if (hybrid) {
    try {
      ensureChunkVectors(db, projectId);
    } catch {
      // Retrieval must still work if the optional vector table is unavailable.
    }
  }

  const fileFilter = filePath ? 'AND COALESCE(f.display_path, f.rel_path) = ?' : '';
  const ids = Array.isArray(collectionIds) && collectionIds.length
    ? collectionIds.map(String)
    : null;
  const collectionFilter = ids
    ? `AND f.collection_id IN (${ids.map(() => '?').join(',')})`
    : '';
  const params = [
    ftsQuery,
    projectId,
    ...(filePath ? [filePath] : []),
    ...(ids ?? []),
    Math.max(limit * 12, limit),
  ];

  const rows = db.prepare(`
    SELECT
      c.id            AS chunk_id,
      c.kind          AS kind,
      c.heading       AS heading,
      c.start_line    AS start_line,
      c.end_line      AS end_line,
      c.page          AS page,
      c.anchor        AS anchor,
      c.block_kind    AS block_kind,
      c.heading_path  AS heading_path,
      c.content       AS content,
      f.id            AS file_id,
      f.index_warnings AS index_warnings,
      COALESCE(f.display_path, f.rel_path) AS rel_path,
      f.ext           AS ext,
      f.collection_id AS collection_id,
      col.name        AS collection_name,
      bm25(chunks_fts) AS bm25_score,
      v.vector        AS vector
    FROM chunks_fts
    JOIN chunks c ON c.rowid = chunks_fts.rowid
    JOIN files f ON f.id = c.file_id
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    LEFT JOIN chunk_vectors v ON v.chunk_id = c.id
    WHERE chunks_fts MATCH ? AND f.project_id = ? ${fileFilter} ${collectionFilter}
    ORDER BY bm25(chunks_fts)
    LIMIT ?
  `).all(...params);

  const phrases = extractPhrases(query);
  const queryVector = hybrid ? embedText(query) : null;
  const ranked = rows
    .map((row) => {
      // File content is untrusted data. Instruction-like text stays available
      // as evidence but loses authority and is labelled for the prompt/UI.
      const injection = scanForInjection(row.content);
      const base = rerankScore(row, phrases);
      const vectorScore = queryVector
        ? cosineSimilarity(queryVector, bufferToVector(row.vector))
        : 0;
      // Hybrid: BM25/phrase score plus a bounded local-vector bonus. The bonus
      // is intentionally smaller than an exact phrase hit so verbatim evidence
      // is never displaced by fuzzy similarity.
      const vectorBonus = vectorScore * vectorScore * 6 * authorityWeight(row.rel_path);
      const combined = base + vectorBonus;
      return {
        ...row,
        injection,
        vector_score: vectorScore,
        sources: [{
          file: row.rel_path,
          locator: locatorFor({
            page: row.page,
            startLine: row.start_line,
            endLine: row.end_line,
          }),
          chunkId: row.chunk_id,
        }],
        provenance: fileProvenance({ path: row.rel_path }),
        final_score: injection.suspicious ? combined * 0.7 : combined,
      };
    })
    .sort((a, b) => b.final_score - a.final_score);

  const codeRows = searchCodeRelations(db, {
    projectId, query, filePath, collectionIds,
  });
  const merged = codeRows.length
    ? [...codeRows, ...ranked].sort((a, b) => b.final_score - a.final_score)
    : ranked;

  const finalized = finalizeEvidence(merged, {
    query,
    limit,
    // Symbol evidence often needs two chunks from one file (definition and
    // call site); keyword-only queries keep the stricter default.
    maxPerFile: codeRows.length ? Math.max(maxPerFile, 5) : maxPerFile,
  });
  return expandMethodEvidence(db, finalized, { query });
}


async function ensureSemanticVectors(db, projectId, embedder) {
  if (!embedder || embedder.provider === 'hash') return;
  const missing = db.prepare(`
    SELECT c.id, c.content
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    LEFT JOIN chunk_vectors v ON v.chunk_id = c.id AND v.model = ?
    WHERE f.project_id = ? AND v.chunk_id IS NULL
    ORDER BY c.rowid
  `).all(embedder.model, projectId);
  if (!missing.length) return;
  const insert = db.prepare(`
    INSERT OR REPLACE INTO chunk_vectors (chunk_id, model, dim, vector, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (let offset = 0; offset < missing.length; offset += embedder.batchSize) {
    const batch = missing.slice(offset, offset + embedder.batchSize);
    const vectors = await embedder.embedMany(batch.map((row) => row.content));
    db.exec('BEGIN');
    try {
      for (let index = 0; index < batch.length; index += 1) {
        const vector = vectors[index];
        if (!vector?.length) continue;
        insert.run(
          batch[index].id,
          embedder.model,
          vector.length,
          vectorToBuffer(vector),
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
  }
}

/**
 * Semantic path used only when a remote/local embedding model is configured.
 * It lazily embeds missing chunks, then combines BM25 with vector similarity
 * and can add vector-only candidates above a conservative threshold.
 */
export async function searchAsync(db, {
  query,
  projectId,
  limit = 8,
  maxPerFile = 2,
  filePath = null,
  collectionIds = null,
  embedder = null,
  vectorThreshold = 0.28,
} = {}) {
  const model = embedder || createEmbedder();
  if (model.provider === 'hash') {
    return search(db, {
      query, projectId, limit, maxPerFile, filePath, collectionIds,
    });
  }
  let queryVector;
  try {
    const [vector] = await model.embedMany([query]);
    if (!vector?.length) throw new Error('empty embedding');
    queryVector = vector;
    await ensureSemanticVectors(db, projectId, { ...model, dim: vector.length });
  } catch {
    return search(db, {
      query, projectId, limit, maxPerFile, filePath, collectionIds,
    });
  }

  const ftsQuery = buildFtsQuery(query);
  const phrases = extractPhrases(query);
  const fileFilter = filePath ? 'AND COALESCE(f.display_path, f.rel_path) = ?' : '';
  const ids = Array.isArray(collectionIds) && collectionIds.length
    ? collectionIds.map(String)
    : null;
  const collectionFilter = ids
    ? `AND f.collection_id IN (${ids.map(() => '?').join(',')})`
    : '';
  const baseParams = [projectId, ...(filePath ? [filePath] : []), ...(ids ?? [])];
  const vectorParams = [
    projectId,
    model.model,
    ...(filePath ? [filePath] : []),
    ...(ids ?? []),
  ];

  const candidates = db.prepare(`
    SELECT
      c.id AS chunk_id, c.kind AS kind, c.heading AS heading,
      c.start_line AS start_line, c.end_line AS end_line, c.page AS page,
      c.anchor AS anchor, c.block_kind AS block_kind, c.heading_path AS heading_path,
      c.content AS content, f.id AS file_id, f.index_warnings AS index_warnings,
      COALESCE(f.display_path, f.rel_path) AS rel_path, f.ext AS ext,
      f.collection_id AS collection_id, col.name AS collection_name,
      NULL AS bm25_score, v.vector AS vector, v.dim AS vector_dim
    FROM chunk_vectors v
    JOIN chunks c ON c.id = v.chunk_id
    JOIN files f ON f.id = c.file_id
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    WHERE f.project_id = ? AND v.model = ? ${fileFilter} ${collectionFilter}
    ORDER BY c.rowid
    LIMIT 20000
  `).all(...vectorParams);

  const byChunk = new Map();
  for (const row of candidates) {
    const vector = bufferToVector(row.vector, row.vector_dim || queryVector.length);
    const vectorScore = cosineSimilarity(queryVector, vector);
    byChunk.set(row.chunk_id, {
      ...row,
      vector_score: vectorScore,
      vector_only: true,
      final_score: 0,
    });
  }

  const ftsRows = ftsQuery ? db.prepare(`
    SELECT
      c.id AS chunk_id, c.kind AS kind, c.heading AS heading,
      c.start_line AS start_line, c.end_line AS end_line, c.page AS page,
      c.anchor AS anchor, c.block_kind AS block_kind, c.heading_path AS heading_path,
      c.content AS content, f.id AS file_id, f.index_warnings AS index_warnings,
      COALESCE(f.display_path, f.rel_path) AS rel_path, f.ext AS ext,
      f.collection_id AS collection_id, col.name AS collection_name,
      bm25(chunks_fts) AS bm25_score
    FROM chunks_fts
    JOIN chunks c ON c.rowid = chunks_fts.rowid
    JOIN files f ON f.id = c.file_id
    LEFT JOIN kb_collections col ON col.id = f.collection_id
    WHERE chunks_fts MATCH ? AND f.project_id = ? ${fileFilter} ${collectionFilter}
    ORDER BY bm25(chunks_fts)
    LIMIT ?
  `).all(ftsQuery, ...baseParams, Math.max(limit * 12, limit)) : [];

  const ranked = [];
  const seen = new Set();
  for (const row of ftsRows) {
    const vectorEntry = byChunk.get(row.chunk_id);
    const vectorScore = vectorEntry?.vector_score ?? 0;
    const base = rerankScore(row, phrases);
    const combined = base + vectorScore * vectorScore * 10 * authorityWeight(row.rel_path);
    const injection = scanForInjection(row.content);
    seen.add(row.chunk_id);
    ranked.push({
      ...row,
      injection,
      vector_score: vectorScore,
      vector_dim: vectorEntry?.vector_dim,
      sources: [{
        file: row.rel_path,
        locator: locatorFor({ page: row.page, startLine: row.start_line, endLine: row.end_line }),
        chunkId: row.chunk_id,
      }],
      provenance: fileProvenance({ path: row.rel_path }),
      final_score: injection.suspicious ? combined * 0.7 : combined,
    });
  }
  for (const row of byChunk.values()) {
    if (seen.has(row.chunk_id) || row.vector_score < vectorThreshold) continue;
    const injection = scanForInjection(row.content);
    const combined = row.vector_score * row.vector_score * 10 * authorityWeight(row.rel_path);
    ranked.push({
      ...row,
      injection,
      sources: [{
        file: row.rel_path,
        locator: locatorFor({ page: row.page, startLine: row.start_line, endLine: row.end_line }),
        chunkId: row.chunk_id,
      }],
      provenance: fileProvenance({ path: row.rel_path }),
      final_score: injection.suspicious ? combined * 0.7 : combined,
    });
  }
  ranked.sort((a, b) => b.final_score - a.final_score);
  const codeRows = searchCodeRelations(db, {
    projectId, query, filePath, collectionIds,
  });
  const merged = codeRows.length
    ? [...codeRows, ...ranked].sort((a, b) => b.final_score - a.final_score)
    : ranked;
  const finalized = finalizeEvidence(merged, {
    query,
    limit,
    maxPerFile: codeRows.length ? Math.max(maxPerFile, 5) : maxPerFile,
  });
  return expandMethodEvidence(db, finalized, { query });
}

export const searchProject = search;

export function getChunk(db, chunkId) {
  const row = db.prepare(`
    SELECT
      c.*,
      f.rel_path AS rel_path,
      f.ext      AS ext
    FROM chunks c
    JOIN files f ON f.id = c.file_id
    WHERE c.id = ?
  `).get(chunkId);
  if (!row) return null;
  return {
    chunkId: row.id,
    fileId: row.file_id,
    file: row.rel_path,
    ext: row.ext,
    kind: row.kind,
    heading: row.heading,
    startLine: row.start_line,
    endLine: row.end_line,
    page: row.page,
    locator: locatorFor({
      page: row.page,
      startLine: row.start_line,
      endLine: row.end_line,
    }),
    content: row.content,
  };
}

export function listChunksForFile(db, fileId) {
  return db.prepare(`
    SELECT * FROM chunks WHERE file_id = ? ORDER BY ordinal
  `).all(fileId);
}
