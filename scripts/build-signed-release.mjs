#!/usr/bin/env node

/**
 * Reproducible local Windows build for B3 E2E.
 *
 * Pins:
 * - Electron from node_modules/electron/dist (version from package-lock)
 * - electron-builder from node_modules, version recorded
 * - package-lock hash recorded
 *
 * Signs with the current-user certificate via scripts/eb-sign.cjs so the app
 * exe, portable, setup and generated uninstaller are all signed in one build.
 *
 * Usage:
 *   node scripts/build-signed-release.mjs --version 0.1.0 --output release-e2e-010
 *   node scripts/build-signed-release.mjs --version 0.1.1 --output release-e2e-011
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { inspectWindowsSignature } from '../src/core/update-verifier.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (key.startsWith('--')) args.set(key.slice(2), process.argv[i + 1]);
}
const version = args.get('version');
const output = path.resolve(args.get('output') || `release-e2e-${version?.replaceAll('.', '')}`);
const subject = args.get('subject') || 'CN=StartNight Dev, O=StartNight, C=CN';
const clean = args.get('clean') !== 'false';
const breakHealth = args.has('break-health');
const extraPayloadMb = Number(args.get('extra-payload-mb') || 0);
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('用法：node scripts/build-signed-release.mjs --version 0.1.0 --output <dir>');
  process.exit(2);
}

const packageJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const lockfile = readFileSync(path.join(repoRoot, 'package-lock.json'));
const lock = JSON.parse(lockfile.toString('utf8'));
const electronVersion = lock.packages['node_modules/electron'].version;
const builderVersion = lock.packages['node_modules/electron-builder'].version;
const electronDist = path.join(repoRoot, 'node_modules', 'electron', 'dist');
const builderCli = path.join(repoRoot, 'node_modules', 'electron-builder', 'cli.js');
if (!existsSync(electronDist)) throw new Error(`缺少固定 Electron 目录：${electronDist}`);
if (!existsSync(builderCli)) throw new Error(`缺少 electron-builder CLI：${builderCli}`);

if (clean) rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
const logFile = path.join(output, 'build.log');
writeFileSync(logFile, '');

function run(label, cliArgs) {
  writeFileSync(logFile, `\n===== ${label} =====\n`, { flag: 'a' });
  const result = spawnSync(process.execPath, [builderCli, ...cliArgs], {
    cwd: repoRoot,
    env: {
      ...process.env,
      STARTNIGHT_SIGN_WITH_STORE: '1',
      STARTNIGHT_SIGN_SUBJECT: subject,
    },
    encoding: 'utf8',
    timeout: 15 * 60 * 1000,
  });
  writeFileSync(logFile, result.stdout || '', { flag: 'a' });
  writeFileSync(logFile, result.stderr || '', { flag: 'a' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} 失败，退出码 ${result.status}，见 ${logFile}`);
  }
}

const common = [
  '--win', '--x64',
  '--config.directories.output', output,
  '--config.electronDist', electronDist,
  `--config.win.signtoolOptions.certificateSubjectName=${subject}`,
  '--config.win.signtoolOptions.sign=scripts/eb-sign.cjs',
];
if (version !== packageJson.version) {
  common.push('--config.extraMetadata.version', version);
}

run('dir build + app signature', [...common, '--dir']);
const appExe = path.join(output, 'win-unpacked', 'StartNight.exe');
if (!existsSync(appExe)) throw new Error('构建后缺少 StartNight.exe');
// A custom unpacked electronDist keeps default_app.asar; normal downloaded
// Electron packaging removes it. Remove it so E2E matches production layout.
rmSync(path.join(output, 'win-unpacked', 'resources', 'default_app.asar'), { force: true });
if (breakHealth) {
  const mainFile = path.join(output, 'win-unpacked', 'resources', 'app', 'desktop', 'main.js');
  writeFileSync(
    mainFile,
    `${readFileSync(mainFile, 'utf8')}\nif (process.argv.includes('--health-check')) process.exit(71);\n`,
  );
}
if (Number.isFinite(extraPayloadMb) && extraPayloadMb > 0) {
  const payload = path.join(output, 'win-unpacked', 'resources', 'app', 'disk-full-payload.bin');
  const fd = openSync(payload, 'w');
  try {
    ftruncateSync(fd, extraPayloadMb * 1024 * 1024);
  } finally {
    closeSync(fd);
  }
}

run('installer build from signed app', [
  ...common,
  '--prepackaged', path.join(output, 'win-unpacked'),
]);

const artifacts = [
  appExe,
  path.join(output, `StartNight-${version}-portable.exe`),
  path.join(output, `StartNight-${version}-setup.exe`),
];
const records = {};
for (const file of artifacts) {
  if (!existsSync(file)) throw new Error(`缺少构建产物：${file}`);
  const signature = inspectWindowsSignature(file);
  if (signature.status !== 'Valid') {
    throw new Error(`签名无效：${file}（${signature.status}）`);
  }
  const timestamp = (() => {
    try {
      return JSON.parse(execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `$s=Get-AuthenticodeSignature -LiteralPath $env:STARTNIGHT_FILE; [pscustomobject]@{subject=if($s.TimeStamperCertificate){$s.TimeStamperCertificate.Subject}else{$null};notBefore=if($s.TimeStamperCertificate){$s.TimeStamperCertificate.NotBefore.ToString('o')}else{$null}} | ConvertTo-Json -Compress`,
      ], { encoding: 'utf8', env: { ...process.env, STARTNIGHT_FILE: file } }).trim());
    } catch {
      return null;
    }
  })();
  records[path.basename(file)] = {
    path: file,
    bytes: statSync(file).size,
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
    signature: signature.status,
    thumbprint: signature.thumbprint,
    signer: signature.signer,
    timestamp,
    fileVersion: (() => {
      try {
        return execFileSync('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-Command',
          `(Get-Item -LiteralPath $env:STARTNIGHT_FILE).VersionInfo.FileVersion`,
        ], { encoding: 'utf8', env: { ...process.env, STARTNIGHT_FILE: file } }).trim();
      } catch {
        return null;
      }
    })(),
  };
}

const packagedPkg = JSON.parse(readFileSync(
  path.join(output, 'win-unpacked', 'resources', 'app', 'package.json'),
  'utf8',
));
if (packagedPkg.version !== version) {
  throw new Error(`打包版本 ${packagedPkg.version} 与请求 ${version} 不一致。`);
}

const git = (() => {
  try {
    return {
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
      status: execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
      diffSha256: createHash('sha256')
        .update(execFileSync('git', ['diff', 'HEAD'], { cwd: repoRoot, encoding: 'buffer' }))
        .digest('hex'),
    };
  } catch {
    return null;
  }
})();
const cert = (() => {
  try {
    return JSON.parse(execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$c=Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.Subject -eq $env:STARTNIGHT_SUBJECT -and $_.HasPrivateKey } | Sort-Object NotAfter -Descending | Select-Object -First 1; if($c){[pscustomobject]@{thumbprint=$c.Thumbprint;notAfter=$c.NotAfter.ToString('o')}|ConvertTo-Json -Compress}`,
    ], { encoding: 'utf8', env: { ...process.env, STARTNIGHT_SUBJECT: subject } }).trim() || 'null');
  } catch {
    return null;
  }
})();

const metadata = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  git,
  requestedVersion: version,
  packageVersion: packageJson.version,
  breakHealth,
  extraPayloadMb,
  node: process.version,
  npm: execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm --version'], { encoding: 'utf8' }).trim(),
  electron: electronVersion,
  electronBuilder: builderVersion,
  electronDist: path.relative(repoRoot, electronDist),
  packageLockSha256: createHash('sha256').update(lockfile).digest('hex'),
  certificate: cert,
  uninstallerSigning: 'electron-builder custom signer signs setup.__uninstaller.exe before embedding; verify the installed uninstaller after installation',
  artifacts: records,
};
writeFileSync(path.join(output, 'BUILD.json'), `${JSON.stringify(metadata, null, 2)}\n`);
console.log(JSON.stringify(metadata, null, 2));
