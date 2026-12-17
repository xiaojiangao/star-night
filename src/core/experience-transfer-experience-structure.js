function normalized(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonEmptyStringArray(value) {
  return Array.isArray(value)
    && value.length > 0
    && value.every((item) => isNonEmptyString(item));
}

export function evaluateExperienceStructure(experience) {
  const missing = [];
  const warnings = [];
  if (!experience || typeof experience !== 'object') {
    return { complete: false, score: 0, missing: ['experience'], warnings };
  }
  for (const field of ['title', 'summary']) {
    if (!isNonEmptyString(experience[field])) missing.push(field);
  }
  for (const field of ['problem', 'causal']) {
    if (!experience[field] || typeof experience[field] !== 'object') missing.push(field);
  }
  if (!isNonEmptyString(experience.problem?.statement)) missing.push('problem.statement');
  if (!isNonEmptyString(experience.causal?.statement)) missing.push('causal.statement');
  const steps = Array.isArray(experience.strategy?.steps)
    ? experience.strategy.steps : [];
  if (!steps.length) missing.push('strategy.steps');
  const seenIds = new Map();
  steps.forEach((step, index) => {
    const prefix = `strategy.steps[${index}]`;
    if (!step || typeof step !== 'object' || Array.isArray(step)) {
      missing.push(prefix);
      return;
    }
    const id = isNonEmptyString(step.id) ? step.id.trim() : null;
    if (!id) missing.push(`${prefix}.id`);
    else if (seenIds.has(id)) missing.push(`${prefix}.id.duplicate`);
    else seenIds.set(id, index);
    for (const field of ['objective', 'action', 'tool', 'risk', 'failureHandling']) {
      if (!isNonEmptyString(step[field])) missing.push(`${prefix}.${field}`);
    }
    if (!isNonEmptyStringArray(step.verification)) missing.push(`${prefix}.verification`);
    const dependsOn = Array.isArray(step.dependsOn) ? step.dependsOn : [];
    for (const dependency of dependsOn) {
      if (!seenIds.has(dependency) || seenIds.get(dependency) >= index) {
        missing.push(`${prefix}.dependsOn.invalid:${dependency}`);
      }
    }
    if (step.tool === 'file.search') {
      if (!isNonEmptyString(step.query)) missing.push(`${prefix}.query`);
    }
    if (step.tool === 'file.read' || step.tool === 'file.stat') {
      if (!isNonEmptyString(step.fromStep) && !isNonEmptyString(step.path)) {
        missing.push(`${prefix}.binding`);
      }
      if (isNonEmptyString(step.fromStep)) {
        if (!seenIds.has(step.fromStep) || seenIds.get(step.fromStep) >= index) {
          missing.push(`${prefix}.fromStep.invalid:${step.fromStep}`);
        } else if (!dependsOn.includes(step.fromStep)) {
          missing.push(`${prefix}.dependsOn.missingFromStep:${step.fromStep}`);
        }
      }
    }
  });
  const rules = experience.applicability?.runtimeMatch ?? experience.applicability;
  if (!rules || typeof rules !== 'object') missing.push('applicability');
  else {
    if (!Array.isArray(rules.matchPhrases) || !rules.matchPhrases.length) {
      missing.push('applicability.matchPhrases');
    }
    if (!Array.isArray(rules.excludedTerms) || !rules.excludedTerms.length) {
      missing.push('applicability.excludedTerms');
    }
  }
  if (!experience.exclusions || !Array.isArray(experience.exclusions.conditions)
    || !experience.exclusions.conditions.length) {
    missing.push('exclusions.conditions');
  }
  if (!Array.isArray(experience.claims) || !experience.claims.length) {
    missing.push('claims');
  } else if (!experience.claims.some((claim) => (
    claim?.claimType === 'strategy'
    && ((Array.isArray(claim.evidenceRefs) && claim.evidenceRefs.length > 0)
      || (Array.isArray(claim.evidence) && claim.evidence.length > 0))
  ))) {
    missing.push('claims.strategyEvidence');
  }
  const total = 12;
  const score = Number(Math.max(0, 1 - missing.length / total).toFixed(3));
  return { complete: missing.length === 0, score, missing, warnings };
}

export function matchDirectReuse(experience, task) {
  const structure = evaluateExperienceStructure(experience);
  if (!structure.complete) {
    return {
      matched: false,
      reason: 'incomplete_experience_structure',
      structure,
    };
  }
  if (!['verified', 'accepted'].includes(experience.status)) {
    return { matched: false, reason: 'experience_not_mature', structure };
  }
  const rules = experience.applicability?.runtimeMatch ?? experience.applicability ?? {};
  const taskText = normalized(task);
  const excludedTerms = Array.isArray(rules.excludedTerms) ? rules.excludedTerms : [];
  const excludedHit = excludedTerms.find((term) => (
    isNonEmptyString(term) && taskText.includes(normalized(term))
  ));
  if (excludedHit) {
    return {
      matched: false,
      reason: 'excluded_task_condition',
      excludedTerm: excludedHit,
      structure,
    };
  }
  const matchPhrases = Array.isArray(rules.matchPhrases) ? rules.matchPhrases : [];
  const requiredTerms = Array.isArray(rules.requiredTerms) ? rules.requiredTerms : [];
  const missingRequired = requiredTerms.find((term) => (
    isNonEmptyString(term) && !taskText.includes(normalized(term))
  ));
  if (matchPhrases.length) {
    const phraseHit = matchPhrases.find((phrase) => (
      isNonEmptyString(phrase) && taskText.includes(normalized(phrase))
    ));
    const requiredSatisfied = requiredTerms.length > 0 && !missingRequired;
    if (!phraseHit && !requiredSatisfied) {
      return { matched: false, reason: 'task_phrase_mismatch', structure };
    }
    if (requiredTerms.length && missingRequired) {
      return {
        matched: false,
        reason: 'required_condition_mismatch',
        missingRequiredTerm: missingRequired,
        structure,
      };
    }
    return {
      matched: true,
      reason: phraseHit ? 'exact_runtime_match' : 'required_conditions_match',
      phrase: phraseHit ?? null,
      structure,
    };
  }
  if (requiredTerms.length && requiredTerms.every((term) => (
    isNonEmptyString(term) && taskText.includes(normalized(term))
  ))) {
    return { matched: true, reason: 'required_terms_match', structure };
  }
  return { matched: false, reason: 'no_direct_runtime_match', structure };
}

export function evaluateStrategyStepExecutability(experience, authorizedToolNames = []) {
  const allowed = new Set(Array.isArray(authorizedToolNames) ? authorizedToolNames : []);
  const steps = Array.isArray(experience?.strategy?.steps) ? experience.strategy.steps : [];
  const details = steps.map((step, index) => {
    const id = isNonEmptyString(step?.id) ? step.id.trim() : `step-${index + 1}`;
    const tool = isNonEmptyString(step?.tool) ? step.tool.trim() : null;
    const authorized = Boolean(tool && allowed.has(tool));
    let binding = false;
    let bindingReason = null;
    if (tool === 'file.search') {
      binding = isNonEmptyString(step?.query);
      if (!binding) bindingReason = 'missing_query';
    } else if (tool === 'file.read' || tool === 'file.stat') {
      binding = isNonEmptyString(step?.fromStep) || isNonEmptyString(step?.path);
      if (!binding) bindingReason = 'missing_fromStep_or_path';
    } else {
      binding = false;
      bindingReason = 'unsupported_tool_for_step_binding';
    }
    const dependsOn = Array.isArray(step?.dependsOn) ? step.dependsOn : [];
    const dependencyValid = dependsOn.every((dep) => (
      steps.slice(0, index).some((prior) => prior?.id === dep)
    ));
    const executable = authorized && binding && dependencyValid;
    return {
      stepId: id,
      tool,
      authorized,
      binding,
      bindingReason,
      dependencyValid,
      executable,
    };
  });
  const executableSteps = details.filter((item) => item.executable).length;
  return {
    totalSteps: steps.length,
    executableSteps,
    rate: steps.length ? Number((executableSteps / steps.length).toFixed(3)) : 0,
    details,
  };
}
