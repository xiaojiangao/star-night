#!/usr/bin/env node

/**
 * Create a signed update manifest and updater job for local B3 E2E.
 * The manifest is signed with scripts/sign-manifest.ps1 (current user cert).
 *
 * Usage:
 *   node scripts/create-update-job.mjs \
 *     --build-dir <dir with StartNight-X-setup.exe> \
 *     --version 0.1.1 --from-version 0.1.0 \
 *     --install-dir <installed app> --updater-dir <updater state> \
 *     --project-root <project> --output-dir <evidence> \
 *     --sequence 2 --trusted-thumbprint <thumb>
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { SCHEMA_VERSION } from '../src/core/db.js';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const key = process.argv[i];
  if (key.startsWith('--')) args.set(key.slice(2), process.argv[i + 1]);
}
const version = args.get('version');
const fromVersion = args.get('from-version');
const buildDir = args.get('build-dir');
const installer = path.join(buildDir, `StartNight-${version}-setup.exe`);
const outputDir = path.resolve(args.get('output-dir'));
const installDir = path.resolve(args.get('install-dir'));
const updaterDir = path.resolve(args.get('updater-dir'));
const projectRoot = path.resolve(args.get('project-root'));
const trustedThumbprint = args.get('trusted-thumbprint');
const sequence = Number(args.get('sequence') || 2);
if (!version || !fromVersion || !buildDir || !args.get('output-dir') || !trustedThumbprint) {
  console.error('缺少 --version/--from-version/--build-dir/--output-dir/--trusted-thumbprint');
  process.exit(2);
}
if (!existsSync(installer)) throw new Error(`安装包不存在：${installer}`);
mkdirSync(outputDir, { recursive: true });

const artifact = readFileSync(installer);
const now = Date.now();
const manifest = {
  schemaVersion: 1,
  product: 'StartNight',
  version,
  sequence,
  publishedAt: new Date(now - 60_000).toISOString(),
  expiresAt: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
  minCurrentVersion: fromVersion,
  generatedAt: new Date(now).toISOString(),
  expectedThumbprint: trustedThumbprint,
  schemaCompatibility: {
    minCurrent: 0,
    maxCurrent: SCHEMA_VERSION,
    expectedSchemaVersion: SCHEMA_VERSION,
    strategy: 'additive',
    rollbackReadable: true,
  },
  artifacts: [{
    name: path.basename(installer),
    bytes: statSync(installer).size,
    sha256: createHash('sha256').update(artifact).digest('hex'),
    signature: 'Valid',
    signer: 'CN=StartNight Dev, O=StartNight, C=CN',
    thumbprint: trustedThumbprint,
    ok: true,
  }],
  allVerified: true,
};
const manifestFile = path.join(outputDir, 'manifest.json');
const signatureFile = path.join(outputDir, 'manifest.sig');
const certFile = path.join(outputDir, 'update-certificate.cer');
const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
writeFileSync(manifestFile, manifestBytes);
execFileSync('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-Command',
  `$c=Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.Subject -eq 'CN=StartNight Dev, O=StartNight, C=CN' -and $_.HasPrivateKey } | Sort-Object NotAfter -Descending | Select-Object -First 1; if(-not $c){throw 'cert missing'}; Export-Certificate -Cert $c -FilePath $env:STARTNIGHT_CERT_OUT -Force | Out-Null`,
], { env: { ...process.env, STARTNIGHT_CERT_OUT: certFile }, stdio: 'inherit' });
execFileSync('powershell.exe', [
  '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-File', path.resolve('scripts/sign-manifest.ps1'),
  '-ManifestPath', manifestFile,
  '-SignaturePath', signatureFile,
], { stdio: 'inherit' });
const signature = readFileSync(signatureFile);
const certificate = readFileSync(certFile);
const job = {
  schemaVersion: 1,
  createdAt: Date.now(),
  fromVersion,
  toVersion: version,
  installer,
  installDir,
  updaterDir,
  projectRoots: [projectRoot],
  trustedThumbprints: [trustedThumbprint],
  manifest,
  manifestRaw: manifestBytes.toString('base64'),
  manifestSignature: signature.toString('base64'),
  manifestCertificate: certificate.toString('base64'),
  mainPid: null,
  allowIrreversible: false,
};
const jobFile = path.join(outputDir, 'job.json');
writeFileSync(jobFile, `${JSON.stringify(job, null, 2)}\n`);
console.log(JSON.stringify({
  manifestFile,
  signatureFile,
  certFile,
  jobFile,
  installer,
  installDir,
  updaterDir,
  projectRoot,
  manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
  artifactSha256: manifest.artifacts[0].sha256,
}, null, 2));
