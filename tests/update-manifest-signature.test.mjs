import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  createPrivateKey,
  sign,
  X509Certificate,
  constants,
} from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  UpdateVerificationError,
  verifyManifestSignature,
} from '../src/core/update-verifier.js';

function opensslAvailable() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('R1.1-B3：更新 manifest 必须由受信任证书签名', (t) => {
  if (!opensslAvailable()) {
    t.skip('openssl 不可用');
    return;
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-manifest-'));
  const keyFile = path.join(dir, 'test.key');
  const certFile = path.join(dir, 'test.cer');
  const manifestFile = path.join(dir, 'manifest.json');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '1',
      '-subj', '/CN=StartNight Test Manifest',
    ], { stdio: 'ignore' });
    const manifest = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      product: 'StartNight',
      version: '0.1.1',
      artifacts: [{
        name: 'StartNight-0.1.1-setup.exe',
        bytes: 1,
        sha256: '0'.repeat(64),
        thumbprint: 'AA',
        ok: true,
      }],
      allVerified: true,
    }));
    writeFileSync(manifestFile, manifest);
    const key = createPrivateKey(readFileSync(keyFile));
    const signature = sign('sha256', manifest, {
      key,
      padding: constants.RSA_PKCS1_PADDING,
    });
    const certificate = readFileSync(certFile);
    const cert = new X509Certificate(certificate);
    const thumbprint = cert.fingerprint256;
    const sha1 = cert.fingerprint;

    const result = verifyManifestSignature({
      manifest,
      signature,
      certificate,
      trustedThumbprints: [thumbprint],
    });
    assert.equal(result.valid, true);
    assert.equal(result.thumbprint.replace(/[^0-9A-F]/g, ''), sha1.replace(/[^0-9A-F]/g, ''));

    assert.throws(
      () => verifyManifestSignature({
        manifest: Buffer.from(`${manifest.toString()}\n`),
        signature,
        certificate,
        trustedThumbprints: [thumbprint],
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'MANIFEST_SIGNATURE_INVALID',
    );
    assert.throws(
      () => verifyManifestSignature({
        manifest,
        signature,
        certificate,
        trustedThumbprints: ['DEADBEEF'],
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'MANIFEST_PUBLISHER_UNTRUSTED',
    );
    assert.throws(
      () => verifyManifestSignature({
        manifest,
        signature,
        certificate,
        trustedThumbprints: [],
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'TRUST_NOT_CONFIGURED',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
