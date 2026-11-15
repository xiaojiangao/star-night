import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  normalizeThumbprint,
  inspectWindowsSignature,
} from './update-verifier.js';
import { hashFileSync } from './update-transaction.js';

export class WindowsInstallError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WindowsInstallError';
    this.code = code;
  }
}

const CAPTURE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$installDir = $env:SN_INSTALL_DIR
$uninstallRoot = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
$found = @()
if (Test-Path $uninstallRoot) {
  foreach ($item in Get-ChildItem $uninstallRoot) {
    $props = Get-ItemProperty $item.PSPath -ErrorAction SilentlyContinue
    if (-not $props) { continue }
    $display = [string]$props.DisplayName
    $icon = [string]$props.DisplayIcon
    $uninstall = [string]$props.UninstallString
    if ($display -like '*StartNight*' -and (($icon -like "$installDir*") -or ($uninstall -like "*$installDir*"))) {
      $found += $item
    }
  }
}
if ($found.Count -ne 1) { throw "Expected one StartNight uninstall key for $installDir, found $($found.Count)" }
$key = Get-Item $found[0].PSPath
$values = @()
foreach ($name in $key.GetValueNames()) {
  $kind = $key.GetValueKind($name).ToString()
  $value = $key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $binary = $false
  if ($value -is [byte[]]) {
    $value = [Convert]::ToBase64String($value)
    $binary = $true
  }
  $values += [pscustomobject]@{ name = $name; kind = $kind; value = $value; binary = $binary }
}
$defaultExists = $false
$defaultKind = 'String'
$defaultValue = $null
$defaultBinary = $false
try {
  $defaultKind = $key.GetValueKind('').ToString()
  $defaultValue = $key.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $defaultExists = $true
  if ($defaultValue -is [byte[]]) { $defaultValue = [Convert]::ToBase64String($defaultValue); $defaultBinary = $true }
} catch {
  $defaultExists = $false
}

