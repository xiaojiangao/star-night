import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeProject, openProject } from '../../src/core/db.js';
import {
  createSandboxValidationService,
  writeSandboxEvidence,
} from '../../src/core/sandbox-validation-service.js';
import { buildUnifiedDiffFromContents } from '../../src/core/search-replace-diff.js';

const roots = [];
const opened = new Map();

function cleanup(root) {
  const project = opened.get(root);
  if (project) {
    closeProject(project);
    opened.delete(root);
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // best effort cleanup
  }
}

test.after(() => {
  for (const root of roots) cleanup(root);
});

function writeTargetedTest(root, body) {
  const dir = path.join(root, 'tests/sandbox');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'unit-targeted.test.mjs'), body, 'utf8');
}

function writeRegressionTest(root) {
  mkdirSync(path.join(root, 'tests'), { recursive: true });
  writeFileSync(
    path.join(root, 'tests/unit-regression.test.mjs'),
    `import test from 'node:test';
import assert from 'node:assert/strict';

test('regression ok', () => {
  assert.equal(1 + 1, 2);
});
`,
    'utf8',
  );
}

const TARGETED_PASS = `import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const target = new URL('../../src/tool.js', import.meta.url);

test('targeted applies candidate', () => {
  assert.match(readFileSync(target, 'utf8'), /value = 2/);
});
`;

function makeFixture({
  before = 'export const value = 1;\n',
  after = 'export const value = 2;\n',
  status = 'validated',
  scope = ['src/tool.js'],
  candidatePath = 'src/tool.js',
  currentContent = null,
  targetedBody = TARGETED_PASS,
  regressionBody = null,
  packageScript = null,
  proposalBody = {},
  writeTests = true,
} = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-sandbox-unit-'));
  roots.push(root);
  const packageJson = { type: 'module' };
  if (packageScript) packageJson.scripts = { test: packageScript };
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(packageJson), 'utf8');
  const targetFile = path.join(root, candidatePath);
  mkdirSync(path.dirname(targetFile), { recursive: true });
  writeFileSync(targetFile, currentContent ?? before, 'utf8');
  if (writeTests) {
    writeTargetedTest(root, targetedBody);
    if (regressionBody === null) {
      writeRegressionTest(root);
    } else {
      mkdirSync(path.join(root, 'tests'), { recursive: true });
      writeFileSync(path.join(root, 'tests/unit-regression.test.mjs'), regressionBody, 'utf8');
    }
  }

  const project = openProject(root);
  opened.set(root, project);
  const proposalId = randomUUID();
  const candidateId = randomUUID();
  const now = Date.now();

  project.db.prepare(`
    INSERT INTO change_proposals
      (id, project_id, goal, target_file, status, proposal_json, created_at, updated_at, reviewed_at)
    VALUES (?, ?, ?, ?, 'reviewed', ?, ?, ?, ?)
  `).run(
    proposalId,
    project.projectId,
    'unit fixture',
    'src/tool.js',
    JSON.stringify(proposalBody),
    now,
    now,
    now,
  );

  const diff = buildUnifiedDiffFromContents(candidatePath, before, after);
  const body = {
    schemaVersion: 1,
    proposalId,
    status,
    source: 'fixture:unit',
    generationProtocol: 'unified-diff',
    scope: { allowedFiles: scope, changedFiles: [candidatePath], violations: [] },
    files: [{
      path: candidatePath,
      before,
      after,
      diff,
      stats: { added: 1, removed: 1 },
      checks: { format: 'pass', syntax: { status: 'pass', detail: 'unit' } },
    }],
    checks: {
      candidateDiff: { status: 'pass', reasons: [] },
      static: { status: 'pass', files: [{ path: candidatePath, status: 'pass', detail: 'unit' }] },
      baselineTest: { status: 'not_run', execution: 'none', detail: 'unit' },
      behavior: { status: 'not_run', detail: 'unit' },
      projectWrite: { status: 'none', detail: 'unit' },
    },
    impact: { basis: 'current_code', status: 'not_computed', reason: 'unit' },
  };

  project.db.prepare(`
    INSERT INTO change_proposal_candidates
      (id, proposal_id, project_id, version, status, source, candidate_json, created_at)
    VALUES (?, ?, ?, 1, ?, 'fixture:unit', ?, ?)
  `).run(candidateId, proposalId, project.projectId, status, JSON.stringify(body), now);

  return {
    root,
    project,
    projectId: project.projectId,
    candidateId,
    service: createSandboxValidationService({
      db: project.db,
      projectId: project.projectId,
      root,
    }),
  };
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitForProcessExit(pid, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !isProcessAlive(pid);
}

