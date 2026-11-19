import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createPreflight } from './preflight.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const testRoot = path.join(repoRoot, 'tests/p2-contract');

function sha256File(file) {
  return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function sha256NormalizedFile(file) {
  const normalized = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return `sha256:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`;
}

function listTestFiles(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? listTestFiles(full) : [full];
    })
    .filter((file) => file.endsWith('.mjs') || file.endsWith('.sh'))
    .sort();
}

export function computeManifest() {
  const files = listTestFiles(testRoot).map((file) => ({
    path: path.relative(repoRoot, file).split(path.sep).join('/'),
    sha256: sha256File(file),
    normalized_sha256: sha256NormalizedFile(file),
  }));
  const manifest = files.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  const normalizedManifest = files
    .map((file) => `${file.normalized_sha256}  ${file.path}`)
    .join('\n') + '\n';
  return {
    test_files: files,
    test_files_manifest_sha256: sha256Text(manifest),
    test_files_manifest_normalized_sha256: sha256Text(normalizedManifest),
  };
}

export function assertR8Preflight(preflight, baselineCommit) {
  if (!preflight || preflight.run_purpose !== 'R8_G5') {
    throw Object.assign(new Error('preflight run_purpose is not R8_G5'), { code: 'R8_PREFLIGHT_PURPOSE' });
  }
  if (preflight.formal_acceptance !== false) {
    throw Object.assign(new Error('R8 formal_acceptance must be false'), { code: 'R8_PREFLIGHT_FORMAL' });
  }
  if (preflight.git_dirty !== false || preflight.git_status_porcelain !== '') {
    throw Object.assign(new Error('R8 requires a clean worktree'), { code: 'R8_PREFLIGHT_DIRTY' });
  }
  if (!baselineCommit) {
    throw Object.assign(new Error('R8 baseline commit is required'), { code: 'R8_PREFLIGHT_BASELINE' });
  }
  if (preflight.r8_baseline_commit !== baselineCommit) {
    throw Object.assign(new Error('preflight baseline does not match requested baseline'), {
      code: 'R8_PREFLIGHT_BASELINE_MISMATCH',
    });
  }
  if (preflight.test_commit !== baselineCommit) {
    throw Object.assign(new Error('HEAD does not match R8 baseline'), {
      code: 'R8_PREFLIGHT_HEAD_MISMATCH',
    });
  }
  return true;
}

export function groupCaseCounts(cases) {
  const p2c = cases.filter((record) => /^P2-C-\d{2}$/.test(record.case_id));
  const p2r = cases.filter((record) => /^P2-R-/.test(record.case_id));
  const unexpected = cases.filter(
    (record) => !/^P2-C-\d{2}$/.test(record.case_id) && !/^P2-R-/.test(record.case_id),
  );
  return {
    p2c_count: p2c.length,
    p2r_count: p2r.length,
    p2c_ids: p2c.map((record) => record.case_id).sort(),
    p2r_ids: p2r.map((record) => record.case_id).sort(),
    unexpected_ids: unexpected.map((record) => record.case_id).sort(),
  };
}

export function deriveCaseStatuses(cases, preflight) {
  return cases.map((record) => {
    const observed = record.observed_test_outcome;
    const result = observed === 'PASS' ? 'PASS' : observed === 'FAIL' ? 'FAIL' : 'BLOCKED';
    const verificationStatus = observed === 'PASS' ? 'VERIFIED' : 'NOT_VERIFIED';
    return {
      case_id: record.case_id,
      run_id: preflight.run_id,
      run_purpose: preflight.run_purpose,
      formal_acceptance: preflight.formal_acceptance,
      test_commit: preflight.test_commit,
      test_files_manifest_sha256: preflight.test_files_manifest_sha256,
      observed_test_outcome: observed,
      result,
      verification_status: verificationStatus,
      verification_level: record.verification_level,
      claim_scope: record.claim_scope,
      limitations: record.limitations,
    };
  });
}

