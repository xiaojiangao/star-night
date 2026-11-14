import { scanForInjection } from './injection.js';
import { fileProvenance } from './provenance.js';
import {
  buildFtsQuery,
  extractPhrases,
  locatorFor,
  snippetFor,
} from './text.js';

function rowToEvidence(row, query, evidenceId) {
  const locator = locatorFor({
    page: row.page,
    startLine: row.start_line,
    endLine: row.end_line,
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
    locator,
    quote: snippetFor(row.content, query),
    content: row.content,
    rank: row.final_score,
    bm25: row.bm25_score,
    injection: row.injection ?? scanForInjection(row.content),
    provenance: row.provenance ?? fileProvenance({ path: row.rel_path }),
  };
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

/**
 * FTS5 BM25 search over the project's chunks. Returns an evidence pack:
 * every hit carries a chunkId, file, locator and a verbatim quote.
 */
export function search(db, { query, projectId, limit = 8, maxPerFile = 2, filePath = null }) {
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  const fileFilter = filePath ? 'AND f.rel_path = ?' : '';
  const params = filePath
    ? [ftsQuery, projectId, filePath, Math.max(limit * 12, limit)]
    : [ftsQuery, projectId, Math.max(limit * 12, limit)];

  const rows = db.prepare(`
    SELECT
      c.id            AS chunk_id,
      c.kind          AS kind,
      c.heading       AS heading,
      c.start_line    AS start_line,
      c.end_line      AS end_line,
      c.page          AS page,
      c.content       AS content,
      f.id            AS file_id,
      f.rel_path      AS rel_path,
      f.ext           AS ext,
      bm25(chunks_fts) AS bm25_score
    FROM chunks_fts
    JOIN chunks c ON c.rowid = chunks_fts.rowid
    JOIN files f ON f.id = c.file_id
    WHERE chunks_fts MATCH ? AND f.project_id = ? ${fileFilter}
    ORDER BY bm25(chunks_fts)
    LIMIT ?
  `).all(...params);

  const phrases = extractPhrases(query);
  const ranked = rows
    .map((row) => {
      // File content is untrusted data. Instruction-like text stays available
      // as evidence but loses authority and is labelled for the prompt/UI.
      const injection = scanForInjection(row.content);
      const base = rerankScore(row, phrases);
      return {
        ...row,
        injection,
        provenance: fileProvenance({ path: row.rel_path }),
        final_score: injection.suspicious ? base * 0.7 : base,
      };
    })
    .sort((a, b) => b.final_score - a.final_score);

  const selected = [];
  for (const row of ranked) {
    // Neighbouring chunks overlap by design; cite the best one only.
    if (selected.some((chosen) => overlaps(row, chosen))) continue;
    const fileCount = selected.filter((chosen) => chosen.file_id === row.file_id).length;
    if (fileCount >= maxPerFile) continue;
    selected.push(row);
    if (selected.length >= limit) break;
  }

  return selected.map((row, index) => rowToEvidence(row, query, `E${index + 1}`));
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
