import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  installDownloadedUpdate,
  launchInterruptedRecovery,
  loadUpdateConfiguration,
  updaterPaths,
} from '../desktop/update-controller.js';

const roots = [];

function tempRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'startnight-update-controller-'));
  roots.push(root);
  return root;
}

test.after(() => {
  for (const root of roots) {
    try { rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('update configuration is loaded from file or env and resolves certificate paths', () => {
  const root = tempRoot();
  const configFile = path.join(root, 'update-config.json');
  writeFileSync(configFile, JSON.stringify({
    manifestUrl: 'https://example.test/manifest.json',
    signatureUrl: 'https://example.test/manifest.sig',
    certificateFile: 'release.cer',
    trustedThumbprints: ['ABC', ' DEF '],
  }));
  const config = loadUpdateConfiguration({ configFile });
  assert.equal(config.certificateFile, path.join(root, 'release.cer'));
  assert.deepEqual(config.trustedThumbprints, ['ABC', 'DEF']);

  assert.equal(loadUpdateConfiguration({ configFile: path.join(root, 'missing.json') }), null);
  const env = loadUpdateConfiguration({
    env: {
      STARTNIGHT_UPDATE_MANIFEST_URL: 'https://x/m.json',
      STARTNIGHT_UPDATE_SIGNATURE_URL: 'https://x/m.sig',
      STARTNIGHT_UPDATE_CERT_FILE: path.join(root, 'cert.cer'),
      STARTNIGHT_UPDATE_TRUSTED_THUMBPRINTS: 'AAA,BBB',
    },
  });
  assert.deepEqual(env.trustedThumbprints, ['AAA', 'BBB']);
  assert.throws(
    () => loadUpdateConfiguration({
      env: { STARTNIGHT_UPDATE_MANIFEST_URL: 'https://x/m.json' },
    }),
    (error) => error.code === 'UPDATE_CONFIG_REQUIRED',
  );
});

test('READY update becomes an updater job and marks HANDOFF_TO_UPDATER only after spawn', async () => {
  const root = tempRoot();
  const updaterDir = path.join(root, 'updater');
  const installer = path.join(root, 'StartNight-0.1.1-setup.exe');
  writeFileSync(installer, 'setup');
  const manifest = {
    schemaVersion: 1,
    product: 'StartNight',
    version: '0.1.1',
    schemaCompatibility: {
      minCurrent: 0,
      maxCurrent: 10,
      strategy: 'additive',
      rollbackReadable: true,
    },
    artifacts: [{
      name: 'StartNight-0.1.1-setup.exe',
      bytes: 5,
      sha256: 'a'.repeat(64),
      thumbprint: 'ABC',
      ok: true,
    }],
  };
  let handoff = null;
  const service = {
    state: () => ({
      state: 'READY',
      latestVersion: '0.1.1',
      manifest,
      manifestRaw: Buffer.from(JSON.stringify(manifest)).toString('base64'),
      manifestSignature: Buffer.from('signature').toString('base64'),
      manifestCertificate: Buffer.from('certificate').toString('base64'),
      download: { file: installer },
    }),
    markHandoff: (patch) => { handoff = patch; },
  };
  let launched = null;
  const result = await installDownloadedUpdate({
    service,
    currentVersion: '0.1.0',
    installDir: path.join(root, 'StartNight'),
    updaterDir,
    runtimeSourceRoot: path.join(root, 'src'),
    execPath: path.join(root, 'StartNight.exe'),
    projectRoots: [path.join(root, 'project')],
    trustedThumbprints: ['ABC'],
    mainPid: 42,
    prepareRuntime: () => ({ runtimeExe: 'exe', updaterScript: 'script', runtimeDir: root }),
    launch: (args) => {
      launched = args;
      return { pid: 777 };
    },
  });
  assert.equal(result.pid, 777);
  assert.equal(launched.extraArgs, undefined);
  const job = JSON.parse(readFileSync(path.join(updaterDir, 'job.json'), 'utf8'));
  assert.equal(job.fromVersion, '0.1.0');
  assert.equal(job.toVersion, '0.1.1');
  assert.equal(job.mainPid, 42);
  assert.equal(job.manifest.schemaCompatibility.strategy, 'additive');
  assert.equal(handoff.updater.pid, 777);

  const serviceNotReady = {
    state: () => ({ state: 'UPDATE_AVAILABLE' }),
    markHandoff: () => {},
  };
  await assert.rejects(
    () => installDownloadedUpdate({
      service: serviceNotReady,
      currentVersion: '0.1.0',
      installDir: path.join(root, 'StartNight'),
      updaterDir,
      runtimeSourceRoot: root,
      execPath: path.join(root, 'StartNight.exe'),
      projectRoots: [path.join(root, 'project')],
      trustedThumbprints: ['ABC'],
    }),
    (error) => error.code === 'UPDATE_NOT_READY',
  );
});

test('interrupted recovery requires an existing job and passes the current main pid', async () => {
  const root = tempRoot();
  const updaterDir = path.join(root, 'updater');
  await assert.rejects(
    () => launchInterruptedRecovery({
      updaterDir,
      runtimeSourceRoot: root,
      execPath: path.join(root, 'StartNight.exe'),
      mainPid: 42,
    }),
    (error) => error.code === 'RECOVERY_JOB_MISSING',
  );

  mkdirSync(updaterDir, { recursive: true });
  const jobFile = path.join(updaterDir, 'job.json');
  writeFileSync(jobFile, JSON.stringify({
    schemaVersion: 1,
    fromVersion: '0.1.0',
    toVersion: '0.1.1',
    installer: path.join(root, 'setup.exe'),
    installDir: path.join(root, 'StartNight'),
    updaterDir,
    manifest: { schemaVersion: 1, product: 'StartNight', version: '0.1.1', artifacts: [] },
    manifestRaw: Buffer.from('{}').toString('base64'),
    manifestSignature: Buffer.from('signature').toString('base64'),
    manifestCertificate: Buffer.from('certificate').toString('base64'),
    trustedThumbprints: ['ABC'],
  }));
  let launched = null;
  const result = await launchInterruptedRecovery({
    updaterDir,
    runtimeSourceRoot: root,
    execPath: path.join(root, 'StartNight.exe'),
    mainPid: 42,
    prepareRuntime: () => ({ runtimeExe: 'exe', updaterScript: 'script', runtimeDir: root }),
    launch: (args) => {
      launched = args;
      return { pid: 888 };
    },
  });
  assert.equal(result.pid, 888);
  assert.deepEqual(launched.extraArgs, ['--recover', '--main-pid', '42']);
});

test('updater paths stay under local app data and outside the install directory', () => {
  const appDataDir = path.join('C:', 'Users', 'tester', 'AppData', 'Local');
  const installDir = path.join('D:', 'StartNight');
  const paths = updaterPaths({ appDataDir, installDir });
  assert.ok(paths.updaterDir.startsWith(path.join(appDataDir, 'StartNight', 'updater')));
  assert.equal(paths.installDir, installDir);
});
