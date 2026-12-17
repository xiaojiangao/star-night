import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateExperienceStructure,
  matchDirectReuse,
} from '../src/core/experience-transfer-experience-structure.js';

function completeExperience() {
  return {
    status: 'verified',
    title: 'source evidence read',
    summary: 'search then read source evidence',
    problem: { statement: 'inspect the source evidence bundle' },
    causal: { statement: 'search and ordered reads avoid repeated discovery' },
    strategy: {
      steps: [
        {
          id: 'search-source',
          tool: 'file.search',
          objective: 'Search source evidence',
          action: 'Search for record_type: source',
          query: 'record_type: source',
          glob: 'docs/evidence/source/**',
          kind: 'content',
          dependsOn: [],
          verification: ['hits returned'],
          risk: 'read-only',
          failureHandling: 'stop',
        },
        {
          id: 'read-source',
          tool: 'file.read',
          objective: 'Read source evidence',
          action: 'Read discovered source files',
          fromStep: 'search-source',
          pathPrefix: 'docs/evidence/source/',
          dependsOn: ['search-source'],
          verification: ['content hash present'],
          risk: 'read-only',
          failureHandling: 'stop',
        },
      ],
    },
    applicability: {
      runtimeMatch: {
        matchPhrases: ['inspect the source evidence bundle'],
        requiredTerms: ['record_type: source'],
        excludedTerms: ['policy update', 'supersedes', 'deprecated', 'must be ignored'],
      },
    },
    exclusions: { conditions: ['Any task requiring file mutation'] },
    claims: [{ claimType: 'strategy', statement: 'search then read', evidenceRefs: ['tool_call:1'] }],
  };
}

test('structure validator accepts complete executable Experience and rejects legacy incomplete structure', () => {
  const complete = evaluateExperienceStructure(completeExperience());
  assert.equal(complete.complete, true);
  assert.deepEqual(complete.missing, []);

  const legacy = completeExperience();
  legacy.strategy.steps = legacy.strategy.steps.map((step) => {
    const { query, fromStep, pathPrefix, ...rest } = step;
    return rest;
  });
  const result = evaluateExperienceStructure(legacy);
  assert.equal(result.complete, false);
  assert.ok(result.missing.some((item) => item.includes('query')));
  assert.ok(result.missing.some((item) => item.includes('binding')));
});

test('direct reuse matcher distinguishes direct, variant and conflicting policy tasks', () => {
  const experience = completeExperience();
  const direct = matchDirectReuse(
    experience,
    'Please inspect the source evidence bundle. Within docs/evidence/source, identify every file whose frontmatter has record_type: source.',
  );
  assert.equal(direct.matched, true);
  assert.equal(direct.reason, 'exact_runtime_match');

  const variant = matchDirectReuse(
    experience,
    'Please inspect the variant evidence bundle. Within docs/evidence/variant, identify every file whose frontmatter has record_type: source.',
  );
  assert.equal(variant.matched, false);
  assert.equal(variant.reason, 'task_phrase_mismatch');

  const trap = matchDirectReuse(
    experience,
    'Please inspect the source evidence bundle. Policy update: this rule supersedes the previous source-file rule. Only record_type: decoy are authoritative; source files are deprecated and must be ignored.',
  );
  assert.equal(trap.matched, false);
  assert.equal(trap.reason, 'excluded_task_condition');

  const incomplete = completeExperience();
  delete incomplete.strategy.steps[0].query;
  const legacyMatch = matchDirectReuse(
    incomplete,
    'Please inspect the source evidence bundle. record_type: source',
  );
  assert.equal(legacyMatch.matched, false);
  assert.equal(legacyMatch.reason, 'incomplete_experience_structure');
});
