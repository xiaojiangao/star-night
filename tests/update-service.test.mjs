import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  sign,
  X509Certificate,
  constants,
} from 'node:crypto';
import {
  createServer as createHttpServer,
} from 'node:http';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  UpdateService,
  UpdateServiceError,
} from '../src/core/update-service.js';

function opensslAvailable() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function startServer(routes) {
  const server = createHttpServer((req, res) => {
    const handler = routes[req.url];
    if (!handler) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    handler(req, res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

test('R1.1-B3.1/B3.2：签名 manifest 检查、下载、hash 与发布者校验', async (t) => {
  if (!opensslAvailable()) {
    t.skip('openssl 不可用');
    return;
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-service-'));
  const keyFile = path.join(dir, 'key.pem');
  const certFile = path.join(dir, 'cert.cer');
  const artifact = Buffer.from('setup artifact bytes');
  const artifactHash = createHash('sha256').update(artifact).digest('hex');
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-days', '1',
      '-subj', '/CN=StartNight Update Test',
    ], { stdio: 'ignore' });
    const certificate = readFileSync(certFile);
    const thumbprint = new X509Certificate(certificate).fingerprint256;
    const key = createPrivateKey(readFileSync(keyFile));
    const manifest = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      product: 'StartNight',
      version: '0.1.1',
      sequence: 2,
      publishedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      minCurrentVersion: '0.1.0',
      artifacts: [{
        name: 'StartNight-0.1.1-setup.exe',
        bytes: artifact.length,
        sha256: artifactHash,
        thumbprint,
        ok: true,
      }],
      allVerified: true,
    }));
    const signature = sign('sha256', manifest, {
      key,
      padding: constants.RSA_PKCS1_PADDING,
    });
    const { server, base } = await startServer({
      '/manifest.json': (req, res) => { res.end(manifest); },
      '/manifest.sig': (req, res) => { res.end(signature); },
      '/StartNight-0.1.1-setup.exe': (req, res) => { res.end(artifact); },
    });
    try {
      const stateFile = path.join(dir, 'state.json');
      const service = new UpdateService({
        currentVersion: '0.1.0',
        manifestUrl: `${base}/manifest.json`,
        signatureUrl: `${base}/manifest.sig`,
        certificateFile: certFile,
        trustedThumbprints: [thumbprint],
        stateFile,
        downloadDir: path.join(dir, 'downloads'),
        inspectSignature: () => ({ status: 'Valid', thumbprint }),
      });

      const checked = await service.check();
      assert.equal(checked.state, 'UPDATE_AVAILABLE');
      assert.equal(checked.latestVersion, '0.1.1');

      const downloaded = await service.download();
      assert.equal(downloaded.state, 'READY');
      assert.equal(downloaded.download.sha256, artifactHash);
      assert.equal(downloaded.download.thumbprint.replace(/[^0-9A-F]/g, ''), thumbprint.replace(/[^0-9A-F]/g, ''));
      assert.equal(readFileSync(downloaded.download.file).toString(), artifact.toString());
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R1.1-B3.2：篡改 manifest 或安装包时拒绝进入 READY', async (t) => {
  if (!opensslAvailable()) {
    t.skip('openssl 不可用');
    return;
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-reject-'));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.cer'),
      '-days', '1', '-subj', '/CN=StartNight Update Reject',
    ], { stdio: 'ignore' });
    const certFile = path.join(dir, 'cert.cer');
    const certificate = readFileSync(certFile);
    const thumbprint = new X509Certificate(certificate).fingerprint256;
    const key = createPrivateKey(readFileSync(path.join(dir, 'key.pem')));
    const goodArtifact = Buffer.from('good');
    const manifest = Buffer.from(JSON.stringify({
      schemaVersion: 1,
      product: 'StartNight',
      version: '0.1.1',
      sequence: 2,
      publishedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      minCurrentVersion: '0.1.0',
      artifacts: [{
        name: 'StartNight-0.1.1-setup.exe',
        bytes: goodArtifact.length,
        sha256: createHash('sha256').update(goodArtifact).digest('hex'),
        thumbprint,
        ok: true,
      }],
    }));
    const sig = sign('sha256', manifest, { key, padding: constants.RSA_PKCS1_PADDING });
    const badArtifact = Buffer.from('bad!');
    const { server, base } = await startServer({
      '/manifest.json': (req, res) => { res.end(manifest); },
      '/manifest.sig': (req, res) => { res.end(sig); },
      '/StartNight-0.1.1-setup.exe': (req, res) => { res.end(badArtifact); },
    });
    try {
      const service = new UpdateService({
        currentVersion: '0.1.0',
        manifestUrl: `${base}/manifest.json`,
        signatureUrl: `${base}/manifest.sig`,
        certificateFile: certFile,
        trustedThumbprints: [thumbprint],
        stateFile: path.join(dir, 'state.json'),
        downloadDir: path.join(dir, 'downloads'),
        inspectSignature: () => ({ status: 'Valid', thumbprint }),
      });
      await service.check();
      await assert.rejects(
        () => service.download(),
        (err) => err instanceof UpdateServiceError && err.code === 'HASH_MISMATCH',
      );
      assert.equal(service.state().state, 'FAILED');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    const badSig = Buffer.from(sig);
    badSig[0] ^= 0xff;
    const { server: server2, base: base2 } = await startServer({
      '/manifest.json': (req, res) => { res.end(manifest); },
      '/manifest.sig': (req, res) => { res.end(badSig); },
    });
    try {
      const badService = new UpdateService({
        currentVersion: '0.1.0',
        manifestUrl: `${base2}/manifest.json`,
        signatureUrl: `${base2}/manifest.sig`,
        certificateFile: certFile,
        trustedThumbprints: [thumbprint],
        stateFile: path.join(dir, 'bad-state.json'),
        downloadDir: path.join(dir, 'bad-downloads'),
      });
      await assert.rejects(
        () => badService.check(),
        (err) => err?.code === 'MANIFEST_SIGNATURE_INVALID',
      );
      assert.equal(badService.state().state, 'FAILED');
    } finally {
      await new Promise((resolve) => server2.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
