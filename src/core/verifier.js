function comparable(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

const NOT_FOUND_PATTERN = /未找到|找不到|没有找到|无相关(?:资料|证据)|not found/i;

/**
 * Deterministic citation check for M0-A:
 * - every cited chunk must be in the evidence pack;
 * - the quote must appear verbatim (whitespace-insensitive) in that chunk;
 * - a no-evidence answer is only "not_found" if it says so explicitly.
 */
export function verifyAnswer({
  answer,
  evidence,
  citations,
  unresolved = [],
}) {
  const reasons = [];

  if (!evidence.length) {
    if (NOT_FOUND_PATTERN.test(answer)) {
      return {
        status: 'not_found',
        reasons: ['检索没有命中证据，回答明确说明未找到。'],
        citations: [],
        supportedCount: 0,
      };
    }
    return {
      status: 'failed',
      reasons: ['检索没有命中证据，但回答没有明确说明未找到。'],
      citations: [],
      supportedCount: 0,
    };
  }

  if (!citations.length) {
    reasons.push('回答没有引用任何证据。');
    if (NOT_FOUND_PATTERN.test(answer)) {
      reasons.push('回答声称未找到，但检索实际命中了证据，需要人工复核。');
    }
    return { status: 'failed', reasons, citations: [], supportedCount: 0 };
  }

  const checked = [];
  for (const citation of citations) {
    const item = evidence.find((entry) => entry.evidenceId === citation.evidenceId)
      ?? evidence.find((entry) => entry.chunkId && entry.chunkId === citation.chunkId);

    if (!item) {
      checked.push({
        ...citation,
        supported: false,
        reason: '引用不在本次证据包中。',
      });
      continue;
    }

    const quote = comparable(citation.quote ?? item.quote);
    const content = comparable(item.content);
    if (!quote || !content.includes(quote)) {
      checked.push({
        ...citation,
        supported: false,
        reason: '引文无法在原文片段中逐字定位。',
      });
      continue;
    }

    checked.push({
      ...citation,
      chunkId: item.chunkId,
      fileId: item.fileId,
      file: item.file,
      locator: item.locator,
      quote: citation.quote ?? item.quote,
      supported: true,
      reason: '引文与原文片段一致。',
    });
  }

  for (const marker of unresolved) {
    reasons.push(`无法解析的引用：${marker}`);
  }

  const supportedCount = checked.filter((citation) => citation.supported).length;
  let status;
  if (supportedCount === checked.length && unresolved.length === 0) {
    status = 'verified';
  } else if (supportedCount > 0) {
    status = 'partial';
  } else {
    status = 'failed';
  }

  if (status === 'verified') {
    reasons.push(`已核验 ${supportedCount} 条引用，引文均可在原文片段中定位。`);
  } else if (status === 'partial') {
    reasons.push(`${supportedCount}/${checked.length} 条引用通过核验。`);
  } else {
    reasons.push('没有引用通过核验。');
  }

  return { status, reasons, citations: checked, supportedCount };
}
