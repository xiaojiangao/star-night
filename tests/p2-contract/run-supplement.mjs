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
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createPreflight } from './preflight.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const testRoot = path.join(repoRoot, 'tests/p2-contract');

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

const args = parseArgs(process.argv.slice(2));
const evidenceDir = args['evidence-dir'];
if (!evidenceDir) throw new Error('--evidence-dir is required');
mkdirSync(evidenceDir, { recursive: true });

const preflightResult = createPreflight({
  evidenceDir,
  purpose: 'G1_SUPPLEMENT',
  executor: args.executor,
  isolationCommand: args['isolation-command'] ?? null,
  envCleanCommand: args['env-clean-command'] ?? null,
  hostNetnsLink: args['host-netns'] ?? null,
});
const { preflight, preflightPath } = preflightResult;
const startManifest = computeManifest();
writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-start.json'), startManifest);
fsyncDir(evidenceDir);

const baseEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  P2_EVIDENCE_DIR: evidenceDir,
  P2_RUN_PURPOSE: 'G1_SUPPLEMENT',
};

const selfTestStatus = runNodeTest(
  'tests/p2-contract/evidence.test.mjs',
  baseEnv,
  path.join(evidenceDir, 'recorder-self-test.log'),
);
if (selfTestStatus !== 0) {
  fail(evidenceDir, 'recorder_self_test', { exit_code: selfTestStatus });
}

const supplementEnv = {
  ...baseEnv,
  P2_PREFLIGHT: preflightPath,
  P2_TEST_COMMIT: preflight.test_commit,
  P2_TEST_FILES_MANIFEST_SHA256: preflight.test_files_manifest_sha256,
};
const supplementStatus = runNodeTest(
  'tests/p2-contract/supplement.test.mjs',
  supplementEnv,
  path.join(evidenceDir, 'supplement-test.log'),
);
if (supplementStatus !== 0) {
  fail(evidenceDir, 'supplement_test', { exit_code: supplementStatus });
}

const endManifest = computeManifest();
writeJsonFsync(path.join(evidenceDir, 'test-files-manifest-end.json'), endManifest);
fsyncDir(evidenceDir);

if (endManifest.test_files_manifest_sha256 !== preflight.test_files_manifest_sha256) {
  fail(evidenceDir, 'manifest_changed', {
    start: preflight.test_files_manifest_sha256,
    end: endManifest.test_files_manifest_sha256,
  });
}

const casesFile = path.join(evidenceDir, 'cases.jsonl');
const receiptsFile = path.join(evidenceDir, 'recording-receipts.jsonl');
const cases = readJsonl(casesFile);
const receipts = readJsonl(receiptsFile);
if (cases.length === 0) fail(evidenceDir, 'no_cases', { cases: 0 });
if (receipts.length !== cases.length) {
  fail(evidenceDir, 'receipt_count_mismatch', {
    cases: cases.length,
    receipts: receipts.length,
  });
}

const processEnvironment = JSON.parse(
  readFileSync(path.join(evidenceDir, 'test-process-environment.json'), 'utf8'),
);
const allowedKeys = new Set([
  'PATH', 'HOME', 'TMPDIR',
  'P2_PREFLIGHT', 'P2_EVIDENCE_DIR', 'P2_RUN_PURPOSE',
  'P2_TEST_COMMIT', 'P2_TEST_FILES_MANIFEST_SHA256',
]);
const knownRuntimeKeys = new Set(['NODE_TEST_CONTEXT']);
const unexpectedKeys = processEnvironment.env_keys.filter(
  (key) => !allowedKeys.has(key) && !knownRuntimeKeys.has(key),
);
const hostNetns = preflight.environment.host_netns_link;
const netnsDiffers = Boolean(
  hostNetns && processEnvironment.netns_link && processEnvironment.netns_link !== hostNetns,
);
const isolationStatus = preflight.environment.isolation_command
  ? (netnsDiffers ? 'verified' : 'unverified')
  : 'not_used';
const envCleanStatus = preflight.environment.env_clean_command
  ? (unexpectedKeys.length === 0 ? 'verified' : 'unverified')
  : 'not_used';

const environmentEvidence = {
  isolation_command: preflight.environment.isolation_command,
  isolation_status: isolationStatus,
  isolation_evidence: {
    host_netns: hostNetns,
    self_netns: processEnvironment.netns_link,
    init_netns: processEnvironment.init_netns_link,
    netns_differs: netnsDiffers,
    test_process_pid: processEnvironment.pid,
    test_process_parent_pid: processEnvironment.ppid,
  },
  env_clean_command: preflight.environment.env_clean_command,
  env_clean_status: envCleanStatus,
  env_clean_evidence: {
    env_keys: processEnvironment.env_keys,
    env_keys_sha256: processEnvironment.env_keys_sha256,
    unexpected_keys: unexpectedKeys,
    known_runtime_keys: [...knownRuntimeKeys].sort(),
    allowed_keys: [...allowedKeys].sort(),
  },
  test_process: {
    ...processEnvironment,
    host_netns_link: hostNetns,
    netns_differs: netnsDiffers,
  },
  observed_at: new Date().toISOString(),
};
writeJsonFsync(path.join(evidenceDir, 'environment-evidence.json'), environmentEvidence);
fsyncDir(evidenceDir);

const receiptRoot = sha256File(receiptsFile);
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
  environment_evidence_sha256: sha256File(path.join(evidenceDir, 'environment-evidence.json')),
  manifest_end_sha256: endManifest.test_files_manifest_sha256,
  completed_at: new Date().toISOString(),
  fsync_evidence: {
    batch_result: true,
    evidence_directory: true,
  },
};
writeJsonFsync(path.join(evidenceDir, 'batch-result.json'), batchResult);
fsyncDir(evidenceDir);

writeExecutionLog(evidenceDir, {
  execution_status: 'SUCCESS',
  recorder_self_test_exit: selfTestStatus,
  supplement_test_exit: supplementStatus,
  manifest_unchanged: true,
  batch_result_written: true,
  stderr_logs: ['recorder-self-test.log', 'supplement-test.log', 'reconciler.log'],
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
  writeExecutionLog(evidenceDir, {
    execution_status: 'FAILED',
    stage: 'reconciler',
    reconciler_exit: verification.status,
    completed_at: new Date().toISOString(),
  });
  process.exit(1);
}

process.exit(0);