$shortcuts = @()
$shortcutPaths = @(
  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\StartNight.lnk'),
  (Join-Path $env:USERPROFILE 'Desktop\\StartNight.lnk')
)
$startMenu = Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'
if (Test-Path $startMenu) {
  $shortcutPaths += @(Get-ChildItem $startMenu -Recurse -Filter 'StartNight*.lnk' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
}
$shell = New-Object -ComObject WScript.Shell
foreach ($file in ($shortcutPaths | Select-Object -Unique)) {
  if (Test-Path $file) {
    $link = $shell.CreateShortcut($file)
    $shortcuts += [pscustomobject]@{
      path = $file
      exists = $true
      targetPath = $link.TargetPath
      arguments = $link.Arguments
      workingDirectory = $link.WorkingDirectory
      iconLocation = $link.IconLocation
    }
  } else {
    $shortcuts += [pscustomobject]@{
      path = $file
      exists = $false
      targetPath = $null
      arguments = $null
      workingDirectory = $null
      iconLocation = $null
    }
  }
}
$result = [pscustomobject]@{
  schemaVersion = 1
  installDir = $installDir
  registryKey = $key.Name
  defaultValue = [pscustomobject]@{ exists = $defaultExists; kind = $defaultKind; value = $defaultValue; binary = $defaultBinary }
  values = $values
  shortcuts = $shortcuts
  capturedAt = (Get-Date).ToString('o')
}
$json = $result | ConvertTo-Json -Depth 10 -Compress
[System.IO.File]::WriteAllText($env:SN_OUTPUT_FILE, $json, (New-Object System.Text.UTF8Encoding($false)))
`;

const RESTORE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$snapshotText = [System.IO.File]::ReadAllText($env:SN_SNAPSHOT_FILE, [System.Text.Encoding]::UTF8)
$snapshot = $snapshotText | ConvertFrom-Json
$keyPath = [string]$snapshot.registryKey
$expectedPrefix = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\'
if (-not $keyPath.StartsWith($expectedPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to restore unexpected registry key: $keyPath"
}
$subKey = $keyPath.Substring('HKEY_CURRENT_USER\\'.Length)
$root = [Microsoft.Win32.Registry]::CurrentUser
$key = $root.OpenSubKey($subKey, $true)
if ($null -eq $key) { $key = $root.CreateSubKey($subKey) }
$wanted = @{}
foreach ($v in $snapshot.values) { $wanted[[string]$v.name] = $v }
foreach ($name in @($key.GetValueNames())) {
  if (-not $wanted.ContainsKey([string]$name)) {
    $key.DeleteValue([string]$name, $false)
  }
}
foreach ($v in $snapshot.values) {
  $kind = [Microsoft.Win32.RegistryValueKind]::$($v.kind)
  $value = $v.value
  if ($v.binary) { $value = [Convert]::FromBase64String([string]$v.value) }
  elseif ($kind -eq [Microsoft.Win32.RegistryValueKind]::DWord) { $value = [int]$value }
  elseif ($kind -eq [Microsoft.Win32.RegistryValueKind]::QWord) { $value = [long]$value }
  elseif ($kind -eq [Microsoft.Win32.RegistryValueKind]::MultiString) { $value = @($value) }
  elseif ($kind -in @([Microsoft.Win32.RegistryValueKind]::String, [Microsoft.Win32.RegistryValueKind]::ExpandString)) { $value = [string]$value }
  $key.SetValue([string]$v.name, $value, $kind)
}
if ($snapshot.defaultValue.exists) {
  $defaultKind = [Microsoft.Win32.RegistryValueKind]::$($snapshot.defaultValue.kind)
  $defaultValue = $snapshot.defaultValue.value
  if ($snapshot.defaultValue.binary) { $defaultValue = [Convert]::FromBase64String([string]$defaultValue) }
  elseif ($defaultKind -eq [Microsoft.Win32.RegistryValueKind]::DWord) { $defaultValue = [int]$defaultValue }
  elseif ($defaultKind -eq [Microsoft.Win32.RegistryValueKind]::QWord) { $defaultValue = [long]$defaultValue }
  elseif ($defaultKind -in @([Microsoft.Win32.RegistryValueKind]::String, [Microsoft.Win32.RegistryValueKind]::ExpandString)) { $defaultValue = [string]$defaultValue }
  $key.SetValue('', $defaultValue, $defaultKind)
} else {
  try { $key.DeleteValue('', $false) } catch { }
}
$key.Close()

$shell = New-Object -ComObject WScript.Shell
foreach ($entry in $snapshot.shortcuts) {
  $file = [string]$entry.path
  if (-not $entry.exists) {
    if (Test-Path $file) { Remove-Item -LiteralPath $file -Force }
    continue
  }
  $parent = Split-Path -Parent $file
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  $link = $shell.CreateShortcut($file)
  $link.TargetPath = [string]$entry.targetPath
  $link.Arguments = if ($null -eq $entry.arguments) { '' } else { [string]$entry.arguments }
  $link.WorkingDirectory = if ($null -eq $entry.workingDirectory) { '' } else { [string]$entry.workingDirectory }
  $link.IconLocation = if ($null -eq $entry.iconLocation) { '' } else { [string]$entry.iconLocation }
  $link.Save()
}
$result = [pscustomobject]@{ restored = $true; registryKey = $snapshot.registryKey; shortcuts = $snapshot.shortcuts.Count } | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText($env:SN_OUTPUT_FILE, $result, (New-Object System.Text.UTF8Encoding($false)))
`;

function runPowerShell(script, env, label) {
  const outputFile = path.join(os.tmpdir(), `startnight-windows-install-${randomUUID()}.json`);
  try {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...env, SN_OUTPUT_FILE: outputFile },
      timeout: 60_000,
    });
    return readFileSync(outputFile, 'utf8').trim();
  } catch (error) {
    throw new WindowsInstallError(
      'WINDOWS_METADATA_FAILED',
      `${label}失败：${error.stderr?.toString().trim() || error.message}`,
    );
  } finally {
    try { rmSync(outputFile, { force: true }); } catch { /* ignore */ }
  }
}

