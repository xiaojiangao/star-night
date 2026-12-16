#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import process from 'node:process';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

const branch = git(['branch', '--show-current']);
const allowedBranches = new Set([
  'feat/round12-six-arm-validation',
  // Dedicated fix branch for the production retrieval/context regression.
  'fix/round12-experience-context-allocation',
]);
if (!allowedBranches.has(branch)) {
  throw new Error(`Round12 must run from one of: ${[...allowedBranches].join(', ')}; current branch is ${branch || '(detached)'}.`);
}
const dirty = git(['status', '--porcelain']);
if (dirty) {
  throw new Error('Round12 requires a clean worktree. Commit or stash local changes before running.');
}

const baselineCommit = git(['rev-parse', 'HEAD']);
const repositoryRoot = process.cwd();
const repeats = Number(process.env.STARTNIGHT_ROUND12_REPEATS || 3);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
  throw new Error('STARTNIGHT_ROUND12_REPEATS must be an integer from 1 to 20.');
}

const baseUrl = String(
  process.env.STARTNIGHT_SERVER_URL || 'http://127.0.0.1:43117',
).replace(/\/+$/, '');
const profileId = process.env.STARTNIGHT_DEEPSEEK_PROFILE_ID || undefined;
const requestBody = JSON.stringify({
  model: 'deepseek-flash',
  ...(profileId ? { profileId } : {}),
  repositoryRoot,
  baselineCommit,
  repeats,
});

// The endpoint responds only after the complete evaluation. Node 22 fetch
// inherits Undici's 300s headersTimeout, which cannot be extended by
// AbortSignal.timeout. Use core HTTP and an explicit socket inactivity limit.
function postJson(url, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const request = http.request(new URL(url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      },
    }, (incoming) => {
      const chunks = [];
      incoming.on('data', (chunk) => chunks.push(chunk));
      incoming.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = {};
        try {
          parsed = raw ? JSON.parse(raw) : {};
        } catch {
          parsed = {};
        }
        resolve({
          status: incoming.statusCode ?? 0,
          ok: incoming.statusCode >= 200 && incoming.statusCode < 300,
          body: parsed,
        });
      });
      incoming.on('error', reject);
    });
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`Round12 HTTP request exceeded ${timeoutMs}ms socket inactivity timeout.`));
    });
    request.on('error', reject);
    request.end(payload);
  });
}

const response = await postJson(
  `${baseUrl}/api/experience/round12/run`,
  requestBody,
  60 * 60 * 1000,
);
const body = response.body;
if (!response.ok || body.ok !== true || !body.run) {
  process.stderr.write(JSON.stringify({
    ok: false,
    status: response.status,
    code: body.code ?? null,
    error: body.error ?? 'Round12 evaluation failed.',
  }, null, 2) + '\n');
  process.exitCode = 1;
} else {
  const outputDir = path.join(repositoryRoot, '.startnight', 'round12-results');
  mkdirSync(outputDir, { recursive: true });
  const runId = String(body.run.runId || `round12-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const outputPath = path.join(outputDir, `${runId}.json`);
  writeFileSync(outputPath, JSON.stringify(body, null, 2) + '\n', 'utf8');
  process.stdout.write(JSON.stringify({
    ok: true,
    baselineCommit,
    fixtureVersion: body.run.fixtureVersion,
    repeats: body.run.repeats,
    cases: body.run.caseIds?.length ?? 0,
    arms: body.run.arms,
    totalTrials: body.run.records?.length ?? 0,
    summary: body.run.summary,
    resultFile: path.relative(repositoryRoot, outputPath),
  }, null, 2) + '\n');
}
