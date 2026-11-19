import test from 'node:test';
import assert from 'node:assert/strict';

import {
  assertR8Preflight,
  buildStatusDocument,
  deriveCaseStatuses,
  groupCaseCounts,
} from './run-r8.mjs';

const baseline = 'baseline-commit';

function preflight(overrides = {}) {
  return {
    run_id: 'r8-test',
    run_purpose: 'R8_G5',
    formal_acceptance: false,
    r8_baseline_commit: baseline,
    test_commit: baseline,
    git_dirty: false,
    git_status_porcelain: '',
    test_files_manifest_sha256: 'sha256:manifest',
    ...overrides,
  };
}

function p2c(id, observed = 'PASS') {
  return {
    case_id: id,
    observed_test_outcome: observed,
    result: 'BLOCKED',
    verification_status: 'NOT_VERIFIED',
    verification_level: 'mock',
    claim_scope: 'mock_behavior',
    limitations: 'test-only',
  };
}

function p2r(id, observed = 'PASS') {
  return {
    case_id: id,
    observed_test_outcome: observed,
    result: 'BLOCKED',
    verification_status: 'NOT_VERIFIED',
    verification_level: 'mock',
    claim_scope: 'mock_behavior',
    limitations: 'test-only',
  };
}

test('R8 preflight accepts clean baseline commit', () => {
  assert.equal(assertR8Preflight(preflight(), baseline), true);
});

test('R8 preflight rejects dirty worktree', () => {
  assert.throws(
    () => assertR8Preflight(preflight({ git_dirty: true, git_status_porcelain: 'M x' }), baseline),
    (error) => error.code === 'R8_PREFLIGHT_DIRTY',
  );
});

test('R8 preflight rejects HEAD not equal to baseline', () => {
  assert.throws(
    () => assertR8Preflight(preflight({ test_commit: 'other' }), baseline),
    (error) => error.code === 'R8_PREFLIGHT_HEAD_MISMATCH',
  );
});

test('R8 preflight rejects wrong purpose or formal acceptance', () => {
  assert.throws(
    () => assertR8Preflight(preflight({ run_purpose: 'G4_DRYRUN' }), baseline),
    (error) => error.code === 'R8_PREFLIGHT_PURPOSE',
  );
  assert.throws(
    () => assertR8Preflight(preflight({ formal_acceptance: true }), baseline),
    (error) => error.code === 'R8_PREFLIGHT_FORMAL',
  );
});

test('R8 groups P2-C and P2-R separately and flags unexpected IDs', () => {
  const cases = [
    ...Array.from({ length: 56 }, (_, index) => p2c(`P2-C-${String(index + 1).padStart(2, '0')}`)),
    p2r('P2-R-03'),
    p2r('P2-R-04A'),
    { ...p2r('G2-JCS-01') },
  ];
  const grouped = groupCaseCounts(cases);
  assert.equal(grouped.p2c_count, 56);
  assert.equal(grouped.p2r_count, 2);
  assert.deepEqual(grouped.unexpected_ids, ['G2-JCS-01']);
});

test('R8 derives PASS/FAIL status from observed outcome without changing raw cases', () => {
  const statuses = deriveCaseStatuses([
    p2c('P2-C-01', 'PASS'),
    p2c('P2-C-02', 'FAIL'),
    p2r('P2-R-03', 'PASS'),
  ], preflight());

  assert.deepEqual(statuses.map((entry) => [entry.case_id, entry.result, entry.verification_status]), [
    ['P2-C-01', 'PASS', 'VERIFIED'],
    ['P2-C-02', 'FAIL', 'NOT_VERIFIED'],
    ['P2-R-03', 'PASS', 'VERIFIED'],
  ]);
  assert.equal(statuses[0].run_id, 'r8-test');
});

test('R8 status document keeps P2-C/P2-R counts separate', () => {
  const cases = [
    ...Array.from({ length: 56 }, (_, index) => p2c(`P2-C-${String(index + 1).padStart(2, '0')}`)),
    p2r('P2-R-03', 'FAIL'),
  ];
  const document = buildStatusDocument(preflight(), cases);
  assert.equal(document.p2c_count, 56);
  assert.equal(document.p2r_count, 1);
  assert.deepEqual(document.status_counts, { PASS: 56, FAIL: 1 });
});
