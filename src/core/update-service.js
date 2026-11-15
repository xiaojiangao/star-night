import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  UpdateVerificationError,
  compareVersions,
  inspectWindowsSignature,
  normalizeThumbprint,
  parseUpdateManifest,
  selectInstaller,
  validateManifestWindow,
  verifyManifestSignature,
} from './update-verifier.js';

export const UPDATE_STATES = Object.freeze([
  'IDLE',
  'CHECKING',
  'UPDATE_AVAILABLE',
  'UP_TO_DATE',
  'DOWNLOADING',
  'VERIFYING',
  'READY',
  'HANDOFF_TO_UPDATER',
  'FAILED',
]);

export class UpdateServiceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'UpdateServiceError';
    this.code = code;
  }
}

function defaultStateFile() {
  const home = process.env.STARTNIGHT_HOME || path.join(os.homedir(), '.startnight');
  return path.join(home, 'update-state.json');
}

function safeDownloadName(name) {
  const base = path.basename(String(name ?? 'update-setup.exe'));
  if (!/^[\w .-]+\.exe$/i.test(base)) {
    throw new UpdateServiceError('ARTIFACT_NAME', '更新包文件名不合法。');
  }
  return base;
}

function writeAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/**
 * B3.1 + B3.2: signed manifest check and streamed artifact download/verification.
 * Installation, health check and rollback are intentionally not implemented in
 * this module; callers must not treat READY as an installed update.
 */
export class UpdateService {
  constructor({
    currentVersion,
    manifestUrl,
    signatureUrl,
    certificateFile,
    trustedThumbprints = [],
    stateFile = defaultStateFile(),
    downloadDir = path.dirname(defaultStateFile()),
    fetchImpl = globalThis.fetch,
    inspectSignature = inspectWindowsSignature,
    maxArtifactBytes = 512 * 1024 * 1024,
  } = {}) {
    if (!currentVersion) throw new UpdateServiceError('VERSION_REQUIRED', '缺少当前版本。');
    if (!manifestUrl || !signatureUrl || !certificateFile) {
      throw new UpdateServiceError('UPDATE_CONFIG_REQUIRED', '更新需要 manifest、签名和证书地址。');
    }
    this.currentVersion = currentVersion;
    this.manifestUrl = manifestUrl;
    this.signatureUrl = signatureUrl;
    this.certificateFile = certificateFile;
    this.trustedThumbprints = trustedThumbprints;
    this.stateFile = stateFile;
    this.downloadDir = downloadDir;
    this.fetchImpl = fetchImpl;
    this.inspectSignature = inspectSignature;
    this.maxArtifactBytes = maxArtifactBytes;
  }

  state() {
    try {
      return JSON.parse(readFileSync(this.stateFile, 'utf8'));
    } catch {
      return { state: 'IDLE', currentVersion: this.currentVersion };
    }
  }

  _persist(state, patch = {}) {
    const record = {
      ...this.state(),
      ...patch,
      state,
      currentVersion: this.currentVersion,
      updatedAt: Date.now(),
    };
    writeAtomic(this.stateFile, record);
    return record;
  }

  _fail(code, message, patch = {}) {
    this._persist('FAILED', { ...patch, error: { code, message } });
    throw new UpdateServiceError(code, message);
  }

