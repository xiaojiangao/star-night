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

function sameIdentity(record, preflight) {
  return record.run_id === preflight.run_id
    && record.run_purpose === 'G1_SUPPLEMENT'
    && record.formal_acceptance === false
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

  const batchResult = readJson(batchResultPath);
  const batchExecution = readJson(batchExecutionPath);
  const environment = readJson(environmentPath);
  const manifestEnd = readJson(manifestEndPath);

  if (batchExecution.execution_status !== 'SUCCESS') errors.push('batch-execution execution_status is not SUCCESS');
  if (batchExecution.batch_result_written !== true) errors.push('batch-execution batch_result_written is not true');
  if (preflight.run_purpose !== 'G1_SUPPLEMENT') errors.push('preflight.run_purpose is not G1_SUPPLEMENT');
  if (preflight.formal_acceptance !== false) errors.push('preflight.formal_acceptance is not false');
  if (batchResult.execution_status !== 'SUCCESS') errors.push('batch-result execution_status is not SUCCESS');
  if (!sameIdentity(batchResult, preflight)) errors.push('batch-result identity mismatch');

  const caseIds = new Set();
  for (const record of cases) {
    if (!sameIdentity(record, preflight)) errors.push(`${record.case_id}: identity mismatch`);
    if (record.recording_status !== 'PENDING') errors.push(`${record.case_id}: recording_status is not PENDING`);
    if (record.result !== 'BLOCKED') errors.push(`${record.case_id}: result is not BLOCKED`);
    if (record.verification_status !== 'NOT_VERIFIED') errors.push(`${record.case_id}: verification_status is not NOT_VERIFIED`);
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

  if (environment.isolation_status !== 'verified') errors.push('isolation_status is not verified');
  if (environment.env_clean_status !== 'verified') errors.push('env_clean_status is not verified');
  if (!environment.isolation_evidence?.host_netns) errors.push('host netns evidence missing');
  if (environment.test_process?.netns_differs !== true) errors.push('test process netns does not differ');
  if (!environment.test_process?.netns_link) errors.push('test process netns link missing');
  if (!environment.test_process?.env_keys_sha256) errors.push('test process env keys hash missing');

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

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = verifyEvidence(args['evidence-dir']);
  writeJsonFsync(path.join(args['evidence-dir'], 'evidence-reconciliation.json'), result);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.status === 'VALID' ? 0 : result.status === 'INVALID' ? 1 : 2);
}
