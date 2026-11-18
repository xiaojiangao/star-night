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
import { fileURLToPath } from 'node:url';

import { createPreflight } from './preflight.mjs';
import { verifyEvidence } from './verify-evidence.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const testRoot = path.join(repoRoot, 'tests/p2-contract');
const CONTRACT_PATTERN = 'P2-C-(42|43|44|45|46|54|55)';
const STATIC_PATTERN = 'P2-C-(20|32|39)';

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

function sha256File(file) {
  return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
}

function sha256Text(text) {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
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

function computeManifest() {
  const files = listTestFiles(testRoot).map((file) => ({
    path: path.relative(repoRoot, file).split(path.sep).join('/'),
    sha256: sha256File(file),
  }));
  const manifest = files.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  return {
    test_files: files,
    test_files_manifest_sha256: sha256Text(manifest),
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

function runNodeTest(extraArgs, env, logFile) {
  const result = spawnSync(process.execPath, [
    '--no-warnings', '--test', '--test-concurrency=1', ...extraArgs,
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

const args = parseArgs(process.argv.slice(2));
const evidenceDir = args['evidence-dir'];
const purpose = args.purpose ?? 'G4_DRYRUN';
if (!evidenceDir) throw new Error('--evidence-dir is required');
if (purpose !== 'G4_DRYRUN') {
  throw new Error(`unsupported G4 purpose: ${purpose}`);
}
mkdirSync(evidenceDir, { recursive: true });
const directoryFsyncSupported = fsyncDir(evidenceDir);

const { preflight } = createPreflight({
  evidenceDir,
  purpose,
  executor: args.executor,
});
const startManifest = computeManifest();
writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-start.json'), startManifest);
fsyncDir(evidenceDir);

const environmentEvidence = {
  platform: process.platform,
  os: os.type(),
  os_release: os.release(),
  node: process.version,
  isolation_command: null,
  isolation_status: 'not_required',
  isolation_note: 'G4 R7 dry-run performs in-memory and static checks only; no network, provider or subprocess isolation is claimed.',
  env_clean_command: null,
  env_clean_status: 'not_required',
  env_clean_note: 'No environment-variable values are recorded or relied on by the R7 dry-run.',
};
writeJsonFsync(path.join(evidenceDir, 'environment-evidence.json'), environmentEvidence);
fsyncDir(evidenceDir);

const baseEnv = Object.fromEntries(Object.entries({
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  P2_EVIDENCE_DIR: evidenceDir,
  P2_RUN_PURPOSE: purpose,
}).filter(([, value]) => value !== undefined));

const selfTestStatus = runNodeTest(
  ['tests/p2-contract/evidence.test.mjs'],
  baseEnv,
  path.join(evidenceDir, 'recorder-self-test.log'),
);
if (selfTestStatus !== 0) {
  fail(evidenceDir, 'recorder_self_test', { exit_code: selfTestStatus });
}

const testEnv = { ...baseEnv, P2_PREFLIGHT: path.join(evidenceDir, 'preflight.json') };
const contractStatus = runNodeTest(
  [`--test-name-pattern=${CONTRACT_PATTERN}`, 'tests/p2-contract/contract.test.mjs'],
  testEnv,
  path.join(evidenceDir, 'g4-run-contract.log'),
);
if (contractStatus !== 0) {
  fail(evidenceDir, 'g4_contract_run', { exit_code: contractStatus });
}

const staticStatus = runNodeTest(
  [`--test-name-pattern=${STATIC_PATTERN}`, 'tests/p2-contract/static/scan.test.mjs'],
  testEnv,
  path.join(evidenceDir, 'g4-run-static.log'),
);
if (staticStatus !== 0) {
  fail(evidenceDir, 'g4_static_run', { exit_code: staticStatus });
}

const endManifest = computeManifest();
writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-end.json'), endManifest);
fsyncDir(evidenceDir);
if (endManifest.test_files_manifest_sha256 !== startManifest.test_files_manifest_sha256) {
  fail(evidenceDir, 'manifest_changed', {
    start: startManifest.test_files_manifest_sha256,
    end: endManifest.test_files_manifest_sha256,
  });
}

const cases = readJsonl(path.join(evidenceDir, 'cases.jsonl'));
const receipts = readJsonl(path.join(evidenceDir, 'recording-receipts.jsonl'));
if (cases.length === 0) fail(evidenceDir, 'no_cases', {});
if (receipts.length !== cases.length) {
  fail(evidenceDir, 'receipt_count_mismatch', { cases: cases.length, receipts: receipts.length });
}

const receiptRoot = sha256File(path.join(evidenceDir, 'recording-receipts.jsonl'));
const environmentHash = sha256File(path.join(evidenceDir, 'environment-evidence.json'));
const batchResult = {
  run_id: preflight.run_id,
  run_purpose: preflight.run_purpose,
  formal_acceptance: preflight.formal_acceptance,
  test_commit: preflight.test_commit,
  test_files_manifest_sha256: preflight.test_files_manifest_sha256,
  execution_status: 'SUCCESS',
  case_count: cases.length,
  receipt_count: receipts.length,
  receipt_root_sha256: receiptRoot,
  environment_evidence_sha256: environmentHash,
  manifest_end_sha256: endManifest.test_files_manifest_sha256,
  fsync_evidence: {
    batch_result: true,
    evidence_directory: directoryFsyncSupported,
    directory_fsync_note: directoryFsyncSupported
      ? null
      : 'win32 EPERM: directory fsync is unsupported on this platform',
  },
  completed_at: new Date().toISOString(),
};

writeJsonFsync(path.join(evidenceDir, 'batch-result.json'), batchResult);
fsyncDir(evidenceDir);
writeExecutionLog(evidenceDir, {
  execution_status: 'SUCCESS',
  batch_result_written: true,
  completed_at: new Date().toISOString(),
});

const reconciliation = verifyEvidence(evidenceDir);
writeJsonFsync(path.join(evidenceDir, 'evidence-reconciliation.json'), reconciliation);
console.log(JSON.stringify({
  run_id: preflight.run_id,
  run_purpose: preflight.run_purpose,
  cases: cases.length,
  receipts: receipts.length,
  reconciliation: reconciliation.status,
  errors: reconciliation.errors,
}, null, 2));
process.exit(reconciliation.status === 'VALID' ? 0 : 1);
