const CITATION_MARKER = /\[([^[\]]+?):(p\d+|\d+(?:-\d+)?)\]/g;
const UNKNOWN_HINTS = /未找到|无法确认|没有找到|资料中没有|不确定|不知道|无法判断/;
const INFERRED_HINTS = /推断|推测|可能|大概|估计|应当|也许|或许/;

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
export function extractClaims({ answer, citations = [], verification = null } = {}) {
  const text = String(answer ?? '');
  if (!text.trim()) return [];

  const claims = [];
  for (const raw of splitSentences(text)) {
    const claimText = cleanText(raw);
    if (claimText.length < 4) continue;
    if (/^(参考|检索词|检索范围|来源)[:：]/.test(claimText)) {
      continue;
    }

    const matched = citationsIn(claimText, citations);
    let status;
    let support;
    if (matched.length) {
      const allSupported = matched.every((citation) => citation.supported === true);
      status = allSupported ? 'confirmed' : 'inferred';
      support = allSupported ? 'supported' : 'contradicted';
    } else if (UNKNOWN_HINTS.test(claimText)) {
      status = 'unknown';
      support = 'not_found';
    } else {
      status = 'inferred';
      support = 'not_found';
    }
    if (status === 'confirmed' && verification?.status && verification.status !== 'verified') {
      status = 'inferred';
      support = 'not_found';
    }
    if (status === 'inferred' && INFERRED_HINTS.test(claimText)) {
      status = 'inferred';
    }

    claims.push({
      text: claimText,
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