function forceKill(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      });
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // already exited
  }
}

const RUN_OPTIONS = {
  targetedTestFiles: ['tests/sandbox/unit-targeted.test.mjs'],
  regressionTestFiles: ['tests/unit-regression.test.mjs'],
  timeoutMs: 30_000,
  env: { ...process.env, CI: '1' },
};

const AUTO_OPTIONS = {
  timeoutMs: 30_000,
  env: { ...process.env, CI: '1' },
};

test('沙箱预检：候选不是 validated 时返回 BLOCKED', async () => {
  const fixture = makeFixture({ status: 'generated' });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.error.code, 'CANDIDATE_NOT_VALIDATED');
    assert.equal(result.sandbox.copyCreated, false);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱预检：候选基线哈希与当前文件不一致时返回 BLOCKED', async () => {
  const fixture = makeFixture({ currentContent: 'export const value = 99;\n' });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.error.code, 'BASE_HASH_MISMATCH');
    assert.equal(result.sandbox.copyCreated, false);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱预检：候选路径不在提案范围内时返回 BLOCKED', async () => {
  const fixture = makeFixture({ scope: ['src/other.js'], candidatePath: 'src/tool.js' });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'BLOCKED');
    assert.equal(result.error.code, 'OUT_OF_SCOPE');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱执行：副本应用候选 Diff、定向与回归通过、原项目不变', async () => {
  const fixture = makeFixture();
  try {
    const original = readFileSync(path.join(fixture.root, 'src/tool.js'), 'utf8');

    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);

    assert.equal(
      result.status,
      'PASS',
      JSON.stringify({
        error: result.error,
        targeted: result.targetedTests,
        logs: result.logs.map((entry) => entry.content),
      }),
    );
    assert.equal(result.apply.status, 'pass');
    assert.equal(result.staticChecks.status, 'pass');
    assert.equal(result.staticChecks.source, 'sandbox_applied_copy');
    assert.equal(result.staticChecks.historical, 'pass');
    assert.equal(result.sandbox.copyBaselineMatches, true);
    assert.equal(result.sandbox.copyCleanup.status, 'pass');
    assert.equal(result.sandbox.processTreeCleanup.status, 'not_needed');
    assert.match(result.sandbox.processTreeCleanup.detail, /正常结束/);
    assert.equal(result.sandbox.isolationLevel, 'L0');
    assert.equal(result.targetedTests.status, 'pass');
    assert.equal(result.targetedTests.cases.length, 1);
    assert.equal(result.targetedTests.cases[0].status, 'pass');
    assert.equal(result.regressionTests.status, 'pass');
    assert.equal(result.originalIntegrity.unchanged, true);
    assert.equal(result.originalIntegrity.changedFiles.length, 0);
    assert.equal(readFileSync(path.join(fixture.root, 'src/tool.js'), 'utf8'), original);
    assert.equal(existsSync(result.sandbox.copyPath), false);
    assert.ok(result.limitations.some((item) => /不是安全沙箱/.test(item)));
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱执行：定向测试失败时返回 FAIL 且保留用例结果', async () => {
  const fixture = makeFixture({
    targetedBody: `import test from 'node:test';
import assert from 'node:assert/strict';

test('targeted fails on purpose', () => {
  assert.equal(1, 2);
});
`,
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.apply.status, 'pass');
    assert.equal(result.targetedTests.status, 'fail');
    assert.equal(result.targetedTests.cases[0].status, 'fail');
    assert.equal(result.regressionTests.status, 'pass');
    assert.equal(result.originalIntegrity.unchanged, true);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱回归：退出码 0 但零用例不得判 PASS', async () => {
  const fixture = makeFixture({ regressionBody: '' });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.targetedTests.status, 'pass');
    assert.equal(result.regressionTests.status, 'fail');
    assert.equal(result.regressionTests.suites[0].exitCode, 0);
    assert.equal(result.regressionTests.suites[0].testCount, 0);
    assert.equal(result.regressionTests.suites[0].failedCount, 0);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱回归：未配置回归测试时不得判 PASS', async () => {
  const fixture = makeFixture();
  try {
    const result = await fixture.service.validate(fixture.candidateId, {
      targetedTestFiles: ['tests/sandbox/unit-targeted.test.mjs'],
      regressionTestFiles: [],
      timeoutMs: 30_000,
      env: { ...process.env, CI: '1' },
    });
    assert.equal(result.targetedTests.status, 'pass');
    assert.equal(result.regressionTests.status, 'not_run');
    assert.equal(result.regressionTests.suites.length, 0);
    assert.equal(result.staticChecks.status, 'pass');
    assert.equal(result.originalIntegrity.unchanged, true);
    assert.equal(result.sandbox.copyCleanup.status, 'pass');
    assert.equal(result.status, 'INCOMPLETE');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱测试选择：优先使用提案验证命令，并用项目 scripts.test 做回归', async () => {
  const fixture = makeFixture({
    proposalBody: {
      verificationPlan: [{
        kind: 'test',
        command: 'node --test tests/sandbox/unit-targeted.test.mjs',
      }],
    },
    packageScript: 'node --test tests/unit-regression.test.mjs',
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, AUTO_OPTIONS);

    assert.equal(result.status, 'PASS', JSON.stringify({
      error: result.error,
      testSelection: result.testSelection,
      targeted: result.targetedTests,
      regression: result.regressionTests,
    }));
    assert.equal(result.testSelection.mode, 'auto');
    assert.equal(result.testSelection.targeted.source, 'proposal_verification_plan');
    assert.equal(result.testSelection.regression.source, 'project_package_test');
    assert.equal(
      result.targetedTests.command,
      'node --test tests/sandbox/unit-targeted.test.mjs',
    );
    assert.equal(result.targetedTests.testCount, 1);
    assert.equal(result.regressionTests.command, 'node --test tests/unit-regression.test.mjs');
    assert.equal(result.regressionTests.suites[0].testCount, 1);
    assert.ok(result.logs.some((entry) => entry.name === 'targeted'));
    assert.ok(result.logs.some((entry) => entry.name === 'regression'));
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱测试选择：无提案命令时使用项目 scripts.test', async () => {
  const fixture = makeFixture({
    packageScript: 'node --test tests/unit-regression.test.mjs',
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, AUTO_OPTIONS);

    assert.equal(result.status, 'PASS', JSON.stringify({
      error: result.error,
      testSelection: result.testSelection,
    }));
    assert.equal(result.testSelection.targeted.source, 'project_package_test');
    assert.equal(result.testSelection.regression.source, 'project_package_test');
    assert.equal(result.targetedTests.command, 'node --test tests/unit-regression.test.mjs');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱测试选择：无命令时发现 tests/**/*.test.mjs', async () => {
  const fixture = makeFixture();
  try {
    const result = await fixture.service.validate(fixture.candidateId, AUTO_OPTIONS);

    assert.equal(result.status, 'PASS', JSON.stringify({
      error: result.error,
      testSelection: result.testSelection,
      targeted: result.targetedTests,
      regression: result.regressionTests,
    }));
    assert.equal(result.testSelection.targeted.source, 'project_test_discovery');
    assert.equal(result.testSelection.regression.source, 'project_test_discovery');
    assert.equal(result.testSelection.discoveredTestFiles.length, 2);
    assert.equal(result.targetedTests.testCount, 2);
    assert.equal(result.regressionTests.suites.length, 2);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱测试选择：没有项目测试时 INCOMPLETE，不套用 StartNight 测试', async () => {
  const fixture = makeFixture({ writeTests: false });
  try {
    const result = await fixture.service.validate(fixture.candidateId, AUTO_OPTIONS);

    assert.equal(result.status, 'INCOMPLETE');
    assert.equal(result.error, null);
    assert.equal(result.testSelection.mode, 'auto');
    assert.equal(result.targetedTests.status, 'not_run');
    assert.equal(result.regressionTests.status, 'not_run');
    assert.match(String(result.targetedTests.detail), /未找到项目测试命令/);
    assert.equal(result.originalIntegrity.unchanged, true);
    assert.equal(result.sandbox.copyCleanup.status, 'pass');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱测试选择：提案命令失败时 FAIL 并保留命令日志', async () => {
  const fixture = makeFixture({
    proposalBody: {
      verificationPlan: [{
        kind: 'test',
        command: 'node --test tests/sandbox/unit-targeted.test.mjs',
      }],
    },
    targetedBody: `import test from 'node:test';
import assert from 'node:assert/strict';

test('targeted fails on purpose', () => {
  assert.equal(1, 2);
});
`,
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, AUTO_OPTIONS);
    const log = result.logs.find((entry) => entry.name === 'targeted');

    assert.equal(result.status, 'FAIL');
    assert.equal(result.targetedTests.status, 'fail');
    assert.equal(result.testSelection.targeted.source, 'proposal_verification_plan');
    assert.ok(log);
    assert.match(log.content, /exitCode: 1/);
    assert.match(log.content, /## stdout/);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱静态检查：副本应用后重新检查 JS，历史 pass 不放行', async () => {
  const fixture = makeFixture({ after: 'export const = ;\n' });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.apply.status, 'pass');
    assert.equal(result.staticChecks.status, 'fail');
    assert.equal(result.staticChecks.historical, 'pass');
    assert.equal(result.staticChecks.source, 'sandbox_applied_copy');
    assert.equal(result.staticChecks.files[0].status, 'fail');
    assert.equal(result.targetedTests.status, 'not_run');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱静态检查：副本应用后重新解析 JSON', async () => {
  const fixture = makeFixture({
    before: '{"a":1}\n',
    after: '{"a":\n',
    candidatePath: 'src/data.json',
    scope: ['src/data.json'],
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.staticChecks.status, 'fail');
    assert.equal(result.staticChecks.files[0].status, 'fail');
    assert.match(String(result.staticChecks.files[0].detail), /JSON|Unexpected|Expected/i);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱静态检查：TS/TSX 不适用时不声称静态检查通过', async () => {
  const fixture = makeFixture({
    candidatePath: 'src/types.ts',
    scope: ['src/types.ts'],
    before: 'export const value: number = 1;\n',
    after: 'export const value: number = 2;\n',
    targetedBody: `import test from 'node:test';
import assert from 'node:assert/strict';

test('trivial pass', () => {
  assert.ok(true);
});
`,
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.staticChecks.status, 'not_applicable');
    assert.equal(result.staticChecks.files[0].status, 'not_applicable');
    assert.match(String(result.staticChecks.detail), /不在 JS \/ JSON/);
    assert.equal(result.targetedTests.status, 'pass');
    assert.equal(result.regressionTests.status, 'pass');
    assert.equal(result.status, 'INCOMPLETE');
  } finally {
    cleanup(fixture.root);
  }
});

test(
  '沙箱超时：Windows 下 taskkill /T /F 清理测试进程及其后代',
  { skip: process.platform !== 'win32' },
  async () => {
    const workDir = mkdtempSync(path.join(os.tmpdir(), 'startnight-sbox-timeout-'));
    roots.push(workDir);
    const descendantPidFile = path.join(workDir, 'descendant.pid');
    const testPidFile = path.join(workDir, 'test.pid');
    const fixture = makeFixture({
      targetedBody: `import test from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

test('hangs with a descendant process', async () => {
  const descendant = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  writeFileSync(process.env.DESCENDANT_PID_FILE, String(descendant.pid));
  writeFileSync(process.env.TEST_PID_FILE, String(process.pid));
  await new Promise(() => {});
});
`,
    });
    let descendantPid = null;
    let testPid = null;
    try {
      const result = await fixture.service.validate(fixture.candidateId, {
        targetedTestFiles: ['tests/sandbox/unit-targeted.test.mjs'],
        regressionTestFiles: [],
        timeoutMs: 5000,
        env: {
          ...process.env,
          CI: '1',
          DESCENDANT_PID_FILE: descendantPidFile,
          TEST_PID_FILE: testPidFile,
        },
      });

      assert.equal(result.targetedTests.timedOut, true);
      assert.equal(result.targetedTests.status, 'fail');
      assert.equal(result.sandbox.processTreeCleanup.status, 'pass');
      assert.match(
        String(result.sandbox.processTreeCleanup.detail),
        /超时后已清理进程树/,
      );

      descendantPid = Number(readFileSync(descendantPidFile, 'utf8'));
      testPid = Number(readFileSync(testPidFile, 'utf8'));
      assert.ok(descendantPid > 0, '未记录后代进程 PID');
      assert.ok(testPid > 0, '未记录测试子进程 PID');
      assert.equal(
        await waitForProcessExit(descendantPid),
        true,
        `后代进程 ${descendantPid} 仍在运行`,
      );
      assert.equal(
        await waitForProcessExit(testPid),
        true,
        `测试子进程 ${testPid} 仍在运行`,
      );
      assert.equal(result.originalIntegrity.unchanged, true);
      assert.equal(result.sandbox.copyCleanup.status, 'pass');
    } finally {
      forceKill(descendantPid);
      forceKill(testPid);
      cleanup(fixture.root);
      cleanup(workDir);
    }
  },
);

test('沙箱执行：原项目在测试期间被修改时返回 FAIL', async () => {
  const fixture = makeFixture({
    targetedBody: `import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

test('targeted writes outside the copy', () => {
  if (process.env.ORIGINAL_ROOT) {
    writeFileSync(path.join(process.env.ORIGINAL_ROOT, 'tampered.txt'), 'outside');
  }
  assert.ok(true);
});
`,
  });
  try {
    const result = await fixture.service.validate(fixture.candidateId, {
      ...RUN_OPTIONS,
      env: { ...process.env, CI: '1', ORIGINAL_ROOT: fixture.root },
    });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.targetedTests.status, 'pass');
    assert.equal(result.originalIntegrity.unchanged, false);
    assert.ok(result.originalIntegrity.changedFiles.includes('tampered.txt'));
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱全量回归：npm test 通过才允许 PASS', async () => {
  const fixture = makeFixture();
  try {
    writeFileSync(
      path.join(fixture.root, 'package.json'),
      JSON.stringify({
        type: 'module',
        scripts: { test: 'node --test tests/unit-regression.test.mjs' },
      }),
      'utf8',
    );
    const result = await fixture.service.validate(fixture.candidateId, {
      fullSuite: true,
      targetedTestFiles: [],
      regressionTestFiles: [],
      timeoutMs: 30_000,
      fullSuiteTimeoutMs: 60_000,
      env: { ...process.env, CI: '1' },
    });
    assert.equal(result.status, 'PASS');
    assert.equal(result.fullSuite.status, 'pass');
    assert.equal(result.fullSuite.passCount, 1);
    assert.equal(result.targetedTests.status, 'not_run');
    assert.equal(result.originalIntegrity.unchanged, true);
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱全量回归：候选新增失败时整体 FAIL', async () => {
  const fixture = makeFixture({
    regressionBody: `import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('baseline value is 1', () => {
  const text = readFileSync(new URL('../src/tool.js', import.meta.url), 'utf8');
  assert.match(text, /value = 1/);
});
`,
  });
  try {
    writeFileSync(
      path.join(fixture.root, 'package.json'),
      JSON.stringify({
        type: 'module',
        scripts: { test: 'node --test tests/unit-regression.test.mjs' },
      }),
      'utf8',
    );
    const result = await fixture.service.validate(fixture.candidateId, {
      fullSuite: true,
      targetedTestFiles: [],
      regressionTestFiles: [],
      timeoutMs: 30_000,
      fullSuiteTimeoutMs: 60_000,
      env: { ...process.env, CI: '1' },
    });
    assert.equal(result.status, 'FAIL');
    assert.equal(result.fullSuite.status, 'fail');
    assert.equal(result.fullSuite.failCount, 1);
    assert.equal(result.error.code, 'FULL_SUITE_FAILED');
  } finally {
    cleanup(fixture.root);
  }
});

test('沙箱全量回归：失败项与基线一致时不阻断', async () => {
  const fixture = makeFixture({
    regressionBody: `import test from 'node:test';
import assert from 'node:assert/strict';

test('environment failure exists on baseline too', () => {
  assert.equal(1, 2);
});
`,
  });
  try {
    writeFileSync(
      path.join(fixture.root, 'package.json'),
      JSON.stringify({
        type: 'module',
        scripts: { test: 'node --test tests/unit-regression.test.mjs' },
      }),
      'utf8',
    );
    const result = await fixture.service.validate(fixture.candidateId, {
      fullSuite: true,
      targetedTestFiles: [],
      regressionTestFiles: [],
      timeoutMs: 30_000,
      fullSuiteTimeoutMs: 60_000,
      env: { ...process.env, CI: '1' },
    });
    assert.equal(
      result.status,
      'PASS',
      JSON.stringify({
        fullSuite: result.fullSuite,
        baselineLog: result.logs.find((entry) => entry.name === 'full-suite-baseline')?.content,
      }),
    );
    assert.equal(result.fullSuite.status, 'pass');
    assert.equal(result.fullSuite.environmental, true);
    assert.ok(result.fullSuite.baselineFailures.length >= 1);
    assert.deepEqual(result.fullSuite.newFailures, []);
  } finally {
    cleanup(fixture.root);
  }
});

test('证据写入：生成 preflight/result/report/logs 与 SHA256 清单', async () => {
  const fixture = makeFixture();
  const evidenceDir = mkdtempSync(path.join(os.tmpdir(), 'startnight-sandbox-evidence-'));
  roots.push(evidenceDir);
  try {
    const result = await fixture.service.validate(fixture.candidateId, RUN_OPTIONS);
    assert.equal(result.status, 'PASS');

    const written = writeSandboxEvidence(result, evidenceDir, {
      environment: { HEAD: 'unit-test' },
    });

    for (const name of [
      'M5_SANDBOX_PREFLIGHT.json',
      'M5_SANDBOX_RESULT.json',
      'M5_SANDBOX_REPORT.md',
      'SHA256SUMS.txt',
    ]) {
      assert.ok(existsSync(path.join(evidenceDir, name)), `缺少 ${name}`);
    }
    assert.ok(written.logFiles.length >= 2);
    const body = JSON.parse(readFileSync(path.join(evidenceDir, 'M5_SANDBOX_RESULT.json'), 'utf8'));
    assert.equal(body.status, 'PASS');
    assert.equal(body.preflight.environment.HEAD, 'unit-test');
    assert.equal(body.logFiles.length, written.logFiles.length);
    const preflight = JSON.parse(
      readFileSync(path.join(evidenceDir, 'M5_SANDBOX_PREFLIGHT.json'), 'utf8'),
    );
    assert.equal(preflight.isolationLevel, 'L0');
    assert.equal(preflight.candidateId, fixture.candidateId);
  } finally {
    cleanup(fixture.root);
    cleanup(evidenceDir);
  }
});
