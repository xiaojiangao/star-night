import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export class UpdateVerificationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateVerificationError';
    this.code = code;
  }
}

function parseVersion(value) {
  const raw = String(value ?? '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+$/.test(raw)) {
    throw new UpdateVerificationError('VERSION_INVALID', `版本号不合法：${value}`);
  }
  return raw.split('.').map(Number);
}

export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

export function readUpdateManifest(manifestFile) {
  let manifest;
  try {
    const raw = readFileSync(manifestFile, 'utf8').replace(/^﻿/, '');
    manifest = JSON.parse(raw);
  } catch (err) {
    if (err instanceof UpdateVerificationError) throw err;
    throw new UpdateVerificationError('MANIFEST_INVALID', '更新 manifest 不是合法 JSON。');
  }
  if (manifest?.schemaVersion !== 1) {
    throw new UpdateVerificationError('MANIFEST_VERSION', '不支持的更新 manifest 版本。');
  }
  if (manifest.product !== 'StartNight') {
    throw new UpdateVerificationError('MANIFEST_PRODUCT', '更新包不属于 StartNight。');
  }
  parseVersion(manifest.version);
  if (!Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
    throw new UpdateVerificationError('MANIFEST_INVALID', '更新 manifest 没有产物列表。');
  }
  return manifest;
}

export function selectInstaller(manifest) {
  const installers = manifest.artifacts.filter(
    (item) => typeof item?.name === 'string' && /-setup\.exe$/i.test(item.name),
  );
  if (installers.length !== 1) {
    throw new UpdateVerificationError(
      'INSTALLER_NOT_FOUND',
      `更新 manifest 必须包含且只包含一个 setup.exe（实际 ${installers.length} 个）。`,
    );
  }
  const installer = installers[0];
  if (typeof installer.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(installer.sha256)) {
    throw new UpdateVerificationError('MANIFEST_INVALID', '安装包缺少合法 SHA-256。');
  }
  if (typeof installer.thumbprint !== 'string' || !installer.thumbprint.trim()) {
    throw new UpdateVerificationError('MANIFEST_INVALID', '安装包缺少签名指纹。');
  }
  if (installer.ok !== true) {
    throw new UpdateVerificationError('MANIFEST_UNTRUSTED', 'manifest 标记安装包未通过签名验证。');
  }
  return installer;
}

export function normalizeThumbprint(value) {
  return String(value ?? '').replace(/[^0-9a-f]/gi, '').toUpperCase();
}

/**
 * Real Authenticode inspection. Kept behind an injectable function so tests can
 * cover the policy without needing a signed binary.
 */
export function inspectWindowsSignature(file) {
  if (process.platform !== 'win32') {
    throw new UpdateVerificationError('UNSUPPORTED_PLATFORM', 'Authenticode 校验仅支持 Windows。');
  }
  const literal = path.resolve(file).replace(/'/g, "''");
  const command = [
    `$s = Get-AuthenticodeSignature -LiteralPath '${literal}'`,
    "$o = [ordered]@{",
    "  status = $s.Status.ToString();",
    "  thumbprint = if ($s.SignerCertificate) { $s.SignerCertificate.Thumbprint } else { '' };",
    "  signer = if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' }",
    '};',
    '$o | ConvertTo-Json -Compress',
  ].join('\n');
  let output;
  try {
    output = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { encoding: 'utf8', windowsHide: true },
    );
  } catch (err) {
    throw new UpdateVerificationError('SIGNATURE_INSPECTION_FAILED', err.message);
  }
  try {
    return JSON.parse(output.trim());
  } catch {
    throw new UpdateVerificationError('SIGNATURE_INSPECTION_FAILED', '无法解析 Authenticode 结果。');
  }
}

export function verifyUpdateArtifact({
  artifactFile,
  manifest,
  trustedThumbprints = [],
  inspectSignature = inspectWindowsSignature,
} = {}) {
  if (!artifactFile) {
    throw new UpdateVerificationError('ARTIFACT_REQUIRED', '缺少待校验的安装包。');
  }
  const trusted = new Set(trustedThumbprints.map(normalizeThumbprint).filter(Boolean));
  if (!trusted.size) {
    throw new UpdateVerificationError('TRUST_NOT_CONFIGURED', '没有配置受信任的发布者指纹。');
  }
  const installer = selectInstaller(manifest);
  const actualHash = createHash('sha256').update(readFileSync(artifactFile)).digest('hex');
  if (actualHash !== installer.sha256.toLowerCase()) {
    throw new UpdateVerificationError('HASH_MISMATCH', '安装包 SHA-256 与 manifest 不一致。');
  }
  if (typeof installer.bytes === 'number' && statSync(artifactFile).size !== installer.bytes) {
    throw new UpdateVerificationError('SIZE_MISMATCH', '安装包大小与 manifest 不一致。');
  }
  const signature = inspectSignature(artifactFile);
  const status = String(signature?.status ?? '');
  if (status !== 'Valid') {
    throw new UpdateVerificationError('SIGNATURE_INVALID', `安装包签名状态不可信：${status || 'unknown'}`);
  }
  const signerThumbprint = normalizeThumbprint(signature?.thumbprint);
  if (!signerThumbprint || !trusted.has(signerThumbprint)) {
    throw new UpdateVerificationError('PUBLISHER_UNTRUSTED', '安装包发布者不在受信任指纹列表中。');
  }
  if (normalizeThumbprint(installer.thumbprint) !== signerThumbprint) {
    throw new UpdateVerificationError('MANIFEST_THUMBPRINT_MISMATCH', 'manifest 指纹与实际签名者不一致。');
  }
  return {
    valid: true,
    version: manifest.version,
    artifact: installer.name,
    sha256: actualHash,
    thumbprint: signerThumbprint,
    signer: signature.signer ?? '',
  };
}

export function checkForUpdate({
  manifestFile,
  artifactFile,
  currentVersion,
  trustedThumbprints = [],
  inspectSignature = inspectWindowsSignature,
} = {}) {
  if (!manifestFile) {
    throw new UpdateVerificationError('MANIFEST_REQUIRED', '缺少更新 manifest。');
  }
  const manifest = readUpdateManifest(manifestFile);
  parseVersion(currentVersion);
  if (compareVersions(manifest.version, currentVersion) <= 0) {
    return { updateAvailable: false, currentVersion, latestVersion: manifest.version, manifest };
  }
  const artifact = selectInstaller(manifest);
  const verified = artifactFile
    ? verifyUpdateArtifact({ artifactFile, manifest, trustedThumbprints, inspectSignature })
    : null;
  return {
    updateAvailable: true,
    currentVersion,
    latestVersion: manifest.version,
    installer: artifact,
    verified,
    manifest,
  };
}
