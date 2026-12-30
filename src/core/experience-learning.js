import { createHash } from 'node:crypto';

import { episodeEvidenceMap } from './experience-evidence.js';

const CLAIM_TYPES = new Set([
  'fact', 'causal', 'strategy', 'applicability', 'risk', 'verification',
]);

export class ExperienceLearningError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExperienceLearningError';
    this.code = code;
  }
}

function hash(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function normalizeConditionProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)
    || profile.schemaVersion !== 1
    || typeof profile.taxonomy !== 'string'
    || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(profile.taxonomy)
    || !profile.dimensions || typeof profile.dimensions !== 'object'
    || Array.isArray(profile.dimensions)) return null;
  const entries = Object.entries(profile.dimensions)
    .map(([key, value]) => [String(key).trim().toLowerCase(), String(value ?? '').trim().toLowerCase()])
    .sort(([left], [right]) => left.localeCompare(right));
  if (entries.length < 2 || entries.length > 8
    || entries.some(([key, value]) => (
      !/^[a-z][a-z0-9_]{1,47}$/.test(key)
      || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(value)
    ))
    || new Set(entries.map(([key]) => key)).size !== entries.length) return null;
  const canonical = {
    schemaVersion: 1,
    taxonomy: profile.taxonomy,
    dimensions: Object.fromEntries(entries),
  };
  const shape = {
    schemaVersion: 1,
    taxonomy: profile.taxonomy,
    dimensionKeys: entries.map(([key]) => key),
  };
  return {
    ...canonical,
    fingerprint: hash(JSON.stringify(canonical)),
    shapeFingerprint: hash(JSON.stringify(shape)),
  };
}

function refSource(item) {
  if (typeof item === 'string') return item.trim();
  if (item && typeof item === 'object') {
    return String(item.sourceRef ?? item.source_ref ?? '').trim();
  }
  return '';
}

function episodeOutcomeStatus(row, db = null, projectId = null) {
  const snapshot = parseJson(row.snapshot_json, {}) ?? {};
  const captured = row.outcome ?? snapshot.run?.outcome ?? 'unverified';
  let outcome = captured;
  if (db && projectId && row.agent_run_id) {
    const live = db.prepare(`
      SELECT outcome FROM agent_runs WHERE id = ? AND project_id = ?
    `).get(row.agent_run_id, projectId);
    if (live?.outcome) outcome = live.outcome;
  }
  return outcome === 'cancelled' ? 'blocked' : outcome;
}

function settledEpisodeOutcomeStatus(row, db, projectId) {
  const run = row.agent_run_id
    ? db.prepare(`
      SELECT workflow_id FROM agent_runs
      WHERE id = ? AND project_id = ?
    `).get(row.agent_run_id, projectId)
    : null;
  if (!run?.workflow_id) return episodeOutcomeStatus(row, db, projectId);

  // A Root Workflow may be independently verified and positively settled
  // even when the generic Agent delivery verifier leaves its read-only
  // Episode as unverified. Learning reconciliation must use the immutable
  // settlement as the authority, not the lower-level delivery outcome.
  const settlement = db.prepare(`
    SELECT outcome, learning_ready, positive_learning_ready
    FROM workflow_settlements
    WHERE project_id = ? AND workflow_id = ?
    ORDER BY version DESC LIMIT 1
  `).get(projectId, run.workflow_id);
  if (!settlement || settlement.learning_ready !== 1) return 'unverified';
  // A successful outcome is positive support only when the settlement
  // explicitly grants positive-learning readiness. Fully settled failures
  // remain visible so independent execution/verification receipts can
  // contradict a reusable Claim instead of being downgraded to unverified.
  if (settlement.outcome === 'success' && settlement.positive_learning_ready !== 1) {
    return 'unverified';
  }
  return settlement.outcome === 'cancelled' ? 'blocked' : settlement.outcome;
}

function episodeTask(row) {
  const snapshot = parseJson(row.snapshot_json, {}) ?? {};
  return snapshot.run?.question ?? snapshot.task ?? null;
}

function modelVisibleToolCalls(snapshot, allowedEvidenceRefs) {
  const allowed = allowedEvidenceRefs instanceof Set ? allowedEvidenceRefs
    : new Set(Array.isArray(allowedEvidenceRefs) ? allowedEvidenceRefs : []);
  return (Array.isArray(snapshot?.toolCalls) ? snapshot.toolCalls : [])
    .filter((call) => {
      const id = String(call?.id ?? '').trim();
      const status = String(call?.status ?? '').toLowerCase();
      return Boolean(id && allowed.has(`tool_call:${id}`)
        && typeof call?.tool === 'string' && call.tool.trim()
        && ['succeeded', 'failed'].includes(status));
    })
    .map((call) => ({ id: String(call.id), tool: call.tool.trim(), status: String(call.status).toLowerCase() }));
}

function modelVisibleExperienceUsages(snapshot, allowedEvidenceRefs, { experienceId = null, episodeId = null } = {}) {
  const allowed = allowedEvidenceRefs instanceof Set ? allowedEvidenceRefs
    : new Set(Array.isArray(allowedEvidenceRefs) ? allowedEvidenceRefs : []);
  return (Array.isArray(snapshot?.experienceUsages) ? snapshot.experienceUsages : [])
    .filter((usage) => {
      const id = String(usage?.id ?? '').trim();
      return Boolean(id && allowed.has(`experience_usage:${id}`)
        && (!experienceId || usage.experienceId === experienceId));
    })
    .map((usage) => {
      const detail = usage.detail && typeof usage.detail === 'object' && !Array.isArray(usage.detail)
        ? usage.detail
        : {};
      // Usage feedback is method-level telemetry, not a second Capability API.
      // Keep stable semantic fields and strip any tool arguments/paths from detail.
      const safeDetail = stripCapabilityFields({
        stepId: detail.stepId ?? null,
        stepIndex: detail.stepIndex ?? null,
        stepStatus: detail.stepStatus ?? detail.status ?? usage.outcome ?? usage.decision ?? null,
        verificationStatus: detail.verificationStatus ?? null,
        sourceStepId: detail.sourceStepId ?? null,
        adaptationDecision: detail.adaptationDecision ?? null,
        reason: detail.reason ?? null,
        failureReason: detail.failureReason ?? null,
        relevanceScore: Number.isFinite(detail.relevance) ? detail.relevance : null,
        applicabilityScore: Number.isFinite(detail.applicability) ? detail.applicability : null,
        riskScore: Number.isFinite(detail.risk) ? detail.risk : null,
        differences: Array.isArray(detail.differences) ? detail.differences.slice(0, 8) : [],
        requiredChecks: Array.isArray(detail.requiredChecks) ? detail.requiredChecks.slice(0, 8) : [],
        evidenceRefs: (Array.isArray(detail.evidenceRefs) ? detail.evidenceRefs
          : Array.isArray(detail.evidence) ? detail.evidence : [])
          .map(refSource).filter((ref) => allowed.has(ref)),
      });
      return {
        id: String(usage.id),
        experienceId: String(usage.experienceId ?? ''),
        experienceVersionId: usage.experienceVersionId ?? null,
        stage: String(usage.stage ?? 'unknown'),
        decision: usage.decision ?? null,
        outcome: usage.outcome ?? null,
        detail: safeDetail,
        ...(episodeId ? { episodeId } : {}),
      };
    });
}

function evidenceBelongsToEpisode(evidence, allowedMap, ownersByRef = null) {
  const sourceType = String(evidence?.sourceType ?? evidence?.source_type ?? '');
  const sourceRef = String(evidence?.sourceRef ?? evidence?.source_ref ?? '');
  if (!sourceRef) return false;
  const matchedRef = [
    sourceRef,
    `${sourceType}:${sourceRef}`,
    sourceRef.replace(/^([a-z_]+):/, ''),
  ].find((ref) => allowedMap.has(ref));
  if (!matchedRef) return false;
  if (!(ownersByRef instanceof Map)) return true;
  const episodeId = String(evidence?.episodeId ?? evidence?.episode_id ?? '').trim();
  return Boolean(episodeId && ownersByRef.get(matchedRef) === episodeId);
}

function isExecutedEvidence(evidence) {
  const sourceType = String(evidence?.sourceType ?? evidence?.source_type ?? '');
  const sourceRef = String(evidence?.sourceRef ?? evidence?.source_ref ?? '');
  if (['tool_call', 'edit_transaction', 'observation'].includes(sourceType)) return true;
  return /^(tool_call|transaction|observation):/.test(sourceRef);
}

const DIRECT_RISK_EVIDENCE_TYPES = new Set([
  'observation',
  'edit_transaction',
  'edit_verification',
  'review_acceptance',
  'save_receipt',
  'policy',
  'policy_decision',
  'permission_decision',
  'security_finding',
]);

function isRiskRelevantToolName(value) {
  return /(?:write|edit|delete|remove|rename|move|save|apply|update|create|execute|shell|command|permission|policy|grant|revoke|access)/i
    .test(String(value ?? ''));
}

function failedRiskToolCallRefs(toolCalls) {
  return new Set((Array.isArray(toolCalls) ? toolCalls : [])
    .filter((call) => String(call?.status ?? '').toLowerCase() === 'failed'
      && isRiskRelevantToolName(call?.tool))
    .map((call) => `tool_call:${String(call.id)}`));
}

function isDirectRiskEvidence(evidence, failedRiskRefs = new Set()) {
  const sourceType = String(evidence?.sourceType ?? evidence?.source_type ?? '');
  const sourceRef = String(evidence?.sourceRef ?? evidence?.source_ref ?? '');
  const ref = sourceRef.includes(':') ? sourceRef : (sourceType ? `${sourceType}:${sourceRef}` : sourceRef);
  return DIRECT_RISK_EVIDENCE_TYPES.has(sourceType) || failedRiskRefs.has(ref);
}

function isVerificationEvidence(evidence) {
  const sourceType = String(evidence?.sourceType ?? evidence?.source_type ?? '');
  const sourceRef = String(evidence?.sourceRef ?? evidence?.source_ref ?? '');
  if (['edit_verification', 'work_verification', 'verification'].includes(sourceType)) return true;
  return /^(edit_verification|work_verification):/.test(sourceRef);
}

function groundedDimension(value, explicitRefs, allowedMap, allowedTypes = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const refs = Array.isArray(explicitRefs) ? explicitRefs
    : Array.isArray(value.evidenceRefs) ? value.evidenceRefs : [];
  const validRefs = [...new Set(refs.map(refSource).filter((ref) => {
    const evidence = allowedMap.get(ref);
    return Boolean(evidence)
      && (!allowedTypes || allowedTypes.has(String(evidence.sourceType ?? '')));
  }))];
  if (!validRefs.length) return null;
  return { ...value, evidenceRefs: validRefs };
}

function structuredStrategySteps(strategy) {
  if (!strategy || typeof strategy !== 'object' || !Array.isArray(strategy.steps)) return [];
  return strategy.steps.filter((step) => (
    step && typeof step === 'object' && !Array.isArray(step)
    && (typeof step.action === 'string' || typeof step.capability === 'string')
  ));
}

