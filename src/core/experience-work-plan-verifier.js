function toolResultsOf(result) {
  return Array.isArray(result?.toolResults)
    ? result.toolResults
    : Array.isArray(result?.workPlanExecution?.results)
      ? result.workPlanExecution.results.map((item) => item.result).filter(Boolean)
      : [];
}

/**
 * Verify required source evidence without allowing a later partial reread to
 * erase an earlier successful read of the same immutable file version.
 *
 * Multiple reads may jointly satisfy different required terms, but only when
 * every read refers to the same content hash. Every contributing call ID is
 * retained as auditable evidence.
 */
export function verifyReadBundle({ result, expected } = {}) {
  if (!Array.isArray(expected) || !expected.length) {
    throw new TypeError('READ_BUNDLE_EXPECTED_FILES_REQUIRED');
  }

  const readsByPath = new Map();
  const toolErrors = [];
  for (const item of toolResultsOf(result)) {
    const status = String(item?.status ?? '');
    if (!['succeeded', 'success'].includes(status)) {
      toolErrors.push({
        tool: item?.tool ?? null,
        status: status || 'unknown',
        error: typeof item?.error?.message === 'string'
          ? item.error.message.slice(0, 300)
          : typeof item?.error === 'string' ? item.error.slice(0, 300) : null,
      });
      continue;
    }
    const content = item?.data?.content;
    if (item?.tool !== 'file.read'
      || typeof content?.path !== 'string'
      || typeof content?.text !== 'string') continue;

    const entries = readsByPath.get(content.path) ?? [];
    entries.push({
      text: content.text,
      contentHash: typeof content.contentHash === 'string' && content.contentHash.trim()
        ? content.contentHash.trim()
        : null,
      callId: typeof item.callId === 'string' && item.callId.trim()
        ? item.callId.trim()
        : null,
    });
    readsByPath.set(content.path, entries);
  }

  const answerText = String(result?.answer ?? result?.text ?? '');
  const requiredTermsOf = (item) => (
    Array.isArray(item.requiredTerms) && item.requiredTerms.length
      ? item.requiredTerms
      : [item.marker]
  );
  const evidence = expected.map((item) => {
    const reads = readsByPath.get(item.path) ?? [];
    const hashes = [...new Set(reads.map((read) => read.contentHash).filter(Boolean))];
    const callIds = [...new Set(reads.map((read) => read.callId).filter(Boolean))];
    const requiredTerms = requiredTermsOf(item);
    const termEvidence = Object.fromEntries(requiredTerms.map((term) => [
      term,
      reads.some((read) => read.text.includes(term)),
    ]));
    const readContainsRequiredTerms = reads.length > 0
      && requiredTerms.every((term) => termEvidence[term] === true);
    const contentHashConsistent = hashes.length === 1 && reads.every((read) => read.contentHash);
    return {
      path: item.path,
      marker: item.marker,
      requiredTerms,
      readSucceeded: reads.length > 0,
      readCount: reads.length,
      readContainsMarker: typeof item.marker === 'string'
        ? reads.some((read) => read.text.includes(item.marker))
        : readContainsRequiredTerms,
      readContainsRequiredTerms,
      termEvidence,
      contentHash: contentHashConsistent ? hashes[0] : null,
      contentHashes: hashes,
      contentHashConsistent,
      toolCallIds: callIds,
      toolCallId: callIds.at(-1) ?? null,
      answerContainsMarker: typeof item.marker === 'string'
        ? answerText.includes(item.marker)
        : requiredTerms.every((term) => answerText.includes(term)),
      answerContainsPath: answerText.includes(item.path),
    };
  });

  const unread = expected.filter((item) => {
    const row = evidence.find((entry) => entry.path === item.path);
    return !row?.readSucceeded;
  });
  const incomplete = expected.filter((item) => {
    const row = evidence.find((entry) => entry.path === item.path);
    return Boolean(row?.readSucceeded)
      && (!row.contentHashConsistent || !row.readContainsRequiredTerms);
  });
  const answerMismatch = expected.filter((item) => {
    const row = evidence.find((entry) => entry.path === item.path);
    return !row?.answerContainsPath
      || !row?.answerContainsMarker
      || requiredTermsOf(item).some((term) => !answerText.includes(term));
  });
  const missing = expected.filter((item) => {
    const row = evidence.find((entry) => entry.path === item.path);
    return !row?.readSucceeded
      || !row.contentHashConsistent
      || !row.readContainsRequiredTerms
      || !row.toolCallIds.length
      || !row.answerContainsPath
      || requiredTermsOf(item).some((term) => !answerText.includes(term));
  });
  const evidenceRefs = evidence
    .flatMap((item) => item.toolCallIds)
    .map((id) => 'tool_call:' + id);
  const passed = missing.length === 0 && evidence.every((item) => item.toolCallIds.length > 0);
  let failureType = null;
  if (!passed) {
    if (toolErrors.length) failureType = 'tool_error';
    else if (unread.length) failureType = 'not_read';
    else if (incomplete.length) failureType = 'incomplete_read';
    else failureType = 'answer_hallucination';
  }
  return {
    passed,
    evidenceRefs,
    evidence,
    missingPaths: missing.map((item) => item.path),
    failureType,
    failureDetails: passed ? null : {
      toolErrorCount: toolErrors.length,
      toolErrors: toolErrors.slice(0, 5),
      unreadPaths: unread.map((item) => item.path),
      incompletePaths: incomplete.map((item) => item.path),
      answerMismatchPaths: answerMismatch.map((item) => item.path),
      inconsistentHashPaths: evidence
        .filter((item) => item.readSucceeded && !item.contentHashConsistent)
        .map((item) => item.path),
    },
  };
}
