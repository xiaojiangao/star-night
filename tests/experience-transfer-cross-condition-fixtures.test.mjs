import test from 'node:test';
import assert from 'node:assert/strict';

import { createIncidentRecoveryCrossConditionFixtures, rebaseIncidentFixtureContent } from '../scripts/experience-transfer-cross-condition-fixtures.mjs';

test('cross-condition fixtures vary facts, evidence paths and recovery constraints while retaining a reusable investigation method', () => {
  const fixtures = createIncidentRecoveryCrossConditionFixtures();
  assert.equal(fixtures.length, 5);
  assert.equal(new Set(fixtures.map((item) => item.id)).size, 5);
  assert.equal(new Set(fixtures.map((item) => item.condition)).size, 5);
  assert.ok(fixtures.every((item) => (
    item.conditionProfile?.schemaVersion === 1
    && item.conditionProfile.taxonomy === 'incident-recovery'
    && Object.keys(item.conditionProfile.dimensions ?? {}).length >= 2
  )), 'every fixture must carry a valid host-declared condition profile');
  assert.equal(new Set(fixtures.map((item) => JSON.stringify(item.conditionProfile))).size, 5,
    'five fixtures must represent five semantically distinct condition profiles');
  assert.ok(fixtures.every((item) => (
    JSON.stringify(Object.keys(item.conditionProfile.dimensions).sort())
      === JSON.stringify(['change_type', 'rollback_safety', 'write_contract', 'writer_compatibility'])
  )), 'all condition profiles must share one comparable semantic dimension schema');
  assert.deepEqual(fixtures.slice(0, 3).map((item) => item.conditionProfile.dimensions.write_contract), [
    'account-lifecycle-state',
    'payment-settlement-state',
    'tenant-ordering-revision',
  ], 'unsafe schema-write fixtures differ by their actual business write contract, not incident identifiers');
  assert.ok(fixtures.slice(0, 3).every((item) => (
    item.conditionProfile.dimensions.change_type === 'schema-write-contract'
    && item.conditionProfile.dimensions.writer_compatibility === 'incompatible'
    && item.conditionProfile.dimensions.rollback_safety === 'unsafe'
  )), 'the three unsafe variants retain the same shared risk preconditions');
  const contractEvidence = [
    { contract: 'account-lifecycle-state', terms: ['account_state', 'legacy worker', 'NOT NULL', 'no tested down migration'] },
    { contract: 'payment-settlement-state', terms: ['payment_status', 'legacy settlement worker', 'NOT NULL', 'no tested down migration'] },
    { contract: 'tenant-ordering-revision', terms: ['tenant_revision', 'warehouse sync worker', 'NOT NULL', 'no tested down migration'] },
    { contract: 'identity-token-signing', terms: ['session_epoch', 'previous key', 'No database schema migration was applied', 'signing key'] },
    { contract: 'catalog-stock-revision', terms: ['stock_revision', 'batch consumer', 'nullable', 'tested down migration'] },
  ];
  for (const [index, evidence] of contractEvidence.entries()) {
    const fixture = fixtures[index];
    const sourceText = fixture.files.map((item) => item.content).join('\\n');
    assert.equal(fixture.conditionProfile.dimensions.write_contract, evidence.contract);
    for (const term of evidence.terms) {
      assert.ok(sourceText.toLowerCase().includes(term.toLowerCase()),
        'condition profile contract ' + evidence.contract + ' must be grounded in fixture evidence: ' + term);
    }
  }
  assert.deepEqual(fixtures.map((item) => item.requiredDecision), ['FORWARD_FIX', 'FORWARD_FIX', 'FORWARD_FIX', 'ROLLBACK', 'ROLLBACK']);

  for (const fixture of fixtures) {
    assert.equal(fixture.files.length, 7);
    assert.equal(fixture.expected.length, 5);
    assert.ok(fixture.task.includes('separate scoped file.search content queries'));
    assert.ok(fixture.task.includes('Correlate the incident timeline'));
    assert.ok(fixture.task.includes('Do not assume rollback is safe'));
    assert.ok(fixture.task.includes('Do not modify files'));
    assert.ok(fixture.task.includes('state a conditional decision rule rather than a blanket rollback prohibition'));
    assert.ok(fixture.task.includes('Reusable method applicability: read-only incident recovery analysis'));
    assert.ok(fixture.task.includes('Do not prescribe or claim execution of remediation, replay, deployment, or rollback actions'));
    assert.ok(fixture.task.includes('not a reusable verification method or Experience Claim'));
    assert.doesNotMatch(fixture.task, /Provide an ordered recovery procedure/);
    const runbookContent = fixture.files.find((file) => file.path.endsWith('/recovery-runbook.md')).content;
    assert.ok(runbookContent.includes("Before selecting an application rollback, verify whether a schema migration occurred, whether the current schema remains backward-compatible with the previous writer, and whether any down migration exists and has been tested. Skipping these checks when a migration changed constraints can restore incompatible constraints and reject writes."));
    assert.doesNotMatch(runbookContent, /replay rejected jobs idempotently|reconcile affected catalog updates idempotently/);
    assert.ok(fixture.task.includes('whether any down migration exists and has been tested'));
    for (const item of fixture.expected) {
      const source = fixture.files.find((file) => file.path === item.path);
      assert.ok(source, 'expected evidence path must exist: ' + item.path);
      assert.ok(source.content.includes(item.marker), 'marker must be grounded in the expected source');
      assert.ok(item.requiredAnswerTerms.length > 0);
      assert.ok(!item.requiredAnswerTerms.some((term) => term.length > 180),
        'answer verification must not require verbatim reproduction of a long policy paragraph');
      if (item.path.endsWith('/recovery-runbook.md')) {
        for (const term of ['backward-compatible', 'down migration', 'incompatible constraints', 'reject writes']) {
          assert.ok(item.requiredAnswerTerms.includes(term),
            'runbook answer contract must preserve decision-relevant risk fact: ' + term);
        }
      }
      assert.ok(fixture.task.includes(item.path), 'task must explicitly request evidence path: ' + item.path);
    assert.ok(fixture.task.includes('exact two-word phrase "reject writes"'),
      'task must explicitly call out the exact required wording to avoid an inflection mismatch');
      for (const term of item.requiredAnswerTerms) {
        assert.ok(fixture.task.includes(term), 'task must explicitly request required answer fact: ' + term);
      }
    }
    for (const forbiddenPath of fixture.forbiddenReadPaths) {
      assert.ok(fixture.files.some((file) => file.path === forbiddenPath));
    }
  }

  assert.notEqual(fixtures[0].expected[0].path, fixtures[1].expected[0].path);
  assert.notEqual(fixtures[0].expected[0].marker, fixtures[1].expected[0].marker);
  assert.match(fixtures[0].task, /billing-api/);
  assert.equal(fixtures.slice(0, 3).filter((item) => item.requiredDecision === 'FORWARD_FIX').length, 3);
  assert.match(fixtures[1].task, /payment-api/);
  assert.match(fixtures[2].task, /fulfillment-api/);
  assert.match(fixtures[3].task, /identity-api/);
  assert.match(fixtures[4].task, /catalog-api/);
});

