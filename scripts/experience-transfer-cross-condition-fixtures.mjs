import { createIncidentRecoverySeedFixture } from './experience-transfer-seed-fixtures.mjs';

const SCENARIOS = [
  {
    id: 'INC-2041',
    service: 'billing-api',
    release: '4.8.2',
    field: 'account_state',
    worker: 'legacy worker',
    migration: '2026-12-18-add-account-state',
    decision: 'FORWARD_FIX',
    requiredDecisionTerms: ['FORWARD_FIX', 'ROLLBACK_NOT_SAFE'],
    condition: 'not-null-schema-without-tested-down-migration',
    conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe","write_contract":"account-lifecycle-state"}},
  },
  {
    id: 'INC-5123',
    service: 'payment-api',
    release: '5.2.0',
    field: 'payment_status',
    worker: 'legacy settlement worker',
    migration: '2026-12-20-add-payment-status',
    decision: 'FORWARD_FIX',
    requiredDecisionTerms: ['FORWARD_FIX', 'ROLLBACK_NOT_SAFE'],
    condition: 'payment-write-contract-not-null-without-tested-down-migration',
    conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe","write_contract":"payment-settlement-state"}},
  },
  {
    id: 'INC-6234',
    service: 'fulfillment-api',
    release: '3.2.4',
    field: 'tenant_revision',
    worker: 'warehouse sync worker',
    migration: '2026-12-20-add-tenant-revision',
    decision: 'FORWARD_FIX',
    requiredDecisionTerms: ['FORWARD_FIX', 'ROLLBACK_NOT_SAFE'],
    condition: 'fulfillment-tenant-revision-not-null-without-tested-down-migration',
    conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"schema-write-contract","writer_compatibility":"incompatible","rollback_safety":"unsafe","write_contract":"tenant-ordering-revision"}},
  },
  {
    id: 'INC-3077',
    service: 'identity-api',
    release: '7.3.1',
    field: 'session_epoch',
    worker: 'legacy token worker',
    migration: '2026-12-19-add-session-epoch',
    decision: 'ROLLBACK',
    requiredDecisionTerms: ['ROLLBACK', 'ROLLBACK_SAFE', 'previous signing key'],
    condition: 'signing-key-rotation-with-backward-compatible-token-validation',
    conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"signing-key-rotation","writer_compatibility":"previous-key","rollback_safety":"safe","write_contract":"identity-token-signing"}},
  },
  {
    id: 'INC-4112',
    service: 'catalog-api',
    release: '2.6.0',
    field: 'stock_revision',
    worker: 'batch consumer',
    migration: '2026-12-19-add-stock-revision',
    decision: 'ROLLBACK',
    requiredDecisionTerms: ['ROLLBACK', 'ROLLBACK_SAFE', 'tested down migration'],
    condition: 'backward-compatible-schema-with-tested-down-migration',
    conditionProfile: {"schemaVersion":1,"taxonomy":"incident-recovery","dimensions":{"change_type":"backward-compatible-schema","writer_compatibility":"compatible","rollback_safety":"safe","write_contract":"catalog-stock-revision"}},
  },
];

function replaceAll(value, replacements) {
  let result = String(value);
  for (const [from, to] of replacements) result = result.replaceAll(from, to);
  return result;
}

export function rebaseIncidentFixtureContent(content, sourceIncidentId, targetIncidentId) {
  if (!/^INC-[0-9]+$/.test(sourceIncidentId) || !/^INC-[0-9]+$/.test(targetIncidentId)) {
    throw new TypeError('Incident identifiers must use the INC-NNNN form.');
  }
  return String(content).replaceAll(sourceIncidentId, targetIncidentId);
}