function strategyClaimMethodCoverage(strategy, evidenceRefs, successfulToolCallRefs = new Set()) {
  const claimRefs = new Set((Array.isArray(evidenceRefs) ? evidenceRefs : [])
    .map(refSource).filter(Boolean));
  const linkedSteps = structuredStrategySteps(strategy).filter((step) => (
    Array.isArray(step.evidenceRefs)
    && step.evidenceRefs.some((ref) => claimRefs.has(refSource(ref)))
  ));
  const completeSteps = linkedSteps.filter((step) => {
    const verification = Array.isArray(step.verification)
      ? step.verification
      : typeof step.verification === 'string' ? [step.verification] : [];
    const executedRefs = (Array.isArray(step.evidenceRefs) ? step.evidenceRefs : [])
      .map(refSource)
      .filter((ref) => successfulToolCallRefs.has(ref) && claimRefs.has(ref));
    return verification.some((item) => typeof item === 'string' && item.trim())
      && executedRefs.length > 0;
  });
  const uniqueExecutedEvidenceCount = new Set(completeSteps.flatMap((step) => (
    (Array.isArray(step.evidenceRefs) ? step.evidenceRefs : [])
      .map(refSource)
      .filter((ref) => successfulToolCallRefs.has(ref) && claimRefs.has(ref))
  ))).size;
  return {
    linkedStepCount: linkedSteps.length,
    completeStepCount: completeSteps.length,
    uniqueExecutedEvidenceCount,
  };
}

function successfulToolCallRefsForEpisodes(db, projectId, episodeIds = []) {
  const refs = new Set();
  for (const episodeId of episodeIds) {
    const row = db.prepare('SELECT snapshot_json FROM experience_episodes WHERE id = ? AND project_id = ?')
      .get(episodeId, projectId);
    const snapshot = parseJson(row?.snapshot_json, {}) ?? {};
    for (const call of Array.isArray(snapshot.toolCalls) ? snapshot.toolCalls : []) {
      const id = String(call?.id ?? '').trim();
      if (id && String(call?.status ?? '').toLowerCase() === 'succeeded') {
        refs.add('tool_call:' + id);
      }
    }
  }
  return refs;
}

const CAPABILITY_OWNED_FIELDS = new Set([
  'tool', 'toolName', 'tool_name', 'capabilityId', 'capability_id', 'operationRef', 'operation_ref',
  'toolArguments', 'tool_arguments', 'toolArgs', 'tool_args', 'toolCallArguments',
  'arguments', 'args', 'params', 'parameters', 'inputSchema', 'input_schema',
  'parameterSchema', 'parameter_schema', 'argumentSchema', 'argument_schema',
  'argsSchema', 'args_schema', 'parameterMapping', 'parameter_mapping',
  'argumentMapping', 'argument_mapping', 'query', 'glob', 'kind', 'maxResults',
  'fromStep', 'path', 'pathPrefix', 'pathContains', 'excludePathContains',
]);
function stripCapabilityFields(value) {
  if (Array.isArray(value)) return value.map(stripCapabilityFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !CAPABILITY_OWNED_FIELDS.has(key))
    .map(([key, nested]) => [key, stripCapabilityFields(nested)]));
}
function normalizeExperienceStrategy(strategy) {
  if (!strategy || typeof strategy !== 'object' || !Array.isArray(strategy.steps)) {
    return stripCapabilityFields(strategy);
  }
  // Be tolerant of a single verification string from model output. This is
  // shape normalization only: it preserves the model's wording and never
  // invents a verification criterion.
  const normalized = {
    ...strategy,
    steps: strategy.steps.map((step) => {
      if (!step || typeof step !== 'object' || Array.isArray(step)
        || typeof step.verification !== 'string') return step;
      const verification = step.verification.trim();
      return {
        ...step,
        verification: verification ? [verification] : [],
      };
    }),
  };
  return stripCapabilityFields(normalized);
}
function sanitizeCandidateForPersistence(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
  // methodMatch.selection.kind is semantic data, not a Capability argument.
  // Preserve applicability for its dedicated allowlist normalizer; strip
  // Capability-owned fields recursively from every other candidate dimension.
  const { applicability, ...otherDimensions } = candidate;
  return {
    ...stripCapabilityFields(otherDimensions),
    applicability,
  };
}

function groundedRuntimeApplicability(value, task) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const conditions = Array.isArray(value) ? value : (Array.isArray(source.conditions) ? source.conditions : []);
  const taskText = String(task ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ');
  const grounded = (items) => [...new Set((Array.isArray(items) ? items : [])
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.length >= 5 && item.length <= 120)
    .filter((item) => taskText.includes(item.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' '))))];
  const proposed = source.runtimeMatch && typeof source.runtimeMatch === 'object' ? source.runtimeMatch : {};
  const runtimeMatch = {
    matchPhrases: grounded(proposed.matchPhrases),
    requiredTerms: grounded(proposed.requiredTerms),
    excludedTerms: grounded(proposed.excludedTerms),
  };
  const rawMethodMatch = source.methodMatch && typeof source.methodMatch === 'object'
    && !Array.isArray(source.methodMatch) ? source.methodMatch : null;
  const rawSelection = rawMethodMatch?.selection && typeof rawMethodMatch.selection === 'object'
    && !Array.isArray(rawMethodMatch.selection) ? rawMethodMatch.selection : null;
  const rawSourceQuotes = rawMethodMatch?.sourceQuotes && typeof rawMethodMatch.sourceQuotes === 'object'
    && !Array.isArray(rawMethodMatch.sourceQuotes) ? rawMethodMatch.sourceQuotes : {};
  const sourceQuotes = Object.fromEntries(['operationClass', 'scope', 'selection']
    .filter((field) => typeof rawSourceQuotes[field] === 'string'
      && rawSourceQuotes[field].trim()
      && String(task ?? '').includes(rawSourceQuotes[field].trim()))
    .map((field) => [field, rawSourceQuotes[field].trim()]));
  const hasCompleteSourceQuotes = ['operationClass', 'scope', 'selection']
    .every((field) => typeof sourceQuotes[field] === 'string');
  const selectionQuote = sourceQuotes.selection ?? '';
  const selectionTerms = [rawSelection?.field, rawSelection?.value]
    .filter((item) => typeof item === 'string' && item.trim());
  const hasGroundedSelectionTerms = selectionTerms.length > 0
    && selectionTerms.every((term) => selectionQuote.includes(term));
  const methodMatch = rawMethodMatch && hasCompleteSourceQuotes && hasGroundedSelectionTerms ? {
    ...(typeof rawMethodMatch.operationClass === 'string' ? { operationClass: rawMethodMatch.operationClass } : {}),
    ...(typeof rawMethodMatch.scope === 'string' ? { scope: rawMethodMatch.scope } : {}),
    ...(rawSelection ? {
      selection: {
        ...(typeof rawSelection.kind === 'string' ? { kind: rawSelection.kind } : {}),
        ...(typeof rawSelection.field === 'string' ? { field: rawSelection.field } : {}),
        ...(typeof rawSelection.value === 'string' ? { value: rawSelection.value } : {}),
      },
    } : {}),
    sourceQuotes,
    exclusions: Array.isArray(rawMethodMatch.exclusions)
      ? rawMethodMatch.exclusions.filter((item) => typeof item === 'string')
      : [],
  } : null;
  return {
    ...(conditions.length ? { conditions: conditions.filter((item) => typeof item === 'string') } : {}),
    ...(methodMatch ? { methodMatch } : {}),
    runtimeMatch,
  };
}

function executionReadinessAssessment({ strategy, applicability } = {}) {
  const steps = structuredStrategySteps(strategy);
  const rules = applicability?.runtimeMatch ?? {};
  const hasRuntimeMatch = (rules.matchPhrases?.length ?? 0) > 0 || (rules.requiredTerms?.length ?? 0) > 0;
  return {
    readyForDeterministicMatch: hasRuntimeMatch,
    hasStructuredStrategy: steps.length >= 2,
    structuredStrategyStepCount: steps.length,
    hasGroundedRuntimeMatch: hasRuntimeMatch,
    capabilityBinding: 'pending_runtime_catalog_resolution',
    preflightReady: hasRuntimeMatch && steps.length >= 2,
    executionReady: false,
    limitations: [
      ...(steps.length < 2 ? ['insufficient_structured_strategy_steps'] : []),
      ...(!hasRuntimeMatch ? ['no_grounded_runtime_match_rule'] : []),
      'capability_binding_must_be_checked_by_runtime',
    ],
  };
}
function canonicalToolName(name) { return String(name ?? '').trim().replace(/_/g, '.'); }

const OBSERVED_TOOL_CAPABILITIES = Object.freeze({
  'project.status': 'project.metadata',
  'file.search': 'repository.search',
  'file.read': 'repository.read',
  'workspace.list': 'repository.list',
  'file.stat': 'repository.stat',
  'document.open': 'document.open_for_proposal',
  'document.propose_edit': 'document.propose_edit',
  'csv.read': 'csv.read',
  'table.read_range': 'table.read_range',
  'doc.read_sections': 'doc.read_sections',
  'ppt.read_slides': 'ppt.read_slides',
});

function groundStrategyToolChoices(strategy, toolCalls = []) {
  if (!strategy || typeof strategy !== 'object' || !Array.isArray(strategy.steps)) return strategy;
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  const callsById = new Map(calls.map((call) => [String(call.id), call]));
  return {
    ...strategy,
    steps: strategy.steps.map((step) => {
      if (!step || typeof step !== 'object' || Array.isArray(step)) return step;
      // Tool identity and abstract Capability are derived exclusively from
      // immutable tool_call evidence. The model cannot nominate either one.
      const { tool: _modelTool, capability: _modelCapability, ...methodStep } = step;
      const refs = Array.isArray(step.evidenceRefs) ? step.evidenceRefs.map(refSource) : [];
      const toolRefs = refs.filter((ref) => ref.startsWith('tool_call:'));
      if (!toolRefs.length) return methodStep;
      const groundedCapabilities = [];
      for (const ref of toolRefs) {
        const call = callsById.get(ref.slice('tool_call:'.length));
        if (!call || String(call.status ?? '').toLowerCase() !== 'succeeded') {
          return methodStep;
        }
        const capability = OBSERVED_TOOL_CAPABILITIES[canonicalToolName(call.tool)];
        if (!capability) return methodStep;
        groundedCapabilities.push(capability);
      }
      const uniqueCapabilities = [...new Set(groundedCapabilities)];
      // A step spanning multiple capability types is too coarse to bind
      // safely. Keep it as method knowledge, but do not make it executable.
      return uniqueCapabilities.length === 1
        ? { ...methodStep, capability: uniqueCapabilities[0] }
        : methodStep;
    }),
  };
}

function strategyClaimMethodEvidence(experience, toolCalls = []) {
  const steps = structuredStrategySteps(experience?.strategy);
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  return (Array.isArray(experience?.claims) ? experience.claims : [])
    .filter((claim) => claim?.claimType === 'strategy')
    .map((claim) => {
      const claimRefs = new Set((Array.isArray(claim.evidence) ? claim.evidence : [])
        .map((item) => refSource(item)).filter(Boolean));
      const linkedSteps = steps.filter((step) => (
        Array.isArray(step.evidenceRefs)
        && step.evidenceRefs.some((ref) => claimRefs.has(refSource(ref)))
      ));
      const callsById = new Map(calls.map((call) => [String(call.id), call]));
      const observedCalls = linkedSteps.flatMap((step) => {
        if (!step.capability || !Array.isArray(step.evidenceRefs)) return [];
        return step.evidenceRefs.map(refSource)
          .filter((ref) => ref.startsWith('tool_call:'))
          .map((ref) => callsById.get(ref.slice('tool_call:'.length)))
          .filter((call) => (
            call
            && String(call.status ?? '').toLowerCase() === 'succeeded'
            && OBSERVED_TOOL_CAPABILITIES[canonicalToolName(call.tool)] === step.capability
          ))
          .map((call) => ({
            ref: 'tool_call:' + String(call.id),
            tool: String(call.tool),
            status: String(call.status).toLowerCase(),
            sourceStepId: step.id ?? null,
          }));
      });
      return {
        claimId: claim.id,
        linkedSourceSteps: linkedSteps.map((step) => ({
          id: step.id ?? null,
          objective: step.objective ?? null,
          action: step.action ?? null,
          capability: step.capability ?? null,
        })),
        observedCurrentCalls: observedCalls,
      };
    });
}

