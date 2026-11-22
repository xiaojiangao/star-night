function addCitation(map, evidence) {
  if (map.has(evidence.evidenceId)) return;
  map.set(evidence.evidenceId, {
    evidenceId: evidence.evidenceId,
    chunkId: evidence.chunkId,
    fileId: evidence.fileId,
    file: evidence.file,
    locator: evidence.locator,
    quote: evidence.quote,
    supported: false,
    reason: null,
  });
}

function normalizeMarkerGroups(answer) {
  return answer.replace(
    /\[((?:E\d+\s*[、,，]\s*)+E\d+)\]/g,
    (_match, inner) => inner
      .split(/[、,，]/)
      .map((part) => `[${part.trim()}]`)
      .join(''),
  );
}

/**
 * Models cite evidence IDs ([E1]) rather than long file paths. Expand those
 * markers to human-readable citations, and also accept direct [file:12-20]
 * citations if the model produces them. Every citation is tied back to a
 * chunk in the evidence pack so the verifier can check the quote.
 */
export function expandEvidenceMarkers(answer, evidence) {
  const byId = new Map(evidence.map((item) => [item.evidenceId, item]));
  const citations = new Map();
  const unresolved = [];
  const original = normalizeMarkerGroups(String(answer ?? ''));

  const expanded = original.replace(/\[E(\d+)\]/g, (marker, number) => {
    const item = byId.get(`E${number}`);
    if (!item) {
      unresolved.push(marker);
      return marker;
    }
    addCitation(citations, item);
    return `[${item.file}:${item.locator}]`;
  });

  const directPattern = /\[([^[\]]+?):((?:docx:)?(?:p\d+|t\d+(?::r\d+)?(?::c\d+)?)|xlsx:[^[\]<>]+![A-Z]+\d+(?::[A-Z]+\d+)?|pptx:s\d+(?::(?:sh\d+|notes|t\d+(?::r\d+(?::c\d+)?)?))?|\d+(?:-\d+)?)\]/g;
  for (const match of original.matchAll(directPattern)) {
    const file = match[1].trim();
    const locator = match[2];
    const line = /^\d+$/.test(locator) ? Number(locator) : null;
    const item = evidence.find((entry) => entry.file === file && entry.locator === locator)
      ?? evidence.find((entry) => entry.file.endsWith(file) && entry.locator === locator)
      ?? evidence.find((entry) => {
        if (!line || !entry.file.endsWith(file) || entry.page != null) return false;
        return line >= entry.startLine && line <= entry.endLine;
      });
    if (item) addCitation(citations, item);
    else unresolved.push(match[0]);
  }

  return {
    answer: expanded,
    citations: [...citations.values()],
    unresolved,
  };
}
