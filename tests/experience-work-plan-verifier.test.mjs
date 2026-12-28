import test from 'node:test';
import assert from 'node:assert/strict';

import { verifyReadBundle } from '../src/core/experience-work-plan-verifier.js';

const expected = [{
  path: 'docs/evidence/item-01.md',
  marker: 'STARNIGHT-SOURCE-1-VERIFIED',
  requiredTerms: ['STARNIGHT-SOURCE-1-VERIFIED'],
}];
const hash = 'sha256:immutable-file-version';

function read(callId, text, contentHash = hash) {
  return {
    tool: 'file.read',
    status: 'succeeded',
    callId,
    data: { content: { path: expected[0].path, text, contentHash } },
  };
}

function verify(toolResults, answer = expected[0].path + ' ' + expected[0].marker) {
  return verifyReadBundle({ result: { answer, toolResults }, expected });
}

test('keeps a complete read when a later partial reread omits the marker', () => {
  const result = verify([
    read('full-read', 'frontmatter\\n' + expected[0].marker + '\\nend'),
    read('partial-reread', 'frontmatter only'),
  ]);

  assert.equal(result.passed, true);
  assert.equal(result.failureType, null);
  assert.deepEqual(result.evidenceRefs, [
    'tool_call:full-read',
    'tool_call:partial-reread',
  ]);
  assert.equal(result.evidence[0].readCount, 2);
  assert.equal(result.evidence[0].readContainsMarker, true);
  assert.equal(result.evidence[0].contentHash, hash);
});

test('allows required terms to be established by multiple reads of the same version', () => {
  const multiTermExpected = [{
    path: expected[0].path,
    marker: 'STARNIGHT-SOURCE-1-VERIFIED',
    requiredTerms: ['export const SOURCE_1', 'STARNIGHT-SOURCE-1-VERIFIED'],
  }];
  const result = verifyReadBundle({
    result: {
      answer: expected[0].path + ' export const SOURCE_1 STARNIGHT-SOURCE-1-VERIFIED',
      toolResults: [
        read('symbol-read', 'export const SOURCE_1 = true;'),
        read('marker-read', '// STARNIGHT-SOURCE-1-VERIFIED'),
      ],
    },
    expected: multiTermExpected,
  });

  assert.equal(result.passed, true);
  assert.deepEqual(result.evidenceRefs, ['tool_call:symbol-read', 'tool_call:marker-read']);
  assert.equal(result.evidence[0].readContainsRequiredTerms, true);
});

test('rejects evidence assembled from different content versions', () => {
  const result = verify([
    read('old-version', expected[0].marker, hash),
    read('new-version', 'frontmatter only', 'sha256:changed-file-version'),
  ]);

  assert.equal(result.passed, false);
  assert.equal(result.failureType, 'incomplete_read');
  assert.deepEqual(result.failureDetails.inconsistentHashPaths, [expected[0].path]);
  assert.equal(result.evidence[0].contentHash, null);
});

test('does not accept an answer marker that was never present in read evidence', () => {
  const result = verify([read('read-without-marker', 'frontmatter only')]);

  assert.equal(result.passed, false);
  assert.equal(result.failureType, 'incomplete_read');
  assert.deepEqual(result.missingPaths, [expected[0].path]);
});

test('does not accept a marker that appears only in the answer without a file read', () => {
  const result = verify([]);

  assert.equal(result.passed, false);
  assert.equal(result.failureType, 'not_read');
  assert.deepEqual(result.missingPaths, [expected[0].path]);
});
