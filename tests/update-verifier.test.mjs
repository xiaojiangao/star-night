import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  UpdateVerificationError,
  checkForUpdate,
  compareVersions,
  parseUpdateManifest,
  readUpdateManifest,
  validateManifestWindow,
  verifyUpdateArtifact,
} from '../src/core/update-verifier.js';

const THUMBPRINT = 'AABBCCDDEEFF00112233445566778899AABBCCDD';

function fixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-'));
  const artifactFile = path.join(dir, 'StartNight-0.1.1-setup.exe');
  const body = Buffer.from('fake installer payload');
  writeFileSync(artifactFile, body);
  const now = Date.now();
  const manifest = {
    schemaVersion: 1,
    product: 'StartNight',
    version: '0.1.1',
    sequence: 1,
    publishedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 86_400_000).toISOString(),
    minCurrentVersion: '0.1.0',
    artifacts: [{
      name: 'StartNight-0.1.1-setup.exe',
      bytes: body.length,
      sha256: createHash('sha256').update(body).digest('hex'),
      signature: 'Valid',
      signer: 'CN=StartNight Dev',
      thumbprint: THUMBPRINT,
      ok: true,
    }],
    allVerified: true,
  };
  const manifestFile = path.join(dir, 'release-manifest.json');
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  return { dir, artifactFile, manifest, manifestFile };
}

function trusted() {
  return [{ status: 'Valid', thumbprint: THUMBPRINT, signer: 'CN=StartNight Dev' }];
}

test('R1.1-B：受信任安装包通过 SHA-256 与 Authenticode 指纹校验', () => {
  const { dir, artifactFile, manifestFile } = fixture();
  try {
    const result = checkForUpdate({
      manifestFile,
      artifactFile,
      currentVersion: '0.1.0',
      trustedThumbprints: [THUMBPRINT],
      inspectSignature: () => trusted()[0],
    });
    assert.equal(result.updateAvailable, true);
    assert.equal(result.latestVersion, '0.1.1');
    assert.equal(result.verified.valid, true);
    assert.equal(result.verified.thumbprint, THUMBPRINT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R1.1-B：未配置信任、hash 不符、未签名或错误指纹均拒绝更新', () => {
  const { dir, artifactFile, manifest } = fixture();
  try {
    assert.throws(
      () => verifyUpdateArtifact({ artifactFile, manifest, trustedThumbprints: [], inspectSignature: () => trusted()[0] }),
      (err) => err instanceof UpdateVerificationError && err.code === 'TRUST_NOT_CONFIGURED',
    );
    assert.throws(
      () => verifyUpdateArtifact({
        artifactFile,
        manifest: { ...manifest, artifacts: [{ ...manifest.artifacts[0], sha256: '0'.repeat(64) }] },
        trustedThumbprints: [THUMBPRINT],
        inspectSignature: () => trusted()[0],
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'HASH_MISMATCH',
    );
    assert.throws(
      () => verifyUpdateArtifact({
        artifactFile,
        manifest,
        trustedThumbprints: [THUMBPRINT],
        inspectSignature: () => ({ status: 'NotSigned', thumbprint: '' }),
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'SIGNATURE_INVALID',
    );
    assert.throws(
      () => verifyUpdateArtifact({
        artifactFile,
        manifest,
        trustedThumbprints: [THUMBPRINT],
        inspectSignature: () => ({ status: 'Valid', thumbprint: 'DEADBEEF' }),
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'PUBLISHER_UNTRUSTED',
    );
    assert.throws(
      () => verifyUpdateArtifact({
        artifactFile,
        manifest: { ...manifest, artifacts: [{ ...manifest.artifacts[0], thumbprint: 'DEADBEEF' }] },
        trustedThumbprints: [THUMBPRINT, 'DEADBEEF'],
        inspectSignature: () => trusted()[0],
      }),
      (err) => err instanceof UpdateVerificationError && err.code === 'MANIFEST_THUMBPRINT_MISMATCH',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R1.1-B3：manifest 过期、时间异常、重放与降级均被拒绝', () => {
  const now = Date.now();
  const base = {
    schemaVersion: 1,
    product: 'StartNight',
    version: '0.1.1',
    sequence: 5,
    publishedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    artifacts: [],
  };
  assert.throws(
    () => parseUpdateManifest(JSON.stringify({ ...base, sequence: 0 })),
    (error) => error.code === 'MANIFEST_SEQUENCE',
  );
  assert.throws(
    () => parseUpdateManifest(JSON.stringify({ ...base, expiresAt: undefined })),
    (error) => error.code === 'MANIFEST_TIME_REQUIRED',
  );
  assert.throws(
    () => validateManifestWindow({ ...base, expiresAt: new Date(now - 1_000).toISOString() }),
    (error) => error.code === 'MANIFEST_EXPIRED',
  );
  assert.throws(
    () => validateManifestWindow(base, { currentVersion: '0.1.0', lastAcceptedSequence: 6 }),
    (error) => error.code === 'MANIFEST_REPLAY',
  );
  assert.throws(
    () => validateManifestWindow(base, {
      currentVersion: '0.1.0',
      lastAcceptedVersion: '0.1.2',
    }),
    (error) => error.code === 'MANIFEST_REPLAY',
  );
  assert.throws(
    () => validateManifestWindow(
      { ...base, minCurrentVersion: '0.1.1' },
      { currentVersion: '0.1.0' },
    ),
    (error) => error.code === 'UPDATE_PATH_REQUIRED',
  );
  assert.throws(
    () => validateManifestWindow(base, { currentVersion: '0.1.2' }),
    (error) => error.code === 'MANIFEST_ROLLBACK',
  );
  const window = validateManifestWindow(base, { currentVersion: '0.1.0' });
  assert.ok(window.expiresAt > window.publishedAt);
});

test('R1.1-B：版本比较、同版本不提示更新、manifest 基本校验', () => {
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.0.9', '0.1.0'), -1);

  const { dir, manifestFile } = fixture();
  try {
    const current = checkForUpdate({
      manifestFile,
      currentVersion: '0.1.1',
      trustedThumbprints: [THUMBPRINT],
      inspectSignature: () => trusted()[0],
    });
    assert.equal(current.updateAvailable, false);

    assert.throws(
      () => readUpdateManifest(path.join(dir, 'missing.json')),
      (err) => err instanceof UpdateVerificationError && err.code === 'MANIFEST_INVALID',
    );
    const badFile = path.join(dir, 'bad.json');
    writeFileSync(badFile, JSON.stringify({ schemaVersion: 1, product: 'Other', version: '1.0.0', artifacts: [] }));
    assert.throws(
      () => readUpdateManifest(badFile),
      (err) => err instanceof UpdateVerificationError && err.code === 'MANIFEST_PRODUCT',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
