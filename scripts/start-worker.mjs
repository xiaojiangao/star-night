#!/usr/bin/env node
/**
 * StartNight Remote Worker Node CLI (Scenario 2)
 *
 * Usage:
 *   node scripts/start-worker.mjs --coordinator http://100.64.0.10:8787 \
 *     --worker-id win-home --token my-secret --tags os:win,has:excel --data-keys q4-pdfs
 */

import os from 'node:os';
import { createWorkerClient } from '../src/core/registry/index.js';

function parseCsv(val) {
  if (!val) return [];
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const opts = {
    coordinator: process.env.STARNIGHT_COORDINATOR_URL || '',
    workerId: process.env.STARNIGHT_WORKER_ID || os.hostname(),
    token: process.env.STARNIGHT_CLUSTER_TOKEN || null,
    tags: [],
    dataKeys: [],
    heartbeatMs: 10_000,
    pollMs: 3_000,
    once: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = argv[i + 1];
    if (key === '--coordinator' && next) { opts.coordinator = next; i += 1; }
    else if (key === '--worker-id' && next) { opts.workerId = next; i += 1; }
    else if (key === '--token' && next) { opts.token = next; i += 1; }
    else if (key === '--tags' && next) { opts.tags = parseCsv(next); i += 1; }
    else if (key === '--data-keys' && next) { opts.dataKeys = parseCsv(next); i += 1; }
    else if (key === '--heartbeat-ms' && next) { opts.heartbeatMs = Number(next); i += 1; }
    else if (key === '--poll-ms' && next) { opts.pollMs = Number(next); i += 1; }
    else if (key === '--once') { opts.once = true; }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.coordinator) {
  console.error('Missing --coordinator <url> (or STARNIGHT_COORDINATOR_URL)');
  process.exit(1);
}

const client = createWorkerClient({
  baseUrl: opts.coordinator,
  workerId: opts.workerId,
  tags: opts.tags,
  dataKeys: opts.dataKeys,
  authToken: opts.token,
});

const reg = await client.register();
if (reg.status !== 200) {
  console.error(`[starnight-worker] register failed (HTTP ${reg.status}):`, reg.data);
  process.exit(1);
}
console.log(
  `[starnight-worker] registered id=${opts.workerId} trust=${reg.data?.entry?.trust} coordinator=${opts.coordinator}`,
);

let activeTaskCount = 0;

async function pollOnce() {
  const claimed = await client.claimTask();
  if (claimed.status !== 200 || !claimed.data?.task) return false;
  const task = claimed.data.task;
  activeTaskCount += 1;
  try {
    console.log(`[starnight-worker] executing task ${task.taskId} (kind=${task.kind})`);
    const resultPayload = JSON.stringify({
      workerId: opts.workerId,
      taskId: task.taskId,
      kind: task.kind,
      payloadRef: task.payloadRef ?? null,
      completedAt: new Date().toISOString(),
    });
    const uploaded = await client.uploadArtifact(resultPayload, {
      mediaType: 'application/json',
    });
    if (uploaded.status !== 201) {
      throw new Error(`artifact upload failed (HTTP ${uploaded.status})`);
    }
    await client.completeTask(task.taskId, { artifacts: [uploaded.data.artifactRef] });
    console.log(`[starnight-worker] completed task ${task.taskId}`);
    return true;
  } catch (err) {
    await client.completeTask(task.taskId, { error: err?.message || 'worker_error' });
    console.error(`[starnight-worker] failed task ${task.taskId}:`, err?.message);
    return true;
  } finally {
    activeTaskCount -= 1;
  }
}

if (opts.once) {
  await client.sendHeartbeat({ activeTaskCount });
  await pollOnce();
  process.exit(0);
}

const hbTimer = setInterval(() => {
  void client.sendHeartbeat({ activeTaskCount }).catch((err) => {
    console.error('[starnight-worker] heartbeat error:', err?.message);
  });
}, opts.heartbeatMs);

const pollTimer = setInterval(() => {
  if (activeTaskCount > 0) return;
  void pollOnce().catch((err) => {
    console.error('[starnight-worker] poll error:', err?.message);
  });
}, opts.pollMs);

function shutdown(signal) {
  console.log(`[starnight-worker] received ${signal}, exiting...`);
  clearInterval(hbTimer);
  clearInterval(pollTimer);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
