import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTapFailures } from '../scripts/compare-tap-failures.mjs';

test('TAP failure identities preserve file and nested suite context', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: tests/a.test.mjs',
    '    # Subtest: suite one',
    '        not ok 1 - same test name',
    '    # Subtest: suite two',
    '        not ok 1 - same test name',
    'not ok 1 - tests/a.test.mjs',
    '# Subtest: tests/b.test.mjs',
    '    not ok 1 - same test name',
  ].join(String.fromCharCode(10));
  assert.deepEqual(parseTapFailures(tap), [
    'tests/a.test.mjs > suite one > same test name',
    'tests/a.test.mjs > suite two > same test name',
    'tests/b.test.mjs > same test name',
  ]);
});

test('TAP failure identities deduplicate repeated wrapper records', () => {
  const tap = [
    '# Subtest: tests/failure.test.mjs',
    '    # Subtest: nested failure',
    '        not ok 1 - assertion failed',
    'not ok 1 - tests/failure.test.mjs',
  ].join(String.fromCharCode(10));
  assert.deepEqual(parseTapFailures(tap), [
    'tests/failure.test.mjs',
    'tests/failure.test.mjs > nested failure > assertion failed',
  ]);
});
