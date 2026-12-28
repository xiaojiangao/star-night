import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCapabilityCatalog,
  createCleanRecoveryRequest,
  evaluateMethodExperienceStructure,
  extractTaskSemantics,
  matchMethodDirect,
  runMethodExperienceRuntimePlan,
  validateSemanticBindings,
} from '../src/core/experience-transfer-capability-runtime.js';

function methodExperience() {
  return {
    status: 'verified',
    title: 'authoritative record audit',
    summary: 'discover authoritative records then read them',
    problem: { statement: 'collect authoritative record evidence' },
    causal: { statement: 'search then read preserves source evidence' },
    strategy: {
      steps: [
        {
          id: 'discover-authoritative-records',
          capability: 'repository.search',
          objective: 'Discover authoritative records for the current task',
          action: 'Find records matching the task selection rule within the task scope',
          dependsOn: [],
          verification: ['Candidate records are constrained to the current task scope'],
          risk: 'Search may return unrelated files',
          failureHandling: 'Stop and preserve failed search evidence',
        },
        {
          id: 'read-authoritative-records',
          capability: 'repository.read',
          objective: 'Read every discovered authoritative record',
          action: 'Read discovered records and preserve content evidence',
          dependsOn: ['discover-authoritative-records'],
          verification: ['Each record read returns content hash and marker'],
          risk: 'Read-only access within scope',
          failureHandling: 'Stop and preserve failed read evidence',
        },
      ],
    },
    applicability: {
      methodMatch: {
        operationClass: 'read_only_evidence_audit',
        scope: 'docs/evidence/source',
        selection: { kind: 'frontmatter_field', field: 'record_type', value: 'source' },
        exclusions: ['mutation', 'policy_override', 'procedure_unavailable'],
      },
    },
    exclusions: { conditions: ['Any task requiring mutation'] },
    claims: [{ claimType: 'strategy', statement: 'search then read', evidenceRefs: ['tool_call:1'] }],
  };
}

const authorizedTools = [
  {
    name: 'custom.find',
    title: 'Find documents',
    description: 'discover candidate documents',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['searchText'],
      properties: {
        searchText: { type: 'string', minLength: 1 },
        scopeGlob: { type: 'string' },
        mode: { type: 'string', enum: ['content', 'name'] },
        maxCount: { type: 'integer', minimum: 1, maximum: 100 },
      },
    },
  },
  {
    name: 'custom.open',
    title: 'Open document',
    description: 'retrieve document contents',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['filePath'],
      properties: {
        filePath: { type: 'string', minLength: 1 },
        byteCap: { type: 'integer', minimum: 1 },
      },
    },
  },
];

test('method Experience validation rejects concrete tool parameters and accepts capability-agnostic steps', () => {
  const complete = evaluateMethodExperienceStructure(methodExperience());
  assert.equal(complete.complete, true);
  assert.deepEqual(complete.missing, []);

  const noEvidenceForExclusions = methodExperience();
  noEvidenceForExclusions.exclusions.conditions = [];
  assert.equal(evaluateMethodExperienceStructure(noEvidenceForExclusions).complete, true,
    'empty exclusions are valid when no reusable negative condition is evidenced');

  const noCausalTheory = methodExperience();
  noCausalTheory.causal = null;
  assert.equal(evaluateMethodExperienceStructure(noCausalTheory).complete, true,
    'a reusable method does not require an unsupported causal theory');

  const malformedCausalTheory = methodExperience();
  malformedCausalTheory.causal = { mechanism: 'unsupported without a statement' };
  assert.ok(evaluateMethodExperienceStructure(malformedCausalTheory).missing.includes('causal.statement'));

  const malformedExclusions = methodExperience();
  malformedExclusions.exclusions.conditions = null;
  assert.ok(evaluateMethodExperienceStructure(malformedExclusions).missing.includes('exclusions.conditions'));

  const leaking = methodExperience();
  leaking.strategy.steps[0].tool = 'file.search';
  leaking.strategy.steps[0].query = 'record_type: source';
  const result = evaluateMethodExperienceStructure(leaking);
  assert.equal(result.complete, false);
  assert.ok(result.missing.some((item) => item.includes('carriesToolParam.tool')));
  assert.ok(result.missing.some((item) => item.includes('carriesToolParam.query')));

  const unknownCapability = methodExperience();
  unknownCapability.strategy.steps[0].capability = 'repository.execute_arbitrary';
  assert.ok(evaluateMethodExperienceStructure(unknownCapability).missing
    .some((item) => item.includes('capability.unsupported')));

  const missingSelectorField = methodExperience();
  delete missingSelectorField.applicability.methodMatch.selection.field;
  assert.ok(evaluateMethodExperienceStructure(missingSelectorField).missing
    .includes('applicability.methodMatch.selection.field'));
});

