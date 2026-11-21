import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createCandidateDiffService,
  parseUnifiedDiff,
  validateCandidatePath,
} from './candidate-diff-service.js';
import {
  cleanupBaselineCopy,
  copyProjectTree,
  projectMutationEvidence,
  snapshotProject,
  summarizeSnapshot,
} from './project-copy.js';

const ISOLATION_LEVEL = 'L0';
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_LOG_BYTES = 10 * 1024 * 1024;
const KILL_FALLBACK_MS = 15_000;

const LIMITATIONS = [
  'L0 不是安全沙箱：只提供临时副本与进程边界。',
  '未限制网络访问，测试进程仍可发起网络请求。',
  '未限制文件系统读取，测试进程仍可访问副本外路径。',
  '测试进程可以启动任意子进程。',
  '未重定向 HOME / USERPROFILE，未提供 CPU / 内存 / 磁盘配额。',
  '没有 OS 级隔离（Windows Job Object / AppContainer）。',
];

export class SandboxValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SandboxValidationError';
    this.code = code;
  }
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeRelativePath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '');
}

// Candidate generation stores before/after from parseUnifiedDiff, which
// normalizes CRLF to LF. Hash and compare the same way for existing records.
function normalizeText(value) {
  return String(value ?? '').replace(/\r\n/g, '\n');
}

function errorResult(code, message, extra = {}) {
  return {
    status: 'BLOCKED',
    error: { code, message },
    sandbox: {
      isolationLevel: ISOLATION_LEVEL,
      copyCreated: false,
      copyBaselineMatches: null,
      copyCleanup: { status: 'not_applicable', detail: '未创建临时副本' },
      processTreeCleanup: { status: 'not_needed', detail: '未启动测试进程' },
      limitations: LIMITATIONS,
    },
    apply: { status: 'not_run', files: [], error: message },
    targetedTests: { status: 'not_run', cases: [], detail: '预检失败，未运行定向测试' },
    regressionTests: { status: 'not_run', suites: [], detail: '预检失败，未运行回归测试' },
    fullSuite: { status: 'not_run', detail: '预检失败，未运行全量回归' },
    staticChecks: {
      status: 'not_run',
      source: 'sandbox_applied_copy',
      historical: null,
      files: [],
    },
    originalIntegrity: {
      beforeHash: null,
      afterHash: null,
      unchanged: null,
      changedFiles: [],
      snapshotComplete: false,
    },
    limitations: LIMITATIONS,
    logs: [],
    ...extra,
  };
}