  async _fetchBuffer(url) {
    let response;
    try {
      response = await this.fetchImpl(url, { cache: 'no-store' });
    } catch (err) {
      this._fail('NETWORK_ERROR', `更新请求失败：${err.message}`);
    }
    if (!response.ok) {
      this._fail('HTTP_ERROR', `更新请求失败：HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async check() {
    const previous = this.state();
    this._persist('CHECKING', { error: null, update: null, download: null });
    const [manifestBuffer, signature, certificate] = await Promise.all([
      this._fetchBuffer(this.manifestUrl),
      this._fetchBuffer(this.signatureUrl),
      Promise.resolve(readFileSync(this.certificateFile)),
    ]);
    let manifest;
    try {
      verifyManifestSignature({
        manifest: manifestBuffer,
        signature,
        certificate,
        trustedThumbprints: this.trustedThumbprints,
      });
      manifest = parseUpdateManifest(manifestBuffer.toString('utf8'));
      validateManifestWindow(manifest, {
        currentVersion: this.currentVersion,
        lastAcceptedSequence: previous.lastAcceptedSequence ?? null,
        lastAcceptedVersion: previous.lastAcceptedVersion ?? null,
      });
    } catch (err) {
      if (err instanceof UpdateVerificationError) {
        this._fail(err.code, err.message);
      }
      throw err;
    }
    const accepted = {
      lastAcceptedSequence: Math.max(
        Number(previous.lastAcceptedSequence || 0),
        manifest.sequence,
      ),
      lastAcceptedVersion: manifest.version,
      lastAcceptedAt: Date.now(),
      // The updater process re-verifies the exact signed bytes before install.
      manifestRaw: manifestBuffer.toString('base64'),
      manifestSignature: signature.toString('base64'),
      manifestCertificate: certificate.toString('base64'),
    };
    if (compareVersions(manifest.version, this.currentVersion) <= 0) {
      return this._persist('UP_TO_DATE', {
        ...accepted,
        latestVersion: manifest.version,
        manifest,
        error: null,
      });
    }
    const installer = selectInstaller(manifest);
    return this._persist('UPDATE_AVAILABLE', {
      ...accepted,
      latestVersion: manifest.version,
      manifest,
      installer,
      artifactUrl: new URL(installer.name, this.manifestUrl).toString(),
      error: null,
    });
  }

  async download() {
    const current = this.state();
    if (current.state !== 'UPDATE_AVAILABLE' || !current.manifest || !current.installer) {
      this._fail('UPDATE_NOT_AVAILABLE', '当前没有可下载的更新，请先检查更新。');
    }
    const installer = current.installer;
    if (installer.bytes > this.maxArtifactBytes) {
      this._fail('ARTIFACT_TOO_LARGE', '更新包超过大小限制。');
    }
    mkdirSync(this.downloadDir, { recursive: true });
    const finalFile = path.join(this.downloadDir, safeDownloadName(installer.name));
    const tempFile = `${finalFile}.${process.pid}.tmp`;
    this._persist('DOWNLOADING', { error: null, download: { file: finalFile, tempFile } });

    let handle = null;
    try {
      const response = await this.fetchImpl(current.artifactUrl, { cache: 'no-store' });
      if (!response.ok) {
        this._fail('HTTP_ERROR', `下载失败：HTTP ${response.status}`);
      }
      handle = openSync(tempFile, 'w', 0o600);
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of response.body) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > this.maxArtifactBytes) {
          this._fail('ARTIFACT_TOO_LARGE', '更新包超过大小限制。');
        }
        hash.update(buffer);
        writeSync(handle, buffer);
      }
      closeSync(handle);
      handle = null;
      this._persist('VERIFYING', { download: { file: finalFile, bytes } });

      if (bytes !== installer.bytes) {
        this._fail('SIZE_MISMATCH', '更新包大小与 manifest 不一致。');
      }
      const actualHash = hash.digest('hex');
      if (actualHash !== installer.sha256.toLowerCase()) {
        this._fail('HASH_MISMATCH', '更新包 SHA-256 与 manifest 不一致。');
      }
      const signature = this.inspectSignature(tempFile);
      const signerThumbprint = normalizeThumbprint(signature?.thumbprint);
      const trusted = new Set(this.trustedThumbprints.map(normalizeThumbprint));
      if (String(signature?.status) !== 'Valid') {
        this._fail('SIGNATURE_INVALID', '更新包签名状态不可信。');
      }
      if (!signerThumbprint || !trusted.has(signerThumbprint)) {
        this._fail('PUBLISHER_UNTRUSTED', '更新包发布者不在受信任指纹列表中。');
      }
      if (signerThumbprint !== normalizeThumbprint(installer.thumbprint)) {
        this._fail('MANIFEST_THUMBPRINT_MISMATCH', '更新包发布者与 manifest 不一致。');
      }
      rmSync(finalFile, { force: true });
      renameSync(tempFile, finalFile);
      return this._persist('READY', {
        latestVersion: current.latestVersion,
        download: {
          file: finalFile,
          bytes,
          sha256: actualHash,
          thumbprint: signerThumbprint,
        },
        error: null,
      });
    } catch (err) {
      if (handle != null) {
        try { closeSync(handle); } catch { /* ignore */ }
      }
      try { rmSync(tempFile, { force: true }); } catch { /* ignore */ }
      if (err instanceof UpdateServiceError) throw err;
      this._fail('DOWNLOAD_FAILED', err.message);
    }
  }

  /**
   * Called only after the independent updater process has been launched and
   * the main application is about to exit. This is not COMMITTED.
   */
  markHandoff(patch = {}) {
    const current = this.state();
    if (current.state !== 'READY') {
      throw new UpdateServiceError('UPDATE_NOT_READY', '只有 READY 状态可以交接给 Updater。');
    }
    return this._persist('HANDOFF_TO_UPDATER', { ...patch, error: null });
  }
}

export function createUpdateService(options) {
  return new UpdateService(options);
}