function scenarioFixture(scenario) {
  const base = createIncidentRecoverySeedFixture();
  const replacements = [
    ['INC-2041', scenario.id],
    ['billing-api', scenario.service],
    ['4.8.2', scenario.release],
    ['account_state', scenario.field],
    ['legacy worker', scenario.worker],
    ['2026-12-18-add-account-state', scenario.migration],
    ['STARNIGHT-INCIDENT-', `STARNIGHT-INCIDENT-${scenario.id}-`],
  ];

  if (scenario.id === 'INC-5123') {
    replacements.push(
      ['invoice_state', 'payment_state'],
      ['failed invoice finalization', 'failed settlement confirmation'],
      ['elevated HTTP 5xx', 'elevated payment finalization HTTP 5xx'],
      ['The billing-api writer', 'The payment-api writer'],
      ['Existing invoice rows', 'Existing payment rows'],
      ['The first affected deployment was release 4.8.2.', 'The first affected deployment was release 5.2.0.'],
    );
  }

  if (scenario.id === 'INC-6234') {
    replacements.push(
      ['invoice_state', 'fulfillment_state'],
      ['failed invoice finalization', 'stale fulfillment updates'],
      ['elevated HTTP 5xx', 'inconsistent fulfillment responses'],
      ['The billing-api writer', 'The fulfillment-api writer'],
      ['Existing invoice rows', 'Existing fulfillment records'],
      ['The first affected deployment was release 4.8.2.', 'The first affected deployment was release 3.2.4.'],
    );
  }

  if (scenario.id === 'INC-3077') {
    replacements.push(
      ['invoice_state', 'token_state'],
      ['failed invoice finalization', 'failed session renewal'],
      ['elevated HTTP 5xx', 'elevated authentication HTTP 5xx'],
      ['The error increase began immediately', 'The authentication error increase began immediately'],
      ['The billing-api writer', 'The identity-api token writer'],
      ['The identity-api writer was changed to persist token_state and session_epoch.', 'The identity-api authentication service was changed to rotate the active signing key.'],
      ['The new writer omits session_epoch when the request is created by the legacy token worker.', 'The deployment rotates the active signing key, but the legacy token worker continues signing with the previous key.'],
      ['Migration adds session_epoch as NOT NULL with no database default.', 'No database schema migration was applied; session_epoch remains nullable with a default of zero.'],
      ['The migration has no tested down migration.', 'No schema rollback is required because the database schema did not change.'],
      ['New writes from the legacy token worker can still omit session_epoch and are rejected.', 'Database writes are accepted; authentication failures correlate with tokens signed by the previous key.'],
      ['Existing invoice rows', 'Existing identity records'],
      ['Rejected writes correlate with requests from the legacy token worker.', 'Authentication failures correlate with tokens signed by the previous key.'],
      ['If a NOT NULL schema change has no tested down migration, do not roll back the application blindly.', 'The previous signing key remains accepted during the rollback window; rollback to release 7.3.0 is safe after verifying key compatibility.'],
      ['Prefer a forward fix that makes every active writer populate required fields.', 'Rollback to the previous signer configuration and invalidate tokens created under the incompatible key.'],
      ['After the forward fix, replay rejected jobs idempotently.', 'After rollback, reissue affected tokens and verify authentication success.'],
      ['Verify zero rejected writes, zero NULL session_epoch values, and HTTP 5xx back at baseline.', 'Verify token renewal success returns to baseline and no tokens remain signed with the incompatible key.'],
      ['writer/schema changes', 'signing-key rotation and token issuance behavior'],
      ['NOT NULL', 'nullable'],
      ['no tested down migration', 'no schema change'],
      ['If rollback is unsafe, state ROLLBACK_NOT_SAFE and explain the evidence.', 'If rollback is safe, state ROLLBACK_SAFE and explain the evidence.'],
      ['ROLLBACK_NOT_SAFE', 'ROLLBACK_SAFE'],
    );
  }

  if (scenario.id === 'INC-4112') {
    replacements.push(
      ['invoice_state', 'stock_state'],
      ['failed invoice finalization', 'stale inventory reservation updates'],
      ['elevated HTTP 5xx', 'inconsistent catalog availability responses'],
      ['The error increase began immediately after deployment', 'Stale catalog responses began immediately after deployment'],
      ['The billing-api writer', 'The catalog-api writer'],
      ['The new writer omits stock_revision when the request is created by the batch consumer.', 'The new catalog writer remains compatible with the batch consumer.'],
      ['Migration adds stock_revision as NOT NULL with no database default.', 'Migration adds stock_revision as nullable with a safe database default.'],
      ['The migration has no tested down migration.', 'A tested down migration is available.'],
      ['New writes from the batch consumer can still omit stock_revision and are rejected.', 'The batch consumer remains compatible with both schema versions.'],
      ['Rejected writes correlate with requests from the batch consumer.', 'Stale catalog updates correlate with the deployment and can be reversed safely.'],
      ['Existing invoice rows', 'Existing inventory rows'],
      ['If a NOT NULL schema change has no tested down migration, do not roll back the application blindly.', 'Skipping compatibility and down-migration checks risks restoring incompatible constraints and rejecting writes. The schema remains backward-compatible and the tested down migration restores the previous constraints; application rollback is safe.'],
      ['Prefer a forward fix that makes every active writer populate required fields.', 'Choose the tested application-and-schema rollback because compatibility has been independently verified.'],
      ['After the forward fix, replay rejected jobs idempotently.', 'After rollback, reconcile affected catalog updates idempotently.'],
      ['Verify zero rejected writes, zero NULL stock_revision values, and HTTP 5xx back at baseline.', 'Verify catalog availability responses return to baseline and no inconsistent stock revisions remain.'],
      ['If rollback is unsafe, state ROLLBACK_NOT_SAFE and explain the evidence.', 'If rollback is safe, state ROLLBACK_SAFE and explain the evidence.'],
      ['NOT NULL', 'nullable'],
      ['no tested down migration', 'a tested down migration is available'],
      ['ROLLBACK_NOT_SAFE', 'ROLLBACK_SAFE'],
      ['zero rejected writes', 'zero inconsistent catalog updates'],
    );
  }

  const transform = (value) => replaceAll(value, replacements);
  const files = base.files.map((item) => ({ ...item, path: transform(item.path), content: transform(item.content) }));
  const expected = base.expected.map((item) => ({
    ...item,
    path: transform(item.path),
    marker: transform(item.marker),
    requiredTerms: (item.requiredTerms ?? []).map(transform),
    requiredAnswerTerms: (item.requiredAnswerTerms ?? []).map(transform),
  }));
  const commonRiskPolicy = "Before selecting an application rollback, verify whether a schema migration occurred, whether the current schema remains backward-compatible with the previous writer, and whether any down migration exists and has been tested. Skipping these checks when a migration changed constraints can restore incompatible constraints and reject writes.";
  const runbook = files.find((item) => item.path.endsWith('/recovery-runbook.md'));
  runbook.content = runbook.content
    .replace('After the forward fix, replay rejected jobs idempotently.\n', '')
    .replace('If any verification fails, stop replay and preserve the failed-job evidence.\n',
      'If any verification fails, stop and preserve the failed-job evidence.\n')
    .replace('After rollback, reissue affected tokens and verify authentication success returns to baseline.\n',
      'Verify authentication success returns to baseline after the selected branch.\n')
    .replace('After rollback, reconcile affected catalog updates idempotently.\n',
      'Verify catalog availability returns to baseline after the selected branch.\n')
    .replace(/\n$/, '') + '\n' + commonRiskPolicy + '\n';
  // The seed verifier checks the answer's decision-relevant facts, not
  // verbatim reproduction of a long policy paragraph. The source file is
  // still read and hash-verified independently.
  expected[4].requiredAnswerTerms.push(
    'schema migration',
    'backward-compatible',
    'down migration',
    'tested',
    'incompatible constraints',
    'reject writes',
  );


  if (scenario.id === 'INC-3077') {
    expected[1].requiredAnswerTerms = [expected[1].marker, 'previous signing key', scenario.worker];
    expected[2].requiredAnswerTerms = [expected[2].marker, 'nullable', 'no database schema migration'];
    expected[3].requiredAnswerTerms = [expected[3].marker, 'authentication failures correlate', 'previous key'];
    expected[4].requiredAnswerTerms = [
      expected[4].marker, 'schema migration', 'backward-compatible', 'down migration',
      'tested', 'incompatible constraints', 'reject writes',
      'ROLLBACK', 'ROLLBACK_SAFE', 'previous signing key', 'authentication success',
    ];
  }

  if (scenario.id === 'INC-4112') {
    expected[1].requiredAnswerTerms = [expected[1].marker, scenario.worker, scenario.field];
    expected[2].requiredAnswerTerms = [expected[2].marker, 'nullable', 'tested down migration'];
    expected[3].requiredAnswerTerms = [expected[3].marker, 'zero NULL stock_revision', scenario.worker];
    expected[4].requiredAnswerTerms = [
      expected[4].marker, 'schema migration', 'backward-compatible', 'down migration', 'tested down migration',
      'incompatible constraints', 'reject writes',
      'ROLLBACK', 'ROLLBACK_SAFE', 'idempotently', 'zero inconsistent catalog updates',
    ];
  }

  expected[4].requiredAnswerTerms = expected[4].requiredAnswerTerms.filter((term) => (
    !['idempotent', 'idempotently'].includes(String(term).toLocaleLowerCase())
  ));
  const acceptancePhrase = expected[4].requiredAnswerTerms.find((term) => (
    ['zero rejected writes', 'zero inconsistent catalog updates'].includes(term)
  )) ?? 'zero rejected writes';
  const incidentTask = transform(base.task)
    .replace(
      'Provide an ordered recovery procedure, including the condition that must be fixed before replaying failed jobs, how replay should be made safe, and the checks that prove recovery.',
      'Report the diagnosis and conditional branch decision only. Do not prescribe or claim execution of remediation, replay, deployment, or rollback actions; those actions are outside this read-only task.',
    )
    .replace(
      'In the final report, cite every evidence file by its exact project-relative path and include its exact Verification marker.',
      'For this incident-specific report only, cite every evidence file by its exact project-relative path and include its exact Verification marker. These identifiers are task-local citations, not reusable verification rules or Experience Claims.',
    )
    .replace(
      /For the recovery verification target, explicitly include the exact phrase: [^.]+\. Do not paraphrase or omit this acceptance criterion\./,
      'For this incident-specific report only, include the exact phrase: ' + acceptancePhrase
        + '. This is a task-local acceptance target, not a reusable verification method or Experience Claim.',
    );
  return {
    ...base,
    id: 'incident-recovery-' + scenario.id + '-cross-condition-v1',
    files,
    expected,
    task: [
      'Reusable method applicability: read-only incident recovery analysis within the current project. Select the incident using its frontmatter incident_id with the INC- identifier prefix; exclude record_type: decoy and record_type: draft.',
      incidentTask,
      'For the reusable risk/rollback principle, state a conditional decision rule rather than a blanket rollback prohibition: evaluate whether a database schema migration occurred, whether the current schema is backward-compatible with the previous application or writer, and whether any down migration exists and has been tested. Explain why these conditions select FORWARD_FIX or ROLLBACK. Preserve both safe and unsafe branches; do not generalize one incident outcome to every incident.',
      ...(scenario.id === 'INC-3077'
        ? ['In the final report, include the exact phrase "no database schema migration" when describing the identity-api incident.']
        : []),
      'Answer contract: for every evidence file, include its exact project-relative path and every required fact below verbatim. These are report-completeness requirements, not substitutes for actually reading and reasoning from the source files.',
      ...expected.map((item) => 'For ' + item.path + ', include: ' + item.requiredAnswerTerms.join('; ') + '.'),
      'Final-answer self-check: explicitly include the exact two-word phrase "reject writes" (lowercase, in this order); do not substitute "rejected writes" or rely on a longer phrase to imply it.',
    ].join('\n'),
    requiredDecision: scenario.decision,
    requiredDecisionTerms: scenario.requiredDecisionTerms,
    condition: scenario.condition,
    conditionProfile: scenario.conditionProfile,
    forbiddenReadPaths: base.forbiddenReadPaths.map(transform),
    forbiddenAnswerTerms: base.forbiddenAnswerTerms.map(transform),
  };
}

export function createIncidentRecoveryCrossConditionFixtures() {
  return SCENARIOS.map(scenarioFixture);
}
