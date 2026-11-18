import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  loadPreflight,
  recordCase,
  runRecordedCase,
} from './harness.mjs';

const preflight = loadPreflight();
const envKeys = Object.keys(process.env).sort();
const envKeysSha256 = `sha256:${createHash('sha256').update(envKeys.join('\n')).digest('hex')}`;

function readNetns(pid) {
  try {
    return readlinkSync(`/proc/${pid}/ns/net`);
  } catch (error) {
    return `unavailable:${error.code ?? String(error)}`;
  }
}

const selfNetns = readNetns('self');
const initNetns = readNetns(1);
const processEvidence = {
  pid: process.pid,
  ppid: process.ppid,
  exec_path: process.execPath,
  argv: process.argv,
  cwd: process.cwd(),
  netns_link: selfNetns,
  init_netns_link: initNetns,
  netns_differs: selfNetns !== initNetns,
  env_keys: envKeys,
  env_keys_sha256: envKeysSha256,
  observed_at: new Date().toISOString(),
};

writeFileSync(
  path.join(preflight.evidence_dir, 'test-process-environment.json'),
  `${JSON.stringify(processEvidence, null, 2)}\n`,
);

const meta = {
  name: 'G1 supplement controlled sample',
  verification_level: 'mock',
  claim_scope: 'mock_behavior',
  preconditions: 'G1_SUPPLEMENT evidence directory; no P2-C mandatory test is executed',
  steps: 'record one controlled outcome and inspect case/receipt identity',
  expected: 'case is PENDING and a matching receipt is PASS',
  limitations: 'G1 supplement only; not P2-C acceptance',
  mock_state_model: 'none',
  mock_transaction_model: 'none',
};

test('G1-SUP-01 controlled PASS sample', () => {
  const record = recordCase('G1-SUP-01', {
    status: 'PASS',
    actual: { test_outcome: 'PASS', error: null },
  }, meta);
  assert.equal(record.recording_status, 'PENDING');
  assert.equal(record.observed_test_outcome, 'PASS');
  assert.equal(record.result, 'BLOCKED');
  assert.equal(record.verification_status, 'NOT_VERIFIED');
});

test('G1-SUP-02 controlled FAIL sample records evidence before rethrow', async () => {
  await assert.rejects(
    runRecordedCase('G1-SUP-02', meta, () => {
      assert.equal(1, 2, 'controlled supplement failure');
    }),
    /controlled supplement failure/,
  );
});

test('G1-SUP-03 duplicate case_id is rejected', () => {
  recordCase('G1-SUP-03', {
    status: 'PASS',
    actual: { test_outcome: 'PASS', error: null },
  }, meta);
  assert.throws(
    () => recordCase('G1-SUP-03', {
      status: 'PASS',
      actual: { test_outcome: 'PASS', error: null },
    }, meta),
    (error) => error.code === 'EVIDENCE_DUPLICATE_CASE',
  );
});
