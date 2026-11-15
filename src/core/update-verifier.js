import { execFileSync } from 'node:child_process';
import {
  constants,
  createHash,
  verify as verifySignature,
  X509Certificate,
} from 'node:crypto';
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

function parseTimestamp(value, label) {
  if (value === null || value === undefined || value === '') {
    throw new UpdateVerificationError('MANIFEST_TIME_REQUIRED', `更新 manifest 缺少 ${label}。`);
  }
  const timestamp = typeof value === 'number' ? value : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) {
    throw new UpdateVerificationError('MANIFEST_TIME_INVALID', `更新 manifest 的 ${label} 不是合法时间。`);
  }
  return timestamp;
}

export function parseUpdateManifest(rawInput) {
  let manifest;
  try {
    const raw = String(rawInput ?? '').replace(/^﻿/, '');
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
  if (!Number.isInteger(manifest.sequence) || manifest.sequence < 1) {
    throw new UpdateVerificationError('MANIFEST_SEQUENCE', '更新 manifest 缺少合法 sequence。');
  }
  const publishedAt = parseTimestamp(manifest.publishedAt, 'publishedAt');
  const expiresAt = parseTimestamp(manifest.expiresAt, 'expiresAt');
  if (expiresAt <= publishedAt) {
    throw new UpdateVerificationError('MANIFEST_TIME_INVALID', '更新 manifest 的 expiresAt 必须晚于 publishedAt。');
  }
  if (manifest.minCurrentVersion !== undefined) {
    parseVersion(manifest.minCurrentVersion);
    if (compareVersions(manifest.minCurrentVersion, manifest.version) > 0) {
      throw new UpdateVerificationError('MANIFEST_INVALID', 'minCurrentVersion 不能高于目标版本。');
    }
  }
  if (!Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
    throw new UpdateVerificationError('MANIFEST_INVALID', '更新 manifest 没有产物列表。');
  }
  return manifest;
}

/**
 * Replay/rollback window. Signed-but-old manifests must not be usable after a
 * newer manifest has been accepted.
 */
export function validateManifestWindow(manifest, {
  now = Date.now(),
  clockSkewMs = 5 * 60 * 1000,
  currentVersion = null,
  lastAcceptedSequence = null,
  lastAcceptedVersion = null,
} = {}) {
  const publishedAt = parseTimestamp(manifest.publishedAt, 'publishedAt');
  const expiresAt = parseTimestamp(manifest.expiresAt, 'expiresAt');
  if (now + clockSkewMs < publishedAt) {
    throw new UpdateVerificationError('MANIFEST_NOT_YET_VALID', '更新 manifest 尚未生效。');
  }
  if (now > expiresAt) {
    throw new UpdateVerificationError('MANIFEST_EXPIRED', '更新 manifest 已过期。');
  }
  if (currentVersion) {
    if (compareVersions(manifest.version, currentVersion) < 0) {
      throw new UpdateVerificationError('MANIFEST_ROLLBACK', '拒绝低于当前版本的更新 manifest。');
    }
    if (manifest.minCurrentVersion
      && compareVersions(currentVersion, manifest.minCurrentVersion) < 0) {
      throw new UpdateVerificationError(
        'UPDATE_PATH_REQUIRED',
        `当前版本 ${currentVersion} 低于更新路径要求 ${manifest.minCurrentVersion}。`,
      );
    }
  }
  if (lastAcceptedSequence != null && manifest.sequence < Number(lastAcceptedSequence)) {
    throw new UpdateVerificationError('MANIFEST_REPLAY', '拒绝旧 sequence 的更新 manifest。');
  }
  if (lastAcceptedVersion && compareVersions(manifest.version, lastAcceptedVersion) < 0) {
    throw new UpdateVerificationError('MANIFEST_REPLAY', '拒绝低于已接受版本的更新 manifest。');
  }
  return { publishedAt, expiresAt };
}

export function readUpdateManifest(manifestFile) {
  try {
    return parseUpdateManifest(readFileSync(manifestFile, 'utf8'));
  } catch (err) {
    if (err instanceof UpdateVerificationError) throw err;
    throw new UpdateVerificationError('MANIFEST_INVALID', '更新 manifest 不是合法 JSON。');
  }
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
 * The update manifest itself must be signed. Authenticode protects the setup
 * binary, but a replaced manifest could point at a different signed binary.
 * Signature algorithm: RSA PKCS#1 v1.5 / SHA-256 over the exact manifest bytes.
 */
export function verifyManifestSignature({
  manifest,
  signature,
  certificate,
  trustedThumbprints = [],
} = {}) {
  if (!manifest || !signature || !certificate) {
    throw new UpdateVerificationError('MANIFEST_SIGNATURE_REQUIRED', '缺少 manifest 签名或证书。');
  }
  const trusted = new Set(trustedThumbprints.map(normalizeThumbprint).filter(Boolean));
  if (!trusted.size) {
    throw new UpdateVerificationError('TRUST_NOT_CONFIGURED', '没有配置受信任的 manifest 发布者指纹。');
  }
  let cert;
  try {
    cert = new X509Certificate(certificate);
  } catch {
    throw new UpdateVerificationError('MANIFEST_CERT_INVALID', 'manifest 证书格式无效。');
  }
  const now = Date.now();
  const validFrom = Date.parse(cert.validFrom);
  const validTo = Date.parse(cert.validTo);
  if (Number.isFinite(validFrom) && now < validFrom) {
    throw new UpdateVerificationError('MANIFEST_CERT_NOT_YET_VALID', 'manifest 证书尚未生效。');
  }
  if (Number.isFinite(validTo) && now > validTo) {
    throw new UpdateVerificationError('MANIFEST_CERT_EXPIRED', 'manifest 证书已过期。');
  }
  const sha1 = normalizeThumbprint(cert.fingerprint);
  const sha256 = normalizeThumbprint(cert.fingerprint256);
  const thumbprint = sha1 || sha256;
  if (!trusted.has(sha1) && !trusted.has(sha256)) {
    throw new UpdateVerificationError('MANIFEST_PUBLISHER_UNTRUSTED', 'manifest 证书不在受信任指纹列表中。');
  }
  const key = cert.publicKey;
  const options = key.asymmetricKeyType === 'rsa'
    ? { key, padding: constants.RSA_PKCS1_PADDING }
    : { key };
  let valid = false;
  try {
    valid = verifySignature('sha256', manifest, options, signature);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new UpdateVerificationError('MANIFEST_SIGNATURE_INVALID', 'manifest 签名校验失败。');
  }
  return {
    valid: true,
    thumbprint,
    subject: cert.subject,
    validFrom: cert.validFrom,
    validTo: cert.validTo,
  };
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
  signatureFile = null,
  certificateFile = null,
  artifactFile,
  currentVersion,
  trustedThumbprints = [],
  inspectSignature = inspectWindowsSignature,
} = {}) {
  if (!manifestFile) {
    throw new UpdateVerificationError('MANIFEST_REQUIRED', '缺少更新 manifest。');
  }
  if (signatureFile) {
    if (!certificateFile) {
      throw new UpdateVerificationError('MANIFEST_CERT_REQUIRED', '签名 manifest 需要发布者证书。');
    }
    verifyManifestSignature({
      manifest: readFileSync(manifestFile),
      signature: readFileSync(signatureFile),
      certificate: readFileSync(certificateFile),
      trustedThumbprints,
    });
  }
  const manifest = readUpdateManifest(manifestFile);
  parseVersion(currentVersion);
  validateManifestWindow(manifest, { currentVersion });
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