function normalizeClaimScope(value, stage = null) {
  const source = value && typeof value === 'object' && !Array.isArray(value)
    ? { ...value }
    : value == null ? null : { value };
  if (!source) return null;
  const durability = source.durability ?? source.value ?? null;
  return {
    ...source,
    ...(durability === 'reusable' || durability === 'episode_local' ? { durability } : {}),
    ...(stage ? { stage } : {}),
  };
}

function claimDurabilityIssue(claim) {
  const scope = claim?.scope && typeof claim.scope === 'object' && !Array.isArray(claim.scope)
    ? claim.scope
    : {};
  // Accept the legacy value=reusable shape as an input alias, then persist
  // the normalized durability field for future comparisons.
  const durability = scope.durability ?? scope.value ?? null;
  if (durability === 'episode_local') return 'episode_local_observation_not_reusable';
  if (claim?.claimType === 'fact' && durability !== 'reusable') {
    return 'fact_claim_requires_explicit_reusable_scope';
  }
  if (claim?.claimType === 'risk' && durability !== 'reusable') {
    return 'risk_claim_requires_explicit_reusable_scope';
  }
  // Older Experiences may omit verification scope entirely. Preserve those
  // legacy claims when their evidence is valid, but honor an explicit
  // episode-local/null declaration as a decision not to generalize.
  const verificationScopeDeclared = Object.prototype.hasOwnProperty.call(scope, 'durability')
    || Object.prototype.hasOwnProperty.call(scope, 'value');
  if (claim?.claimType === 'verification'
    && verificationScopeDeclared && durability !== 'reusable') {
    return 'verification_claim_requires_explicit_reusable_scope';
  }
  if (claim?.claimType === 'risk') {
    const conditions = Array.isArray(scope.conditions) ? scope.conditions
      : Array.isArray(scope.applicability?.conditions) ? scope.applicability.conditions : [];
    if (!conditions.some((item) => typeof item === 'string' && item.trim())) {
      return 'risk_claim_requires_explicit_applicability_conditions';
    }
  }
  return null;
}

