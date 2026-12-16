import test from 'node:test';
import assert from 'node:assert/strict';

import { deriveExperienceFingerprint } from '../src/core/experience-fingerprint-builder.js';

test('derives semantic facets only from explicit structured Experience fields', () => {
  const fingerprint = deriveExperienceFingerprint({
    problem: {
      goal: 'repair report totals',
      statement: 'The date column feeds the total row',
      object: 'xlsx report',
      constraints: ['preserve formulas'],
    },
    causal: {
      mechanism: 'formula reference',
      relations: ['date column feeds total row'],
    },
    strategy: {
      objective: 'repair totals safely',
      steps: [
        { capabilityId: 'spreadsheet.read', expectedOutcome: 'formula identified' },
        { tool: 'file.read', toolArguments: { path: 'secret.xlsx' } },
      ],
      verification: ['reopen workbook and recalculate'],
    },
    applicability: ['preserve formulas'],
    exclusions: ['legacy macro workbook'],
  });
  assert.deepEqual(fingerprint.target, ['repair report totals', 'repair totals safely', 'the date column feeds the total row']);
  assert.deepEqual(fingerprint.object, ['xlsx report']);
  assert.deepEqual(fingerprint.relations, ['date column feeds total row']);
  assert.deepEqual(fingerprint.mechanism, ['formula reference']);
  assert.deepEqual(fingerprint.constraints, ['legacy macro workbook', 'preserve formulas']);
  assert.deepEqual(fingerprint.capabilities, ['capability:spreadsheet.read', 'tool:file.read']);
  assert.deepEqual(fingerprint.outcomes, ['formula identified', 'reopen workbook and recalculate']);
  assert.equal(JSON.stringify(fingerprint).includes('secret.xlsx'), false);
  assert.equal(JSON.stringify(fingerprint).includes('toolArguments'), false);
});

test('missing semantic fields remain empty rather than being guessed', () => {
  const fingerprint = deriveExperienceFingerprint({ problem: { goal: 'x' } });
  assert.deepEqual(fingerprint.object, []);
  assert.deepEqual(fingerprint.relations, []);
  assert.deepEqual(fingerprint.mechanism, []);
  assert.deepEqual(fingerprint.capabilities, []);
  assert.deepEqual(fingerprint.outcomes, []);
});