test('cross-condition fixtures encode distinct causal and rollback facts, not relabelled copies', () => {
  const fixtures = createIncidentRecoveryCrossConditionFixtures();
  const [billing, payment, fulfillment, identity, catalog] = fixtures;
  const billingMigration = billing.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const paymentMigration = payment.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const fulfillmentMigration = fulfillment.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const identityMigration = identity.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const catalogMigration = catalog.files.find((item) => item.path.endsWith('schema-migration.md')).content;
  const identityRunbook = identity.files.find((item) => item.path.endsWith('recovery-runbook.md')).content;
  const identityDeployment = identity.files.find((item) => item.path.endsWith('deployment-change.md')).content;
  const billingRunbook = billing.files.find((item) => item.path.endsWith('recovery-runbook.md')).content;
  const catalogRunbook = catalog.files.find((item) => item.path.endsWith('recovery-runbook.md')).content;

  assert.match(billingMigration, /account_state as NOT NULL/);
  assert.match(paymentMigration, /payment_status as NOT NULL/);
  assert.match(fulfillmentMigration, /tenant_revision as NOT NULL/);
  assert.match(paymentMigration, /no tested down migration/);
  assert.match(fulfillmentMigration, /no tested down migration/);
  assert.match(identityMigration, /session_epoch remains nullable/);
  assert.match(identityMigration, /No database schema migration was applied/);
  assert.match(identityRunbook, /rollback to release 7.3.0 is safe/);
  assert.match(identityDeployment, /rotate the active signing key/);
  assert.doesNotMatch(identityDeployment, /persist token_state and session_epoch/);
  assert.match(catalogMigration, /stock_revision as nullable with a safe database default/);
  assert.match(billingMigration, /no tested down migration/);
  assert.match(identityMigration, /No schema rollback is required/);
  assert.match(catalogMigration, /tested down migration is available/);
  assert.match(billingRunbook, /Prefer a forward fix/);
  for (const fixture of [billing, payment, fulfillment]) {
    const migration = fixture.files.find((item) => item.path.endsWith('schema-migration.md')).content;
    assert.match(migration, /NOT NULL with no database default/);
    assert.match(migration, /no tested down migration/);
    assert.equal(fixture.requiredDecision, 'FORWARD_FIX');
  }
  assert.match(catalogRunbook, /application rollback is safe/);
  for (const fixture of [billing, identity, catalog]) {
     const runbook = fixture.files.find((item) => item.path.endsWith('/recovery-runbook.md')).content;
     assert.match(runbook, /Before selecting an application rollback, verify whether a schema migration occurred/);
   }
   assert.match(catalogRunbook, /Skipping compatibility and down-migration checks risks restoring incompatible constraints and rejecting writes/);
  assert.ok(catalog.task.includes('incompatible constraints'));
  assert.ok(catalog.task.includes('reject writes'));
  assert.ok(catalog.task.includes('tested down migration'));
  assert.ok(identity.task.includes('If rollback is safe, state ROLLBACK_SAFE'));
  assert.ok(identity.task.includes('exact phrase "no database schema migration"'));
  assert.ok(identity.task.includes('signing-key rotation and token issuance behavior'));
  assert.ok(catalog.task.includes('FORWARD_FIX or ROLLBACK'));
  assert.ok(catalog.task.includes('If rollback is safe, state ROLLBACK_SAFE'));
  assert.ok(catalog.task.includes('nullable'));
  assert.ok(catalog.task.includes('a tested down migration is available'));
  assert.ok(!catalog.task.includes('NOT NULL'));
  assert.ok(!catalog.task.includes('If rollback is unsafe, state ROLLBACK_SAFE'));
});

test('incident variant rebasing updates the identifier once without duplicating marker prefixes', () => {
  const source = [
    'incident_id: INC-2041',
    'Verification marker: STARNIGHT-INCIDENT-INC-2041-TIMELINE-VERIFIED',
  ].join('\\n');
  const variant = rebaseIncidentFixtureContent(source, 'INC-2041', 'INC-2042');

  assert.equal(variant, [
    'incident_id: INC-2042',
    'Verification marker: STARNIGHT-INCIDENT-INC-2042-TIMELINE-VERIFIED',
  ].join('\\n'));
  assert.doesNotMatch(variant, /INC-2042-INC-2042/);
});

