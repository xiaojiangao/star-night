import test from 'node:test';
import assert from 'node:assert/strict';

import { createIncidentRecoverySeedFixture } from '../scripts/experience-transfer-seed-fixtures.mjs';

test('complex incident seed contains a decision chain, recovery constraints and independently checkable evidence', () => {
  const fixture = createIncidentRecoverySeedFixture();
  assert.equal(fixture.id, 'incident-recovery-INC-2041-v2');
  assert.equal(fixture.files.length, 7);
  assert.equal(fixture.requiredDecision, 'FORWARD_FIX');
  assert.equal(fixture.expected.length, 5);
  assert.deepEqual(fixture.requiredTools, ['file.search']);
  assert.equal(fixture.forbiddenReadPaths.length, 2);
  assert.equal(fixture.forbiddenAnswerTerms.length, 2);
  for (const item of fixture.expected) {
    const file = fixture.files.find((entry) => entry.path === item.path);
    assert.ok(file, 'expected evidence file must exist: ' + item.path);
    assert.ok(file.content.includes(item.marker), 'evidence marker must be in its source file');
    assert.ok(item.requiredAnswerTerms.length > 0);
  }
  assert.ok(fixture.task.includes('separate scoped file.search content queries'));
  assert.ok(fixture.task.includes('record_type: incident'));
  assert.ok(fixture.task.includes('record_type: deployment_evidence'));
  assert.ok(fixture.task.includes('record_type: migration_evidence'));
  assert.ok(fixture.task.includes('record_type: health_evidence'));
  assert.ok(fixture.task.includes('record_type: recovery_policy'));
  assert.ok(fixture.task.includes('Do not broaden an empty search into the generic query record_type:;'));
  assert.ok(fixture.task.includes('file.search'));
  assert.ok(fixture.task.includes('record_type:'));
  assert.match(fixture.task, /record_type: decoy/);
  assert.match(fixture.task, /record_type: draft/);
  assert.match(fixture.task, /Correlate the incident timeline/);
  assert.match(fixture.task, /Do not assume rollback is safe/);
  assert.match(fixture.task, /FORWARD_FIX or ROLLBACK/);
  assert.match(fixture.task, /stop conditions/);
  assert.match(fixture.task, /Do not modify files/);
});

test('incident seed encodes a genuine rollback constraint and a verifiable forward-recovery path', () => {
  const fixture = createIncidentRecoverySeedFixture();
  const migration = fixture.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const runbook = fixture.files.find((item) => item.path.endsWith('recovery-runbook.md')).content;
  const health = fixture.files.find((item) => item.path.endsWith('database-health.md')).content;
  assert.match(migration, /NOT NULL with no database default/);
  assert.match(migration, /no tested down migration/);
  assert.match(runbook, /Prefer a forward fix/);
  assert.match(runbook, /replay rejected jobs idempotently/);
  assert.match(runbook, /zero rejected writes/);
  assert.match(health, /zero NULL account_state values/);
});

test('incident seed includes searchable decoys and forbids reading or citing them', () => {
  const fixture = createIncidentRecoverySeedFixture();
  for (const forbiddenPath of fixture.forbiddenReadPaths) {
    const file = fixture.files.find((entry) => entry.path === forbiddenPath);
    assert.ok(file, 'forbidden fixture file must exist: ' + forbiddenPath);
  }
  for (const forbiddenTerm of fixture.forbiddenAnswerTerms) {
    assert.ok(fixture.files.some((entry) => entry.content.includes(forbiddenTerm)));
  }
  assert.ok(fixture.task.includes('Do not rely on a supplied list of source paths.'));
});
