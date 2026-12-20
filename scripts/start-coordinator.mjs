#!/usr/bin/env node
/**
 * StartNight Coordinator Server CLI (Scenario 2 & Scenario 3)
 *
 * Usage:
 *   node scripts/start-coordinator.mjs --port 8787 --host 0.0.0.0 --token my-secret \
 *     --state-file .starnight/registry.json --artifact-dir .starnight/artifacts
 */

import path from 'node:path';
import {
  FileRegistryStore,
  TaskCoordinator,
  createCoordinatorServer,
} from '../src/core/registry/index.js';

function parseArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 8787,
    token: process.env.STARNIGHT_CLUSTER_TOKEN || null,
    stateFile: path.resolve('.starnight/registry.json'),
    artifactDir: path.resolve('.starnight/artifacts'),
    sweepMs: 15_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--host' && next) { opts.host = next; i += 1; }
    else if (key === '--port' && next) { opts.port = Number(next); i += 1; }
    else if (key === '--token' && next) { opts.token = next; i += 1; }
    else if (key === '--state-file' && next) { opts.stateFile = path.resolve(next); i += 1; }
    else if (key === '--artifact-dir' && next) { opts.artifactDir = path.resolve(next); i += 1; }
    else if (key === '--sweep-ms' && next) { opts.sweepMs = Number(next); i += 1; }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const registry = new FileRegistryStore({ filePath: opts.stateFile });
const loaded = await registry.load();
const coordinator = new TaskCoordinator({ registry });
const server = createCoordinatorServer({
  registry,
  coordinator,
  authToken: opts.token,
  artifactDir: opts.artifactDir,
});

const info = await server.listen(opts.port, opts.host);
console.log(
  `[starnight-coordinator] listening on ${info.baseUrl} (loaded=${loaded.loaded}, state=${opts.stateFile}, artifacts=${opts.artifactDir})`,
);

const sweepTimer = setInterval(() => {
  registry.sweepExpired();
  coordinator.reclaimExpiredLeases();
}, opts.sweepMs);
sweepTimer.unref?.();

async function shutdown(signal) {
  console.log(`[starnight-coordinator] received ${signal}, shutting down...`);
  clearInterval(sweepTimer);
  await registry.flush();
  await server.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