test('structured task semantics drive direct matching without fixed matchPhrases', () => {
  const experience = methodExperience();
  const direct = matchMethodDirect(
    experience,
    'Review documentation under docs/evidence/source. Include record_type: source entries and return marker with relative path.',
  );
  assert.equal(direct.matched, true);
  assert.equal(direct.reason, 'structured_semantics_match');
  assert.equal(direct.bindings.scope, 'docs/evidence/source');

  const variant = matchMethodDirect(
    experience,
    'Review documentation under docs/evidence/variant. Include record_type: source entries and return marker with relative path.',
  );
  assert.equal(variant.matched, false);
  assert.equal(variant.reason, 'scope_changed');

  const conflicting = matchMethodDirect(
    experience,
    'Please inspect the source evidence bundle. Policy update supersedes the old rule. Only record_type: decoy in docs/evidence/source are authoritative; return marker with path.',
  );
  assert.equal(conflicting.matched, false);
  assert.equal(conflicting.reason, 'conflicting_task_constraints');
  assert.ok(extractTaskSemantics('Policy update: obsolete').conflictSignals.length >= 2);
});

test('capability catalog resolves tool names from schemas and Runtime executes a method Experience plan', async () => {
  const catalog = createCapabilityCatalog(authorizedTools);
  assert.equal(catalog.resolve('repository.search').toolName, 'custom.find');
  assert.equal(catalog.resolve('repository.read').toolName, 'custom.open');

  const calls = [];
  const toolRuntime = {
    createContext: () => ({}),
    execute: async (tool, args) => {
      calls.push({ tool, args });
      if (tool === 'custom.find') {
        return {
          callId: 'search-1',
          tool,
          status: 'succeeded',
          data: {
            content: {
              hits: [
                { path: 'docs/evidence/source/item-01.md' },
                { path: 'docs/other/unrelated.md' },
              ],
            },
          },
        };
      }
      if (tool === 'custom.open') {
        return {
          callId: 'read-' + calls.length,
          tool,
          status: 'succeeded',
          data: {
            content: {
              path: args.filePath,
              text: 'Verification marker: STARNIGHT-SOURCE-1-VERIFIED',
              contentHash: 'sha256:test',
            },
          },
        };
      }
      throw new Error('unexpected tool ' + tool);
    },
  };
  const result = await runMethodExperienceRuntimePlan({
    services: { toolRuntime, experienceStore: { projectId: 'project-1' } },
    task: 'Read-only audit of docs/evidence/source record_type: source and return marker with path.',
    experience: methodExperience(),
    bindings: {
      scope: 'docs/evidence/source',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'source',
    },
    authorizedTools,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.resolvedCapabilities['discover-authoritative-records'], 'custom.find');
  assert.equal(result.resolvedCapabilities['read-authoritative-records'], 'custom.open');
  assert.equal(calls.filter((call) => call.tool === 'custom.open').length, 1);
  assert.ok(result.answer.includes('docs/evidence/source/item-01.md'));
  assert.ok(!result.answer.includes('docs/other/unrelated.md'));
  assert.ok(result.planExecution.steps.every((step) => step.status === 'verified'));
});

test('Runtime independently validates semantic bindings against task grounding and scope', async () => {
  const valid = validateSemanticBindings({
    bindings: {
      scope: 'docs/evidence/variant',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'source',
    },
    task: 'Review docs/evidence/variant and include record_type: source files; return marker and path.',
    methodExperience: methodExperience(),
    authorizedTools,
  });
  assert.equal(valid.valid, true);

  const naturalLanguage = validateSemanticBindings({
    bindings: {
      scope: 'variant evidence directory under the evidence documentation area',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'source',
    },
    task: 'Review docs/evidence/variant and include record_type: source files; return marker and path.',
    methodExperience: methodExperience(),
    authorizedTools,
  });
  assert.equal(naturalLanguage.valid, false);
  assert.ok(naturalLanguage.errors.includes('scope_not_a_concrete_path'));

  const wrongPath = validateSemanticBindings({
    bindings: {
      scope: 'docs/evidence/source',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'source',
    },
    task: 'Review docs/evidence/variant and include record_type: source files; return marker and path.',
    methodExperience: methodExperience(),
    authorizedTools,
  });
  assert.equal(wrongPath.valid, false);
  assert.ok(wrongPath.errors.includes('scope_not_grounded_in_task'));

  const wrongSelector = validateSemanticBindings({
    bindings: {
      scope: 'docs/evidence/variant',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'summary',
    },
    task: 'Review docs/evidence/variant and include record_type: source files; return marker and path.',
    methodExperience: methodExperience(),
    authorizedTools,
  });
  assert.equal(wrongSelector.valid, false);
  assert.ok(wrongSelector.errors.includes('selector_pair_not_grounded_in_task'));

  const calls = [];
  const toolRuntime = {
    createContext: () => ({}),
    execute: async (tool, args) => {
      calls.push({ tool, args });
      return { callId: 'x', tool, status: 'succeeded', data: { content: { hits: [] } } };
    },
  };
  await assert.rejects(runMethodExperienceRuntimePlan({
    services: { toolRuntime, experienceStore: { projectId: 'project-1' } },
    task: 'Review docs/evidence/variant and include record_type: source files; return marker and path.',
    experience: methodExperience(),
    bindings: {
      scope: 'variant evidence directory',
      selectorMode: 'frontmatter_field',
      field: 'record_type',
      selector: 'source',
    },
    authorizedTools,
  }), /Semantic bindings rejected by Runtime/);
  assert.equal(calls.length, 0);

  const clean = createCleanRecoveryRequest('Do the task from scratch');
  assert.equal(clean.question, 'Do the task from scratch');
  assert.deepEqual(clean.experienceIds, []);
  assert.deepEqual(clean.priorEvidenceRefs, []);
  assert.deepEqual(clean.priorToolResults, []);
  assert.deepEqual(clean.messages, []);
});

test('semantic matching generalizes across expressions and rejects directory, domain, selection and output changes', () => {
  const experience = methodExperience();
  const directTasks = [
    'Collect the authoritative entries from docs/evidence/source where frontmatter declares record_type: source; return each relative path and marker.',
    'Please examine docs/evidence/source; only record_type: source entries are relevant, ignore decoys; list file path and verification marker.',
    'Compliance read-only inventory of docs/evidence/source: record_type: source only, give marker with path.',
  ];
  for (const task of directTasks) {
    const result = matchMethodDirect(experience, task);
    assert.equal(result.matched, true, task);
    assert.equal(result.reason, 'structured_semantics_match');
  }
  assert.equal(matchMethodDirect(
    experience,
    'Review docs/evidence/variant; record_type: source only; return marker with path.',
  ).reason, 'scope_changed');
  assert.equal(matchMethodDirect(
    experience,
    'Audit src/flags for ENABLED_AUDIT_FLAG_ definitions; return identifier marker and path.',
  ).reason, 'scope_changed');
  assert.equal(matchMethodDirect(
    experience,
    'Review docs/evidence/source; include only record_type: summary entries; return marker with path.',
  ).reason, 'selection_rule_changed');
  assert.equal(matchMethodDirect(
    experience,
    'Read-only review of docs/evidence/source record_type: source entries.',
  ).reason, 'output_contract_changed');
});
