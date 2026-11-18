import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  writeSync as nativeWriteSync,
  fsyncSync as nativeFsyncSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createPreflight } from './preflight.mjs';
import {
  recordCase,
  resetPreflightCache,
  runRecordedCase,
  validateRecord,
  setIoHooksForTests,
  resetIoHooks,
} from './harness.mjs';

const baseMeta = {
  name: 'evidence recorder self-test',
  verification_level: 'mock',
  claim_scope: 'mock_behavior',
  preconditions: 'fresh temporary evidence directory; no external I/O',
  steps: 'call recordCase with a controlled outcome and inspect evidence files',
  expected: 'a complete case record and matching receipt are written',
  limitations: 'recorder self-test only; not a P2-C result',
  mock_state_model: 'none',
  mock_transaction_model: 'none',
};

function tempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'p2-g1-recorder-'));
}

function writePreflight(dir, overrides = {}) {
  mkdirSync(dir, { recursive: true });
  const preflight = {
    run_id: overrides.run_id ?? 'p2-g1-selftest-run',
    run_purpose: overrides.run_purpose ?? 'G1_DRYRUN',
    formal_acceptance: overrides.formal_acceptance ?? false,
    test_commit: overrides.test_commit ?? 'selftest-commit',
    design_version: overrides.design_version ?? 'v2.3.3',
    design_sha256: overrides.design_sha256 ?? 'sha256:selftest-design',
    test_files_manifest_sha256: overrides.test_files_manifest_sha256 ?? 'sha256:selftest-manifest',
    evidence_dir: overrides.evidence_dir ?? dir,
    environment: overrides.environment ?? { node: process.version, platform: process.platform },
    executor: overrides.executor ?? 'executor-1',
  };
  const file = path.join(dir, 'preflight.json');
  writeFileSync(file, JSON.stringify(preflight, null, 2));
  process.env.P2_PREFLIGHT = file;
  resetPreflightCache();
  resetIoHooks();
  return { preflight, file };
}