function normalizeClaimStatement(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

function isContradiction(evidence) {
  const relation = String(evidence?.relation ?? '').toLowerCase();
  return relation === 'contradicts' || relation === 'contradicted';
}

/**
 * P1: evidence-bound candidate extraction and code-based validation.
 * Model output may propose claims, but never decides verification status.
 */
export class ExperienceLearning {
  constructor({
    db,
    projectId,
    store,
    modelAdapter,
    now = Date.now,
  } = {}) {
    if (!db) throw new Error('ExperienceLearning 需要数据库连接。');
    if (!projectId) throw new Error('ExperienceLearning 需要 projectId。');
    if (!store) throw new Error('ExperienceLearning 需要 ExperienceStore。');
    if (!modelAdapter || typeof modelAdapter.extractCandidate !== 'function') {
      throw new Error('ExperienceLearning 需要 modelAdapter.extractCandidate。');
    }
    this.db = db;
    this.projectId = projectId;
    this.store = store;
    this.modelAdapter = modelAdapter;
    this.now = now;
  }

  _episodeRow(episodeId) {
    const row = this.db.prepare(`
      SELECT * FROM experience_episodes WHERE id = ? AND project_id = ?
    `).get(episodeId, this.projectId);
    if (!row) {
      throw new ExperienceLearningError('EXPERIENCE_EPISODE_NOT_FOUND', '找不到该 Episode。');
    }
    return row;
  }

  async learn({ episodeId, signal = null } = {}) {
    if (typeof episodeId !== 'string' || !episodeId) {
      throw new ExperienceLearningError('EXPERIENCE_EPISODE_REQUIRED', 'learn 需要 episodeId。');
    }
    const episodeRow = this._episodeRow(episodeId);
    const allowedMap = episodeEvidenceMap(this.db, this.projectId, episodeRow);
    const allowed = new Set(allowedMap.keys());
    const snapshot = parseJson(episodeRow.snapshot_json, {}) ?? {};
    const episodeView = {
      id: episodeRow.id,
      agentRunId: episodeRow.agent_run_id,
      task: episodeTask(episodeRow),
      outcomeStatus: settledEpisodeOutcomeStatus(episodeRow, this.db, this.projectId),
      events: stripCapabilityFields(Array.isArray(snapshot.events) ? snapshot.events : []),
      toolCalls: modelVisibleToolCalls(snapshot, allowed),
      experienceUsages: modelVisibleExperienceUsages(snapshot, allowed, { episodeId }),
      evidenceRefs: [...allowed],
    };

    let candidate;
    try {
      candidate = await this.modelAdapter.extractCandidate({
        episode: episodeView,
        evidence: [...allowed],
        signal,
      });
    } catch (error) {
      throw new ExperienceLearningError(
        'EXPERIENCE_MODEL_FAILED',
        `经验候选提炼失败：${error?.message ?? error}`,
      );
    }

    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new ExperienceLearningError('EXPERIENCE_CANDIDATE_INVALID', '模型返回的经验候选不是对象。');
    }
    if (typeof candidate.title !== 'string' || !candidate.title.trim()
      || typeof candidate.summary !== 'string' || !candidate.summary.trim()) {
      throw new ExperienceLearningError('EXPERIENCE_CANDIDATE_INVALID', '经验候选缺少 title 或 summary。');
    }
    if (!Array.isArray(candidate.claims)) {
      throw new ExperienceLearningError('EXPERIENCE_CANDIDATE_INVALID', '经验候选缺少 claims 数组。');
    }
    const rawStrategySteps = Array.isArray(candidate.strategy && candidate.strategy.steps) ? candidate.strategy.steps : [];
    const proposedStrategyDiagnostics = {
      proposedStepCount: rawStrategySteps.length,
      proposedSteps: rawStrategySteps.map((step, index) => ({
        stepId: typeof step?.id === 'string' ? step.id : ('step-' + (index + 1)),
        hasAction: typeof step?.action === 'string' && Boolean(step.action.trim()),
        evidenceRefCount: Array.isArray(step?.evidenceRefs) ? step.evidenceRefs.length : 0,
        validEvidenceRefCount: Array.isArray(step?.evidenceRefs)
          ? step.evidenceRefs.filter((ref) => allowed.has(refSource(ref))).length
          : 0,
        toolCallEvidenceCount: Array.isArray(step?.evidenceRefs)
          ? step.evidenceRefs.filter((ref) => refSource(ref).startsWith('tool_call:')).length
          : 0,
      })),
    };
    const extractionRepair = candidate._extractionRepair ?? null;
    candidate = sanitizeCandidateForPersistence(candidate);

    const acceptedClaims = [];
    const rejectedClaims = [];
    for (const claim of candidate.claims) {
      if (!claim || typeof claim !== 'object' || Array.isArray(claim)) {
        rejectedClaims.push({
          claimType: null,
          statement: '',
          evidenceRefs: [],
          reason: 'claim_must_be_object',
        });
        continue;
      }
      if (!CLAIM_TYPES.has(claim.claimType)) {
        rejectedClaims.push({
          claimType: typeof claim.claimType === 'string' ? claim.claimType : null,
          statement: typeof claim.statement === 'string' ? claim.statement : '',
          evidenceRefs: Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : [],
          reason: 'invalid_claim_type',
        });
        continue;
      }
      if (typeof claim.statement !== 'string' || !claim.statement.trim()) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: '',
          evidenceRefs: Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : [],
          reason: 'claim_statement_required',
        });
        continue;
      }
      const rawRefs = Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : [];
      const validRefs = rawRefs
        .map((rawRef) => {
          const ref = refSource(rawRef);
          if (!allowed.has(ref)) return null;
          const evidence = allowedMap.get(ref);
          return {
            ...(rawRef && typeof rawRef === 'object' ? rawRef : {}),
            sourceType: evidence.sourceType,
            sourceRef: ref,
            sourceHash: evidence.sourceHash ?? null,
            episodeId,
          };
        })
        .filter(Boolean);
      // A reusable strategy Claim must cite an immutable, successful tool-call
      // receipt from this exact Episode. Other executed evidence (observations,
      // transactions, acceptances) may corroborate a method, but cannot prove
      // that the claimed method step was actually executed.
      const successfulToolCallRefs = new Set(episodeView.toolCalls
        .filter((call) => call.status === 'succeeded')
        .map((call) => `tool_call:${call.id}`));
      const failedRiskRefs = failedRiskToolCallRefs(episodeView.toolCalls);
      const claimEvidenceRefs = claim.claimType === 'strategy'
        ? validRefs.filter((ref) => successfulToolCallRefs.has(refSource(ref)))
        : claim.claimType === 'risk'
          ? validRefs.filter((ref) => isDirectRiskEvidence(ref, failedRiskRefs))
          : validRefs;
      if (!claimEvidenceRefs.length) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          reason: claim.claimType === 'strategy'
            ? 'strategy_claim_requires_executed_evidence'
            : claim.claimType === 'risk'
              ? 'risk_claim_requires_direct_evidence'
              : 'evidence_not_in_episode',
        });
        continue;
      }
      const durabilityIssue = claimDurabilityIssue(claim);
      if (durabilityIssue) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          reason: durabilityIssue,
        });
        continue;
      }
      acceptedClaims.push({
        claimType: claim.claimType,
        statement: claim.statement.trim(),
        scope: normalizeClaimScope(claim.scope),
        confidence: claim.confidence ?? null,
        evidenceRefs: claimEvidenceRefs,
      });
    }

    const hasReusableStrategyClaim = acceptedClaims.some((claim) => claim.claimType === 'strategy');

    const problem = groundedDimension(
      candidate.problem,
      candidate.problemEvidenceRefs,
      allowedMap,
    );
    const causalEvidenceTypes = new Set([
      'tool_call', 'observation', 'work_verification', 'edit_verification',
      'save_receipt', 'edit_transaction',
    ]);
    const causal = groundedDimension(
      candidate.causal,
      candidate.causalEvidenceRefs,
      allowedMap,
      causalEvidenceTypes,
    );
    const strategy = hasReusableStrategyClaim
      ? groundStrategyToolChoices(
        normalizeExperienceStrategy(candidate.strategy ?? null),
        episodeView.toolCalls,
      )
      : null;
    const applicability = groundedRuntimeApplicability(candidate.applicability, episodeView.task);
    const strategySteps = structuredStrategySteps(strategy);
    const extractionDiagnostics = {
      ...proposedStrategyDiagnostics,
      semanticRepair: extractionRepair,
      sanitizedStepCount: Array.isArray(strategy && strategy.steps) ? strategy.steps.length : 0,
      structuredStepCount: strategySteps.length,
      capabilityGroundedStepCount: strategySteps.filter((step) => typeof step.capability === 'string').length,
    };
    // Keep the Episode even when extraction yields no reusable content, but
    // do not persist a title/summary-only shell as an Experience Candidate.
    // Rejected model proposals are diagnostics, not reusable content. Do not
    // persist a title/summary shell when every proposed Claim failed evidence
    // or durability validation and no grounded problem, cause or method remains.
    // A problem statement or unclaimed method outline is not reusable
    // Experience by itself. Keep it in the Episode unless at least one
    // evidence-bound Claim (or grounded causal finding) survives validation.
    const hasExtractedContent = Boolean(causal || hasReusableStrategyClaim
      || acceptedClaims.some((claim) => claim.claimType !== 'strategy'));
    if (!hasExtractedContent) {
      return {
        experienceId: null,
        status: 'not_candidate',
        reason: 'empty_extraction',
        claims: acceptedClaims,
        rejectedClaims,
        extractionDiagnostics,
      };
    }

    const experience = this.store.create({
      title: candidate.title,
      summary: candidate.summary,
      problem,
      causal,
      strategy,
      applicability,
      exclusions: candidate.exclusions ?? null,
      scope: candidate.scope ?? 'project',
      status: 'candidate',
      claims: acceptedClaims,
      evidence: [],
      sourceEpisodeIds: [episodeId],
    });

    return {
      experienceId: experience.id,
      status: experience.status,
      claims: acceptedClaims,
      rejectedClaims,
      extractionDiagnostics,
    };
  }


  /**
   * Extract a candidate from one immutable, settled Root Workflow package.
   * The package is the model input boundary; every accepted Claim is rebound
   * to the concrete Episode that owns its source evidence.
   */
  async learnWorkflow({ settlementId, signal = null } = {}) {
    if (typeof settlementId !== 'string' || !settlementId) {
      throw new ExperienceLearningError('EXPERIENCE_SETTLEMENT_REQUIRED', 'learnWorkflow 需要 settlementId。');
    }
    const settlement = this.db.prepare(`
      SELECT * FROM workflow_settlements
      WHERE id = ? AND project_id = ?
    `).get(settlementId, this.projectId);
    if (!settlement) {
      throw new ExperienceLearningError('EXPERIENCE_SETTLEMENT_NOT_FOUND', '找不到 Workflow Settlement。');
    }
    const workflowRecord = this.db.prepare(`
      SELECT workflow_type FROM root_workflows
      WHERE id = ? AND project_id = ?
    `).get(settlement.workflow_id, this.projectId);
    const workflowType = workflowRecord?.workflow_type ?? 'unknown';
    if (settlement.learning_ready !== 1) {
      throw new ExperienceLearningError('EXPERIENCE_WORKFLOW_NOT_READY', 'Workflow Settlement 尚未达到学习就绪条件。');
    }
    const workflowPackage = parseJson(settlement.package_json, null);
    if (!workflowPackage || workflowPackage.packageHash !== settlement.package_hash) {
      throw new ExperienceLearningError('EXPERIENCE_PACKAGE_INVALID', 'Workflow Learning Package 缺失或 Hash 不匹配。');
    }
    const {
      settlementId: packageSettlementId,
      settlementVersion,
      packageHash,
      ...packageCore
    } = workflowPackage;
    if (packageSettlementId !== settlement.id
      || settlementVersion !== settlement.version
      || hash(JSON.stringify(packageCore)) !== packageHash) {
      throw new ExperienceLearningError('EXPERIENCE_PACKAGE_INVALID', 'Workflow Learning Package 完整性校验失败。');
    }

    const episodeRefs = Array.isArray(workflowPackage.episodeRefs)
      ? workflowPackage.episodeRefs
      : [];
    if (!episodeRefs.length) {
      throw new ExperienceLearningError('EXPERIENCE_PACKAGE_EPISODES_MISSING', 'Workflow Learning Package 没有 Episode。');
    }
    const episodeRows = [];
    const episodeStageById = new Map();
    const allowedMap = new Map();
    const packageEvidence = new Set(
      (Array.isArray(workflowPackage.evidenceRefs) ? workflowPackage.evidenceRefs : [])
        .map((item) => String(item?.sourceRef ?? ''))
        .filter(Boolean),
    );
    for (const reference of episodeRefs) {
      const row = this._episodeRow(reference.episodeId);
      if (row.snapshot_hash !== reference.snapshotHash) {
        throw new ExperienceLearningError('EXPERIENCE_PACKAGE_EPISODE_HASH_MISMATCH', 'Package 引用的 Episode Hash 已变化。');
      }
      const run = this.db.prepare(`
        SELECT workflow_id FROM agent_runs
        WHERE id = ? AND project_id = ?
      `).get(row.agent_run_id, this.projectId);
      if (run?.workflow_id !== settlement.workflow_id) {
        throw new ExperienceLearningError('EXPERIENCE_PACKAGE_WORKFLOW_MISMATCH', 'Episode 不属于该 Root Workflow。');
      }
      episodeRows.push(row);
      episodeStageById.set(row.id, reference.stage ?? 'unknown');
      const episodeMap = episodeEvidenceMap(this.db, this.projectId, row);
      for (const [ref, evidence] of episodeMap.entries()) {
        if (!packageEvidence.has(ref) || allowedMap.has(ref)) continue;
        allowedMap.set(ref, { ...evidence, episodeId: row.id });
      }
    }
    for (const ref of packageEvidence) {
      if (!allowedMap.has(ref)) {
        throw new ExperienceLearningError(
          'EXPERIENCE_PACKAGE_EVIDENCE_INVALID',
          `Package 中的证据不属于其 Episode：${ref}`,
        );
      }
    }

    const events = [];
    const workflowToolCalls = [];
    for (const row of episodeRows) {
      const snapshot = parseJson(row.snapshot_json, {}) ?? {};
      const workflow = snapshot.run?.workflow ?? {};
      for (const event of Array.isArray(snapshot.events) ? snapshot.events : []) {
        events.push({
          ...stripCapabilityFields(event),
          episodeId: row.id,
          stage: workflow.stage ?? 'unknown',
        });
      }
      workflowToolCalls.push(...modelVisibleToolCalls(snapshot, packageEvidence)
        .map((call) => ({ ...call, episodeId: row.id })));
    }
    events.sort((left, right) => (left.at ?? 0) - (right.at ?? 0));
    const task = workflowPackage.runs?.find((run) => run.question)?.question
      ?? episodeRows.map((row) => episodeTask(row)).find(Boolean)
      ?? null;
    const stages = episodeRefs.map((reference) => ({
      episodeId: reference.episodeId,
      stage: reference.stage ?? 'unknown',
      learningEligible: reference.learningEligible !== false,
    }));
    const workflowAnswers = episodeRows.map((row) => {
      const snapshot = parseJson(row.snapshot_json, {}) ?? {};
      const answer = typeof snapshot.run?.answer === 'string' ? snapshot.run.answer.trim() : '';
      if (!answer) return null;
      return {
        episodeId: row.id,
        stage: episodeStageById.get(row.id) ?? 'unknown',
        answer: answer.slice(0, 6000),
      };
    }).filter(Boolean);
    const answer = workflowAnswers
      .map((item) => `[stage=${item.stage}; episode=${item.episodeId}]\n${item.answer}`)
      .join('\n\n')
      .slice(0, 12000);
    const evidenceCatalog = [...allowedMap.entries()].map(([ref, item]) => ({
      ref,
      sourceType: item.sourceType ?? (ref.includes(':') ? ref.slice(0, ref.indexOf(':')) : 'evidence'),
      sourceHash: item.sourceHash ?? null,
      metadata: item.metadata && typeof item.metadata === 'object'
        ? Object.fromEntries(['runId', 'traceId', 'workflowId', 'status',
          'settlementStatus', 'verificationStatus', 'settlementId']
          .filter((key) => item.metadata[key] !== undefined)
          .map((key) => [key, item.metadata[key]]))
        : {},
    }));
    const episodeView = {
      id: settlement.workflow_id,
      workflowId: settlement.workflow_id,
      task,
      outcomeStatus: workflowPackage.outcome,
      learningMode: settlement.positive_learning_ready === 1 ? 'positive_and_diagnostic' : 'diagnostic_only',
      stages,
      answer,
      events,
      toolCalls: workflowToolCalls,
      experienceUsages: episodeRows.flatMap((row) => {
        const snapshot = parseJson(row.snapshot_json, {}) ?? {};
        return modelVisibleExperienceUsages(snapshot, packageEvidence)
          .map((usage) => ({ ...usage, episodeId: row.id }));
      }),
      evidenceCatalog,
      evidenceRefs: [...packageEvidence],
    };
    const snapshotToolCalls = episodeRows.flatMap((row) => {
      const snapshot = parseJson(row.snapshot_json, {}) ?? {};
      return Array.isArray(snapshot.toolCalls) ? snapshot.toolCalls : [];
    });
    const snapshotToolCallStatuses = {};
    for (const call of snapshotToolCalls) {
      const status = String(call?.status ?? 'unknown').toLowerCase();
      snapshotToolCallStatuses[status] = (snapshotToolCallStatuses[status] ?? 0) + 1;
    }
    const workflowEvidenceDiagnostics = {
      episodeCount: episodeRows.length,
      snapshotToolCallCount: snapshotToolCalls.length,
      snapshotToolCallStatuses,
      packageToolCallEvidenceCount: [...packageEvidence].filter((ref) => ref.startsWith('tool_call:')).length,
      modelVisibleToolCallCount: workflowToolCalls.length,
      stageCount: new Set(stages.map((item) => item.stage).filter((stage) => stage && stage !== 'unknown')).size,
    };

    let candidate;
    try {
      candidate = await this.modelAdapter.extractCandidate({
        episode: episodeView,
        evidence: [...packageEvidence],
        signal,
      });
    } catch (error) {
      throw new ExperienceLearningError(
        'EXPERIENCE_MODEL_FAILED',
        `工作流经验候选提炼失败：${error?.message ?? error}`,
      );
    }
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
      || typeof candidate.title !== 'string' || !candidate.title.trim()
      || typeof candidate.summary !== 'string' || !candidate.summary.trim()
      || !Array.isArray(candidate.claims)) {
      throw new ExperienceLearningError('EXPERIENCE_CANDIDATE_INVALID', '模型返回的 Workflow 候选结构无效。');
    }
    const extractionRepair = candidate._extractionRepair ?? null;
    const extractionUsage = candidate._modelUsage ?? null;
    const claimShapeDiagnostics = candidate.claims.map((claim, claimIndex) => ({
      claimIndex,
      keys: claim && typeof claim === 'object' && !Array.isArray(claim)
        ? Object.keys(claim).sort()
        : [],
      claimType: typeof claim?.claimType === 'string' ? claim.claimType : null,
      typeAlias: typeof claim?.type === 'string' ? claim.type : null,
      hasStatement: typeof claim?.statement === 'string' && Boolean(claim.statement.trim()),
      hasTextAlias: typeof claim?.text === 'string' && Boolean(claim.text.trim()),
    }));
    candidate = sanitizeCandidateForPersistence(candidate);

    const acceptedClaims = [];
    const rejectedClaims = [];
    for (const [claimIndex, claim] of candidate.claims.entries()) {
      if (!claim || typeof claim !== 'object' || Array.isArray(claim)
        || !CLAIM_TYPES.has(claim.claimType)
        || typeof claim.statement !== 'string' || !claim.statement.trim()) {
        rejectedClaims.push({
          claimIndex,
          claimType: claim?.claimType ?? null,
          statement: typeof claim?.statement === 'string' ? claim.statement : null,
          reason: 'claim_structure_invalid',
        });
        continue;
      }
      const rawRefs = Array.isArray(claim.evidenceRefs) ? claim.evidenceRefs : [];
      const validRefs = rawRefs
        .map((rawRef) => {
          const ref = refSource(rawRef);
          if (!packageEvidence.has(ref) || !allowedMap.has(ref)) return null;
          const evidence = allowedMap.get(ref);
          return {
            ...(rawRef && typeof rawRef === 'object' ? rawRef : {}),
            sourceType: evidence.sourceType,
            sourceRef: ref,
            sourceHash: evidence.sourceHash ?? null,
            episodeId: evidence.episodeId,
            stage: episodeStageById.get(evidence.episodeId) ?? 'unknown',
          };
        })
        .filter(Boolean);
      // A verification Claim must be backed by an actual verification record.
      // Apply execution receipts prove that an edit was applied, not that the
      // resulting work was independently verified. Drop misclassified Claims
      // rather than allowing them to block (or falsely satisfy) validation.
      const workflowSuccessfulToolCallRefs = new Set(workflowToolCalls
        .filter((call) => String(call.status ?? '').toLowerCase() === 'succeeded')
        .map((call) => `tool_call:${call.id}`));
      const workflowFailedRiskRefs = failedRiskToolCallRefs(workflowToolCalls);
      const claimEvidenceRefs = claim.claimType === 'verification'
        ? validRefs.filter((item) => isVerificationEvidence(item))
        : claim.claimType === 'strategy'
          ? validRefs.filter((item) => workflowSuccessfulToolCallRefs.has(refSource(item)))
          : claim.claimType === 'risk'
            ? validRefs.filter((item) => isDirectRiskEvidence(item, workflowFailedRiskRefs))
            : validRefs;
      if (!claimEvidenceRefs.length) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          reason: claim.claimType === 'verification'
            ? 'verification_claim_requires_verification_evidence'
            : claim.claimType === 'strategy'
              ? 'strategy_claim_requires_executed_evidence'
              : claim.claimType === 'risk'
                ? 'risk_claim_requires_direct_evidence'
                : 'evidence_not_in_workflow_package',
        });
        continue;
      }
      // Stage scope must be derived from evidence that is valid for this Claim type.
      // For example, an observation in another stage cannot widen a strategy
      // Claim whose only executed tool receipt belongs to one stage.
      const evidenceStages = [...new Set(claimEvidenceRefs.map((item) => item.stage))];
      const declaredStage = typeof claim.stage === 'string' && claim.stage.trim()
        ? claim.stage.trim()
        : null;
      if (!declaredStage) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          evidenceStages,
          reason: 'claim_stage_missing',
        });
        continue;
      }
      // Models sometimes label a claim "workflow" even when every cited
      // immutable receipt belongs to one concrete stage. Narrow that claim to
      // its sole evidenced stage; never widen a single-stage claim to workflow.
      const evidenceOnlyStage = evidenceStages.length === 1
        && evidenceStages[0] !== 'unknown'
        ? evidenceStages[0]
        : null;
      const normalizedStage = declaredStage === 'workflow' && evidenceOnlyStage
        ? evidenceOnlyStage
        : declaredStage;
      if (normalizedStage !== 'workflow' && !evidenceStages.includes(normalizedStage)) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          stage: declaredStage,
          evidenceStages,
          reason: 'stage_evidence_mismatch',
        });
        continue;
      }
      if (normalizedStage === 'workflow' && evidenceStages.length < 2) {
        rejectedClaims.push({
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          stage: declaredStage,
          evidenceStages,
          reason: 'workflow_claim_requires_multiple_stages',
        });
        continue;
      }
      const resolvedStage = normalizedStage;
      const durabilityIssue = claimDurabilityIssue(claim);
      if (durabilityIssue) {
        rejectedClaims.push({
          claimIndex,
          claimType: claim.claimType,
          statement: claim.statement,
          evidenceRefs: rawRefs,
          reason: durabilityIssue,
        });
        continue;
      }
      const scope = normalizeClaimScope(claim.scope, resolvedStage);
      acceptedClaims.push({
        claimType: claim.claimType,
        statement: claim.statement.trim(),
        scope,
        confidence: claim.confidence ?? null,
        evidenceRefs: claimEvidenceRefs.map(({ stage, ...item }) => item),
      });
    }

    const problem = groundedDimension(
      candidate.problem,
      candidate.problemEvidenceRefs,
      allowedMap,
    );
    const causalEvidenceTypes = new Set([
      'tool_call', 'observation', 'work_verification', 'edit_verification',
      'save_receipt', 'edit_transaction',
    ]);
    const causal = groundedDimension(
      candidate.causal,
      candidate.causalEvidenceRefs,
      allowedMap,
      causalEvidenceTypes,
    );
    const proposedStrategy = groundStrategyToolChoices(
      normalizeExperienceStrategy(candidate.strategy ?? null),
      workflowToolCalls,
    );
    const applicability = groundedRuntimeApplicability(candidate.applicability, episodeView.task);
    const proposedStrategySteps = structuredStrategySteps(proposedStrategy);
    const workflowSuccessfulToolCallRefs = new Set(workflowToolCalls
      .filter((call) => String(call.status ?? '').toLowerCase() === 'succeeded')
      .map((call) => 'tool_call:' + call.id));
    const strategyClaimCoverage = new Map(acceptedClaims
      .filter((claim) => claim.claimType === 'strategy')
      .map((claim) => {
        const coverage = strategyClaimMethodCoverage(
          proposedStrategy,
          claim.evidenceRefs,
          workflowSuccessfulToolCallRefs,
        );
        return [claim, {
          ...coverage,
          complete: coverage.linkedStepCount >= 2
            && coverage.completeStepCount === coverage.linkedStepCount
            && coverage.uniqueExecutedEvidenceCount >= 2,
        }];
      }));
    const hasCompleteStrategyClaim = [...strategyClaimCoverage.values()]
      .some((coverage) => coverage.complete);
    const rejectedUnlinkedStrategyClaims = [];
    const methodGroundedClaims = acceptedClaims.filter((claim) => {
      const coverage = strategyClaimCoverage.get(claim);
      // Preserve legacy/incomplete Candidates when none of their Strategy
      // Claims has a complete method yet. Once a complete method Claim exists,
      // however, an additional orphan Claim is not allowed to poison the
      // Experience-wide promotion gate.
      if (claim.claimType !== 'strategy' || !hasCompleteStrategyClaim || coverage?.complete) {
        return true;
      }
      rejectedUnlinkedStrategyClaims.push({
        claimType: claim.claimType,
        statement: claim.statement,
        reason: 'strategy_claim_requires_linked_complete_method_steps',
        methodCoverage: coverage,
      });
      return false;
    });
    acceptedClaims.splice(0, acceptedClaims.length, ...methodGroundedClaims);
    rejectedClaims.push(...rejectedUnlinkedStrategyClaims);
    const strategyClaimCount = acceptedClaims.filter((claim) => claim.claimType === 'strategy').length;
    const causalClaimCount = acceptedClaims.filter((claim) => claim.claimType === 'causal').length;
    // A model-proposed method is not executable Experience unless each
    // retained Strategy Claim is linked to at least two complete, executed
    // method steps. Orphan claims are rejected instead of blocking every
    // later promotion round or being treated as reusable strategy knowledge.
    const strategy = strategyClaimCount > 0 ? proposedStrategy : null;
    const strategySteps = structuredStrategySteps(strategy);
    const diagnosticSignal = episodeView.outcomeStatus !== 'success' && (
      (Boolean(causal) && causalClaimCount > 0)
      || (
        proposedStrategySteps.length >= 1
        && acceptedClaims.some((claim) => ['risk', 'verification'].includes(claim.claimType))
      )
    );
    // Routine read-only browsing remains Episode-only. A successful read-only
    // investigation may still yield reusable Experience when it demonstrates
    // a problem-grounded, multi-step method with executed evidence-backed
    // Strategy Claims (or a separately evidence-backed causal explanation).
    const evidenceBackedReadOnlyMethod = Boolean(problem)
      && strategySteps.length >= 2
      && strategyClaimCount > 0;
    const evidenceBackedReadOnlyCausality = Boolean(causal) && causalClaimCount > 0;
    const readOnlyWithoutDiagnostic = workflowType === 'read_only'
      && !diagnosticSignal
      && !evidenceBackedReadOnlyMethod
      && !evidenceBackedReadOnlyCausality;
    const reusableSignal = !readOnlyWithoutDiagnostic && ((
      strategySteps.length >= 2 && strategyClaimCount > 0
    ) || (
      Boolean(causal) && causalClaimCount > 0
    ) || diagnosticSignal);
    const rawStrategySteps = Array.isArray(candidate.strategy?.steps) ? candidate.strategy.steps : [];
    const extractionDiagnostics = {
      workflowEvidenceDiagnostics,
      semanticRepair: extractionRepair,
      modelUsage: extractionUsage ? {
        calls: Number(extractionUsage.calls ?? 0),
        inputTokens: Number(extractionUsage.inputTokens ?? 0),
        outputTokens: Number(extractionUsage.outputTokens ?? 0),
      } : null,
      claimShapeDiagnostics,
      proposedStepCount: rawStrategySteps.length,
      proposedSteps: rawStrategySteps.map((step, index) => ({
        stepId: typeof step?.id === 'string' ? step.id : `step-${index + 1}`,
        hasAction: typeof step?.action === 'string' && Boolean(step.action.trim()),
        evidenceRefCount: Array.isArray(step?.evidenceRefs) ? step.evidenceRefs.length : 0,
        validEvidenceRefCount: Array.isArray(step?.evidenceRefs)
          ? step.evidenceRefs.filter((ref) => packageEvidence.has(refSource(ref))).length
          : 0,
        toolCallEvidenceCount: Array.isArray(step?.evidenceRefs)
          ? step.evidenceRefs.filter((ref) => refSource(ref).startsWith('tool_call:')).length
          : 0,
      })),
      sanitizedStepCount: Array.isArray(strategy?.steps) ? strategy.steps.length : 0,
      structuredStepCount: strategySteps.length,
      capabilityGroundedStepCount: strategySteps.filter((step) => typeof step.capability === 'string').length,
    };
    const qualityAssessment = {
      problemEvidenceBacked: Boolean(problem),
      causalEvidenceBacked: Boolean(causal),
      structuredStrategyStepCount: proposedStrategySteps.length,
      persistedStrategyStepCount: strategySteps.length,
      strategyClaimCount,
      causalClaimCount,
      evidenceBackedClaimCount: acceptedClaims.length,
      applicabilityPresent: Array.isArray(candidate.applicability)
        ? candidate.applicability.length > 0
        : Boolean(candidate.applicability),
      executionReadiness: executionReadinessAssessment({ strategy, applicability }),
      exclusionsPresent: Array.isArray(candidate.exclusions)
        ? candidate.exclusions.length > 0
        : Boolean(candidate.exclusions),
      workflowType,
      readOnlyWithoutDiagnostic,
      reusableSignal,
      limitations: [
        ...(readOnlyWithoutDiagnostic ? ['ordinary_read_only_workflow_not_reusable'] : []),
        ...(!problem ? ['problem_not_evidence_backed'] : []),
        ...(!causal ? ['causal_not_evidence_backed'] : []),
        ...(proposedStrategySteps.length < 2 ? ['insufficient_structured_strategy_steps'] : []),
        ...(proposedStrategySteps.length > 0 && strategyClaimCount === 0
          ? ['strategy_without_evidence_backed_strategy_claim'] : []),
        ...(acceptedClaims.length === 0 ? ['no_evidence_backed_claims'] : []),
      ],
    };
    if (!reusableSignal) {
      return {
        experienceId: null,
        status: 'not_candidate',
        reason: 'no_reusable_signal',
        settlementId,
        workflowId: settlement.workflow_id,
        sourceEpisodeIds: episodeRows.map((row) => row.id),
        claims: acceptedClaims,
        rejectedClaims,
        qualityAssessment,
        extractionDiagnostics,
      };
    }

    const sourceEpisodeIds = episodeRows.map((row) => row.id);
    const experience = this.store.create({
      originEpisodeId: sourceEpisodeIds[0],
      title: candidate.title,
      summary: candidate.summary,
      problem,
      causal,
      strategy,
      qualityAssessment,
      applicability,
      exclusions: candidate.exclusions ?? null,
      scope: candidate.scope ?? 'project',
      status: 'candidate',
      claims: acceptedClaims,
      evidence: [],
      sourceEpisodeIds,
    });
    return {
      experienceId: experience.id,
      status: experience.status,
      settlementId,
      workflowId: settlement.workflow_id,
      sourceEpisodeIds,
      claims: acceptedClaims,
      rejectedClaims,
      qualityAssessment,
      extractionDiagnostics,
    };
  }

  /**
   * Compare one new Episode with an existing Experience. The model proposes
   * claim-level relations; this class validates Episode ownership, outcome
   * eligibility and immutable evidence provenance before writing a new version.
   * No comparison result can promote an Experience to verified/accepted.
   *
   * compareEpisode returns { assessments: [{ claimId, relation, evidenceRefs,
   * claimType?, statement?, scope?, confidence? }] }. Relations are supports,
   * contradicts, extends, new_claim, not_applicable or insufficient_evidence.
   * Legacy not_relevant is conservatively treated as insufficient_evidence.
   * Non-support assessments are stored as evidence relations but never count
   * toward Claim support or lifecycle promotion.
   */
  async reconcileEpisode({ experienceId, episodeId, signal = null } = {}) {
    if (typeof experienceId !== 'string' || !experienceId) {
      throw new ExperienceLearningError('EXPERIENCE_ID_REQUIRED', 'reconcileEpisode 需要 experienceId。');
    }
    if (typeof episodeId !== 'string' || !episodeId) {
      throw new ExperienceLearningError('EXPERIENCE_EPISODE_REQUIRED', 'reconcileEpisode 需要 episodeId。');
    }
    const episodeRow = this._episodeRow(episodeId);
    const experience = this.store.get(experienceId);
    if (!experience) {
      throw new ExperienceLearningError('EXPERIENCE_NOT_FOUND', '找不到该经验。');
    }
    if (['overturned', 'deprecated', 'rejected'].includes(experience.status)) {
      return {
        status: experience.status,
        experienceId,
        episodeId,
        reason: 'terminal_experience',
        applied: [],
        rejected: [],
      };
    }
    if (typeof this.modelAdapter.compareEpisode !== 'function') {
      throw new ExperienceLearningError(
        'EXPERIENCE_COMPARISON_UNSUPPORTED',
        'modelAdapter.compareEpisode 未实现，不能进行跨 Episode 比较。',
      );
    }
    if (experience.sourceEpisodeIds.includes(episodeId)) {
      return {
        status: 'unchanged',
        experienceId,
        episodeId,
        reason: 'episode_already_in_experience',
        applied: [],
        rejected: [],
      };
    }
    // Claim-level reconciliation has no meaningful operation when the
    // persisted Experience contains no Claims. Keep legacy/empty records out
    // of the model path instead of asking it to compare an empty claim set.
    if (!Array.isArray(experience.claims) || experience.claims.length === 0) {
      return {
        status: 'unchanged',
        experienceId,
        episodeId,
        reason: 'no_claims_to_reconcile',
        applied: [],
        rejected: [],
      };
    }

    const allowedMap = episodeEvidenceMap(this.db, this.projectId, episodeRow);
    const allowed = new Set(allowedMap.keys());
    const snapshot = parseJson(episodeRow.snapshot_json, {}) ?? {};
    const toolCalls = modelVisibleToolCalls(snapshot, allowed);
    const evidenceCatalog = [...allowedMap.entries()].map(([ref, evidence]) => ({
      ref,
      sourceType: evidence.sourceType ?? (ref.includes(':') ? ref.slice(0, ref.indexOf(':')) : 'evidence'),
      sourceHash: evidence.sourceHash ?? null,
      metadata: evidence.metadata ?? {},
    }));
    const episodeView = {
      id: episodeRow.id,
      agentRunId: episodeRow.agent_run_id,
      task: episodeTask(episodeRow),
      outcomeStatus: settledEpisodeOutcomeStatus(episodeRow, this.db, this.projectId),
      answer: typeof snapshot.run?.answer === 'string' ? snapshot.run.answer.slice(0, 6000) : null,
      events: Array.isArray(snapshot.events) ? snapshot.events : [],
      toolCalls,
      experienceUsages: modelVisibleExperienceUsages(snapshot, allowed, { experienceId, episodeId }),
      methodEvidence: strategyClaimMethodEvidence(experience, toolCalls),
      evidenceCatalog,
      evidenceRefs: [...allowed],
    };

    let proposal;
    try {
      proposal = await this.modelAdapter.compareEpisode({
        episode: episodeView,
        experience: {
          id: experience.id,
          title: experience.title,
          summary: experience.summary,
          problem: experience.problem,
          causal: experience.causal,
          strategy: experience.strategy,
          applicability: experience.applicability,
          exclusions: experience.exclusions,
          claims: (experience.claims ?? []).map((claim) => ({
            id: claim.id,
            claimType: claim.claimType,
            statement: claim.statement,
            scope: claim.scope,
            evidence: claim.evidence,
          })),
        },
        signal,
      });
    } catch (error) {
      const wrapped = new ExperienceLearningError(
        'EXPERIENCE_COMPARISON_FAILED',
        `跨 Episode 经验比较失败：${error?.message ?? error}`,
      );
      // Preserve safe, structured provider diagnostics across the learning
      // boundary. Never retain or expose the raw model completion.
      wrapped.causeCode = error?.code ?? null;
      wrapped.causeName = error?.name ?? null;
      wrapped.responseDiagnostics = error?.responseDiagnostics ?? null;
      throw wrapped;
    }
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)
      || !Array.isArray(proposal.assessments)) {
      throw new ExperienceLearningError(
        'EXPERIENCE_COMPARISON_INVALID',
        '跨 Episode 比较结果必须包含 assessments 数组。',
      );
    }

    const currentClaims = experience.claims ?? [];
    const claimById = new Map(currentClaims.map((claim) => [claim.id, claim]));
    const additions = new Map();
    const applied = [];
    const rejected = [];
    let hasContradiction = false;
    const successfulOutcome = ['success', 'partial_success'].includes(episodeView.outcomeStatus);
    const successfulToolCallRefs = new Set(toolCalls
      .filter((call) => String(call.status ?? '').toLowerCase() === 'succeeded')
      .map((call) => `tool_call:${call.id}`));
    const currentFailedRiskRefs = failedRiskToolCallRefs(toolCalls);
    const allSuccessfulToolCallRefs = successfulToolCallRefsForEpisodes(
      this.db,
      this.projectId,
      [...experience.sourceEpisodeIds, episodeId],
    );
    const hasExistingCompleteStrategyClaim = (experience.claims ?? [])
      .filter((claim) => claim.claimType === 'strategy')
      .some((claim) => {
        const coverage = strategyClaimMethodCoverage(
          experience.strategy,
          claim.evidence,
          allSuccessfulToolCallRefs,
        );
        return coverage.linkedStepCount >= 2
          && coverage.completeStepCount === coverage.linkedStepCount
          && coverage.uniqueExecutedEvidenceCount >= 2;
      });

    for (const item of proposal.assessments) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        rejected.push({ reason: 'assessment_invalid' });
        continue;
      }
      const proposedRelation = String(item.relation ?? '');
      // Legacy not_relevant was ambiguous: it could mean either out of scope
      // or simply lacking evidence. Preserve it conservatively as
      // insufficient_evidence; only explicit, evidence-backed
      // not_applicable assessments may establish an applicability boundary.
      const relation = proposedRelation === 'not_relevant'
        ? 'insufficient_evidence'
        : proposedRelation;
      if (!['supports', 'contradicts', 'extends', 'new_claim',
        'not_applicable', 'insufficient_evidence'].includes(relation)) {
        rejected.push({ claimId: item.claimId ?? null, reason: 'relation_invalid' });
        continue;
      }
      const refs = Array.isArray(item.evidenceRefs) ? item.evidenceRefs : [];
      if (relation === 'insufficient_evidence' && refs.length === 0) {
        // A model omission or an evidence gap can be reported, but cannot be
        // persisted as a sourced assessment without an Episode-owned receipt.
        applied.push({
          claimId: item.claimId ?? null,
          relation,
          applied: false,
          reason: 'assessment_has_no_episode_evidence',
          assessmentSource: item.assessmentSource ?? null,
          assessmentReason: item.assessmentReason ?? null,
          contextChars: Number.isFinite(item.contextChars) ? item.contextChars : null,
          contextBudgetChars: Number.isFinite(item.contextBudgetChars) ? item.contextBudgetChars : null,
        });
        continue;
      }
      const validRefs = refs
        .map((rawRef) => {
          const sourceRef = refSource(rawRef);
          if (!allowed.has(sourceRef)) return null;
          const evidence = allowedMap.get(sourceRef);
          return {
            ...(rawRef && typeof rawRef === 'object' ? rawRef : {}),
            sourceType: evidence.sourceType,
            sourceRef,
            sourceHash: evidence.sourceHash ?? null,
            episodeId,
          };
        })
        .filter(Boolean);
      if (!validRefs.length || validRefs.length !== refs.length) {
        rejected.push({
          claimId: item.claimId ?? null,
          relation,
          reason: 'evidence_not_in_episode',
          acceptedEvidenceCount: validRefs.length,
        });
        continue;
      }
      if (relation === 'supports' && !successfulOutcome) {
        rejected.push({
          claimId: item.claimId ?? null,
          relation,
          reason: 'episode_outcome_not_successful',
        });
        continue;
      }

      let target;
      let resolvedClaimId = item.claimId ?? null;
      if (['not_applicable', 'insufficient_evidence'].includes(relation)
        && (!resolvedClaimId || !claimById.has(resolvedClaimId))) {
        rejected.push({ claimId: resolvedClaimId, relation, reason: 'assessment_claim_not_found' });
        continue;
      }
      if (relation === 'new_claim' || relation === 'extends') {
        if (!CLAIM_TYPES.has(item.claimType)
          || typeof item.statement !== 'string' || !item.statement.trim()) {
          rejected.push({ relation, reason: 'new_claim_invalid' });
          continue;
        }
        const normalizedStatement = item.statement.trim();
        const normalizedKey = normalizeClaimStatement(normalizedStatement);
        const duplicate = currentClaims.find((claim) => (
          claim.claimType === item.claimType
          && normalizeClaimStatement(claim.statement) === normalizedKey
        ));
        if (duplicate) {
          // Exact normalized duplicates are safe to reconcile to the existing
          // Claim ID. Do not discard valid evidence merely because the model
          // labelled an already-known proposition as new_claim/extends.
          resolvedClaimId = duplicate.id;
          const existing = additions.get(resolvedClaimId) ?? {
            claimType: duplicate.claimType,
            statement: duplicate.statement,
            scope: duplicate.scope ?? null,
            confidence: duplicate.confidence ?? null,
            evidenceRefs: (duplicate.evidence ?? []).map((evidence) => ({
              sourceType: evidence.sourceType,
              sourceRef: evidence.sourceRef,
              sourceHash: evidence.sourceHash ?? null,
              relation: evidence.relation ?? 'supports',
              observedAt: evidence.observedAt ?? null,
              limitations: evidence.limitations ?? null,
              episodeId: evidence.episodeId ?? null,
            })),
          };
          target = existing;
          additions.set(resolvedClaimId, target);
        } else {
          const proposedScope = normalizeClaimScope(item.scope);
          const durabilityIssue = claimDurabilityIssue({
            claimType: item.claimType,
            scope: proposedScope,
          }) ?? (item.claimType === 'verification' && proposedScope?.durability !== 'reusable'
            ? 'verification_claim_requires_explicit_reusable_scope'
            : null);
          if (durabilityIssue) {
            rejected.push({
              relation,
              claimType: item.claimType,
              reason: durabilityIssue,
            });
            continue;
          }
          target = {
            claimType: item.claimType,
            statement: normalizedStatement,
            scope: proposedScope,
            confidence: item.confidence ?? null,
            evidenceRefs: [],
          };
          additions.set(`new:${additions.size}`, target);
        }
      } else {
        target = claimById.get(item.claimId);
        if (!target) {
          rejected.push({ claimId: item.claimId ?? null, relation, reason: 'claim_not_found' });
          continue;
        }
        const existing = additions.get(item.claimId) ?? {
          claimType: target.claimType,
          statement: target.statement,
          scope: target.scope ?? null,
          confidence: target.confidence ?? null,
          evidenceRefs: (target.evidence ?? []).map((evidence) => ({
            sourceType: evidence.sourceType,
            sourceRef: evidence.sourceRef,
            sourceHash: evidence.sourceHash ?? null,
            relation: evidence.relation ?? 'supports',
            observedAt: evidence.observedAt ?? null,
            limitations: evidence.limitations ?? null,
            episodeId: evidence.episodeId ?? null,
          })),
        };
        target = existing;
        additions.set(item.claimId, target);
      }

      const assessmentOnly = ['not_applicable', 'insufficient_evidence'].includes(relation);
      // Usage telemetry explains how an Experience was applied, but it is not
      // independent evidence that the reusable Claim is true or false.
      const reusableEvidenceRefs = validRefs.filter((ref) => (
        !refSource(ref).startsWith('experience_usage:')
      ));
      const claimEvidenceRefs = assessmentOnly
        ? reusableEvidenceRefs
        : target.claimType === 'strategy'
          ? reusableEvidenceRefs.filter((ref) => {
            const evidence = { sourceRef: refSource(ref) };
            if (relation === 'contradicts') {
              // A failed Episode may falsify a strategy through an independent
              // verification receipt even when it has no successful tool call.
              return isExecutedEvidence(evidence) || isVerificationEvidence(evidence);
            }
            return successfulToolCallRefs.has(refSource(ref));
          })
          : target.claimType === 'verification'
            ? reusableEvidenceRefs.filter((ref) => isVerificationEvidence({ sourceRef: refSource(ref) }))
            : target.claimType === 'risk'
              ? reusableEvidenceRefs.filter((ref) => isDirectRiskEvidence(ref, currentFailedRiskRefs))
              : reusableEvidenceRefs;
      if (hasExistingCompleteStrategyClaim
        && ['new_claim', 'extends'].includes(relation)
        && target.claimType === 'strategy') {
        const coverage = strategyClaimMethodCoverage(
          experience.strategy,
          target.evidenceRefs,
          allSuccessfulToolCallRefs,
        );
        if (coverage.linkedStepCount < 2
          || coverage.completeStepCount !== coverage.linkedStepCount
          || coverage.uniqueExecutedEvidenceCount < 2) {
          rejected.push({
            claimId: resolvedClaimId,
            relation,
            reason: 'strategy_claim_requires_linked_complete_method_steps',
            methodCoverage: coverage,
          });
          continue;
        }
      }
      if (!claimEvidenceRefs.length) {
        rejected.push({
          claimId: resolvedClaimId,
          relation,
          reason: target.claimType === 'strategy'
            ? 'strategy_claim_requires_executed_evidence'
            : target.claimType === 'verification'
              ? 'verification_claim_requires_verification_evidence'
              : target.claimType === 'risk'
                ? 'risk_claim_requires_direct_evidence'
                : 'evidence_not_usable_for_claim_type',
        });
        continue;
      }
      const evidenceRelation = ['contradicts', 'not_applicable', 'insufficient_evidence'].includes(relation)
        ? relation
        : 'supports';
      for (const ref of claimEvidenceRefs) {
        const sourceRef = refSource(ref);
        const sourceType = String(ref?.sourceType ?? ref?.source_type
          ?? (sourceRef.includes(':') ? sourceRef.slice(0, sourceRef.indexOf(':')) : 'evidence'));
        const duplicate = target.evidenceRefs.some((old) => (
          refSource(old) === sourceRef && old.episodeId === episodeId
        ));
        if (!duplicate) {
          target.evidenceRefs.push({
            ...(typeof ref === 'object' ? ref : {}),
            sourceType,
            sourceRef,
            relation: evidenceRelation,
            episodeId,
          });
        }
      }
      if (relation === 'contradicts') hasContradiction = true;
      applied.push({
        claimId: resolvedClaimId,
        relation,
        applied: true,
        assessmentOnly: ['not_applicable', 'insufficient_evidence'].includes(relation),
        evidenceCount: claimEvidenceRefs.length,
        mergedExistingClaim: Boolean(resolvedClaimId && (relation === 'new_claim' || relation === 'extends')),
      });
    }

    if (!applied.some((item) => item.applied)) {
      return {
        status: 'unchanged',
        experienceId,
        episodeId,
        applied,
        rejected,
      };
    }

    const nextClaims = [
      ...currentClaims.map((claim) => (
        additions.get(claim.id) ?? {
          claimType: claim.claimType,
          statement: claim.statement,
          scope: claim.scope ?? null,
          confidence: claim.confidence ?? null,
          evidenceRefs: (claim.evidence ?? []).map((evidence) => ({
            sourceType: evidence.sourceType,
            sourceRef: evidence.sourceRef,
            sourceHash: evidence.sourceHash ?? null,
            relation: evidence.relation ?? 'supports',
            observedAt: evidence.observedAt ?? null,
            limitations: evidence.limitations ?? null,
            episodeId: evidence.episodeId ?? null,
          })),
        }
      )),
      ...[...additions.entries()]
        .filter(([key]) => key.startsWith('new:'))
        .map(([, claim]) => claim),
    ];
    const updated = this.store.addVersion(experienceId, {
      claims: nextClaims,
      sourceEpisodeIds: [episodeId],
    }, {
      reason: `episode reconciliation: ${episodeId}`,
      actor: 'experience-learning',
    });

    let status = updated.status;
    if (hasContradiction && ['candidate', 'verified', 'accepted'].includes(status)) {
      status = this.store.setStatus(experienceId, 'contested', {
        reason: `contradictory evidence from Episode ${episodeId}`,
        evidenceRefs: applied.filter((item) => item.relation === 'contradicts'),
        actor: 'experience-learning',
      }).status;
    }

    return {
      status,
      experienceId,
      episodeId,
      version: this.store.get(experienceId).currentVersion,
      applied,
      rejected,
    };
  }

  validateCandidate({ experienceId } = {}) {
    if (typeof experienceId !== 'string' || !experienceId) {
      throw new ExperienceLearningError('EXPERIENCE_ID_REQUIRED', 'validateCandidate 需要 experienceId。');
    }
    const experience = this.store.get(experienceId);
    if (!experience) {
      throw new ExperienceLearningError('EXPERIENCE_NOT_FOUND', '找不到该经验。');
    }
    const episodes = experience.sourceEpisodeIds
      .map((id) => this.db.prepare(`
        SELECT * FROM experience_episodes WHERE id = ? AND project_id = ?
      `).get(id, this.projectId))
      .filter(Boolean);
    const allowedMap = new Map();
    const evidenceOwnersByRef = new Map();
    const successfulToolCallRefs = new Set();
    const failedRiskRefs = new Set();
    for (const episode of episodes) {
      for (const [ref, value] of episodeEvidenceMap(this.db, this.projectId, episode)) {
        // Shared refs have one deterministic owner: the first Episode in the
        // settled workflow order. Do not let the same receipt support multiple
        // independent Episodes merely because it appears in several snapshots.
        if (!allowedMap.has(ref)) {
          allowedMap.set(ref, value);
          evidenceOwnersByRef.set(ref, episode.id);
        }
      }
      const snapshot = parseJson(episode.snapshot_json, {}) ?? {};
      for (const ref of failedRiskToolCallRefs(snapshot.toolCalls)) failedRiskRefs.add(ref);
      for (const call of Array.isArray(snapshot.toolCalls) ? snapshot.toolCalls : []) {
        const id = String(call?.id ?? '').trim();
        if (id && String(call?.status ?? '').toLowerCase() === 'succeeded') {
          successfulToolCallRefs.add(`tool_call:${id}`);
        }
      }
    }

    // Lifecycle decisions must inspect the current Claim revision. Historical
    // evidence remains auditable, but a later reviewed Claim revision may
    // explicitly supersede a contradiction; stale rows from prior versions
    // must not re-contest the revised Experience forever.
    const claims = experience.claims ?? [];
    const contradiction = claims.some((claim) => (claim.evidence ?? []).some(isContradiction));

    const checks = [];
    const addCheck = (name, ok, detail) => {
      checks.push({ name, ok: Boolean(ok), detail });
    };

    addCheck('has_claims', claims.length > 0, `${claims.length} claims`);
    addCheck(
      'claims_have_episode_evidence',
      claims.length > 0 && claims.every((claim) => (
        (claim.evidence ?? []).some((evidence) => (
          evidenceBelongsToEpisode(evidence, allowedMap, evidenceOwnersByRef)
          && String(evidence.relation ?? 'supports') === 'supports'
          && (claim.claimType !== 'risk' || isDirectRiskEvidence(evidence, failedRiskRefs))
        ))
      )),
      '每条 claim 至少有一条 Episode 内证据',
    );
    const strategyClaims = claims.filter((claim) => claim.claimType === 'strategy');
    addCheck(
      'strategy_has_executed_evidence',
      strategyClaims.every((claim) => (
        (claim.evidence ?? []).some((evidence) => (
          evidenceBelongsToEpisode(evidence, allowedMap, evidenceOwnersByRef)
          && successfulToolCallRefs.has(refSource(evidence))
          && String(evidence.relation ?? 'supports') === 'supports'
        ))
      )),
      `${strategyClaims.length} 条 strategy claims`,
    );
    const strategyMethodDiagnostics = strategyClaims.map((claim) => {
      const claimRefs = new Set((claim.evidence ?? [])
        .filter((evidence) => evidenceBelongsToEpisode(evidence, allowedMap, evidenceOwnersByRef))
        .map(refSource)
        .filter(Boolean));
      const linkedSteps = structuredStrategySteps(experience.strategy).filter((step) => (
        Array.isArray(step.evidenceRefs)
        && step.evidenceRefs.some((ref) => claimRefs.has(refSource(ref)))
      ));
      const completeSteps = linkedSteps.filter((step) => {
        const verification = Array.isArray(step.verification)
          ? step.verification
          : typeof step.verification === 'string' ? [step.verification] : [];
        const executedRefs = (Array.isArray(step.evidenceRefs) ? step.evidenceRefs : [])
          .map(refSource)
          .filter((ref) => successfulToolCallRefs.has(ref) && claimRefs.has(ref));
        return verification.some((item) => typeof item === 'string' && item.trim())
          && executedRefs.length > 0;
      });
      const uniqueExecutedEvidenceRefs = new Set(completeSteps.flatMap((step) => (
        (Array.isArray(step.evidenceRefs) ? step.evidenceRefs : [])
          .map(refSource)
          .filter((ref) => successfulToolCallRefs.has(ref) && claimRefs.has(ref))
      )));
      return {
        claimId: claim.id,
        linkedStepCount: linkedSteps.length,
        completeStepCount: completeSteps.length,
        uniqueExecutedEvidenceCount: uniqueExecutedEvidenceRefs.size,
        requiredStepCount: 2,
        requiredDistinctEvidenceCount: 2,
      };
    });
    const strategyClaimsHaveCompleteMethods = strategyClaims.every((claim) => {
      const diagnostic = strategyMethodDiagnostics.find((item) => item.claimId === claim.id);
      return diagnostic?.linkedStepCount >= 2
        && diagnostic.completeStepCount === diagnostic.linkedStepCount
        && diagnostic.uniqueExecutedEvidenceCount >= 2;
    });
    addCheck(
      'strategy_claims_have_complete_method_steps',
      strategyClaimsHaveCompleteMethods,
      JSON.stringify({
        requirement: '每条 strategy Claim 至少关联两个有执行证据和逐步验证条件的方法步骤',
        claims: strategyMethodDiagnostics,
      }),
    );
    const verificationClaims = claims.filter((claim) => claim.claimType === 'verification');
    addCheck(
      'verification_maps_work_verification',
      verificationClaims.every((claim) => (
        (claim.evidence ?? []).some((evidence) => (
          evidenceBelongsToEpisode(evidence, allowedMap, evidenceOwnersByRef)
          && isVerificationEvidence(evidence)
          && String(evidence.relation ?? 'supports') === 'supports'
        ))
      )),
      `${verificationClaims.length} 条 verification claims`,
    );
    const workflowByEpisode = new Map(episodes.map((episode) => {
      const workflowId = this.db.prepare(
        'SELECT workflow_id FROM agent_runs WHERE id = ? AND project_id = ?',
      ).get(episode.agent_run_id, this.projectId)?.workflow_id ?? null;
      return [episode.id, workflowId];
    }));
    const workflowIds = [...new Set([...workflowByEpisode.values()].filter(Boolean))];
    const workflowSettlements = workflowIds.map((workflowId) => {
      const settlement = this.db.prepare(`
        SELECT id, version, learning_ready, positive_learning_ready, outcome, package_json
        FROM workflow_settlements
        WHERE project_id = ? AND workflow_id = ?
        ORDER BY version DESC LIMIT 1
      `).get(this.projectId, workflowId);
      return settlement ? { ...settlement, workflowId } : null;
    }).filter(Boolean);
    const independentlyReproduced = workflowIds.length >= 3
      && workflowSettlements.length === workflowIds.length
      && workflowSettlements.every((settlement) => (
        settlement.learning_ready === 1
        && settlement.positive_learning_ready === 1
        && settlement.outcome === 'success'
      ));
    const conditionEvidence = workflowSettlements.map((settlement) => {
      const packageValue = parseJson(settlement.package_json, {}) ?? {};
      const profile = normalizeConditionProfile(packageValue.metadata?.conditionProfile);
      return {
        workflowId: settlement.workflowId,
        settlementId: settlement.id,
        settlementVersion: settlement.version,
        conditionProfile: profile ? {
          schemaVersion: profile.schemaVersion,
          taxonomy: profile.taxonomy,
          dimensions: profile.dimensions,
          fingerprint: profile.fingerprint,
          shapeFingerprint: profile.shapeFingerprint,
        } : null,
      };
    });
    const distinctConditionFingerprints = [...new Set(
      conditionEvidence.map((item) => item.conditionProfile?.fingerprint).filter(Boolean),
    )].sort();
    const conditionShapeFingerprints = [...new Set(
      conditionEvidence.map((item) => item.conditionProfile?.shapeFingerprint).filter(Boolean),
    )].sort();
    const conditionSchemaConsistent = conditionShapeFingerprints.length === 1
      && conditionEvidence.every((item) => item.conditionProfile);
    const conditionFingerprintByWorkflow = new Map(conditionEvidence
      .filter((item) => item.conditionProfile?.fingerprint)
      .map((item) => [item.workflowId, item.conditionProfile.fingerprint]));
    const conditionShapeByWorkflow = new Map(conditionEvidence
      .filter((item) => item.conditionProfile?.shapeFingerprint)
      .map((item) => [item.workflowId, item.conditionProfile.shapeFingerprint]));
    const claimSupportDiagnostics = claims.map((claim) => {
      const allEvidence = (claim.evidence ?? []).filter((item) => (
        evidenceBelongsToEpisode(item, allowedMap, evidenceOwnersByRef)
      ));
      const supportingEvidence = allEvidence.filter((item) => (
        String(item.relation ?? 'supports') === 'supports'
        && (claim.claimType !== 'risk' || isDirectRiskEvidence(item, failedRiskRefs))
      ));
      const assessmentWorkflows = (relation) => [...new Set(allEvidence
        .filter((item) => String(item.relation ?? 'supports') === relation)
        .map((item) => workflowByEpisode.get(item.episodeId))
        .filter(Boolean))].sort();
      const supportingWorkflows = [...new Set(supportingEvidence
        .map((item) => workflowByEpisode.get(item.episodeId))
        .filter(Boolean))].sort();
      const supportingConditionFingerprints = [...new Set(supportingWorkflows
        .map((workflowId) => conditionFingerprintByWorkflow.get(workflowId))
        .filter(Boolean))].sort();
      const supportingConditionShapes = [...new Set(supportingWorkflows
        .map((workflowId) => conditionShapeByWorkflow.get(workflowId))
        .filter(Boolean))].sort();
      const notApplicableWorkflows = assessmentWorkflows('not_applicable');
      const insufficientEvidenceWorkflows = assessmentWorkflows('insufficient_evidence');
      return {
        claimId: claim.id,
        claimType: claim.claimType,
        statement: claim.statement,
        evidenceCount: supportingEvidence.length,
        episodeIds: [...new Set(supportingEvidence.map((item) => item.episodeId).filter(Boolean))].sort(),
        workflowIds: supportingWorkflows,
        workflowCount: supportingWorkflows.length,
        distinctConditionCount: supportingConditionFingerprints.length,
        conditionSchemaConsistent: supportingConditionShapes.length === 1,
        conditionFingerprints: supportingConditionFingerprints,
        notApplicableWorkflowIds: notApplicableWorkflows,
        notApplicableWorkflowCount: notApplicableWorkflows.length,
        insufficientEvidenceWorkflowIds: insufficientEvidenceWorkflows,
        insufficientEvidenceWorkflowCount: insufficientEvidenceWorkflows.length,
        requiredWorkflowCount: 3,
        missingWorkflowCount: Math.max(0, 3 - supportingWorkflows.length),
      };
    });
    const claimsHaveIndependentSupport = claims.length > 0
      && claimSupportDiagnostics.every((item) => (
        item.workflowCount >= 3 && item.distinctConditionCount >= 3
      ));
    const crossConditionValidated = independentlyReproduced
      && conditionEvidence.length === workflowIds.length
      && conditionSchemaConsistent
      && claimSupportDiagnostics.length > 0
      && claimSupportDiagnostics.every((item) => (
        item.distinctConditionCount >= 3 && item.conditionSchemaConsistent
      ));
    addCheck(
      'independent_workflow_reproduction',
      independentlyReproduced,
      `${workflowIds.length} independent successful workflows; ${workflowSettlements.length} settled`,
    );
    addCheck(
      'cross_condition_validation',
      crossConditionValidated,
      JSON.stringify({
        requiredDistinctConditions: 3,
        distinctConditionCount: distinctConditionFingerprints.length,
        workflows: conditionEvidence,
      }),
    );
    addCheck(
      'claims_have_independent_workflow_support',
      claimsHaveIndependentSupport,
      JSON.stringify({ requirement: '每条 Claim 均须获得至少三个不同条件下的独立成功工作流证据支持', claims: claimSupportDiagnostics }),
    );
    const episodeOutcomesAccepted = episodes.length > 0 && episodes.every((episode) => (
      ['success', 'partial_success'].includes(
        settledEpisodeOutcomeStatus(episode, this.db, this.projectId),
      )
    ));
    const outcomeAccepted = episodeOutcomesAccepted && independentlyReproduced;
    addCheck(
      'episode_outcome_ok',
      outcomeAccepted,
      `${episodes.map((episode) => settledEpisodeOutcomeStatus(episode, this.db, this.projectId)).join(', ')}; workflows=${workflowIds.length}`,
    );
    addCheck('no_contradiction', !contradiction, contradiction ? '存在相反证据' : '无相反证据');

    const evidenceAssessment = {
      episodeCount: episodes.length,
      crossConditionValidation: crossConditionValidated ? 'passed' : 'insufficient_evidence',
      distinctConditionCount: distinctConditionFingerprints.length,
      requiredDistinctConditionCount: 3,
      conditionEvidence,
      maturity: crossConditionValidated ? 'cross_condition_validated' : 'not_assessed',
    };

    if (contradiction) {
      if (['candidate', 'verified', 'accepted'].includes(experience.status)) {
        this.store.setStatus(experienceId, 'contested', {
          reason: 'validateCandidate: contradictory evidence',
          evidenceRefs: claims
            .flatMap((claim) => (claim.evidence ?? [])
              .filter(isContradiction)
              .map(refSource))
            .filter(Boolean),
        });
      }
      return {
        status: ['candidate', 'verified', 'accepted'].includes(experience.status)
          ? 'contested'
          : experience.status,
        checks,
        evidenceAssessment,
        claimSupportDiagnostics,
      };
    }
    if (checks.every((check) => check.ok)) {
      // A contested Experience may return to Verified only after its current
      // Claim revision no longer contains contradictions and the complete
      // validation gate passes again. This is the normal recovery path after
      // a counterexample has been reviewed and explicitly superseded.
      if (['candidate', 'contested'].includes(experience.status)) {
        this.store.setStatus(experienceId, 'verified', {
          reason: experience.status === 'contested'
            ? 'validateCandidate: contested Claim revision revalidated'
            : 'validateCandidate: evidence complete',
          evidenceRefs: [...allowedMap.keys()],
        });
      }
      return {
        status: ['candidate', 'contested'].includes(experience.status)
          ? 'verified'
          : experience.status,
        checks,
        evidenceAssessment,
        claimSupportDiagnostics,
      };
    }
    return {
      status: experience.status === 'candidate' ? 'candidate' : experience.status,
      checks,
      evidenceAssessment,
      claimSupportDiagnostics,
    };
  }
}

export function createExperienceLearning(options = {}) {
  return new ExperienceLearning(options);
}
