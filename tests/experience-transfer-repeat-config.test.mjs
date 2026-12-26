import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const launcher = readFileSync(new URL('../scripts/launch-experience-transfer-deepseek-safe-storage.cjs', import.meta.url), 'utf8');
const benchmark = readFileSync(new URL('../scripts/experience-transfer-deepseek-benchmark.mjs', import.meta.url), 'utf8');

test('safe-storage launcher preserves caller extraction and workflow repeat overrides', () => {
  assert.match(launcher, /STARTNIGHT_LEARNING_EXTRACTION_REPEATS:\\s*process\\.env\\.STARTNIGHT_LEARNING_DIAGNOSTIC_ONLY === 'true'[\\s\\S]*?process\\.env\\.STARTNIGHT_LEARNING_EXTRACTION_REPEATS/);
  assert.match(launcher, /STARTNIGHT_LEARNING_EXTRACTION_REPEATS:[\\s\\S]*?\\|\\| '5'\\)/);
  assert.match(launcher, /STARTNIGHT_LEARNING_LOOP_REPEATS:\\s*String\\(process\\.env\\.STARTNIGHT_LEARNING_LOOP_REPEATS \\?\\? '5'\\)/);
  assert.doesNotMatch(launcher, /STARTNIGHT_LEARNING_LOOP_REPEATS:\\s*'3'/);
  assert.doesNotMatch(launcher, /STARTNIGHT_LEARNING_EXTRACTION_REPEATS:[^\\n]*\\? '0' : '3'/);
});

test('full learning extraction covers every distinct condition while retaining diagnostic-only zero', () => {
  assert.match(benchmark, /LEARNING_EXTRACTION_REPEATS >= incidentSeedFixtures\\.length && LEARNING_EXTRACTION_REPEATS <= 12/);
  assert.match(benchmark, /LEARNING_EXTRACTION_REPEATS === 0/);
  assert.match(benchmark, /STARTNIGHT_LEARNING_EXTRACTION_REPEATS must cover all/);
});

test('production learning loop supports all distinct fixtures with a dynamic minimum', () => {
  assert.match(benchmark, /minimumLoopRepeats = LEARNING_DIAGNOSTIC_ONLY \\? 1 : incidentSeedFixtures\\.length/);
  assert.match(benchmark, /maximumLoopRepeats = 10/);
  assert.match(benchmark, /loopRepeats >= minimumLoopRepeats && loopRepeats <= maximumLoopRepeats/);
  assert.match(benchmark, /incidentSeedFixtures\\.length \\+ '\\) and at most '/);
  assert.doesNotMatch(benchmark, /loopRepeats <= 4/);
  const mainStart = benchmark.indexOf('async function main()');
  const extractionPreflight = benchmark.indexOf('assert(Number.isInteger(LEARNING_EXTRACTION_REPEATS)', mainStart);
  const repeatPreflight = benchmark.indexOf('const loopRepeats = Number(', mainStart);
  const providerSetup = benchmark.indexOf('const router = createDefaultRouter(', mainStart);
  assert.ok(extractionPreflight >= 0 && repeatPreflight > extractionPreflight && providerSetup > repeatPreflight,
    'sampling configuration must fail before provider setup and any model calls');
});
