#!/usr/bin/env node

/**
 * B3.4/B3.5 local smoke test against the real Electron unpacked build.
 *
 * This does NOT replace the NSIS installer path: install/replace is simulated
 * by copying a prepared app directory. It exercises the real headless health
 * mode, real SQLite project probe, backup verification, rollback and user-data
 * preservation. NSIS + Authenticode end-to-end must still be verified on a
 * clean machine.
 *
 * Prerequisite: npm run build:renderer && npx electron-builder --win --x64 --dir
 * Run: node --no-warnings scripts/smoke-updater.mjs
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SCHEMA_VERSION } from '../src/core/db.js';
import { createProjectStore } from '../src/core/project-store.js';
import { UpdateInstaller } from '../src/core/update-installer.js';
import { createUpdateTransactionStore } from '../src/core/update-transaction.js';

const sourceApp = path.resolve('release/win-unpacked');
if (!existsSync(path.join(sourceApp, 'StartNight.exe'))) {
  console.error('缺少 release/win-unpacked，请先运行 electron-builder --dir。');
  process.exit(2);
}

const workspace = mkdtempSync(path.join(os.tmpdir(), 'startnight-updater-smoke-'));
const home = path.join(workspace, 'home');
process.env.STARTNIGHT_HOME = home;
mkdirSync(home, { recursive: true });

function readVersion(appDir) {
  const pkg = JSON.parse(readFileSync(path.join(appDir, 'resources', 'app', 'package.json'), 'utf8'));
  return pkg.version;
}

function prepareApp(name, version, breakHealth = false) {
  const target = path.join(workspace, name);
  cpSync(sourceApp, target, { recursive: true });
  const pkgFile = path.join(target, 'resources', 'app', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
  pkg.version = version;
  writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  if (breakHealth) {
    const mainFile = path.join(target, 'resources', 'app', 'desktop', 'main.js');
    writeFileSync(
      mainFile,
      `${readFileSync(mainFile, 'utf8')}\nif (process.argv.includes('--health-check')) process.exit(71);\n`,
    );
  }
  return target;
}

function makeProject(name) {
  const root = path.join(workspace, name);
  mkdirSync(root, { recursive: true });
  const projects = createProjectStore();
  try {
    const project = projects.acquire(root);
    project.db.exec('CREATE TABLE IF NOT EXISTS e2e_marker (value TEXT)');
    project.db.prepare('INSERT INTO e2e_marker (value) VALUES (?)').run('user-data-survives-update');
  } finally {
    projects.closeAll();
  }
  return root;
}

function verifyMarker(root) {
  const projects = createProjectStore();
  try {
    const project = projects.acquire(root);
    const row = project.db.prepare('SELECT value FROM e2e_marker LIMIT 1').get();
    return row?.value === 'user-data-survives-update';
  } finally {
    projects.closeAll();
  }
}

async function scenario({ name, targetVersion, breakHealth }) {
  const installDir = prepareApp(`${name}-install`, '0.1.0');
  const targetDir = prepareApp(`${name}-target`, targetVersion, breakHealth);
  const projectRoot = makeProject(`${name}-project`);
  const updaterDir = path.join(workspace, name, 'updater');
  const store = createUpdateTransactionStore({ baseDir: updaterDir });
  const installerFile = path.join(workspace, name, 'fake-0.1.1-setup.exe');
  mkdirSync(path.dirname(installerFile), { recursive: true });
  writeFileSync(installerFile, 'simulated installer');

  const installer = new UpdateInstaller({
    store,
    installDir,
    updaterDir,
    installer: installerFile,
    fromVersion: '0.1.0',
    toVersion: targetVersion,
    projectRoots: [projectRoot],
    schemaCompatibility: {
      minCurrent: 0,
      maxCurrent: SCHEMA_VERSION,
      expectedSchemaVersion: SCHEMA_VERSION,
      strategy: 'additive',
      rollbackReadable: true,
    },
    trustedThumbprints: ['796A6788B504519270B1D980F6616C53320395B9'],
    // This smoke uses directory copies rather than a real NSIS install, so
    // there is no Windows uninstall registry/shortcut state to snapshot.
    windowsInstall: {
      capture: () => ({
        snapshot: { registryKey: 'simulated', capturedAt: new Date().toISOString(), values: [] },
        hash: 'simulated',
      }),
      verifySignatures: () => [],
      verifyAfterUpdate: () => ({
        snapshot: { registryKey: 'simulated', values: [] },
        signatures: [],
      }),
      restore: () => ({ restored: true }),
      verifyAfterRollback: () => ({ snapshot: {}, signatures: [] }),
      assertNoUninstallerRunning: () => ({ running: false }),
    },
    policy: {
      installTimeoutMs: 120_000,
      mainExitTimeoutMs: 5_000,
      health: {
        startupTimeoutMs: 30_000,
        healthSuccesses: 3,
        healthIntervalMs: 250,
        crashWindowMs: 2_000,
        maxRetries: 0,
      },
    },
    runInstaller: async () => {
      rmSync(installDir, { recursive: true, force: true });
      cpSync(targetDir, installDir, { recursive: true });
      return { code: 0 };
    },
  });
  const result = await installer.run();
  const installedVersion = readVersion(installDir);
  const marker = verifyMarker(projectRoot);
  return {
    name,
    phase: result.phase,
    committed: result.committed,
    rolledBack: result.rolledBack,
    recoveryRequired: result.recoveryRequired,
    installedVersion,
    markerPreserved: marker,
    transactionId: result.transactionId,
    transactionDir: result.journal?._dir ?? null,
    error: result.error,
  };
}

function persistTransactionEvidence(result, evidenceRoot) {
  if (!result.transactionDir || !existsSync(result.transactionDir)) return null;
  const target = path.join(evidenceRoot, result.name, path.basename(result.transactionDir));
  mkdirSync(target, { recursive: true });
  for (const file of ['transaction.json', 'manifest.json', 'backup.sha256', 'updater.log']) {
    const source = path.join(result.transactionDir, file);
    if (existsSync(source)) copyFileSync(source, path.join(target, file));
  }
  const backupDir = path.join(result.transactionDir, 'backup');
  let backupFiles = 0;
  let backupBytes = 0;
  if (existsSync(backupDir)) {
    const stack = [backupDir];
    while (stack.length) {
      const current = stack.pop();
      for (const entry of readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) stack.push(absolute);
        else if (entry.isFile()) {
          backupFiles += 1;
          backupBytes += statSync(absolute).size;
        }
      }
    }
  }
  writeFileSync(path.join(target, 'evidence.json'), `${JSON.stringify({
    ...result,
    transactionDir: undefined,
    backup: { files: backupFiles, bytes: backupBytes },
    evidenceCapturedAt: Date.now(),
  }, null, 2)}\n`);
  return target;
}

try {
  const healthFailure = await scenario({
    name: 'health-failure',
    targetVersion: '0.1.1',
    breakHealth: true,
  });
  const success = await scenario({
    name: 'success',
    targetVersion: '0.1.1',
    breakHealth: false,
  });
  const summary = {
    installerMode: 'simulated-app-copy (NSIS/Authenticode e2e not covered)',
    environment: {
      platform: process.platform,
      os: os.release(),
      node: process.version,
      electronApp: sourceApp,
      generatedAt: new Date().toISOString(),
    },
    success,
    healthFailure,
  };
  const evidenceRoot = process.env.STARTNIGHT_SMOKE_EVIDENCE;
  if (evidenceRoot) {
    mkdirSync(evidenceRoot, { recursive: true });
    summary.evidence = {
      success: persistTransactionEvidence(success, evidenceRoot),
      healthFailure: persistTransactionEvidence(healthFailure, evidenceRoot),
    };
    writeFileSync(
      path.join(evidenceRoot, 'SUMMARY.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
  }
  console.log(JSON.stringify(summary, null, 2));
  const ok = success.phase === 'COMMITTED'
    && success.installedVersion === '0.1.1'
    && success.markerPreserved
    && healthFailure.phase === 'ROLLBACK_VERIFIED'
    && healthFailure.installedVersion === '0.1.0'
    && healthFailure.markerPreserved;
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
} finally {
  if (process.env.STARTNIGHT_SMOKE_KEEP === '1') {
    console.log(`WORKSPACE=${workspace}`);
  } else {
    try {
      rmSync(workspace, { recursive: true, force: true });
    } catch {
      // Electron may still be releasing files on Windows.
    }
  }
}