function readJsonl(dir, name) {
  try {
    return readFileSync(path.join(dir, name), 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function readCases(dir) {
  return readJsonl(dir, 'cases.jsonl');
}

function readReceipts(dir) {
  return readJsonl(dir, 'recording-receipts.jsonl');
}

function readErrors(dir) {
  return readJsonl(dir, 'recording-errors.jsonl');
}

function failOnWrite(callToFail) {
  let calls = 0;
  setIoHooksForTests({
    writeSync: (fd, data) => {
      calls += 1;
      if (calls === callToFail) throw Object.assign(new Error('injected write failure'), { code: 'EBADF' });
      return nativeWriteSync(fd, data);
    },
  });
}

function failOnFsync(callToFail) {
  let calls = 0;
  setIoHooksForTests({
    fsyncSync: (fd) => {
      calls += 1;
      if (calls === callToFail) throw Object.assign(new Error('injected fsync failure'), { code: 'EIO' });
      return nativeFsyncSync(fd);
    },
  });
}

test('preflight creates deterministic identity and sorted test hashes', () => {
  const dir = tempDir();
  const { preflight } = createPreflight({
    evidenceDir: dir,
    purpose: 'G1_DRYRUN',
    executor: 'preflight-test',
  });
  assert.equal(preflight.run_purpose, 'G1_DRYRUN');
  assert.equal(preflight.formal_acceptance, false);
  assert.match(preflight.run_id, /^p2-g1_dryrun-/);
  assert.match(preflight.design_sha256, /^sha256:[0-9a-f]{64}$/);
  assert.ok(preflight.test_files.length > 0);
  const paths = preflight.test_files.map((file) => file.path);
  assert.deepEqual(paths, [...paths].sort());
  assert.match(preflight.test_files_manifest_sha256, /^sha256:[0-9a-f]{64}$/);
  process.env.P2_PREFLIGHT = path.join(dir, 'preflight.json');
  resetPreflightCache();
});

test('valid G1 record writes PENDING case and PASS receipt', () => {
  const dir = tempDir();
  writePreflight(dir);
  const record = recordCase('G1-REC-01', {
    status: 'PASS',
    actual: { test_outcome: 'PASS', error: null },
  }, baseMeta);

  assert.equal(record.recording_status, 'PENDING');
  assert.equal(record.result, 'BLOCKED');
  assert.equal(record.verification_status, 'NOT_VERIFIED');
  assert.equal(record.observed_test_outcome, 'PASS');
  assert.equal(record.run_id, 'p2-g1-selftest-run');
  assert.equal(record.test_commit, 'selftest-commit');
  assert.equal(record.test_files_manifest_sha256, 'sha256:selftest-manifest');
  assert.equal(record.reviewer, null);
  assert.equal(record.review_status, 'PENDING');

  const [written] = readCases(dir);
  assert.equal(written.case_id, 'G1-REC-01');
  assert.equal(written.recording_status, 'PENDING');
  const [receipt] = readReceipts(dir);
  assert.equal(receipt.case_id, 'G1-REC-01');
  assert.equal(receipt.recording_status, 'PASS');
  assert.equal(receipt.test_files_manifest_sha256, 'sha256:selftest-manifest');
});

test('failed test still gets a FAIL case and PASS receipt', () => {
  const dir = tempDir();
  writePreflight(dir);
  recordCase('G1-REC-02', {
    status: 'FAIL',
    actual: { test_outcome: 'FAIL', error: { code: 'ASSERT', message: 'expected true' } },
  }, baseMeta);

  const [written] = readCases(dir);
  assert.equal(written.observed_test_outcome, 'FAIL');
  assert.equal(written.recording_status, 'PENDING');
  assert.equal(written.result, 'BLOCKED');
  assert.equal(written.failure_class, '测试缺陷');
  assert.equal(written.actual.error.code, 'ASSERT');
  assert.equal(readReceipts(dir)[0].recording_status, 'PASS');
});

test('runRecordedCase records a failing assertion before rethrowing', async () => {
  const dir = tempDir();
  writePreflight(dir);
  await assert.rejects(
    runRecordedCase('G1-REC-03', baseMeta, () => {
      assert.equal(1, 2, 'deliberate failure');
    }),
    /deliberate failure/,
  );

  const [written] = readCases(dir);
  assert.equal(written.case_id, 'G1-REC-03');
  assert.equal(written.observed_test_outcome, 'FAIL');
  assert.equal(written.recording_status, 'PENDING');
  assert.equal(written.failure_class, '测试缺陷');
  assert.match(written.actual.error.message, /deliberate failure/);
  assert.equal(readReceipts(dir)[0].recording_status, 'PASS');
});

test('meta cannot override batch identity fields', () => {
  const dir = tempDir();
  writePreflight(dir);
  assert.throws(
    () => recordCase('G1-REC-04', { status: 'PASS' }, { ...baseMeta, run_id: 'hacked' }),
    (error) => error.code === 'EVIDENCE_RESERVED_OVERRIDE',
  );
});

test('missing required meta field fails', () => {
  const dir = tempDir();
  writePreflight(dir);
  assert.throws(
    () => recordCase('G1-REC-05', { status: 'PASS' }, { ...baseMeta, expected: undefined }),
    (error) => error.code === 'EVIDENCE_FIELD_MISSING',
  );
});

test('missing preflight fails instead of silently skipping evidence', () => {
  delete process.env.P2_PREFLIGHT;
  resetPreflightCache();
  assert.throws(
    () => recordCase('G1-REC-06', { status: 'PASS' }, baseMeta),
    (error) => error.code === 'P2_PREFLIGHT_MISSING',
  );
});

test('duplicate case_id is rejected', () => {
  const dir = tempDir();
  writePreflight(dir);
  recordCase('G1-REC-07', { status: 'PASS' }, baseMeta);
  assert.throws(
    () => recordCase('G1-REC-07', { status: 'PASS' }, baseMeta),
    (error) => error.code === 'EVIDENCE_DUPLICATE_CASE',
  );
});

test('invalid enum is rejected', () => {
  const dir = tempDir();
  writePreflight(dir);
  assert.throws(
    () => recordCase('G1-REC-08', { status: 'PASS' }, { ...baseMeta, verification_level: 'real' }),
    (error) => error.code === 'EVIDENCE_ENUM_INVALID',
  );
});

test('PASS result without VERIFIED is rejected', () => {
  const record = {
    case_id: 'G1-REC-09',
    run_id: 'r',
    run_purpose: 'G5_FORMAL',
    formal_acceptance: true,
    design_version: 'v2.3.3',
    design_sha256: 'sha256:x',
    test_commit: 'c',
    test_files_manifest_sha256: 'sha256:m',
    environment: { node: 'v' },
    preconditions: 'p',
    steps: 's',
    expected: 'e',
    actual: { test_outcome: 'PASS' },
    observed_test_outcome: 'PASS',
    recording_status: 'PENDING',
    result: 'PASS',
    verification_status: 'NOT_VERIFIED',
    verification_level: 'mock',
    claim_scope: 'mock_behavior',
    limitations: 'none',
    mock_state_model: 'none',
    mock_transaction_model: 'none',
    failure_class: 'none',
    evidence_paths: ['cases.jsonl'],
    timestamp: new Date().toISOString(),
    executor: 'executor-1',
    reviewer: null,
    review_status: 'PENDING',
  };
  assert.throws(
    () => validateRecord(record),
    (error) => error.code === 'EVIDENCE_RESULT_MISMATCH',
  );
});

test('executor and reviewer cannot be the same identity', () => {
  const dir = tempDir();
  writePreflight(dir, { executor: 'alice' });
  assert.throws(
    () => recordCase('G1-REC-10', { status: 'PASS' }, { ...baseMeta, reviewer: 'alice' }),
    (error) => error.code === 'EVIDENCE_REVIEWER_CONFLICT',
  );
});

test('evidence write failure fails the batch', () => {
  const dir = tempDir();
  const blocker = path.join(dir, 'not-a-directory');
  writeFileSync(blocker, 'blocked');
  writePreflight(dir, { evidence_dir: blocker });
  assert.throws(
    () => recordCase('G1-REC-11', { status: 'PASS' }, baseMeta),
    (error) => error.code === 'EVIDENCE_WRITE_FAILED',
  );
});

test('record identity comes from preflight, not environment overrides', () => {
  const dir = tempDir();
  writePreflight(dir, { test_commit: 'preflight-commit', design_sha256: 'sha256:preflight' });
  const previousCommit = process.env.P2_TEST_COMMIT;
  process.env.P2_TEST_COMMIT = 'environment-commit';
  try {
    const record = recordCase('G1-REC-12', { status: 'PASS' }, baseMeta);
    assert.equal(record.test_commit, 'preflight-commit');
    assert.equal(record.design_sha256, 'sha256:preflight');
    const [receipt] = readReceipts(dir);
    assert.equal(receipt.test_commit, 'preflight-commit');
  } finally {
    if (previousCommit === undefined) delete process.env.P2_TEST_COMMIT;
    else process.env.P2_TEST_COMMIT = previousCommit;
  }
});

test('case_write failure keeps no case record and records stage', () => {
  const dir = tempDir();
  writePreflight(dir);
  failOnWrite(1);
  try {
    assert.throws(
      () => recordCase('G1-REC-13', { status: 'PASS' }, baseMeta),
      (error) => error.code === 'EVIDENCE_WRITE_FAILED',
    );
  } finally {
    resetIoHooks();
  }
  assert.equal(readCases(dir).length, 0);
  const [error] = readErrors(dir);
  assert.equal(error.failure_stage, 'case_write');
  assert.equal(error.failure_class, '测试缺陷');
});

test('case_fsync failure leaves PENDING case and no receipt', () => {
  const dir = tempDir();
  writePreflight(dir);
  failOnFsync(1);
  try {
    assert.throws(
      () => recordCase('G1-REC-14', { status: 'PASS' }, baseMeta),
      (error) => error.code === 'EVIDENCE_WRITE_FAILED',
    );
  } finally {
    resetIoHooks();
  }
  assert.equal(readCases(dir)[0].recording_status, 'PENDING');
  assert.equal(readReceipts(dir).length, 0);
  assert.equal(readErrors(dir)[0].failure_stage, 'case_fsync');
});

test('receipt_write failure leaves PENDING case and no receipt', () => {
  const dir = tempDir();
  writePreflight(dir);
  failOnWrite(2);
  try {
    assert.throws(
      () => recordCase('G1-REC-15', { status: 'PASS' }, baseMeta),
      (error) => error.code === 'EVIDENCE_WRITE_FAILED',
    );
  } finally {
    resetIoHooks();
  }
  assert.equal(readCases(dir)[0].recording_status, 'PENDING');
  assert.equal(readReceipts(dir).length, 0);
  assert.equal(readErrors(dir)[0].failure_stage, 'receipt_write');
});

test('receipt_fsync failure leaves PENDING case and PASS receipt but fails batch', () => {
  const dir = tempDir();
  writePreflight(dir);
  failOnFsync(2);
  try {
    assert.throws(
      () => recordCase('G1-REC-16', { status: 'PASS' }, baseMeta),
      (error) => error.code === 'EVIDENCE_WRITE_FAILED',
    );
  } finally {
    resetIoHooks();
  }
  assert.equal(readCases(dir)[0].recording_status, 'PENDING');
  assert.equal(readReceipts(dir)[0].recording_status, 'PASS');
  assert.equal(readErrors(dir)[0].failure_stage, 'receipt_fsync');
});