function candidateDiffHash(files) {
  const hash = createHash('sha256');
  const sorted = [...files].sort((a, b) => (
    normalizeRelativePath(a.path) < normalizeRelativePath(b.path) ? -1 : 1
  ));
  for (const file of sorted) {
    hash.update(`${normalizeRelativePath(file.path)}\0`);
    hash.update(String(file.diff ?? ''));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function candidateBaseHash(files) {
  const hash = createHash('sha256');
  const sorted = [...files].sort((a, b) => (
    normalizeRelativePath(a.path) < normalizeRelativePath(b.path) ? -1 : 1
  ));
  for (const file of sorted) {
    hash.update(`${normalizeRelativePath(file.path)}\0${sha256(normalizeText(file.before))}\n`);
  }
  return hash.digest('hex');
}

function summarizeProcessTreeCleanups(entries) {
  if (!entries.length) {
    return { status: 'not_needed', detail: '未启动测试进程' };
  }
  const failed = entries.find((entry) => entry.status === 'fail');
  if (failed) return { status: 'fail', detail: failed.detail };
  const cleaned = entries.filter((entry) => entry.status === 'pass');
  if (cleaned.length) {
    const detail = [...new Set(cleaned.map((entry) => entry.detail).filter(Boolean))];
    return { status: 'pass', detail: detail.join('；') || '测试进程已清理' };
  }
  if (entries.every((entry) => /正常结束/.test(String(entry.detail)))) {
    return {
      status: 'not_needed',
      detail: `${entries.length} 个测试进程均正常结束，无需清理`,
    };
  }
  if (entries.every((entry) => /启动失败/.test(String(entry.detail)))) {
    return {
      status: 'not_needed',
      detail: '测试进程均未成功启动，未创建可清理进程',
    };
  }
  const detail = [...new Set(entries.map((entry) => entry.detail).filter(Boolean))];
  return {
    status: 'not_needed',
    detail: detail.join('；') || '未产生需要清理的测试进程',
  };
}

function sandboxEnv(baseEnv = process.env) {
  const env = { ...baseEnv, CI: '1', STARTNIGHT_SANDBOX: '1' };
  // A test spawned from inside `node --test` inherits NODE_TEST_CONTEXT; that
  // makes the child runner exit without executing tests.
  delete env.NODE_TEST_CONTEXT;
  // The desktop server runs inside Electron; ELECTRON_RUN_AS_NODE makes the
  // same binary execute the Node test runner. Node itself ignores this.
  if (process.versions?.electron) env.ELECTRON_RUN_AS_NODE = '1';
  for (const key of Object.keys(env)) {
    if (
      /^STARTNIGHT_PROVIDER/i.test(key)
      || key === 'OLLAMA_HOST'
      || /(?:API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i.test(key)
    ) {
      delete env[key];
    }
  }
  return env;
}

function killProcessTree(child) {
  if (!child?.pid) return { status: 'not_applicable', detail: '进程无 pid' };
  if (process.platform === 'win32') {
    const result = spawnSync(
      'taskkill',
      ['/PID', String(child.pid), '/T', '/F'],
      { timeout: 10_000, windowsHide: true },
    );
    const raw = Buffer.concat([
      Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.alloc(0),
      Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.alloc(0),
    ]);
    let detail = '';
    try {
      detail = new TextDecoder('gbk').decode(raw).trim();
    } catch {
      detail = raw.toString('utf8').trim();
    }
    if (!detail && result.error) detail = result.error.message;
    return {
      status: result.status === 0 ? 'pass' : 'fail',
      detail: detail || `taskkill exit=${result.status}`,
    };
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
    return { status: 'pass', detail: '已向进程组发送 SIGKILL' };
  } catch (error) {
    return { status: 'fail', detail: error.message };
  }
}

function runProcess(command, args, { cwd, env, timeoutMs, shell = false }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      resolve({
        status: 'error',
        exitCode: null,
        signal: null,
        timedOut: false,
        durationMs: Date.now() - started,
        stdout: '',
        stderr: error.message,
        processTreeCleanup: {
          status: 'not_needed',
          detail: '进程启动失败，未创建可清理进程',
        },
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let processTreeCleanup = { status: 'not_needed', detail: '进程正常结束，无需清理' };
    let timer = null;
    let fallbackTimer = null;

    const append = (target, chunk) => {
      const text = target === 'stdout' ? stdout : stderr;
      if (Buffer.byteLength(text, 'utf8') + chunk.length > MAX_LOG_BYTES) {
        truncated = true;
        return;
      }
      if (target === 'stdout') stdout += chunk;
      else stderr += chunk;
    };

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      resolve({
        status: timedOut ? 'timeout' : code === 0 ? 'pass' : 'fail',
        exitCode: code,
        signal,
        timedOut,
        durationMs: Date.now() - started,
        stdout,
        stderr,
        truncated,
        processTreeCleanup,
      });
    };

    child.stdout.on('data', (chunk) => append('stdout', String(chunk)));
    child.stderr.on('data', (chunk) => append('stderr', String(chunk)));
    child.on('error', (error) => {
      stderr += `\n${error.message}`;
      finish(null, null);
    });
    child.on('close', (code, signal) => finish(code, signal));

    timer = setTimeout(() => {
      timedOut = true;
      const killed = killProcessTree(child);
      processTreeCleanup = killed.status === 'pass'
        ? { status: 'pass', detail: `超时后已清理进程树：${killed.detail}` }
        : { status: 'fail', detail: `超时后进程树清理失败：${killed.detail}` };
      fallbackTimer = setTimeout(() => {
        if (!settled) {
          processTreeCleanup = {
            status: 'fail',
            detail: `${processTreeCleanup.detail}；进程在 ${KILL_FALLBACK_MS}ms 内未退出`,
          };
          finish(null, null);
        }
      }, KILL_FALLBACK_MS);
      fallbackTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
  });
}

function parseTapCases(stdout) {
  const cases = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const match = line.match(/^(not ok|ok)\s+\d+\s+-\s+(.*)$/);
    if (!match) continue;
    let name = match[2].trim();
    let skipped = false;
    const skip = name.match(/\s+#\s*(SKIP|TODO)\b.*$/i);
    if (skip) {
      skipped = true;
      name = name.slice(0, skip.index).trim();
    }
    cases.push({
      name,
      status: match[1] === 'ok' ? (skipped ? 'skip' : 'pass') : 'fail',
    });
  }
  return cases;
}

function normalizeCasePath(value) {
  return String(value ?? '')
    .replace(/\\\\/g, '\\')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/');
}

// `node --test <file>` emits a synthetic `ok 1 - <absolute file path>` wrapper
// when the file defines no tests. Drop that wrapper so zero test cases cannot
// be mistaken for a passing suite.
function dropFileWrapperCases(cases, file) {
  if (cases.length !== 1) return cases;
  const name = normalizeCasePath(cases[0].name);
  const target = normalizeCasePath(file);
  const base = path.basename(target);
  if (name === target || name.endsWith(`/${base}`)) return [];
  return cases;
}

function checkAppliedFile(copyRoot, file, env) {
  const absolute = path.join(copyRoot, file.path);
  const ext = path.extname(file.path).toLowerCase();
  if (ext === '.json') {
    try {
      JSON.parse(readFileSync(absolute, 'utf8'));
      return { path: file.path, status: 'pass', detail: 'JSON 解析通过' };
    } catch (error) {
      return { path: file.path, status: 'fail', detail: error.message };
    }
  }
  if (['.js', '.mjs', '.cjs'].includes(ext)) {
    const result = spawnSync(process.execPath, ['--check', absolute], {
      cwd: copyRoot,
      env,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    return {
      path: file.path,
      status: result.status === 0 ? 'pass' : 'fail',
      detail: result.status === 0
        ? '语法检查通过'
        : String(result.stderr || result.stdout || '语法检查失败').slice(-1000),
    };
  }
  if (['.ts', '.tsx'].includes(ext)) {
    return {
      path: file.path,
      status: 'not_applicable',
      detail: '未执行 TypeScript 类型检查',
    };
  }
  return {
    path: file.path,
    status: 'not_applicable',
    detail: '当前版本只对 JS / JSON 做语法检查',
  };
}

function parseTestSummary(text) {
  const source = String(text ?? '');
  const pass = source.match(/(?:^|\n)(?:#|ℹ)\s*pass\s+(\d+)/i);
  const fail = source.match(/(?:^|\n)(?:#|ℹ)\s*fail\s+(\d+)/i);
  return {
    passCount: pass ? Number(pass[1]) : null,
    failCount: fail ? Number(fail[1]) : null,
  };
}

function parseFailedTests(text) {
  const names = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const spec = line.match(/^\s*✖\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/);
    if (spec) names.add(spec[1].trim());
    const tap = line.match(/^not ok \d+ - (.+)$/);
    if (tap) names.add(tap[1].trim());
  }
  return [...names];
}

const FULL_SUITE_UI_EXCLUDES = new Set([
  'change-proposal-ui.test.mjs',
  'int-f04-3-ui.test.mjs',
  'kb-scale.test.mjs',
  'm4-editor.test.mjs',
  'prototype.test.mjs',
  'react.test.mjs',
  'web.test.mjs',
]);

function fullSuiteCommand(copyRoot) {
  const testDir = path.join(copyRoot, 'tests');
  const files = readdirSync(testDir)
    .filter((name) => name.endsWith('.test.mjs') && !FULL_SUITE_UI_EXCLUDES.has(name))
    .sort()
    .map((name) => `tests/${name}`);
  return {
    command: process.execPath,
    args: [
      '--no-warnings',
      '--test',
      '--test-concurrency=1',
      ...files,
    ],
    shell: false,
    display: `node --test (non-UI full suite, ${files.length} files)`,
    files,
  };
}

async function runBaselineFullSuite(root, {
  tempRoot,
  env,
  timeoutMs,
  removeCopy,
}) {
  const baselineRoot = mkdtempSync(path.join(tempRoot, 'startnight-baseline-full-'));
  try {
    await copyProjectTree(root, baselineRoot);
    const command = fullSuiteCommand(baselineRoot);
    return await runProcess(command.command, command.args, {
      cwd: baselineRoot,
      env,
      timeoutMs,
      shell: command.shell,
    });
  } finally {
    cleanupBaselineCopy(baselineRoot, removeCopy);
  }
}

function testCommand(files, { tap = false } = {}) {
  return {
    command: process.execPath,
    args: [
      '--no-warnings',
      '--test',
      '--test-concurrency=1',
      ...(tap ? ['--test-reporter=tap'] : []),
      ...files,
    ],
    display: `node --no-warnings --test --test-concurrency=1 ${tap ? '--test-reporter=tap ' : ''}${files.join(' ')}`,
  };
}

function readProposalTestCommand(db, projectId, proposalId) {
  if (!proposalId) return null;
  const row = db.prepare(
    'SELECT proposal_json FROM change_proposals WHERE id = ? AND project_id = ?',
  ).get(proposalId, projectId);
  if (!row?.proposal_json) return null;
  try {
    const proposal = JSON.parse(row.proposal_json);
    const entry = (proposal.verificationPlan || []).find(
      (item) => item?.kind === 'test'
        && typeof item.command === 'string'
        && item.command.trim(),
    );
    return entry ? entry.command.trim() : null;
  } catch {
    return null;
  }
}

function readPackageTestScript(copyRoot) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(copyRoot, 'package.json'), 'utf8'));
    const script = pkg?.scripts?.test;
    return typeof script === 'string' && script.trim() ? script.trim() : null;
  } catch {
    return null;
  }
}

function discoverProjectTestFiles(copyRoot) {
  const testDir = path.join(copyRoot, 'tests');
  if (!existsSync(testDir)) return [];
  return listFilesRecursive(testDir)
    .filter((relative) => /\.test\.(?:mjs|js|cjs)$/i.test(relative))
    .map((relative) => `tests/${relative}`)
    .sort();
}

// Project-scoped test selection for S1/L0. Never fall back to StartNight's own
// test files: an external project without tests must be reported as not_run,
// not validated against an unrelated suite.
function selectProjectTestPlan({ copyRoot, proposalCommand }) {
  const packageTest = readPackageTestScript(copyRoot);
  const discovered = discoverProjectTestFiles(copyRoot);
  let targeted;
  if (proposalCommand) {
    targeted = {
      kind: 'command',
      command: proposalCommand,
      source: 'proposal_verification_plan',
    };
  } else if (packageTest) {
    targeted = {
      kind: 'command',
      command: packageTest,
      source: 'project_package_test',
    };
  } else if (discovered.length) {
    targeted = {
      kind: 'files',
      files: discovered,
      source: 'project_test_discovery',
    };
  } else {
    targeted = {
      kind: 'none',
      source: 'none',
      reason: '未找到项目测试命令或 tests/**/*.test.{mjs,js}',
    };
  }

  let regression;
  if (packageTest) {
    regression = {
      kind: 'command',
      command: packageTest,
      source: 'project_package_test',
    };
  } else if (discovered.length) {
    regression = {
      kind: 'files',
      files: discovered,
      source: 'project_test_discovery',
    };
  } else {
    regression = {
      kind: 'none',
      source: 'none',
      reason: '项目未配置 scripts.test，且未发现测试文件',
    };
  }

  return {
    targeted,
    regression,
    proposalCommand,
    packageTestConfigured: Boolean(packageTest),
    discoveredTestFiles: discovered,
  };
}

function selectionEvidence(plan) {
  return {
    kind: plan.kind,
    source: plan.source,
    command: plan.command ?? null,
    files: plan.files ?? [],
  };
}

function summarizeCommandTest(run, { command, source }) {
  const text = `${run.stdout || ''}\n${run.stderr || ''}`;
  const summary = parseTestSummary(text);
  const tap = parseTapCases(run.stdout);
  const failedNames = parseFailedTests(text);
  const tapPass = tap.filter((item) => item.status === 'pass').length;
  const tapFail = tap.filter((item) => item.status === 'fail').length;
  const passCount = summary.passCount ?? (tap.length ? tapPass : null);
  const failCount = summary.failCount ?? (tap.length ? tapFail : failedNames.length);
  const testCount = (passCount ?? 0) + (failCount ?? 0);
  const cases = tap.length
    ? tap
    : failedNames.map((name) => ({ name, status: 'fail' }));
  const status = run.status === 'pass' && testCount > 0 && (failCount ?? 0) === 0
    ? 'pass'
    : 'fail';
  return {
    status,
    cases,
    passCount,
    failCount,
    testCount,
    exitCode: run.exitCode,
    durationMs: run.durationMs,
    timedOut: run.timedOut,
    command,
    source,
    detail: run.timedOut
      ? '测试超时'
      : testCount === 0
        ? '未从测试输出解析到用例'
        : status === 'pass'
          ? `${testCount}/${testCount} 通过`
          : `${failCount ?? cases.filter((item) => item.status === 'fail').length}/${testCount} 失败`,
  };
}

async function runTargetedPlan(plan, { cwd, env, timeoutMs }) {
  if (plan.kind === 'none') {
    return {
      result: {
        status: 'not_run',
        cases: [],
        source: plan.source,
        detail: plan.reason,
      },
      runs: [],
    };
  }
  if (plan.kind === 'files') {
    const cases = [];
    const runs = [];
    let failed = false;
    for (const file of plan.files) {
      const command = testCommand([file], { tap: true });
      const run = await runProcess(command.command, command.args, {
        cwd,
        env,
        timeoutMs,
      });
      runs.push({ name: `targeted-${path.basename(file)}`, run });
      const fileCases = dropFileWrapperCases(parseTapCases(run.stdout), file);
      cases.push(...fileCases);
      if (
        run.status !== 'pass'
        || fileCases.length === 0
        || fileCases.some((item) => item.status === 'fail')
      ) {
        failed = true;
      }
    }
    const passed = cases.filter((item) => item.status === 'pass').length;
    return {
      result: {
        status: !failed && cases.length > 0 ? 'pass' : 'fail',
        cases,
        testCount: cases.length,
        command: `node --no-warnings --test --test-concurrency=1 --test-reporter=tap ${plan.files.join(' ')}`,
        source: plan.source,
        detail: cases.length === 0
          ? '未从测试输出解析到用例'
          : `${passed}/${cases.length} 通过`,
      },
      runs,
    };
  }
  const run = await runProcess(plan.command, [], {
    cwd,
    env,
    timeoutMs,
    shell: true,
  });
  return {
    result: summarizeCommandTest(run, {
      command: plan.command,
      source: plan.source,
    }),
    runs: [{ name: 'targeted', run }],
  };
}

async function runRegressionPlan(plan, { cwd, env, timeoutMs }) {
  if (plan.kind === 'none') {
    return {
      result: {
        status: 'not_run',
        suites: [],
        source: plan.source,
        detail: plan.reason,
      },
      runs: [],
    };
  }
  const suites = [];
  const runs = [];
  if (plan.kind === 'files') {
    for (const file of plan.files) {
      const command = testCommand([file], { tap: true });
      const run = await runProcess(command.command, command.args, {
        cwd,
        env,
        timeoutMs,
      });
      runs.push({ name: `regression-${path.basename(file)}`, run });
      const cases = dropFileWrapperCases(parseTapCases(run.stdout), file);
      const failing = cases.filter((item) => item.status === 'fail');
      suites.push({
        file,
        status: run.status === 'pass' && cases.length > 0 && failing.length === 0
          ? 'pass'
          : 'fail',
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        timedOut: run.timedOut,
        testCount: cases.length,
        failedCount: failing.length,
        detail: cases.length === 0
          ? '未能从 TAP 输出解析到用例'
          : `${cases.length - failing.length}/${cases.length} 通过`,
      });
    }
  } else {
    const run = await runProcess(plan.command, [], {
      cwd,
      env,
      timeoutMs,
      shell: true,
    });
    runs.push({ name: 'regression', run });
    const summarized = summarizeCommandTest(run, {
      command: plan.command,
      source: plan.source,
    });
    suites.push({
      file: plan.command,
      status: summarized.status,
      exitCode: summarized.exitCode,
      durationMs: summarized.durationMs,
      timedOut: summarized.timedOut,
      testCount: summarized.testCount,
      failedCount: summarized.failCount ?? 0,
      detail: summarized.detail,
    });
  }
  return {
    result: {
      status: suites.length > 0 && suites.every((suite) => suite.status === 'pass')
        ? 'pass'
        : 'fail',
      suites,
      source: plan.source,
      command: plan.kind === 'command' ? plan.command : undefined,
      detail: `${suites.filter((suite) => suite.status === 'pass').length}/${suites.length} 套件通过`,
    },
    runs,
  };
}

function logEntry(name, result) {
  const parts = [
    `# ${name}`,
    `exitCode: ${result.exitCode}`,
    `signal: ${result.signal}`,
    `timedOut: ${result.timedOut}`,
    `durationMs: ${result.durationMs}`,
    '',
    '## stdout',
    result.stdout || '',
    '',
    '## stderr',
    result.stderr || '',
  ];
  return { name, content: parts.join('\n'), truncated: Boolean(result.truncated) };
}

function stripVolatile(result) {
  const { logs, reportMarkdown, ...rest } = result;
  return rest;
}

function buildReportMarkdown(result) {
  const lines = [
    '# M5 Candidate Sandbox Validation Report',
    '',
    `- status: **${result.status}**`,
    `- candidateId: ${result.candidateId ?? 'n/a'}`,
    `- candidateVersion: ${result.candidateVersion ?? 'n/a'}`,
    `- isolationLevel: ${result.sandbox?.isolationLevel ?? ISOLATION_LEVEL}`,
    `- diffHash: ${result.diffHash ?? 'n/a'}`,
    `- baseFileHash: ${result.baseFileHash ?? 'n/a'}`,
    '',
    '## Checks',
    '',
    `- copyBaselineMatches: ${result.sandbox?.copyBaselineMatches}`,
    `- apply: ${result.apply?.status}`,
    `- staticChecks: ${result.staticChecks?.status} (source: ${result.staticChecks?.source ?? 'n/a'}, historical: ${result.staticChecks?.historical ?? 'n/a'})`,
    `- targetedTests: ${result.targetedTests?.status}`,
    `- regressionTests: ${result.regressionTests?.status}`,
    `- fullSuite: ${result.fullSuite?.status}`,
    `- originalUnchanged: ${result.originalIntegrity?.unchanged}`,
    `- copyCleanup: ${result.sandbox?.copyCleanup?.status}`,
    `- processTreeCleanup: ${result.sandbox?.processTreeCleanup?.status}`,
    '',
  ];
  if (result.error) {
    lines.push('## Error', '', `${result.error.code}: ${result.error.message}`, '');
  }
  if (result.testSelection) {
    lines.push(
      '## Test selection',
      '',
      `- mode: ${result.testSelection.mode}`,
      `- targeted source: ${result.testSelection.targeted?.source ?? 'n/a'}`,
      `- regression source: ${result.testSelection.regression?.source ?? 'n/a'}`,
      '',
    );
  }
  if (result.targetedTests?.cases?.length) {
    lines.push('## Targeted cases', '', '| case | status |', '|---|---|');
    for (const item of result.targetedTests.cases) {
      lines.push(`| ${item.name} | ${item.status} |`);
    }
    lines.push('');
  }
  if (result.limitations?.length) {
    lines.push('## Limitations', '');
    for (const item of result.limitations) lines.push(`- ${item}`);
    lines.push('');
  }
  lines.push(
    '## Scope',
    '',
    'This run does not apply the candidate to the real project, does not authorize Apply,',
    'and is not a production safety proof.',
    '',
  );
  return lines.join('\n');
}

export class SandboxValidationService {
  constructor({ db, projectId, root }) {
    if (!db) throw new Error('SandboxValidationService 需要数据库连接。');
    if (!projectId) throw new Error('SandboxValidationService 需要 projectId。');
    this.db = db;
    this.projectId = projectId;
    this.root = path.resolve(root || process.cwd());
    this.candidates = createCandidateDiffService({
      db,
      projectId,
      root: this.root,
    });
  }

  preflight(candidateId) {
    const candidate = this.candidates.get(candidateId);
    if (!candidate) {
      throw new SandboxValidationError('CANDIDATE_NOT_FOUND', '找不到候选 Diff。');
    }
    if (candidate.status !== 'validated') {
      throw new SandboxValidationError(
        'CANDIDATE_NOT_VALIDATED',
        `候选状态必须是 validated；当前：${candidate.status}`,
      );
    }
    if (candidate.checks?.candidateDiff?.status !== 'pass') {
      throw new SandboxValidationError('CANDIDATE_CHECK_FAILED', '候选 Diff 检查未通过。');
    }
    if (candidate.checks?.static?.status !== 'pass') {
      throw new SandboxValidationError('STATIC_CHECK_FAILED', '候选静态检查未通过。');
    }
    const files = Array.isArray(candidate.files) ? candidate.files : [];
    if (!files.length) {
      throw new SandboxValidationError('CANDIDATE_EMPTY', '候选没有可应用文件。');
    }
    const allowed = [...new Set(
      (candidate.scope?.allowedFiles ?? []).map(normalizeRelativePath).filter(Boolean),
    )];
    if (!allowed.length) {
      throw new SandboxValidationError('SCOPE_EMPTY', '候选没有声明允许修改的文件范围。');
    }

    const checkedFiles = [];
    const seenPaths = new Set();
    for (const file of files) {
      const relPath = normalizeRelativePath(file?.path);
      if (
        !relPath
        || typeof file.before !== 'string'
        || typeof file.diff !== 'string'
        || typeof file.after !== 'string'
      ) {
        throw new SandboxValidationError('CANDIDATE_INVALID', `候选文件记录不完整：${relPath || '(空)'}`);
      }
      if (seenPaths.has(relPath)) {
        throw new SandboxValidationError('CANDIDATE_INVALID', `候选文件重复：${relPath}`);
      }
      seenPaths.add(relPath);
      let checked;
      try {
        checked = validateCandidatePath(this.root, relPath, allowed);
      } catch (error) {
        throw new SandboxValidationError(
          'OUT_OF_SCOPE',
          `候选路径不可用或越界：${relPath}：${error.message}`,
        );
      }
      const current = readFileSync(checked.absolute, 'utf8');
      const baseHash = sha256(normalizeText(file.before));
      if (sha256(normalizeText(current)) !== baseHash) {
        throw new SandboxValidationError(
          'BASE_HASH_MISMATCH',
          `候选基线哈希与当前文件不一致：${relPath}`,
        );
      }
      checkedFiles.push({
        path: checked.path,
        beforeHash: baseHash,
        afterHash: sha256(normalizeText(file.after)),
        diff: file.diff,
      });
    }

    return {
      candidate,
      files: checkedFiles,
      allowedFiles: allowed,
      diffHash: candidateDiffHash(files),
      baseFileHash: candidateBaseHash(files),
    };
  }

  async validate(candidateId, {
    tempRoot = os.tmpdir(),
    targetedTestFiles = null,
    regressionTestFiles = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    regressionTimeoutMs = timeoutMs,
    fullSuite = false,
    fullSuiteTimeoutMs = 300_000,
    removeCopy = (dir) => rmSync(dir, {
      recursive: true, force: true, maxRetries: 5, retryDelay: 50,
    }),
    env = process.env,
  } = {}) {
    const childEnv = sandboxEnv(env);
    let preflight;
    try {
      preflight = this.preflight(candidateId);
    } catch (error) {
      const code = error instanceof SandboxValidationError ? error.code : 'PREFLIGHT_FAILED';
      return errorResult(code, error.message, { candidateId });
    }

    const base = {
      candidateId: preflight.candidate.id,
      candidateVersion: preflight.candidate.version,
      proposalId: preflight.candidate.proposalId,
      diffHash: preflight.diffHash,
      baseFileHash: preflight.baseFileHash,
    };
    const beforeSnapshot = snapshotProject(this.root);
    const beforeHash = summarizeSnapshot(beforeSnapshot);
    let copyRoot = null;
    let copyBaselineMatches = null;
    let apply = { status: 'not_run', files: [], error: null };
    let staticChecks = {
      status: 'not_run',
      source: 'sandbox_applied_copy',
      historical: preflight.candidate.checks.static.status,
      files: [],
    };
    let targetedTests = { status: 'not_run', cases: [], detail: '未运行' };
    let regressionTests = { status: 'not_run', suites: [], detail: '未运行' };
    let fullSuiteResult = { status: 'not_run', detail: '未请求全量回归' };
    let copyCleanup = { status: 'not_applicable', detail: '未创建临时副本' };
    const processTreeEntries = [];
    const logs = [];
    let failure = null;
    let applyStarted = false;
    let applyCompleted = false;
    const autoTestSelection = targetedTestFiles == null && regressionTestFiles == null;
    let testSelection = {
      mode: fullSuite ? 'full_suite' : autoTestSelection ? 'auto' : 'explicit',
    };

    try {
      copyRoot = mkdtempSync(path.join(tempRoot, 'startnight-sandbox-'));
      await copyProjectTree(this.root, copyRoot);

      copyBaselineMatches = true;
      const copyRootReal = realpathSync(copyRoot);
      for (const file of preflight.files) {
        const copyFile = path.resolve(copyRoot, file.path);
        const relative = path.relative(copyRoot, copyFile);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          copyBaselineMatches = false;
          throw new SandboxValidationError('COPY_PATH_ESCAPE', `副本路径越界：${file.path}`);
        }
        let copyReal;
        try {
          copyReal = realpathSync(copyFile);
        } catch {
          copyBaselineMatches = false;
          throw new SandboxValidationError('COPY_FILE_MISSING', `副本缺少文件：${file.path}`);
        }
        const realRelative = path.relative(copyRootReal, copyReal);
        if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
          copyBaselineMatches = false;
          throw new SandboxValidationError(
            'COPY_PATH_ESCAPE',
            `副本符号链接指向副本外：${file.path}`,
          );
        }
        let content;
        try {
          content = readFileSync(copyFile, 'utf8');
        } catch {
          copyBaselineMatches = false;
          throw new SandboxValidationError('COPY_FILE_MISSING', `副本缺少文件：${file.path}`);
        }
        if (sha256(normalizeText(content)) !== file.beforeHash) {
          copyBaselineMatches = false;
          throw new SandboxValidationError(
            'COPY_BASELINE_MISMATCH',
            `副本文件与候选基线不一致：${file.path}`,
          );
        }
      }

      apply = { status: 'pass', files: [], error: null };
      applyStarted = true;
      for (const file of preflight.files) {
        const copyFile = path.resolve(copyRoot, file.path);
        const content = readFileSync(copyFile, 'utf8');
        let parsed;
        try {
          parsed = parseUnifiedDiff(file.path, file.diff, content);
        } catch (error) {
          apply = { status: 'fail', files: apply.files, error: `应用 Diff 失败：${error.message}` };
          throw new SandboxValidationError('APPLY_FAILED', apply.error);
        }
        const afterHash = sha256(normalizeText(parsed.after));
        if (afterHash !== file.afterHash) {
          apply = {
            status: 'fail',
            files: apply.files,
            error: `应用结果与候选 after 哈希不一致：${file.path}`,
          };
          throw new SandboxValidationError('APPLY_RESULT_MISMATCH', apply.error);
        }
        const tempFile = `${copyFile}.sandbox-${process.pid}.tmp`;
        writeFileSync(tempFile, parsed.after, 'utf8');
        renameSync(tempFile, copyFile);
        apply.files.push({ path: file.path, afterHash });
      }
      applyCompleted = true;

      const staticFiles = preflight.files.map((file) => (
        checkAppliedFile(copyRoot, file, childEnv)
      ));
      const staticFailed = staticFiles.filter((file) => file.status === 'fail');
      const checkedCount = staticFiles.filter(
        (file) => file.status === 'pass' || file.status === 'fail',
      ).length;
      const uncheckedCount = staticFiles.length - checkedCount;
      let staticStatus = 'pass';
      let staticDetail = '所有修改文件通过本次静态检查';
      if (staticFailed.length) {
        staticStatus = 'fail';
        staticDetail = `静态检查失败：${staticFailed.map((file) => file.path).join(', ')}`;
      } else if (checkedCount === 0) {
        staticStatus = 'not_applicable';
        staticDetail = '所有修改文件都不在 JS / JSON 静态检查范围内';
      } else if (uncheckedCount > 0) {
        staticStatus = 'partial';
        staticDetail = `${checkedCount}/${staticFiles.length} 个文件已检查；`
          + `${uncheckedCount} 个文件未检查`;
      }
      staticChecks = {
        status: staticStatus,
        detail: staticDetail,
        source: 'sandbox_applied_copy',
        historical: preflight.candidate.checks.static.status,
        files: staticFiles,
      };
      if (staticStatus === 'fail') {
        throw new SandboxValidationError('STATIC_CHECK_FAILED', staticDetail);
      }

      if (fullSuite) {
        const full = fullSuiteCommand(copyRoot);
        const run = await runProcess(full.command, full.args, {
          cwd: copyRoot,
          env: childEnv,
          timeoutMs: fullSuiteTimeoutMs,
          shell: full.shell,
        });
        const summary = parseTestSummary(`${run.stdout}\n${run.stderr}`);
        const failedTests = parseFailedTests(`${run.stdout}\n${run.stderr}`);
        const passed = run.status === 'pass'
          && (summary.passCount === null || summary.passCount > 0)
          && (summary.failCount === null || summary.failCount === 0);
        fullSuiteResult = {
          status: passed ? 'pass' : 'fail',
          exitCode: run.exitCode,
          durationMs: run.durationMs,
          timedOut: run.timedOut,
          passCount: summary.passCount,
          failCount: summary.failCount,
          command: full.display,
          failedTests,
          detail: run.timedOut
            ? '全量回归超时'
            : passed
              ? `全量回归通过（${summary.passCount ?? '?'} 项）`
              : `全量回归失败（pass ${summary.passCount ?? '?'} / fail ${summary.failCount ?? '?'}）`,
        };
        logs.push(logEntry('full-suite', run));
        processTreeEntries.push(run.processTreeCleanup);
        targetedTests = { status: 'not_run', cases: [], detail: '全量回归模式' };
        regressionTests = { status: 'not_run', suites: [], detail: '全量回归模式' };
        if (!passed) {
          const baseline = await runBaselineFullSuite(this.root, {
            tempRoot,
            env: childEnv,
            timeoutMs: fullSuiteTimeoutMs,
            removeCopy,
          });
          const baselineFailed = parseFailedTests(
            `${baseline.stdout ?? ''}\n${baseline.stderr ?? ''}`,
          );
          logs.push({
            name: 'full-suite-baseline',
            content: `status: ${baseline.status}\n`
              + `${baseline.stdout ?? ''}\n${baseline.stderr ?? ''}`,
            truncated: false,
          });
          processTreeEntries.push(baseline.processTreeCleanup);
          const newFailures = failedTests.filter(
            (name) => !baselineFailed.includes(name),
          );
          const canCompare = baseline.status === 'pass'
            || (baseline.status === 'fail' && baselineFailed.length > 0);
          if (!canCompare || failedTests.length === 0 || newFailures.length > 0) {
            fullSuiteResult.baselineStatus = baseline.status;
            fullSuiteResult.baselineFailures = baselineFailed;
            fullSuiteResult.newFailures = newFailures;
            const detail = newFailures.length
              ? `候选新增全量回归失败：${newFailures.join('；')}`
              : '全量回归失败且无法与基线区分。';
            fullSuiteResult.detail = detail;
            throw new SandboxValidationError('FULL_SUITE_FAILED', detail);
          }
          fullSuiteResult.status = 'pass';
          fullSuiteResult.baselineStatus = baseline.status;
          fullSuiteResult.baselineFailures = baselineFailed;
          fullSuiteResult.newFailures = [];
          fullSuiteResult.environmental = true;
          fullSuiteResult.detail = `候选未新增失败；基线已有 ${baselineFailed.length} 项失败`;
        }
      } else if (autoTestSelection) {
        const proposalCommand = readProposalTestCommand(
          this.db,
          this.projectId,
          preflight.candidate.proposalId,
        );
        const plan = selectProjectTestPlan({ copyRoot, proposalCommand });

        const targetedRun = await runTargetedPlan(plan.targeted, {
          cwd: copyRoot,
          env: childEnv,
          timeoutMs,
        });
        targetedTests = targetedRun.result;
        for (const entry of targetedRun.runs) {
          logs.push(logEntry(entry.name, entry.run));
          processTreeEntries.push(entry.run.processTreeCleanup);
        }

        const regressionRun = await runRegressionPlan(plan.regression, {
          cwd: copyRoot,
          env: childEnv,
          timeoutMs: regressionTimeoutMs,
        });
        regressionTests = regressionRun.result;
        for (const entry of regressionRun.runs) {
          logs.push(logEntry(entry.name, entry.run));
          processTreeEntries.push(entry.run.processTreeCleanup);
        }

        testSelection = {
          mode: 'auto',
          targeted: selectionEvidence(plan.targeted),
          regression: selectionEvidence(plan.regression),
          proposalCommand: plan.proposalCommand,
          packageTestConfigured: plan.packageTestConfigured,
          discoveredTestFiles: plan.discoveredTestFiles,
        };
      } else {
        const explicitTargeted = targetedTestFiles ?? [];
        const explicitRegression = regressionTestFiles ?? [];
        const targeted = testCommand(explicitTargeted, { tap: true });
        const targetedRun = await runProcess(targeted.command, targeted.args, {
          cwd: copyRoot,
          env: childEnv,
          timeoutMs,
        });
        const cases = dropFileWrapperCases(
          parseTapCases(targetedRun.stdout),
          explicitTargeted[0] ?? '',
        );
        const failing = cases.filter((item) => item.status === 'fail');
        targetedTests = {
          status: targetedRun.status === 'pass' && cases.length > 0 && failing.length === 0
            ? 'pass'
            : 'fail',
          cases,
          exitCode: targetedRun.exitCode,
          durationMs: targetedRun.durationMs,
          command: targeted.display,
          source: 'explicit',
          timedOut: targetedRun.timedOut,
          detail: cases.length === 0
            ? '未能从 TAP 输出解析到用例'
            : `${cases.length - failing.length}/${cases.length} 通过`,
        };
        logs.push(logEntry('targeted', targetedRun));
        processTreeEntries.push(targetedRun.processTreeCleanup);

        if (!explicitRegression.length) {
          regressionTests = {
            status: 'not_run',
            suites: [],
            source: 'explicit',
            detail: '未配置回归测试',
          };
        } else {
          const suites = [];
          for (const file of explicitRegression) {
            const regression = testCommand([file], { tap: true });
            const run = await runProcess(regression.command, regression.args, {
              cwd: copyRoot,
              env: childEnv,
              timeoutMs: regressionTimeoutMs,
            });
            const cases = dropFileWrapperCases(parseTapCases(run.stdout), file);
            const failing = cases.filter((item) => item.status === 'fail');
            const suiteStatus = run.status === 'pass' && cases.length > 0 && failing.length === 0
              ? 'pass'
              : 'fail';
            suites.push({
              file,
              status: suiteStatus,
              exitCode: run.exitCode,
              durationMs: run.durationMs,
              timedOut: run.timedOut,
              testCount: cases.length,
              failedCount: failing.length,
              detail: cases.length === 0
                ? '未能从 TAP 输出解析到用例'
                : `${cases.length - failing.length}/${cases.length} 通过`,
            });
            logs.push(logEntry(`regression-${file.replace(/[\\/]/g, '_')}`, run));
            processTreeEntries.push(run.processTreeCleanup);
          }
          regressionTests = {
            status: suites.every((suite) => suite.status === 'pass') ? 'pass' : 'fail',
            suites,
            source: 'explicit',
            detail: `${suites.filter((suite) => suite.status === 'pass').length}/${suites.length} 套件通过`,
          };
        }
        testSelection = {
          mode: 'explicit',
          targeted: {
            kind: 'files',
            source: 'explicit',
            files: explicitTargeted,
          },
          regression: {
            kind: 'files',
            source: 'explicit',
            files: explicitRegression,
          },
        };
      }
    } catch (error) {
      failure = error instanceof SandboxValidationError
        ? { code: error.code, message: error.message }
        : { code: 'SANDBOX_FAILED', message: error.message };
      if (applyStarted && !applyCompleted) {
        apply = { status: 'fail', files: apply.files, error: error.message };
      }
    } finally {
      if (copyRoot) copyCleanup = cleanupBaselineCopy(copyRoot, removeCopy);
    }

    const afterSnapshot = snapshotProject(this.root);
    const afterHash = summarizeSnapshot(afterSnapshot);
    const integrity = projectMutationEvidence(beforeSnapshot, afterSnapshot);
    const processTreeCleanup = summarizeProcessTreeCleanups(processTreeEntries);

    const blockedCodes = new Set([
      'COPY_BASELINE_MISMATCH', 'COPY_PATH_ESCAPE', 'COPY_FILE_MISSING',
    ]);
    let status;
    if (failure) {
      status = blockedCodes.has(failure.code) ? 'BLOCKED' : 'FAIL';
    } else if (fullSuite) {
      if (fullSuiteResult.status !== 'pass') {
        status = 'FAIL';
      } else if (integrity.changedFiles.length > 0 || integrity.projectUnchanged === false) {
        status = 'FAIL';
      } else if (copyCleanup.status === 'fail' || processTreeCleanup.status === 'fail') {
        status = 'FAIL';
      } else if (!integrity.snapshotComplete || staticChecks.status !== 'pass') {
        status = 'INCOMPLETE';
      } else {
        status = 'PASS';
      }
    } else if (
      targetedTests.status === 'not_run'
      && regressionTests.status === 'not_run'
    ) {
      // No usable project tests: validation is incomplete, never a fabricated PASS.
      status = (integrity.changedFiles.length > 0 || integrity.projectUnchanged === false
        || copyCleanup.status === 'fail' || processTreeCleanup.status === 'fail')
        ? 'FAIL'
        : 'INCOMPLETE';
    } else if (targetedTests.status !== 'pass' || regressionTests.status === 'fail') {
      status = 'FAIL';
    } else if (integrity.changedFiles.length > 0 || integrity.projectUnchanged === false) {
      status = 'FAIL';
    } else if (copyCleanup.status === 'fail' || processTreeCleanup.status === 'fail') {
      status = 'FAIL';
    } else if (regressionTests.status !== 'pass') {
      // Regression not configured/not run cannot yield a full PASS.
      status = 'INCOMPLETE';
    } else if (!integrity.snapshotComplete || staticChecks.status !== 'pass') {
      status = 'INCOMPLETE';
    } else {
      status = 'PASS';
    }

    const result = {
      status,
      ...base,
      sandbox: {
        isolationLevel: ISOLATION_LEVEL,
        copyCreated: Boolean(copyRoot),
        copyBaselineMatches,
        copyPath: copyRoot,
        copyCleanup,
        processTreeCleanup,
        limitations: LIMITATIONS,
      },
      apply,
      staticChecks,
      targetedTests,
      regressionTests,
      testSelection,
      fullSuite: fullSuiteResult,
      originalIntegrity: {
        beforeHash,
        afterHash,
        unchanged: integrity.projectUnchanged,
        changedFiles: integrity.changedFiles,
        snapshotComplete: integrity.snapshotComplete,
      },
      limitations: LIMITATIONS,
      logs,
      error: failure,
    };
    result.reportMarkdown = buildReportMarkdown(result);
    return result;
  }
}

export function createSandboxValidationService(options) {
  return new SandboxValidationService(options);
}

function listFilesRecursive(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listFilesRecursive(absolute, base, out);
    } else if (entry.isFile()) {
      out.push(path.relative(base, absolute).replace(/\\/g, '/'));
    }
  }
  return out;
}

/**
 * Write preflight/result/report/logs outside the repository and return a
 * SHA256 manifest. Evidence never includes candidate file contents or secrets.
 */
export function writeSandboxEvidence(result, evidenceDir, { environment = {} } = {}) {
  if (!evidenceDir) throw new Error('writeSandboxEvidence 需要 evidenceDir。');
  mkdirSync(evidenceDir, { recursive: true });
  const logsDir = path.join(evidenceDir, 'logs');
  mkdirSync(logsDir, { recursive: true });

  const logFiles = [];
  for (const log of result.logs ?? []) {
    const name = `${log.name}.log`;
    writeFileSync(path.join(logsDir, name), log.content, 'utf8');
    logFiles.push({ name: `logs/${name}`, truncated: Boolean(log.truncated) });
  }

  const preflight = {
    generatedAt: new Date().toISOString(),
    environment,
    candidateId: result.candidateId,
    candidateVersion: result.candidateVersion,
    proposalId: result.proposalId,
    diffHash: result.diffHash,
    baseFileHash: result.baseFileHash,
    isolationLevel: result.sandbox?.isolationLevel,
    copyCreated: result.sandbox?.copyCreated,
    copyPath: result.sandbox?.copyPath,
    limitations: result.limitations,
  };
  writeFileSync(
    path.join(evidenceDir, 'M5_SANDBOX_PREFLIGHT.json'),
    `${JSON.stringify(preflight, null, 2)}\n`,
    'utf8',
  );

  const resultBody = {
    ...stripVolatile(result),
    preflight,
    logFiles,
  };
  writeFileSync(
    path.join(evidenceDir, 'M5_SANDBOX_RESULT.json'),
    `${JSON.stringify(resultBody, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(
    path.join(evidenceDir, 'M5_SANDBOX_REPORT.md'),
    `${result.reportMarkdown ?? buildReportMarkdown(result)}\n`,
    'utf8',
  );

  const files = listFilesRecursive(evidenceDir).filter((file) => file !== 'SHA256SUMS.txt');
  files.sort();
  const lines = files.map((file) => {
    const hash = createHash('sha256').update(readFileSync(path.join(evidenceDir, file))).digest('hex');
    return `${hash}  ${file}`;
  });
  writeFileSync(
    path.join(evidenceDir, 'SHA256SUMS.txt'),
    `${lines.join('\n')}\n`,
    'utf8',
  );
  return { evidenceDir, files: [...files, 'SHA256SUMS.txt'], logFiles };
}
