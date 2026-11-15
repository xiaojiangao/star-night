#!/usr/bin/env node

/**
 * B3-NSIS-REAL-E2E driver.
 *
 * Uses a real signed NSIS setup and the independent updater runtime. Verifies
 * app files, Windows uninstall registry, shortcuts, installed signatures,
 * project database preservation and uninstall cleanup.
 *
 * Prerequisites: two signed builds created by scripts/build-signed-release.mjs.
 * Usage:
 *   node scripts/e2e-nsis.mjs --scenario success \
 *     --baseline-build .../build-final/0.1.0 \
 *     --update-build .../build-final/0.1.1 \
 *     --root .../e2e-success
 *   node scripts/e2e-nsis.mjs --scenario rollback \
 *     --baseline-build .../build-final/0.1.0 \
 *     --update-build .../build-final/bad-health-0.1.1 \
 *     --root .../e2e-rollback
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { createProjectStore } from '../src/core/project-store.js';
import { prepareUpdaterRuntime } from '../src/core/update-handoff.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';
import {
  captureWindowsInstall,
  verifyInstalledSignatures,
  verifyWindowsInstallAfterRollback,
  verifyWindowsInstallAfterUpdate,
} from '../src/core/windows-install.js';
import { readApplicationVersion } from '../src/core/application-backup.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (key.startsWith('--')) args.set(key.slice(2), process.argv[i + 1]);
}
const scenario = args.get('scenario');
const baselineBuild = path.resolve(args.get('baseline-build'));
const updateBuild = path.resolve(args.get('update-build'));
const root = path.resolve(args.get('root'));
const baselineVersion = args.get('baseline-version') || '0.1.0';
const updateVersion = args.get('update-version') || '0.1.1';
const trustedThumbprint = '796A6788B504519270B1D980F6616C53320395B9';
const reset = args.has('reset');
const skipUninstall = args.has('skip-uninstall');
if (!scenario || !['success', 'rollback'].includes(scenario) || !args.get('root')) {
  console.error('用法：node scripts/e2e-nsis.mjs --scenario success|rollback --baseline-build <dir> --update-build <dir> --root <dir>');
  process.exit(2);
}
mkdirSync(root, { recursive: true });
const installDir = path.join(root, 'install', 'StartNight');
const projectRoot = path.join(root, 'project');
const homeDir = path.join(root, 'home');
const updaterDir = path.join(root, 'updater');
const jobDir = path.join(root, 'job');
const summaryFile = path.join(root, 'SUMMARY.json');
const summary = {
  schemaVersion: 1,
  scenario,
  startedAt: new Date().toISOString(),
  paths: { installDir, projectRoot, homeDir, updaterDir, jobDir },
  status: 'RUNNING',
  checks: {},
};

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function setupPath(buildDir, version) {
  return path.join(buildDir, `StartNight-${version}-setup.exe`);
}

function runPowerShell(script, env = {}) {
  return execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, ...env },
    timeout: 300_000,
  }).trim();
}

function uninstall({ quietUninstallString }) {
  const match = quietUninstallString.match(/^"([^"]+)"\s*(.*)$/);
  if (!match) throw new Error(`无法解析 QuietUninstallString：${quietUninstallString}`);
  const exe = match[1];
  const extra = match[2].trim();
  const command = `$argList=@($env:SN_ARGS -split ' ' | Where-Object { $_ }); $p=Start-Process -FilePath $env:SN_UNINSTALLER -ArgumentList $argList -Wait -PassThru; $p.ExitCode`;
  const result = Number(runPowerShell(command, {
    SN_UNINSTALLER: exe,
    SN_ARGS: extra,
  }));
  return { exitCode: result, executable: exe, arguments: extra };
}

function verifyUninstalled() {
  const result = JSON.parse(runPowerShell(`
$installDir=$env:SN_INSTALL_DIR
$keyFound=$false
Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | ForEach-Object {
  $p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  if($p -and ([string]$p.DisplayIcon).StartsWith($installDir)) { $keyFound=$true }
}
$shortcuts=@(
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\StartNight.lnk'),
  (Join-Path $env:USERPROFILE 'Desktop\\StartNight.lnk')
)
[pscustomobject]@{
  installDirExists=(Test-Path $installDir)
  registryKeyExists=$keyFound
  shortcutsExist=@($shortcuts | Where-Object { Test-Path $_ }).Count
} | ConvertTo-Json -Compress
`, { SN_INSTALL_DIR: installDir }));
  return result;
}

function verifyProjectMarker() {
  const projects = createProjectStore();
  try {
    const project = projects.acquire(projectRoot);
    const row = project.db.prepare('SELECT value FROM e2e_marker LIMIT 1').get();
    return row?.value ?? null;
  } finally {
    projects.closeAll();
  }
}

function writeSummary() {
  writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
}

try {
  if (!existsSync(baselineBuild)) throw new Error(`缺少 baseline build：${baselineBuild}`);
  if (!existsSync(updateBuild)) throw new Error(`缺少 update build：${updateBuild}`);
  summary.builds = {
    baseline: {
      dir: baselineBuild,
      build: JSON.parse(readFileSync(path.join(baselineBuild, 'BUILD.json'), 'utf8')),
    },
    update: {
      dir: updateBuild,
      build: JSON.parse(readFileSync(path.join(updateBuild, 'BUILD.json'), 'utf8')),
    },
  };
  for (const [label, file, expected] of [
    ['baseline setup', setupPath(baselineBuild, baselineVersion), summary.builds.baseline.build.artifacts[`StartNight-${baselineVersion}-setup.exe`]?.sha256],
    ['update setup', setupPath(updateBuild, updateVersion), summary.builds.update.build.artifacts[`StartNight-${updateVersion}-setup.exe`]?.sha256],
  ]) {
    if (!existsSync(file)) throw new Error(`缺少 ${label}：${file}`);
    const actual = sha256(file);
    if (expected && actual !== expected) throw new Error(`${label} hash 与 BUILD.json 不一致。`);
    summary.checks[label] = { file, bytes: statSync(file).size, sha256: actual };
  }

  if (existsSync(installDir)) {
    if (!reset) throw new Error(`安装目录已存在且未指定 --reset，保留现场：${installDir}`);
    const uninstaller = path.join(installDir, 'Uninstall StartNight.exe');
    if (!existsSync(uninstaller)) throw new Error('--reset 但找不到卸载程序，拒绝删除目录。');
    const beforeReset = captureWindowsInstall({ installDir });
    const quiet = beforeReset.values.find((entry) => entry.name === 'QuietUninstallString')?.value;
    if (!quiet) throw new Error('--reset 但注册表没有 QuietUninstallString。');
    summary.checks.resetUninstall = uninstall({ quietUninstallString: quiet });
    const afterReset = verifyUninstalled();
    if (afterReset.installDirExists || afterReset.registryKeyExists) {
      throw new Error(`重置未清理干净：${JSON.stringify(afterReset)}`);
    }
  }

  summary.checks.baselineInstall = (() => {
    const setup = setupPath(baselineBuild, baselineVersion);
    const command = `$p=Start-Process -FilePath $env:SN_SETUP -ArgumentList '/S',('/D='+$env:SN_INSTALL_DIR) -Wait -PassThru; $p.ExitCode`;
    const exitCode = Number(runPowerShell(command, { SN_SETUP: setup, SN_INSTALL_DIR: installDir }));
    if (exitCode !== 0) throw new Error(`0.1.0 安装失败，退出码 ${exitCode}`);
    return { exitCode, setup };
  })();
  if (readApplicationVersion(installDir) !== baselineVersion) {
    throw new Error(`安装后版本不是 ${baselineVersion}：${readApplicationVersion(installDir)}`);
  }
  summary.baseline = {
    version: readApplicationVersion(installDir),
    windows: captureWindowsInstall({ installDir }),
    signatures: verifyInstalledSignatures({ installDir, trustedThumbprints: [trustedThumbprint] }),
  };
  summary.baseline.windowsSha256 = createHash('sha256')
    .update(JSON.stringify(summary.baseline.windows)).digest('hex');

  mkdirSync(projectRoot, { recursive: true });
  const projects = createProjectStore();
  try {
    const project = projects.acquire(projectRoot);
    project.db.exec('CREATE TABLE IF NOT EXISTS e2e_marker (value TEXT)');
    project.db.prepare('INSERT INTO e2e_marker (value) VALUES (?)').run(`${scenario}-user-data`);
  } finally {
    projects.closeAll();
  }
  mkdirSync(updaterDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  const jobResult = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'create-update-job.mjs'),
    '--build-dir', updateBuild,
    '--version', updateVersion,
    '--from-version', baselineVersion,
    '--install-dir', installDir,
    '--updater-dir', updaterDir,
    '--project-root', projectRoot,
    '--output-dir', jobDir,
    '--sequence', scenario === 'success' ? '2' : '3',
    '--trusted-thumbprint', trustedThumbprint,
  ], { encoding: 'utf8', cwd: repoRoot });
  if (jobResult.status !== 0) {
    throw new Error(`创建更新任务失败：${jobResult.stderr || jobResult.stdout}`);
  }
  summary.job = JSON.parse(jobResult.stdout.slice(jobResult.stdout.indexOf('{')));

  const runtime = prepareUpdaterRuntime({
    execPath: path.join(installDir, 'StartNight.exe'),
    sourceRoot: path.join(installDir, 'resources', 'app'),
    updaterDir,
  });
  const updaterLog = path.join(root, 'updater-run.log');
  const updater = spawnSync(runtime.runtimeExe, [
    runtime.updaterScript,
    '--job', path.join(jobDir, 'job.json'),
  ], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ASAR: '1',
      STARTNIGHT_HOME: homeDir,
    },
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    windowsHide: true,
  });
  writeFileSync(updaterLog, `${updater.stdout || ''}${updater.stderr || ''}`);
  summary.checks.updater = {
    exitCode: updater.status,
    signal: updater.signal,
    stdout: updater.stdout?.trim() ?? '',
    stderr: updater.stderr?.trim() ?? '',
    log: updaterLog,
  };

  const resultFile = path.join(updaterDir, 'updater-result.json');
  if (!existsSync(resultFile)) throw new Error('Updater 没有写出 updater-result.json');
  summary.result = JSON.parse(readFileSync(resultFile, 'utf8'));
  const transactionDir = path.join(updaterDir, 'transactions', summary.result.transactionId);
  summary.transaction = {
    dir: transactionDir,
    journal: JSON.parse(readFileSync(path.join(transactionDir, 'transaction.json'), 'utf8')),
  };
  if (summary.result.committed !== (scenario === 'success')) {
    throw new Error(`Updater 结果与场景不符：${JSON.stringify(summary.result)}`);
  }
  if (scenario === 'rollback' && !summary.result.rolledBack) {
    throw new Error(`回滚未成功：${JSON.stringify(summary.result)}`);
  }

  const expectedVersion = scenario === 'success' ? updateVersion : baselineVersion;
  summary.afterUpdate = {
    version: readApplicationVersion(installDir),
    windows: captureWindowsInstall({ installDir }),
    signatures: verifyInstalledSignatures({ installDir, trustedThumbprints: [trustedThumbprint] }),
    marker: verifyProjectMarker(),
  };
  if (summary.afterUpdate.version !== expectedVersion) {
    throw new Error(`更新后版本 ${summary.afterUpdate.version}，预期 ${expectedVersion}`);
  }
  if (summary.afterUpdate.marker !== `${scenario}-user-data`) {
    throw new Error(`用户数据库标记丢失：${summary.afterUpdate.marker}`);
  }
  if (scenario === 'success') {
    verifyWindowsInstallAfterUpdate({
      installDir,
      expectedVersion: updateVersion,
      trustedThumbprints: [trustedThumbprint],
    });
  } else {
    const store = createUpdateTransactionStore({ baseDir: updaterDir });
    verifyWindowsInstallAfterRollback({
      store,
      transactionId: summary.result.transactionId,
      installDir,
      trustedThumbprints: [trustedThumbprint],
    });
  }

  if (!skipUninstall) {
    const quiet = summary.afterUpdate.windows.values.find((entry) => entry.name === 'QuietUninstallString')?.value;
    if (!quiet) throw new Error('更新后注册表没有 QuietUninstallString。');
    summary.checks.uninstall = uninstall({ quietUninstallString: quiet });
    summary.afterUninstall = verifyUninstalled();
    if (summary.afterUninstall.installDirExists
      || summary.afterUninstall.registryKeyExists
      || summary.afterUninstall.shortcutsExist !== 0) {
      throw new Error(`卸载清理不完整：${JSON.stringify(summary.afterUninstall)}`);
    }
  }
  summary.status = 'PASS';
} catch (error) {
  summary.status = 'FAIL';
  summary.error = { message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  writeSummary();
  console.log(JSON.stringify({
    status: summary.status,
    scenario,
    root,
    error: summary.error?.message ?? null,
    checks: summary.checks,
    baselineVersion: summary.baseline?.version,
    afterVersion: summary.afterUpdate?.version,
    afterUninstall: summary.afterUninstall,
  }, null, 2));
}
