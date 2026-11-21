const MAX_CANDIDATES = 3;

function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function unique(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = `${candidate.type}:${candidate.content}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * MEM-02: deterministic, bounded extraction. Only preference / decision /
 * glossary are collected by default; a fact needs a supported citation and
 * high confidence. At most 3 candidates per turn, and they stay proposed.
 */
export function extractMemoryCandidates({
  question = '',
  answer = '',
  citations = [],
  taint = 'trusted',
} = {}) {
  const supported = citations.filter((citation) => citation.supported === true);
  const candidates = [];
  const text = clean(question);

  if (taint === 'trusted') {
    for (const match of text.matchAll(/(?:我|用户)?(?:偏好|习惯|希望|喜欢|优先|不要)([^。；;!?！？\n]{2,80})/g)) {
      candidates.push({
        type: 'preference',
        content: clean(`${match[0]}`),
        confidence: 0.75,
      });
    }
    for (const match of text.matchAll(/(?:记住|决定|统一|约定)[：:，,\s]*([^。；;!?！？\n]{4,120})/g)) {
      candidates.push({
        type: 'decision',
        content: clean(match[1]),
        confidence: 0.85,
      });
    }
  }

  // Glossary definitions are safe even from untrusted text: they describe the
  // source, not a claim about the world.
  const context = `${text}\n${clean(answer)}`;
  for (const match of context.matchAll(/([\p{L}\p{N}_-]{1,24})\s*(?:是|指|表示|定义为)\s*([^。；;\n]{2,80})/gu)) {
    candidates.push({
      type: 'glossary',
      content: `${match[1]}：${clean(match[2])}`,
      confidence: 0.8,
    });
  }

  if (supported.length && taint === 'trusted') {
    for (const match of text.matchAll(/(?:事实|确定|已经确认)[：:，,\s]*([^。；;!?！？\n]{4,120})/g)) {
      candidates.push({
        type: 'fact',
        content: clean(match[1]),
        confidence: 0.9,
        sourceChunkId: supported[0].chunkId ?? null,
        citation: supported[0],
      });
    }
  }

  return unique(candidates).slice(0, MAX_CANDIDATES);
}

export function extractMemories({
  memoryService,
  question,
  answer,
  citations,
  taint,
  runId = null,
  sourceChunkId = null,
}) {
  if (!memoryService) return [];
  const candidates = extractMemoryCandidates({ question, answer, citations, taint });
  const extracted = [];
  for (const candidate of candidates) {
    try {
      const proposed = memoryService.propose({
        content: candidate.content,
        type: candidate.type,
        sourceType: 'answer',
        sourceChunkId: candidate.sourceChunkId ?? sourceChunkId,
        sourceRunId: runId,
        evidenceStatus: candidate.type === 'fact' ? 'verified' : 'uncertain',
        confidence: candidate.confidence,
        taint: candidate.type === 'fact' ? taint : 'trusted',
        confirmedByUser: false,
      });
      extracted.push({
        id: proposed.memory.id,
        type: proposed.memory.type,
        content: proposed.memory.content,
        duplicate: proposed.duplicate === true,
        merged: proposed.merged === true,
      });
    } catch {
      // Extraction is best-effort; a rejected candidate must never fail a Run.
    }
  }
  return extracted.slice(0, MAX_CANDIDATES);
}
