const CITATION_MARKER = /\[([^[\]]+?):(p\d+|\d+(?:-\d+)?)\]/g;
const UNKNOWN_HINTS = /未找到|无法确认|没有找到|资料中没有|不确定|不知道|无法判断/;
const INFERRED_HINTS = /推断|推测|可能|大概|估计|应当|也许|或许/;
const RECOMMEND_HINTS = /建议|应该|推荐|最好|可以考虑/;
const PREDICT_HINTS = /预计|预测|将会|未来|趋势/;

function splitSentences(text) {
  const sentences = [];
  let buffer = '';
  let quoteDepth = 0;
  for (const char of String(text ?? '')) {
    if (char === '“' || char === '「' || char === '『') quoteDepth += 1;
    if (char === '”' || char === '」' || char === '』') quoteDepth = Math.max(0, quoteDepth - 1);
    buffer += char;
    const boundary = /[。！？!?；;\n]/.test(char);
    if (boundary && quoteDepth === 0) {
      sentences.push(buffer);
      buffer = '';
    }
  }
  if (buffer.trim()) sentences.push(buffer);
  return sentences;
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/^[-*+]\s+/, '')
    .replace(/^#+\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function citationsIn(text, citations) {
  const found = [];
  for (const match of text.matchAll(CITATION_MARKER)) {
    const file = match[1].trim();
    const locator = match[2];
    const citation = citations.find((item) => (
      (item.file === file || item.file?.endsWith(file)) && item.locator === locator
    ));
    if (citation && !found.includes(citation)) found.push(citation);
  }
  return found;
}

/**
 * CLAR-07 / claim-level evidence: split an answer into claims and attach a
 * three-state label to every claim. Only claims whose citations passed the
 * verifier are "confirmed"; everything else is explicitly inferred or unknown.
 */
export function extractClaims({
  answer, citations = [], verification = null, sourceKind = null,
} = {}) {
  const text = String(answer ?? '');
  if (!text.trim()) return [];
  const deterministic = sourceKind
    && ['runtime-metadata', 'file-inventory', 'file-metadata', 'file-resolution', 'file-content', 'pending-disambiguation', 'session-recall']
      .includes(sourceKind);
  const fileDeterministic = sourceKind
    && ['file-inventory', 'file-metadata', 'file-resolution', 'file-content'].includes(sourceKind);

  const claims = [];
  for (const raw of splitSentences(text)) {
    const claimText = cleanText(raw);
    if (claimText.length < 4) continue;
    if (/^(参考|检索词|检索范围|来源|范围|排除)[:：]/.test(claimText)) {
      continue;
    }

    const matched = citationsIn(claimText, citations);
    let status;
    let support;
    if (matched.length) {
      const allSupported = matched.every((citation) => citation.supported === true);
      status = allSupported ? 'confirmed' : 'inferred';
      support = allSupported ? 'supported' : 'contradicted';
    } else if (
      UNKNOWN_HINTS.test(claimText)
      && !(fileDeterministic && /未找到|没有找到/.test(claimText))
    ) {
      status = 'unknown';
      support = 'not_found';
    } else if (deterministic) {
      status = 'confirmed';
      support = 'direct';
    } else {
      status = 'inferred';
      support = 'not_found';
    }
    if (
      status === 'confirmed'
      && !deterministic
      && verification?.status
      && verification.status !== 'verified'
    ) {
      status = 'inferred';
      support = 'not_found';
    }
    if (status === 'inferred' && INFERRED_HINTS.test(claimText)) {
      status = 'inferred';
    }

    let type = 'inference';
    if (PREDICT_HINTS.test(claimText)) type = 'prediction';
    else if (RECOMMEND_HINTS.test(claimText)) type = 'recommendation';
    else if (status === 'confirmed' && !INFERRED_HINTS.test(claimText)) type = 'fact';
    if (type === 'fact' && status !== 'confirmed') type = 'inference';

    claims.push({
      text: claimText,
      type,
      status,
      support,
      citations: matched.map((citation) => ({
        evidenceId: citation.evidenceId ?? null,
        file: citation.file,
        locator: citation.locator,
        quote: citation.quote,
        supported: citation.supported === true,
      })),
    });
  }
  return claims;
}

export function claimSummary(claims = []) {
  return claims.reduce((acc, claim) => {
    acc[claim.status] = (acc[claim.status] ?? 0) + 1;
    return acc;
  }, { confirmed: 0, inferred: 0, unknown: 0 });
}
