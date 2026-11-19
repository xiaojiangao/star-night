import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const designPath = path.join(repoRoot, 'docs/P2_PROVIDER_CONTRACT_DESIGN.md');
const testRoot = path.join(repoRoot, 'tests/p2-contract');

function sha256File(file) {
  return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
}

function sha256NormalizedFile(file) {
  const normalized = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  return `sha256:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`;
}

function git(args, config = []) {
  return execFileSync('git', [...config, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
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

function makeRunId(purpose) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const random = Math.random().toString(16).slice(2, 8);
  return `p2-${purpose.toLowerCase()}-${stamp}-${random}`;
}

export function createPreflight({
  evidenceDir,
  purpose = 'G1_DRYRUN',
  executor = process.env.USERNAME ?? process.env.USER ?? 'unknown',
  isolationCommand = null,
  envCleanCommand = null,
  hostNetnsLink = null,
  baselineCommit = null,
  requireClean = false,
} = {}) {
  if (!evidenceDir) throw new Error('evidenceDir is required');
  if (![
    'G1_DRYRUN', 'G1_RECORDER_SELFTEST', 'G1_SUPPLEMENT',
    'G2_JCS_SELFTEST', 'G2_DRYRUN', 'G3_DRYRUN', 'G4_DRYRUN',
    'R8_G5', 'G5_FORMAL',
  ].includes(purpose)) {
    throw new Error(`unsupported run purpose: ${purpose}`);
  }
  if (purpose === 'R8_G5' && !baselineCommit) {
    throw new Error('R8_G5 requires baselineCommit');
  }

  const designSource = readFileSync(designPath, 'utf8');
  const versionMatch = designSource.match(/v(\d+\.\d+\.\d+)/);
  const testFiles = listTestFiles(testRoot).map((file) => ({
    path: path.relative(repoRoot, file).split(path.sep).join('/'),
    sha256: sha256File(file),
    normalized_sha256: sha256NormalizedFile(file),
  }));
  const manifest = testFiles.map((file) => `${file.sha256}  ${file.path}`).join('\n') + '\n';
  const normalizedManifest = testFiles
    .map((file) => `${file.normalized_sha256}  ${file.path}`)
    .join('\n') + '\n';
  const gitStatus = git(['status', '--porcelain'], ['-c', 'core.autocrlf=true']);
  const gitCommit = git(['rev-parse', 'HEAD']);
  const mustBeClean = requireClean || purpose === 'R8_G5';
  if (mustBeClean && gitStatus.length > 0) {
    throw Object.assign(new Error('worktree is not clean'), {
      code: 'P2_PREFLIGHT_DIRTY',
      git_status_porcelain: gitStatus,
    });
  }
  if (baselineCommit && gitCommit !== baselineCommit) {
    throw Object.assign(new Error(`HEAD ${gitCommit} does not match baseline ${baselineCommit}`), {
      code: 'P2_PREFLIGHT_BASELINE_MISMATCH',
      test_commit: gitCommit,
      baseline_commit: baselineCommit,
    });
  }

  const preflight = {
    run_id: makeRunId(purpose),
    run_purpose: purpose,
    formal_acceptance: purpose === 'G5_FORMAL',
    r8_baseline_commit: baselineCommit,
    test_commit: gitCommit,
    git_branch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
    git_status_command: 'git -c core.autocrlf=true status --porcelain',
    git_status_porcelain: gitStatus,
    git_dirty: gitStatus.length > 0,
    design_version: versionMatch ? `v${versionMatch[1]}` : 'unknown',
    design_sha256: sha256File(designPath),
    design_sha256_normalized: sha256NormalizedFile(designPath),
    evidence_dir: evidenceDir,
    test_files: testFiles,
    test_files_manifest_sha256: `sha256:${createHash('sha256').update(manifest).digest('hex')}`,
    test_files_manifest_normalized_sha256: `sha256:${createHash('sha256').update(normalizedManifest).digest('hex')}`,
    environment: {
      platform: process.platform,
      os: os.type(),
      os_release: os.release(),
      node: process.version,
      distro: process.env.WSL_DISTRO_NAME ?? null,
      isolation_command: isolationCommand,
      isolation_status: 'pending',
      host_netns_link: hostNetnsLink,
      env_clean_command: envCleanCommand,
      env_clean_status: 'pending',
      environment_evidence_path: 'environment-evidence.json',
    },
    started_at: new Date().toISOString(),
    executor,
  };

  mkdirSync(evidenceDir, { recursive: true });
  const preflightPath = path.join(evidenceDir, 'preflight.json');
  writeFileSync(preflightPath, `${JSON.stringify(preflight, null, 2)}\n`);
  writeFileSync(path.join(evidenceDir, 'hashes.sha256'), manifest);
  return { preflight, preflightPath, evidenceDir };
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const result = createPreflight({
    evidenceDir: args['run-dir'],
    purpose: args.purpose ?? 'G1_DRYRUN',
    executor: args.executor,
    isolationCommand: args['isolation-command'],
    envCleanCommand: args['env-clean-command'],
    hostNetnsLink: args['host-netns'],
    baselineCommit: args['baseline-commit'],
    requireClean: args['require-clean'] === 'true',
  });
  console.log(result.preflightPath);
}
