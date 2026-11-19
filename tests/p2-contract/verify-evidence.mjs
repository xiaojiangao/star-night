import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`missing value for ${token}`);
    args[key] = value;
    index += 1;
  }
  return args;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function sha256File(file) {
  return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
}

function writeJsonFsync(file, value) {
  const fd = openSync(file, 'w');
  try {
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function identityOf(record) {
  return {
    run_id: record.run_id,
    run_purpose: record.run_purpose,
    test_commit: record.test_commit,
    test_files_manifest_sha256: record.test_files_manifest_sha256,
  };
}

const SUPPORTED_PURPOSES = new Set([
  'G1_SUPPLEMENT', 'G2_JCS_SELFTEST', 'G2_DRYRUN', 'G3_DRYRUN', 'G4_DRYRUN', 'R8_G5',
]);

function sameIdentity(record, preflight) {
  return record.run_id === preflight.run_id
    && record.run_purpose === preflight.run_purpose
    && record.formal_acceptance === preflight.formal_acceptance
    && record.test_commit === preflight.test_commit
    && record.test_files_manifest_sha256 === preflight.test_files_manifest_sha256;
}

export function verifyEvidence(evidenceDir) {
  const errors = [];
  const preflight = readJson(path.join(evidenceDir, 'preflight.json'));
  const cases = readJsonl(path.join(evidenceDir, 'cases.jsonl'));
  const receipts = readJsonl(path.join(evidenceDir, 'recording-receipts.jsonl'));
  const batchResultPath = path.join(evidenceDir, 'batch-result.json');
  const batchExecutionPath = path.join(evidenceDir, 'batch-execution.log');
  const environmentPath = path.join(evidenceDir, 'environment-evidence.json');
  const manifestEndPath = path.join(evidenceDir, 'test-files-manifest-end.json');
  const r8StatusPath = path.join(evidenceDir, 'r8-case-status.json');

  if (!existsSync(batchResultPath)) {
    return {
      status: 'INDETERMINATE',
      errors: ['batch-result.json missing'],
      counts: { cases: cases.length, receipts: receipts.length },
    };
  }
  if (!existsSync(batchExecutionPath)) {
    return {
      status: 'INDETERMINATE',
      errors: ['batch-execution.log missing'],
      counts: { cases: cases.length, receipts: receipts.length },
    };
  }
  if (!existsSync(environmentPath)) {
    return {
      status: 'INDETERMINATE',
      errors: ['environment-evidence.json missing'],
      counts: { cases: cases.length, receipts: receipts.length },
    };
  }
  if (!existsSync(manifestEndPath)) {
    return {
      status: 'INDETERMINATE',
      errors: ['test-files-manifest-end.json missing'],
      counts: { cases: cases.length, receipts: receipts.length },
    };
  }
  if (preflight.run_purpose === 'R8_G5' && !existsSync(r8StatusPath)) {
    return {
      status: 'INDETERMINATE',
      errors: ['r8-case-status.json missing'],
      counts: { cases: cases.length, receipts: receipts.length },
    };
  }

  const batchResult = readJson(batchResultPath);
  const batchExecution = readJson(batchExecutionPath);
  const environment = readJson(environmentPath);
  const manifestEnd = readJson(manifestEndPath);

  if (batchExecution.execution_status !== 'SUCCESS') errors.push('batch-execution execution_status is not SUCCESS');
  if (batchExecution.batch_result_written !== true) errors.push('batch-execution batch_result_written is not true');
  if (!SUPPORTED_PURPOSES.has(preflight.run_purpose)) {
    errors.push(`preflight.run_purpose is not supported: ${preflight.run_purpose}`);
  }
  if (preflight.formal_acceptance !== false) errors.push('preflight.formal_acceptance is not false');
  if (preflight.run_purpose === 'R8_G5') {
    if (preflight.git_dirty !== false) errors.push('R8 preflight git_dirty is not false');
    if (!preflight.r8_baseline_commit) errors.push('R8 preflight r8_baseline_commit missing');
    if (preflight.test_commit !== preflight.r8_baseline_commit) {
      errors.push('R8 preflight HEAD does not match r8_baseline_commit');
    }
  }
  if (batchResult.execution_status !== 'SUCCESS') errors.push('batch-result execution_status is not SUCCESS');
  if (!sameIdentity(batchResult, preflight)) errors.push('batch-result identity mismatch');

  const isBlockedPurpose = preflight.run_purpose === 'G1_SUPPLEMENT'
    || preflight.run_purpose === 'G2_DRYRUN'
    || preflight.run_purpose === 'G3_DRYRUN'
    || preflight.run_purpose === 'G4_DRYRUN'
    || preflight.run_purpose === 'R8_G5';
  const isSelfTestPurpose = preflight.run_purpose === 'G2_JCS_SELFTEST';

  const caseIds = new Set();
  for (const record of cases) {
    if (!sameIdentity(record, preflight)) errors.push(`${record.case_id}: identity mismatch`);
    if (record.recording_status !== 'PENDING') errors.push(`${record.case_id}: recording_status is not PENDING`);
    if (isBlockedPurpose) {
      if (record.result !== 'BLOCKED') errors.push(`${record.case_id}: result is not BLOCKED`);
      if (record.verification_status !== 'NOT_VERIFIED') {
        errors.push(`${record.case_id}: verification_status is not NOT_VERIFIED`);
      }
    }
    if (isSelfTestPurpose) {
      if (record.claim_scope !== 'test_only_jcs_implementation') {
        errors.push(`${record.case_id}: claim_scope is not test_only_jcs_implementation`);
      }
      if (/^P2-C-\d+$/.test(record.case_id)) {
        errors.push(`${record.case_id}: G2 JCS self-test must not reuse a P2-C case id`);
      }
      if (record.observed_test_outcome === 'PASS'
        && (record.result !== 'PASS' || record.verification_status !== 'VERIFIED')) {
        errors.push(`${record.case_id}: observed PASS is not recorded as PASS/VERIFIED`);
      }
      if (record.observed_test_outcome === 'FAIL'
        && (record.result !== 'FAIL' || record.verification_status !== 'NOT_VERIFIED')) {
        errors.push(`${record.case_id}: observed FAIL is not recorded as FAIL/NOT_VERIFIED`);
      }
    }
    if (caseIds.has(record.case_id)) errors.push(`${record.case_id}: duplicate case`);
    caseIds.add(record.case_id);
  }

  const receiptCaseIds = new Set();
  for (const receipt of receipts) {
    if (!sameIdentity(receipt, preflight)) errors.push(`${receipt.case_id}: receipt identity mismatch`);
    if (receipt.kind !== 'recording_receipt') errors.push(`${receipt.case_id}: invalid receipt kind`);
    if (receipt.recording_status !== 'PASS') errors.push(`${receipt.case_id}: receipt is not PASS`);
    if (receiptCaseIds.has(receipt.case_id)) errors.push(`${receipt.case_id}: duplicate receipt`);
    if (!caseIds.has(receipt.case_id)) errors.push(`${receipt.case_id}: orphan receipt`);
    receiptCaseIds.add(receipt.case_id);
  }
  for (const caseId of caseIds) {
    if (!receiptCaseIds.has(caseId)) errors.push(`${caseId}: PENDING without receipt`);
  }

  if (preflight.run_purpose === 'R8_G5') {
    const r8Status = readJson(r8StatusPath);
    if (!sameIdentity(r8Status, preflight)) errors.push('r8-case-status identity mismatch');
    const statuses = Array.isArray(r8Status.cases) ? r8Status.cases : [];
    const statusById = new Map();
    for (const entry of statuses) {
      if (statusById.has(entry.case_id)) errors.push(`${entry.case_id}: duplicate r8 status`);
      if (!caseIds.has(entry.case_id)) errors.push(`${entry.case_id}: orphan r8 status`);
      statusById.set(entry.case_id, entry);
      if (entry.observed_test_outcome === 'PASS'
        && (entry.result !== 'PASS' || entry.verification_status !== 'VERIFIED')) {
        errors.push(`${entry.case_id}: R8 observed PASS is not PASS/VERIFIED`);
      }
      if (entry.observed_test_outcome === 'FAIL'
        && (entry.result !== 'FAIL' || entry.verification_status !== 'NOT_VERIFIED')) {
        errors.push(`${entry.case_id}: R8 observed FAIL is not FAIL/NOT_VERIFIED`);
      }
      if (!['PASS', 'FAIL', 'BLOCKED'].includes(entry.result)) {
        errors.push(`${entry.case_id}: R8 derived result invalid`);
      }
    }
    for (const caseId of caseIds) {
      if (!statusById.has(caseId)) errors.push(`${caseId}: missing r8-case-status`);
    }
    const expectedP2C = Array.from({ length: 56 }, (_, index) => `P2-C-${String(index + 1).padStart(2, '0')}`);
    const actualP2C = [...caseIds].filter((id) => /^P2-C-\d{2}$/.test(id)).sort();
    const actualP2R = [...caseIds].filter((id) => /^P2-R-/.test(id)).sort();
    if (JSON.stringify(actualP2C) !== JSON.stringify(expectedP2C)) {
      errors.push('R8 must contain exactly P2-C-01..P2-C-56');
    }
    if (actualP2R.length > 8) errors.push('R8 P2-R count exceeds 8');
    const unexpected = [...caseIds].filter((id) => !/^P2-C-\d{2}$/.test(id) && !/^P2-R-/.test(id));
    if (unexpected.length) errors.push(`R8 unexpected case ids: ${unexpected.join(',')}`);
    if (batchResult.r8_case_counts?.p2c !== actualP2C.length) errors.push('batch-result r8 p2c count mismatch');
    if (batchResult.r8_case_counts?.p2r !== actualP2R.length) errors.push('batch-result r8 p2r count mismatch');
    if (JSON.stringify(batchResult.r8_status_counts) !== JSON.stringify(r8Status.status_counts)) {
      errors.push('batch-result r8 status counts mismatch');
    }
  }

  const receiptRoot = sha256File(path.join(evidenceDir, 'recording-receipts.jsonl'));
  if (batchResult.case_count !== cases.length) errors.push('batch-result case_count mismatch');
  if (batchResult.receipt_count !== receipts.length) errors.push('batch-result receipt_count mismatch');
  if (batchResult.receipt_root_sha256 !== receiptRoot) errors.push('batch-result receipt_root_sha256 mismatch');
  if (batchResult.environment_evidence_sha256 !== sha256File(environmentPath)) {
    errors.push('batch-result environment_evidence_sha256 mismatch');
  }
  if (manifestEnd.test_files_manifest_sha256 !== preflight.test_files_manifest_sha256) {
    errors.push('test files manifest changed during run');
  }
  if (batchResult.manifest_end_sha256 !== manifestEnd.test_files_manifest_sha256) {
    errors.push('batch-result manifest_end_sha256 mismatch');
  }

  if (preflight.run_purpose === 'G1_SUPPLEMENT') {
    if (environment.isolation_status !== 'verified') errors.push('isolation_status is not verified');
    if (environment.env_clean_status !== 'verified') errors.push('env_clean_status is not verified');
    if (!environment.isolation_evidence?.host_netns) errors.push('host netns evidence missing');
    if (environment.test_process?.netns_differs !== true) errors.push('test process netns does not differ');
    if (!environment.test_process?.netns_link) errors.push('test process netns link missing');
    if (!environment.test_process?.env_keys_sha256) errors.push('test process env keys hash missing');
  } else {
    if (environment.isolation_status !== 'not_required') {
      errors.push('G2 JCS evidence must declare isolation_status=not_required');
    }
    if (environment.env_clean_status !== 'not_required') {
      errors.push('G2 JCS evidence must declare env_clean_status=not_required');
    }
    if (!environment.platform || !environment.node) {
      errors.push('G2 JCS environment evidence must record platform and node');
    }
  }

  return {
    status: errors.length ? 'INVALID' : 'VALID',
    errors,
    counts: { cases: cases.length, receipts: receipts.length },
    identity: identityOf(preflight),
    receipt_root_sha256: receiptRoot,
    environment_evidence_sha256: sha256File(environmentPath),
    checked_at: new Date().toISOString(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = verifyEvidence(args['evidence-dir']);
  writeJsonFsync(path.join(args['evidence-dir'], 'evidence-reconciliation.json'), result);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'VALID' ? 0 : result.status === 'INVALID' ? 1 : 2);
}