export function buildStatusDocument(preflight, cases) {
  const grouped = groupCaseCounts(cases);
  const statuses = deriveCaseStatuses(cases, preflight);
  const statusCounts = {};
  for (const status of statuses) {
    statusCounts[status.result] = (statusCounts[status.result] ?? 0) + 1;
  }
  return {
    run_id: preflight.run_id,
    run_purpose: preflight.run_purpose,
    formal_acceptance: preflight.formal_acceptance,
    test_commit: preflight.test_commit,
    test_files_manifest_sha256: preflight.test_files_manifest_sha256,
    case_count: cases.length,
    p2c_count: grouped.p2c_count,
    p2r_count: grouped.p2r_count,
    status_counts: statusCounts,
    cases: statuses,
  };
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

function fsyncDir(dir) {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
    return true;
  } catch (error) {
    if (error.code === 'EPERM' || error.code === 'EISDIR' || error.code === 'EBADF') {
      return false;
    }
    throw error;
  } finally {
    closeSync(fd);
  }
}

function readJsonl(file) {
  try {
    return readFileSync(file, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

function runNodeTest(file, env, logFile) {
  const result = spawnSync(process.execPath, [
    '--no-warnings', '--test', '--test-concurrency=1', file,
  ], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  writeFileSync(logFile, `${result.stdout ?? ''}${result.stderr ?? ''}`);
  return result.status;
}

function writeExecutionLog(evidenceDir, value) {
  writeJsonFsync(path.join(evidenceDir, 'batch-execution.log'), value);
  fsyncDir(evidenceDir);
}

function fail(evidenceDir, stage, detail) {
  writeExecutionLog(evidenceDir, {
    execution_status: 'FAILED',
    stage,
    detail,
    completed_at: new Date().toISOString(),
  });
  process.exit(1);
}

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

export function runR8({ evidenceDir, baselineCommit, executor }) {
  if (!evidenceDir) throw new Error('--evidence-dir is required');
  if (!baselineCommit) throw new Error('--baseline-commit is required');
  mkdirSync(evidenceDir, { recursive: true });
  const directoryFsyncSupported = fsyncDir(evidenceDir);

  const { preflight, preflightPath } = createPreflight({
    evidenceDir,
    purpose: 'R8_G5',
    executor,
    baselineCommit,
    requireClean: true,
  });
  assertR8Preflight(preflight, baselineCommit);

  const startManifest = computeManifest();
  writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-start.json'), startManifest);
  fsyncDir(evidenceDir);
  if (startManifest.test_files_manifest_sha256 !== preflight.test_files_manifest_sha256
    || startManifest.test_files_manifest_normalized_sha256 !== preflight.test_files_manifest_normalized_sha256) {
    fail(evidenceDir, 'manifest_start_mismatch', {
      preflight: preflight.test_files_manifest_sha256,
      start: startManifest.test_files_manifest_sha256,
    });
  }

  const environmentEvidence = {
    platform: process.platform,
    os: os.type(),
    os_release: os.release(),
    node: process.version,
    isolation_status: 'not_required',
    env_clean_status: 'not_required',
    note: 'R8 is a test-only Mock/static batch; no network, provider or subprocess isolation is claimed.',
  };
  writeJsonFsync(path.join(evidenceDir, 'environment-evidence.json'), environmentEvidence);
  fsyncDir(evidenceDir);

  const baseEnv = Object.fromEntries(Object.entries({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    P2_EVIDENCE_DIR: evidenceDir,
    P2_RUN_PURPOSE: 'R8_G5',
  }).filter(([, value]) => value !== undefined));

  const selfTestStatus = runNodeTest(
    'tests/p2-contract/evidence.test.mjs',
    baseEnv,
    path.join(evidenceDir, 'recorder-self-test.log'),
  );
  if (selfTestStatus !== 0) fail(evidenceDir, 'recorder_self_test', { exit_code: selfTestStatus });

  const testEnv = { ...baseEnv, P2_PREFLIGHT: preflightPath };

  const remediationStatus = runNodeTest(
    'tests/p2-contract/remediation.test.mjs',
    testEnv,
    path.join(evidenceDir, 'r8-run-remediation.log'),
  );
  if (remediationStatus !== 0) fail(evidenceDir, 'r8_remediation', { exit_code: remediationStatus });

  const contractStatus = runNodeTest(
    'tests/p2-contract/contract.test.mjs',
    testEnv,
    path.join(evidenceDir, 'r8-run-contract.log'),
  );
  if (contractStatus !== 0) fail(evidenceDir, 'r8_contract', { exit_code: contractStatus });

  const staticStatus = runNodeTest(
    'tests/p2-contract/static/scan.test.mjs',
    testEnv,
    path.join(evidenceDir, 'r8-run-static.log'),
  );
  if (staticStatus !== 0) fail(evidenceDir, 'r8_static', { exit_code: staticStatus });

  const endManifest = computeManifest();
  writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-end.json'), endManifest);
  fsyncDir(evidenceDir);
  if (endManifest.test_files_manifest_sha256 !== preflight.test_files_manifest_sha256
    || endManifest.test_files_manifest_normalized_sha256 !== preflight.test_files_manifest_normalized_sha256) {
    fail(evidenceDir, 'manifest_changed', {
      start: preflight.test_files_manifest_sha256,
      end: endManifest.test_files_manifest_sha256,
    });
  }

  const cases = readJsonl(path.join(evidenceDir, 'cases.jsonl'));
  const receipts = readJsonl(path.join(evidenceDir, 'recording-receipts.jsonl'));
  const grouped = groupCaseCounts(cases);
  if (grouped.p2c_count !== 56) {
    fail(evidenceDir, 'p2c_count', { p2c_count: grouped.p2c_count, ids: grouped.p2c_ids });
  }
  if (grouped.p2r_count > 8) {
    fail(evidenceDir, 'p2r_count', { p2r_count: grouped.p2r_count, ids: grouped.p2r_ids });
  }
  if (grouped.unexpected_ids.length) {
    fail(evidenceDir, 'unexpected_cases', { ids: grouped.unexpected_ids });
  }
  if (receipts.length !== cases.length) {
    fail(evidenceDir, 'receipt_count_mismatch', { cases: cases.length, receipts: receipts.length });
  }

  const statusDocument = buildStatusDocument(preflight, cases);
  writeJsonFsync(path.join(evidenceDir, 'r8-case-status.json'), statusDocument);
  fsyncDir(evidenceDir);

  const receiptRoot = sha256File(path.join(evidenceDir, 'recording-receipts.jsonl'));
  const environmentHash = sha256File(path.join(evidenceDir, 'environment-evidence.json'));
  const batchResult = {
    run_id: preflight.run_id,
    run_purpose: preflight.run_purpose,
    formal_acceptance: preflight.formal_acceptance,
    test_commit: preflight.test_commit,
    r8_baseline_commit: preflight.r8_baseline_commit,
    test_files_manifest_sha256: preflight.test_files_manifest_sha256,
    test_files_manifest_normalized_sha256: preflight.test_files_manifest_normalized_sha256,
    execution_status: 'SUCCESS',
    case_count: cases.length,
    receipt_count: receipts.length,
    receipt_root_sha256: receiptRoot,
    environment_evidence_sha256: environmentHash,
    manifest_end_sha256: endManifest.test_files_manifest_sha256,
    manifest_end_normalized_sha256: endManifest.test_files_manifest_normalized_sha256,
    r8_case_counts: { p2c: grouped.p2c_count, p2r: grouped.p2r_count },
    r8_status_counts: statusDocument.status_counts,
    fsync_evidence: {
      batch_result: true,
      evidence_directory: directoryFsyncSupported,
    },
    completed_at: new Date().toISOString(),
  };
  writeJsonFsync(path.join(evidenceDir, 'batch-result.json'), batchResult);
  fsyncDir(evidenceDir);
  writeExecutionLog(evidenceDir, {
    execution_status: 'SUCCESS',
    recorder_self_test_exit: selfTestStatus,
    remediation_exit: remediationStatus,
    contract_exit: contractStatus,
    static_exit: staticStatus,
    manifest_unchanged: true,
    batch_result_written: true,
    completed_at: new Date().toISOString(),
  });

  const verification = spawnSync(process.execPath, [
    'tests/p2-contract/verify-evidence.mjs',
    '--evidence-dir', evidenceDir,
  ], {
    cwd: repoRoot,
    env: baseEnv,
    encoding: 'utf8',
  });
  writeFileSync(
    path.join(evidenceDir, 'reconciler.log'),
    `${verification.stdout ?? ''}${verification.stderr ?? ''}`,
  );
  fsyncDir(evidenceDir);
  if (verification.status !== 0) {
    fail(evidenceDir, 'reconciler', { exit_code: verification.status });
  }
  return { preflight, batchResult, statusDocument };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = runR8({
    evidenceDir: args['evidence-dir'],
    baselineCommit: args['baseline-commit'],
    executor: args.executor,
  });
  console.log(JSON.stringify({
    run_id: result.preflight.run_id,
    p2c_count: result.statusDocument.p2c_count,
    p2r_count: result.statusDocument.p2r_count,
    status_counts: result.statusDocument.status_counts,
  }, null, 2));
}
