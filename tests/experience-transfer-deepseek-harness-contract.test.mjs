import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../scripts/experience-transfer-deepseek-benchmark.mjs', import.meta.url), 'utf8');

test('cross-condition source Episode provenance remains in scope through production-loop validation', () => {
  const declaration = source.indexOf('const sourceEpisodes = [];');
  const extractionTrack = source.indexOf('let automaticLearningTrack;');
  const productionLoop = source.indexOf('// Production loop: real AgentRuntime Episodes');
  const crossConditionRead = source.indexOf('sourceEpisodes.map((item) => conditionProfileKey(item.conditionProfile))');
  assert.ok(declaration >= 0, 'source Episode collection must be declared');
  assert.ok(declaration < extractionTrack, 'source Episode collection must be declared outside the extraction try/catch');
  assert.ok(extractionTrack < productionLoop, 'production loop must follow extraction track');
  assert.ok(productionLoop < crossConditionRead, 'production loop must consume the same source Episode collection');
  assert.equal((source.match(/const sourceEpisodes = \[\];/g) ?? []).length, 1,
    'there must be one outer source Episode collection, not a block-local shadow');
});

test('failed automatic-learning acceptance is reflected in the benchmark process exit code', () => {
  const reportWrite = source.indexOf("writeFileSync(outputPath, JSON.stringify(benchmark, null, 2) + '\\n', 'utf8');");
  const failureExit = source.indexOf('if (automaticLearningLoop?.ok !== true) process.exitCode = 1;');
  assert.ok(reportWrite >= 0, 'diagnostic report must be persisted');
  assert.ok(failureExit > reportWrite, 'failed learning result must set a non-zero exit code after report persistence');
});

test('condition-profile provenance rejects absent or malformed expected and persisted profiles', () => {
  assert.match(source, /const expectedConditionProfileKey = conditionProfileKey\(seedFixture\.conditionProfile\);/);
  assert.match(source, /if \(!expectedConditionProfileKey \|\| !persistedConditionProfileKey/);
  assert.match(source, /const conditionProfilePersisted = Boolean\(expectedConditionProfileKey/);
  assert.match(source, /\|\| !conditionProfilePersisted\)/);
});

test('production learning failure report preserves structured comparison diagnostics without raw completions', () => {
  assert.match(source, /failureDiagnostics:\s*\{/);
  assert.match(source, /responseDiagnostics:\s*error\?\.responseDiagnostics\s*\?\?\s*null/);
  assert.match(source, /causeCode:\s*error\?\.causeCode\s*\?\?\s*null/);
  assert.doesNotMatch(source, /responseDiagnostics[\s\S]{0,300}rawCompletion/);
});

test('production learning loop captures verification provenance before independent positive settlement', () => {
  const productionLoop = source.slice(source.indexOf('// Production loop: real AgentRuntime Episodes'));
  assert.match(productionLoop, /settlementMode: 'automatic'/);
  assert.match(productionLoop, /workVerificationRefCaptured/);
  assert.match(productionLoop, /if \(!workVerificationRefCaptured\)/);
  assert.match(productionLoop, /trigger: 'independent_verification'/);
  assert.match(productionLoop, /passed: true/);
});

test('learning-only mode skips transfer arms without skipping cross-condition extraction', () => {
  assert.match(source, /const SKIP_TRANSFER_ARMS = process\.env\.STARTNIGHT_SKIP_TRANSFER_ARMS === 'true';/);
  assert.match(source, /LEARNING_DIAGNOSTIC_ONLY \|\| SKIP_TRANSFER_ARMS/);
  assert.match(source, /SKIP_TRANSFER_ARMS\s*\? 'production_learning_only'/);
  assert.match(source, /if \(LEARNING_DIAGNOSTIC_ONLY\) \{/);
  assert.match(source, /for \(let index = 0; index < LEARNING_EXTRACTION_REPEATS; index \+= 1\)/);
});
