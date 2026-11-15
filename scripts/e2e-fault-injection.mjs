#!/usr/bin/env node

/**
 * Repeatable B3 fault-injection cases against real signed NSIS installs.
 *
 * Cases:
 *   installer-kill        kill setup.exe mid-install -> rollback old app + metadata
 *   updater-kill-install  kill updater+setup in INSTALLING -> --recover -> commit/rollback
 *   updater-kill-health   kill updater+health app in HEALTH_CHECK -> --recover -> commit
 *   updater-kill-rollback kill updater in ROLLING_BACK -> --recover -> rollback
 *   uninstaller-guard     fake uninstaller process -> updater refuses to start
 *   permission-denied     deny writes on install dir -> updater fails before replacement
 *
 * Usage:
 *   node scripts/e2e-fault-injection.mjs --case installer-kill \
 *     --baseline-build ... --update-build ... --bad-build ... --root ...
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { readApplicationVersion } from '../src/core/application-backup.js';
import { createProjectStore } from '../src/core/project-store.js';
import { prepareUpdaterRuntime } from '../src/core/update-handoff.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';
import {
  captureWindowsInstall,
  verifyInstalledSignatures,
  verifyWindowsInstallAfterRollback,
} from '../src/core/windows-install.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (key.startsWith('--')) args.set(key.slice(2), process.argv[i + 1]);
}
const caseName = args.get('case');
const baselineBuild = path.resolve(args.get('baseline-build'));
const updateBuild = path.resolve(args.get('update-build'));
const badBuild = args.get('bad-build') ? path.resolve(args.get('bad-build')) : null;
const root = path.resolve(args.get('root'));
const baselineVersion = args.get('baseline-version') || '0.1.0';
const updateVersion = args.get('update-version') || '0.1.1';
const thumbprint = '796A6788B504519270B1D980F6616C53320395B9';
const installDir = path.join(root, 'install', 'StartNight');
const projectRoot = path.join(root, 'project');
const homeDir = path.join(root, 'home');
const updaterDir = path.join(root, 'updater');
const jobDir = path.join(root, 'job');
const summaryFile = path.join(root, 'SUMMARY.json');
const summary = {
  schemaVersion: 1,
  case: caseName,
  startedAt: new Date().toISOString(),
  paths: { installDir, projectRoot, homeDir, updaterDir, jobDir },
  status: 'RUNNING',
  steps: [],
};

function note(step, value = true) {
  summary.steps.push({ at: new Date().toISOString(), step, value });
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function runPS(script, env = {}, timeout = 300_000) {
  return execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, ...env }, timeout,
  }).trim();
}

function setupPath(build, version) {
  return path.join(build, `StartNight-${version}-setup.exe`);
}

function uninstallIfPresent() {
  if (!existsSync(installDir)) return null;
  let quiet = null;
  try {
    const snapshot = captureWindowsInstall({ installDir });
    quiet = snapshot.values.find((entry) => entry.name === 'QuietUninstallString')?.value;
  } catch {
    quiet = null;
  }
  if (!quiet) {
    const uninstaller = path.join(installDir, 'Uninstall StartNight.exe');
    if (existsSync(uninstaller)) quiet = `"${uninstaller}" /currentuser /S`;
  }
  if (!quiet) throw new Error(`无法安全重置安装目录：${installDir}`);
  const match = quiet.match(/^"([^"]+)"\s*(.*)$/);
  if (!match) throw new Error(`无法解析 QuietUninstallString：${quiet}`);
  const exitCode = Number(runPS(
    `$args=@($env:SN_ARGS -split ' ' | Where-Object { $_ }); $p=Start-Process -FilePath $env:SN_EXE -ArgumentList $args -Wait -PassThru; $p.ExitCode`,
    { SN_EXE: match[1], SN_ARGS: match[2].trim() },
  ));
  note('resetUninstall', { exitCode, executable: match[1] });
  if (existsSync(installDir)) throw new Error('重置后安装目录仍存在。');
  return exitCode;
}

function installBaseline() {
  const setup = setupPath(baselineBuild, baselineVersion);
  const exitCode = Number(runPS(
    `$p=Start-Process -FilePath $env:SN_SETUP -ArgumentList '/S',('/D='+$env:SN_INSTALL_DIR) -Wait -PassThru; $p.ExitCode`,
    { SN_SETUP: setup, SN_INSTALL_DIR: installDir },
  ));
  note('installBaseline', { exitCode, setup });
  if (exitCode !== 0 || readApplicationVersion(installDir) !== baselineVersion) {
    throw new Error(`baseline 安装失败：exit=${exitCode}`);
  }
  return captureWindowsInstall({ installDir });
}

function createJob(build, version, sequence) {
  mkdirSync(updaterDir, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(jobDir, { recursive: true });
  const projects = createProjectStore();
  try {
    const project = projects.acquire(projectRoot);
    project.db.exec('CREATE TABLE IF NOT EXISTS e2e_marker (value TEXT)');
    project.db.prepare('INSERT INTO e2e_marker (value) VALUES (?)').run(`${caseName}-user-data`);
  } finally {
    projects.closeAll();
  }
  const result = spawnSync(process.execPath, [
    path.join(repoRoot, 'scripts', 'create-update-job.mjs'),
    '--build-dir', build,
    '--version', version,
    '--from-version', baselineVersion,
    '--install-dir', installDir,
    '--updater-dir', updaterDir,
    '--project-root', projectRoot,
    '--output-dir', jobDir,
    '--sequence', String(sequence),
    '--trusted-thumbprint', thumbprint,
  ], { cwd: repoRoot, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`create-update-job 失败：${result.stderr || result.stdout}`);
  note('createJob', { build, version, sequence });
  return path.join(jobDir, 'job.json');
}

function runtime() {
  return prepareUpdaterRuntime({
    execPath: path.join(installDir, 'StartNight.exe'),
    sourceRoot: path.join(installDir, 'resources', 'app'),
    updaterDir,
  });
}

function updaterEnv() {
  return {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ASAR: '1',
    STARTNIGHT_HOME: homeDir,
  };
}

function spawnUpdater(rt, jobFile, extraArgs = []) {
  const child = spawn(rt.runtimeExe, [rt.updaterScript, '--job', jobFile, ...extraArgs], {
    env: updaterEnv(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  return { child, output };
}

async function waitForExit(child) {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve) => child.once('exit', resolve));
}

function journalState() {
  const directory = path.join(updaterDir, 'transactions');
  if (!existsSync(directory)) return null;
  for (const id of readdirSync(directory)) {
    const file = path.join(directory, id, 'transaction.json');
    if (!existsSync(file)) continue;
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
  }
  return null;
}

async function waitForJournalPhase(names, timeoutMs = 120_000) {
  const wanted = new Set(names);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const journal = journalState();
    if (journal && wanted.has(journal.phase)) return journal;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待事务阶段超时：${names.join(',')}`);
}

function taskkill(image) {
  try {
    execFileSync('taskkill', ['/IM', image, '/F'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function killUpdaterAnd(image) {
  const killedInstaller = taskkill(image);
  return killedInstaller;
}

function recover(rt, jobFile) {
  const result = spawnSync(rt.runtimeExe, [
    rt.updaterScript, '--job', jobFile, '--recover',
  ], {
    env: updaterEnv(),
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
    windowsHide: true,
  });
  writeFileSync(path.join(root, 'recover.log'), `${result.stdout || ''}${result.stderr || ''}`);
  return {
    exitCode: result.status,
    stdout: result.stdout?.trim() ?? '',
    stderr: result.stderr?.trim() ?? '',
  };
}

function readUpdaterResult() {
  const file = path.join(updaterDir, 'updater-result.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function projectMarker() {
  const projects = createProjectStore();
  try {
    const project = projects.acquire(projectRoot);
    return project.db.prepare('SELECT value FROM e2e_marker LIMIT 1').get()?.value ?? null;
  } finally {
    projects.closeAll();
  }
}

function assertRegistryVersion(version) {
  const windows = captureWindowsInstall({ installDir });
  const values = Object.fromEntries(windows.values.map((entry) => [entry.name, entry.value]));
  if (values.DisplayVersion !== version || !String(values.DisplayName).includes(version)) {
    throw new Error(`注册表版本错误：${values.DisplayName} / ${values.DisplayVersion}`);
  }
  verifyInstalledSignatures({ installDir, trustedThumbprints: [thumbprint] });
  return windows;
}

function copyTransactionEvidence() {
  const journal = journalState();
  if (!journal) return null;
  const source = path.join(updaterDir, 'transactions', journal.id);
  for (const file of ['transaction.json', 'manifest.json', 'backup.sha256', 'windows-install-before.json', 'updater.log']) {
    const from = path.join(source, file);
    if (existsSync(from)) {
      const to = path.join(root, file);
      if (!existsSync(to)) copyFileSync(from, to);
    }
  }
  return { id: journal.id, phase: journal.phase };
}

async function runCrashCase() {
  uninstallIfPresent();
  const baselineWindows = installBaseline();
  const good = caseName !== 'updater-kill-rollback';
  const jobFile = createJob(good ? updateBuild : badBuild, updateVersion, good ? 20 : 21);
  const rt = runtime();
  const { child, output } = spawnUpdater(rt, jobFile);
  let journal;
  if (caseName === 'installer-kill') {
    for (let i = 0; i < 1200; i += 1) {
      if (taskkill(`StartNight-${updateVersion}-setup.exe`)) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (child.exitCode !== null) break;
    }
    journal = journalState();
  } else {
    const phaseMap = {
      'updater-kill-install': ['INSTALLING'],
      'updater-kill-health': ['HEALTH_CHECK'],
      'updater-kill-rollback': ['ROLLING_BACK'],
    };
    try {
      journal = await waitForJournalPhase(phaseMap[caseName]);
    } catch (error) {
      child.kill();
      taskkill(`StartNight-${updateVersion}-setup.exe`);
      taskkill('StartNight.exe');
      throw error;
    }
    child.kill();
    if (caseName === 'updater-kill-install') taskkill(`StartNight-${updateVersion}-setup.exe`);
    if (caseName === 'updater-kill-health') taskkill('StartNight.exe');
  }
  const exitCode = await waitForExit(child);
  writeFileSync(path.join(root, 'kill.log'), `${output.stdout}${output.stderr}`);
  note('killed', { phase: journal?.phase ?? null, exitCode });
  if (caseName === 'installer-kill') {
    const result = await waitForExit(child);
    note('installerKillResult', result);
    const final = journalState();
    if (final?.phase !== 'ROLLBACK_VERIFIED') throw new Error(`安装器强杀未回滚：${final?.phase}`);
    if (readApplicationVersion(installDir) !== baselineVersion) throw new Error('安装器强杀后版本错误');
    assertRegistryVersion(baselineVersion);
  } else {
    const recovered = recover(rt, jobFile);
    note('recover', recovered);
    const result = readUpdaterResult();
    if (!result) throw new Error('恢复后缺少 updater-result.json');
    const expected = caseName === 'updater-kill-rollback' ? 'ROLLBACK_VERIFIED' : 'COMMITTED';
    if (result.phase !== expected) {
      throw new Error(`恢复阶段 ${result.phase}，预期 ${expected}`);
    }
    const version = expected === 'COMMITTED' ? updateVersion : baselineVersion;
    if (readApplicationVersion(installDir) !== version) throw new Error(`恢复后版本错误：${readApplicationVersion(installDir)}`);
    assertRegistryVersion(version);
    if (projectMarker() !== `${caseName}-user-data`) throw new Error('恢复后用户数据库标记丢失');
    if (caseName === 'updater-kill-rollback') {
      const store = createUpdateTransactionStore({ baseDir: updaterDir });
      verifyWindowsInstallAfterRollback({
        store,
        transactionId: result.transactionId,
        installDir,
        trustedThumbprints: [thumbprint],
      });
    }
  }
  summary.baselineWindows = baselineWindows;
  summary.finalWindows = captureWindowsInstall({ installDir });
  summary.transaction = copyTransactionEvidence();
  summary.updaterResult = readUpdaterResult();
}

async function runUninstallerGuard() {
  uninstallIfPresent();
  installBaseline();
  const jobFile = createJob(updateBuild, updateVersion, 22);
  const rt = runtime();
  const realUninstaller = path.join(installDir, 'Uninstall StartNight.exe');
  const backup = `${realUninstaller}.real`;
  renameSync(realUninstaller, backup);
  copyFileSync('C:\\Windows\\System32\\ping.exe', realUninstaller);
  let journal = null;
  try {
    const fake = spawn(realUninstaller, ['-n', '60', '127.0.0.1'], {
      windowsHide: true, stdio: 'ignore',
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    note('fakeUninstaller', { pid: fake.pid });
    const result = spawnSync(rt.runtimeExe, [rt.updaterScript, '--job', jobFile], {
      env: updaterEnv(), encoding: 'utf8', timeout: 120_000, windowsHide: true,
    });
    writeFileSync(path.join(root, 'guard.log'), `${result.stdout || ''}${result.stderr || ''}`);
    fake.kill();
    fake.unref();
    journal = journalState();
  } finally {
    taskkill('Uninstall StartNight.exe');
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (existsSync(realUninstaller)) rmSync(realUninstaller, { force: true });
    if (existsSync(backup)) renameSync(backup, realUninstaller);
  }
  if (journal?.error?.code !== 'UNINSTALL_IN_PROGRESS') {
    throw new Error(`未拒绝并发卸载：${JSON.stringify(journal?.error)}`);
  }
  if (readApplicationVersion(installDir) !== baselineVersion) throw new Error('并发卸载测试修改了应用版本');
  assertRegistryVersion(baselineVersion);
  summary.transaction = copyTransactionEvidence();
}

async function runPermissionDenied() {
  uninstallIfPresent();
  installBaseline();
  const jobFile = createJob(updateBuild, updateVersion, 23);
  const rt = runtime();
  runPS(`icacls $env:SN_INSTALL_DIR /deny 'Everyone:(OI)(CI)W' | Out-Null`, { SN_INSTALL_DIR: installDir });
  let permissionResult;
  try {
    const result = spawnSync(rt.runtimeExe, [rt.updaterScript, '--job', jobFile], {
      env: updaterEnv(), encoding: 'utf8', timeout: 300_000, windowsHide: true,
    });
    writeFileSync(path.join(root, 'permission.log'), `${result.stdout || ''}${result.stderr || ''}`);
    permissionResult = { exitCode: result.status, journal: journalState() };
  } finally {
    runPS(`icacls $env:SN_INSTALL_DIR /remove:d Everyone | Out-Null`, { SN_INSTALL_DIR: installDir });
  }
  if (permissionResult.journal?.phase !== 'FAILED') {
    throw new Error(`权限不足未显式失败：${permissionResult.journal?.phase}`);
  }
  if (readApplicationVersion(installDir) !== baselineVersion) throw new Error('权限不足测试修改了应用');
  assertRegistryVersion(baselineVersion);
  summary.transaction = copyTransactionEvidence();
  note('permissionDenied', permissionResult);
}

try {
  if (!caseName || !args.get('root')) {
    throw new Error('缺少 --case 或 --root');
  }
  mkdirSync(root, { recursive: true });
  if (!existsSync(path.join(baselineBuild, 'BUILD.json'))) throw new Error('baseline build 缺少 BUILD.json');
  if (!['uninstaller-guard', 'permission-denied'].includes(caseName) && !badBuild) {
    // good-only cases still use updateBuild
  }
  if (['installer-kill', 'updater-kill-install', 'updater-kill-health', 'updater-kill-rollback'].includes(caseName)) {
    await runCrashCase();
  } else if (caseName === 'uninstaller-guard') {
    await runUninstallerGuard();
  } else if (caseName === 'permission-denied') {
    await runPermissionDenied();
  } else {
    throw new Error(`未知 case：${caseName}`);
  }
  summary.status = 'PASS';
} catch (error) {
  summary.status = 'FAIL';
  summary.error = { message: error.message, stack: error.stack };
  process.exitCode = 1;
} finally {
  summary.finishedAt = new Date().toISOString();
  writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({
    case: caseName,
    status: summary.status,
    root,
    error: summary.error?.message ?? null,
    steps: summary.steps,
    transaction: summary.transaction,
    updaterResult: summary.updaterResult,
  }, null, 2));
}