function normalizeValues(values = []) {
  return Object.fromEntries(values
    .map((entry) => [entry.name, {
      kind: entry.kind,
      value: entry.binary ? entry.value : String(entry.value ?? ''),
      binary: Boolean(entry.binary),
    }])
    .sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeShortcuts(shortcuts = []) {
  return Object.fromEntries(shortcuts
    .map((entry) => [entry.path.toLowerCase(), {
      exists: Boolean(entry.exists),
      targetPath: entry.targetPath ?? null,
      arguments: entry.arguments ?? null,
      workingDirectory: entry.workingDirectory ?? null,
      iconLocation: entry.iconLocation ?? null,
    }])
    .sort(([a], [b]) => a.localeCompare(b)));
}

export function verifyInstalledSignatures({
  installDir,
  trustedThumbprints,
  inspectSignature = inspectWindowsSignature,
} = {}) {
  if (!Array.isArray(trustedThumbprints) || !trustedThumbprints.length) {
    throw new WindowsInstallError('TRUST_NOT_CONFIGURED', '缺少受信任发布者指纹。');
  }
  const files = ['StartNight.exe', 'Uninstall StartNight.exe']
    .map((name) => path.join(installDir, name))
    .filter((file) => existsSync(file));
  if (!files.some((file) => path.basename(file) === 'StartNight.exe')) {
    throw new WindowsInstallError('APP_EXE_MISSING', '安装目录缺少 StartNight.exe。');
  }
  const trusted = new Set(trustedThumbprints.map(normalizeThumbprint).filter(Boolean));
  return files.map((file) => {
    const signature = inspectSignature(file);
    const status = String(signature?.status ?? '');
    if (status !== 'Valid') {
      throw new WindowsInstallError(
        'APP_SIGNATURE_INVALID',
        `应用文件签名不可信：${file}（${status || 'unknown'}）`,
      );
    }
    const thumbprint = normalizeThumbprint(signature?.thumbprint);
    if (!thumbprint || !trusted.has(thumbprint)) {
      throw new WindowsInstallError(
        'APP_PUBLISHER_UNTRUSTED',
        `应用文件发布者不在信任列表：${file}`,
      );
    }
    return {
      path: file,
      status,
      thumbprint,
      signer: signature.signer ?? '',
    };
  });
}

export function captureWindowsInstall({ installDir } = {}) {
  const output = runPowerShell(CAPTURE_SCRIPT, {
    SN_INSTALL_DIR: path.resolve(installDir),
  }, '读取 Windows 安装元数据');
  let snapshot;
  try {
    snapshot = JSON.parse(output);
  } catch (error) {
    throw new WindowsInstallError('WINDOWS_METADATA_INVALID', `安装元数据不是合法 JSON：${error.message}`);
  }
  if (!snapshot?.registryKey || !Array.isArray(snapshot.values)) {
    throw new WindowsInstallError('WINDOWS_METADATA_INVALID', '安装元数据缺少注册表信息。');
  }
  return snapshot;
}

export function captureWindowsInstallSnapshot({
  store,
  transactionId,
  installDir,
  trustedThumbprints,
} = {}) {
  const journal = store.read(transactionId);
  const snapshot = captureWindowsInstall({ installDir });
  snapshot.signatures = verifyInstalledSignatures({ installDir, trustedThumbprints });
  const file = path.join(journal._dir, 'windows-install-before.json');
  atomicWriteJson(file, snapshot);
  const hash = hashFileSync(file);
  store.patch(transactionId, {
    windowsInstall: {
      snapshotFile: file,
      snapshotHash: hash,
      registryKey: snapshot.registryKey,
      capturedAt: snapshot.capturedAt,
    },
  });
  return { snapshot, file, hash };
}

function atomicWriteJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  const fd = openSync(temp, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
}

function readSnapshot(journal) {
  const file = journal.windowsInstall?.snapshotFile;
  if (!file || !existsSync(file)) {
    throw new WindowsInstallError('WINDOWS_SNAPSHOT_MISSING', '事务缺少 Windows 安装元数据快照。');
  }
  if (hashFileSync(file) !== journal.windowsInstall.snapshotHash) {
    throw new WindowsInstallError('WINDOWS_SNAPSHOT_CHANGED', 'Windows 安装元数据快照被修改。');
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function verifyWindowsInstallAfterUpdate({
  installDir,
  expectedVersion,
  trustedThumbprints,
} = {}) {
  const snapshot = captureWindowsInstall({ installDir });
  const values = Object.fromEntries(snapshot.values.map((entry) => [entry.name, entry.value]));
  if (String(values.DisplayVersion) !== expectedVersion) {
    throw new WindowsInstallError(
      'WINDOWS_VERSION_MISMATCH',
      `注册表 DisplayVersion=${values.DisplayVersion ?? 'missing'}，预期 ${expectedVersion}。`,
    );
  }
  if (!String(values.DisplayName ?? '').includes(expectedVersion)) {
    throw new WindowsInstallError(
      'WINDOWS_DISPLAY_NAME_MISMATCH',
      `注册表 DisplayName=${values.DisplayName ?? 'missing'} 未包含 ${expectedVersion}。`,
    );
  }
  for (const name of ['UninstallString', 'QuietUninstallString']) {
    const raw = String(values[name] ?? '');
    const match = raw.match(/^"([^"]+)"/) ?? raw.match(/^(\S+)/);
    if (!match || !existsSync(match[1])) {
      throw new WindowsInstallError('WINDOWS_UNINSTALLER_MISSING', `${name} 指向的卸载程序不存在：${raw}`);
    }
  }
  for (const shortcut of snapshot.shortcuts.filter((entry) => entry.exists)) {
    if (!existsSync(shortcut.path)) {
      throw new WindowsInstallError('WINDOWS_SHORTCUT_MISSING', `快捷方式缺失：${shortcut.path}`);
    }
    if (!shortcut.targetPath || !existsSync(shortcut.targetPath)) {
      throw new WindowsInstallError('WINDOWS_SHORTCUT_TARGET', `快捷方式目标不存在：${shortcut.path}`);
    }
  }
  const signatures = verifyInstalledSignatures({ installDir, trustedThumbprints });
  return { snapshot, signatures };
}

export function verifyWindowsInstallAfterRollback({
  store,
  transactionId,
  installDir,
  trustedThumbprints,
} = {}) {
  const journal = store.read(transactionId);
  const expected = readSnapshot(journal);
  const current = captureWindowsInstall({ installDir });
  const expectedValues = normalizeValues(expected.values);
  const actualValues = normalizeValues(current.values);
  const expectedDefault = expected.defaultValue;
  const actualDefault = current.defaultValue;
  const valuesMatch = JSON.stringify(expectedValues) === JSON.stringify(actualValues)
    && JSON.stringify(expectedDefault) === JSON.stringify(actualDefault);
  const shortcutsMatch = JSON.stringify(normalizeShortcuts(expected.shortcuts))
    === JSON.stringify(normalizeShortcuts(current.shortcuts));
  if (!valuesMatch || !shortcutsMatch) {
    throw new WindowsInstallError(
      'WINDOWS_METADATA_ROLLBACK_MISMATCH',
      `回滚后 Windows 安装元数据与快照不一致（registry=${valuesMatch}, shortcuts=${shortcutsMatch}）。`,
    );
  }
  const signatures = verifyInstalledSignatures({ installDir, trustedThumbprints });
  return { snapshot: current, expected, signatures };
}

export function restoreWindowsInstall({
  store,
  transactionId,
  installDir,
} = {}) {
  const journal = store.read(transactionId);
  const snapshot = readSnapshot(journal);
  const snapshotFile = journal.windowsInstall.snapshotFile;
  const output = runPowerShell(RESTORE_SCRIPT, {
    SN_SNAPSHOT_FILE: snapshotFile,
    SN_INSTALL_DIR: path.resolve(installDir),
  }, '恢复 Windows 安装元数据');
  let result;
  try {
    result = JSON.parse(output);
  } catch (error) {
    throw new WindowsInstallError('WINDOWS_RESTORE_INVALID', `恢复结果不是合法 JSON：${error.message}`);
  }
  if (!result?.restored) {
    throw new WindowsInstallError('WINDOWS_RESTORE_FAILED', '恢复 Windows 安装元数据未确认成功。');
  }
  return { ...result, snapshot };
}

export function assertNoUninstallerRunning({ installDir } = {}) {
  const output = runPowerShell(`
$target = Join-Path $env:SN_INSTALL_DIR 'Uninstall StartNight.exe'
$items = @(Get-CimInstance Win32_Process | Where-Object {
  $_.ExecutablePath -and ([System.IO.Path]::GetFullPath($_.ExecutablePath) -ieq [System.IO.Path]::GetFullPath($target))
})
$json = [pscustomobject]@{ running = ($items.Count -gt 0); processes = @($items | Select-Object ProcessId, Name) } | ConvertTo-Json -Compress
[System.IO.File]::WriteAllText($env:SN_OUTPUT_FILE, $json, (New-Object System.Text.UTF8Encoding($false)))
`, { SN_INSTALL_DIR: path.resolve(installDir) }, '检查卸载程序');
  let result;
  try {
    result = JSON.parse(output);
  } catch (error) {
    throw new WindowsInstallError('UNINSTALLER_CHECK_INVALID', `卸载程序检查结果无效：${error.message}`);
  }
  if (result.running) {
    throw new WindowsInstallError(
      'UNINSTALL_IN_PROGRESS',
      `检测到卸载程序正在运行，拒绝并发更新（PID ${result.processes?.[0]?.ProcessId ?? 'unknown'}）。`,
    );
  }
  return result;
}

export const windowsInstall = {
  capture: captureWindowsInstallSnapshot,
  verifyAfterUpdate: verifyWindowsInstallAfterUpdate,
  restore: restoreWindowsInstall,
  verifyAfterRollback: verifyWindowsInstallAfterRollback,
  verifySignatures: verifyInstalledSignatures,
  assertNoUninstallerRunning,
};
