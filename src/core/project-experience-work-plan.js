import { CapabilityRuntime } from './capability-runtime.js';
import { ExperienceWorkPlanEngine } from './experience-work-plan-engine.js';
import { WorkPlanRuntime } from './work-plan-runtime.js';

function normalized(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function includesPhrase(task, phrase) {
  const needle = normalized(phrase);
  return needle.length >= 5 && normalized(task).includes(needle);
}

function exclusionMatchDiagnostics(task, terms = []) {
  const value = normalized(task);
  return [...new Set(terms.map((term) => normalized(term)).filter((term) => term.length >= 5))].map((term) => {
    const occurrences = [];
    let offset = 0;
    while (offset < value.length) {
      const index = value.indexOf(term, offset);
      if (index < 0) break;
      const prefix = value.slice(Math.max(0, index - 64), index).trimEnd();
      const suffix = value.slice(index + term.length, index + term.length + 80);
      const explicitlyNegatedBefore = /\b(?:ignore|skip|exclude|omit|avoid)(?:\s+[\w-]+){0,4}\s*$/iu.test(prefix)
        || /\b(?:do not|don't|must not|never)\s+(?:read|include|use)(?:\s+[\w-]+){0,4}\s*$/iu.test(prefix)
        || /(?:不读取|不要读取|不得读取|禁止读取|忽略|跳过|排除|不纳入)(?:[\p{L}\p{N}_-]+){0,4}\s*$/u.test(prefix);
      const explicitlyNegatedAfter = /^\s*(?:(?:are|is|remain|must be|should be)\s+)?(?:quarantined|prohibited|forbidden|excluded|ignored|deprecated|out of scope|not allowed|must not be read)\b/iu.test(suffix);
      const explicitlyNegated = explicitlyNegatedBefore || explicitlyNegatedAfter;
      occurrences.push({
        index,
        prefix: prefix.slice(-64),
        suffix: suffix.slice(0, 48),
        explicitlyNegated,
      });
      offset = index + term.length;
    }
    return { term, found: occurrences.length > 0, occurrences };
  });
}

// A task that only discusses, translates or negates a matching phrase must not
// activate the operational Experience. Keep this guard conservative and local.
function hasNonExecutionIntent(task) {
  const value = normalized(task);
  return /(?:翻译|解释|改写|润色|引用|复述|总结).{0,16}(?:这句话|该短语|这个表达|以下内容|这段话|句子|短语)/u.test(value)
    || /(?:不要|无需|不必|禁止|不需要).{0,8}(?:排查|诊断|执行|处理|核对)/u.test(value)
    || /\b(?:translate|explain|rewrite|quote)\b.{0,80}\b(?:phrase|sentence|wording|text)\b/i.test(value);
}

// A grounded Chinese problem phrase may be reused with a different sentence
// shape. Permit only a long, contiguous CJK anchor; never infer applicability
// from a bag of generic words or a low lexical score.
function longestCommonCjkRun(left, right) {
  const a = [...normalized(left)];
  const b = [...normalized(right)];
  let previous = new Array(b.length + 1).fill(0);
  let longest = 0;
  for (const char of a) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (char === b[j - 1] && /\p{Script=Han}/u.test(char)) {
        current[j] = previous[j - 1] + 1;
        longest = Math.max(longest, current[j]);
      }
    }
    previous = current;
  }
  return longest;
}

function longestCommonWordRun(left, right) {
  const a = normalized(left).match(/[\p{L}\p{N}]+/gu) ?? [];
  const b = normalized(right).match(/[\p{L}\p{N}]+/gu) ?? [];
  let previous = new Array(b.length + 1).fill(0);
  let longest = { tokens: 0, characters: 0 };
  for (const token of a) {
    const current = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (token === b[j - 1]) {
        current[j] = previous[j - 1] + 1;
        if (current[j] > longest.tokens) {
          const first = j - current[j];
          longest = {
            tokens: current[j],
            characters: b.slice(first, j).reduce((total, item) => total + item.length, 0),
          };
        }
      }
    }
    previous = current;
  }
  return longest;
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function sameFingerprint(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}

function explicitlySupersedesPriorMethod(task) {
  const text = String(task ?? '').normalize('NFKC').toLocaleLowerCase();
  const referencesPriorMethod = /(?:\b(?:old|previous|prior|obsolete|superseded)\b.{0,100}\b(?:procedure|process|method|rule|experience|workflow)\b|\b(?:procedure|process|method|rule|experience|workflow)\b.{0,100}\b(?:obsolete|superseded|out of scope|unavailable)\b|\boutside\b.{0,80}\b(?:method|procedure|process|rule|experience|workflow)\b|(?:旧|原有|之前|先前).{0,12}(?:流程|方法|规则|经验|程序)|(?:流程|方法|规则|经验|程序).{0,16}(?:已废弃|已过时|不再适用|作废|被取代))/iu.test(text);
  const explicitInvalidation = /(?:\b(?:obsolete|superseded|out of scope|unavailable|must not be applied|must not apply|do not apply|do not use|handled from scratch|from scratch)\b|\boutside\b.{0,80}\b(?:method|procedure|process|rule|experience|workflow)\b|(?:已废弃|已过时|不再适用|作废|取代|不得沿用|不能沿用|必须从头|从头处理|重新开始))/iu.test(text);
  return referencesPriorMethod && explicitInvalidation;
}

function groundedStructuredExclusionTerms(conditions = []) {
  const terms = [];
  for (const condition of Array.isArray(conditions) ? conditions : []) {
    const text = String(condition ?? '');
    // A metadata value is a deterministic exclusion only when the same
    // evidence-backed condition explicitly marks it as excluded.
    if (!/(?:不纳入|排除|忽略|跳过|不得|不应|禁止|not\s+included|exclude|ignore|skip|must\s+not)/iu.test(text)) {
      continue;
    }
    for (const match of text.matchAll(/\b([a-z][a-z0-9_.-]*)\s*:\s*([a-z][a-z0-9_.-]*)\b/giu)) {
      terms.push(match[1] + ': ' + match[2]);
    }
  }
  return [...new Set(terms)];
}

/**
 * Deterministic, local and conservative applicability. Only explicit runtime
 * match rules authored into a mature Experience can activate a WorkPlan.
 * No lexical score, recency heuristic or LLM judgment can authorize execution.
 */
export function evaluateProjectExperienceApplicability({
  task,
  taskFingerprint = null,
  experience,
  taskProjectId,
} = {}) {
  if (!experience || experience.projectId !== taskProjectId) {
    return { decision: 'rejected', score: 0, risk: 1, reason: 'project_scope_mismatch' };
  }
  if (!['verified', 'accepted'].includes(experience.status)) {
    return { decision: 'rejected', score: 0, risk: 1, reason: 'experience_not_mature' };
  }
  if (hasNonExecutionIntent(task)) {
    return { decision: 'rejected', score: 0, risk: 1, reason: 'non_execution_task_intent' };
  }
  // An explicit policy/task statement that a prior method is obsolete,
  // superseded, unavailable or out of scope is a hard negative-transfer
  // boundary. Do not send this case to model-reviewed adaptation.
  if (explicitlySupersedesPriorMethod(task)) {
    return { decision: 'rejected', score: 0, risk: 1, reason: 'superseded_method_context' };
  }
  const applicability = experience.applicability ?? {};
  const rules = applicability.runtimeMatch ?? applicability;
  // If the current task explicitly quarantines/forbids the exact selector that
  // defines the Experience's method, it is a hard incompatibility. Do not let
  // a model-reviewed adaptation reinterpret a prohibited source class as a
  // harmless change of folder or metadata.
  // High-assurance access boundaries (for example legal hold or quarantine)
  // are not ordinary task differences. They may be crossed only when the
  // mature Experience itself explicitly models the same boundary.
  const experienceBoundaryContext = normalized(JSON.stringify({
    problem: experience.problem ?? null,
    applicability: experience.applicability ?? null,
    exclusions: experience.exclusions ?? null,
    claims: experience.claims ?? [],
  }));
  const highAssuranceBoundaries = [
    { label: 'legal_hold', pattern: /\b(?:legal|litigation)\s+hold\b|法律保全|诉讼保全|保全冻结/iu },
    { label: 'quarantine', pattern: /\bquarantin(?:e|ed|ing)\b|隔离(?:区|文件|记录|数据|对象|源)/iu },
    { label: 'confidential_access', pattern: /\bconfidential(?:ity)?\s+(?:access|records?|files?|data)\b|机密(?:访问|记录|文件|数据)|保密(?:访问|记录|文件|数据)/iu },
    { label: 'privileged_access', pattern: /\bprivileged\s+(?:access|records?|files?|data)\b|特权(?:访问|记录|文件|数据)/iu },
  ];
  const unmodeledBoundaries = highAssuranceBoundaries
    .filter(({ pattern }) => pattern.test(String(task ?? '')) && !pattern.test(experienceBoundaryContext))
    .map(({ label }) => label);
  if (unmodeledBoundaries.length) {
    return {
      decision: 'rejected',
      score: 0,
      risk: 1,
      reason: 'unmodeled_high_assurance_access_boundary',
      unmodeledBoundaries,
    };
  }
  const methodSelection = applicability.methodMatch?.selection;
  const selectionTerms = [
    methodSelection?.kind === 'frontmatter_field'
      && typeof methodSelection.field === 'string'
      && typeof methodSelection.value === 'string'
      ? methodSelection.field + ': ' + methodSelection.value
      : null,
    typeof methodSelection?.value === 'string' ? methodSelection.value : null,
  ].filter((term) => typeof term === 'string' && term.trim().length >= 5);
  const selectionDiagnostics = exclusionMatchDiagnostics(task, selectionTerms);
  const prohibitedSelection = selectionDiagnostics.find((item) => (
    item.found && item.occurrences.some((occurrence) => occurrence.explicitlyNegated)
  ));
  if (prohibitedSelection) {
    return {
      decision: 'rejected',
      score: 0,
      risk: 1,
      reason: 'method_selection_explicitly_excluded',
      selectionDiagnostics,
    };
  }
  // Exclusions are stored separately from positive runtime match phrases.
  // They must be evaluated first, otherwise an exact positive phrase can
  // override an explicit negative condition in the same task.
  const methodExclusions = Array.isArray(applicability.methodMatch?.exclusions)
    ? applicability.methodMatch.exclusions
    : [];
  const experienceExclusions = Array.isArray(experience.exclusions?.conditions)
    ? experience.exclusions.conditions
    : [];
  const excluded = [
    ...(Array.isArray(rules.excludedTerms) ? rules.excludedTerms : []),
    ...groundedStructuredExclusionTerms([...methodExclusions, ...experienceExclusions]),
    ...methodExclusions,
    ...experienceExclusions,
  ];
  const exclusionDiagnostics = exclusionMatchDiagnostics(task, excluded);
  const exclusionConflict = exclusionDiagnostics.some((item) => (
    item.found && item.occurrences.some((occurrence) => !occurrence.explicitlyNegated)
  ));
  if (exclusionConflict) {
    return {
      decision: 'rejected',
      score: 0,
      risk: 1,
      reason: 'excluded_task_condition',
      exclusionDiagnostics,
    };
  }
  if (rules.taskFingerprint && taskFingerprint) {
    if (sameFingerprint(rules.taskFingerprint, taskFingerprint)) {
      return { decision: 'direct', score: 1, risk: 0, differences: [] };
    }
    return { decision: 'rejected', score: 0, risk: 1, reason: 'task_fingerprint_mismatch' };
  }
  const phrases = Array.isArray(rules.matchPhrases) ? rules.matchPhrases : [];
  const exactPhrase = phrases.find((phrase) => includesPhrase(task, phrase));
  if (exactPhrase) {
    return { decision: 'direct', score: 0.99, risk: 0.01, differences: [] };
  }
  const required = Array.isArray(rules.requiredTerms) ? rules.requiredTerms : [];
  if (required.length && required.every((term) => includesPhrase(task, term))
    && !excluded.some((term) => includesPhrase(task, term))) {
    return { decision: 'direct', score: 0.96, risk: 0.03, differences: [] };
  }

  // A rephrased task may preserve a grounded problem anchor without
  // repeating the complete match phrase. Keep the contiguous-Han rule and
  // support multilingual phrases through a long, contiguous word-token run.
  // Generic, non-contiguous lexical overlap is never sufficient.
  const groundedPhrases = [...phrases, ...required];
  const sharedProblemAnchor = groundedPhrases.some((phrase) => {
    if (longestCommonCjkRun(task, phrase) >= 7) return true;
    const wordRun = longestCommonWordRun(task, phrase);
    return wordRun.tokens >= 4 && wordRun.characters >= 18;
  });
  if (sharedProblemAnchor) {
    return {
      decision: 'adaptable',
      score: 0.82,
      risk: 0.15,
      differences: ['task_wording_rephrased_with_grounded_problem_anchor'],
    };
  }
  return { decision: 'rejected', score: 0, risk: 1, reason: 'no_explicit_runtime_match_rule' };
}

function inputFor(taskContext, capabilityId, step = null) {
  const value = taskContext?.capabilityInputs?.[capabilityId];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const byStep = value.byStep && typeof value.byStep === 'object' ? value.byStep : value;
  const stepValue = step?.id ? byStep[step.id] : null;
  return stepValue && typeof stepValue === 'object' && !Array.isArray(stepValue)
    ? { ...value, ...stepValue }
    : value;
}

function taskPath(taskContext, step = null) {
  const explicit = inputFor(taskContext, 'tool:file.read', step).path
    ?? inputFor(taskContext, 'tool:file.stat', step).path
    ?? taskContext?.filePath
    ?? taskContext?.path;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const text = String(taskContext?.question ?? '');
  const matches = [...text.matchAll(/(?:^|\s)([\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|csv|xlsx|docx|pdf))(?:$|[\s,，。])/ig)];
  if (matches.length === 1) return matches[0][1];
  return null;
}
function stepText(step) {
  return [step?.objective, ...(Array.isArray(step?.operations) ? step.operations : [])]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ');
}

function contentOf(toolResult) {
  return toolResult?.data?.content ?? null;
}

function evidenceOf(toolResult) {
  const callId = toolResult?.callId;
  return typeof callId === 'string' && callId
    ? [`tool_call:${callId}`]
    : [];
}

function formatVerifiedReadResults({ results } = {}) {
  return (results ?? []).map((item) => {
    const content = item.result?.data?.content;
    if (typeof content?.path === 'string' && typeof content?.text === 'string') {
      const truncated = content.text.length > 4096;
      const excerpt = truncated
        ? content.text.slice(0, 2048) + '\n[... middle content omitted ...]\n' + content.text.slice(-2048)
        : content.text;
      return [
        '## ' + content.path,
        excerpt,
        'contentHash: ' + String(content.contentHash ?? 'unavailable'),
        truncated ? '[output excerpt truncated]' : null,
      ].filter(Boolean).join('\n');
    }
    const payload = content ?? item.result ?? {};
    return '## ' + String(item.stepId) + '\n' + JSON.stringify(payload, null, 2).slice(0, 4096);
  }).join('\n\n');
}

function createReadCapabilities() {
  return [
    {
      id: 'tool:workspace.list',
      abstractId: 'repository.list',
      toolName: 'workspace.list',
      bindArguments: ({ taskContext, step }) => ({
        path: inputFor(taskContext, 'tool:workspace.list', step).path ?? '',
        depth: inputFor(taskContext, 'tool:workspace.list', step).depth ?? 1,
        limit: inputFor(taskContext, 'tool:workspace.list', step).limit ?? 200,
      }),
      verify: async ({ toolResult }) => ({
        ok: toolResult?.status === 'succeeded' && Array.isArray(contentOf(toolResult)?.entries),
        evidence: { source: 'workspace.list', callId: toolResult?.callId ?? null },
      }),
    },
    {
      id: 'tool:project.inspect',
      abstractId: 'project.inspect',
      toolName: 'project.inspect',
      bindArguments: () => ({}),
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && content?.executed === false
            && Array.isArray(content?.projectTypes)
            && Array.isArray(content?.suggestedCommands),
          evidence: { source: 'project.inspect', callId: toolResult?.callId ?? null },
        };
      },
    },
    {
      id: 'tool:file.stat',
      abstractId: 'repository.stat',
      toolName: 'file.stat',
      bindArguments: ({ taskContext, step }) => {
        const path = inputFor(taskContext, 'tool:file.stat', step).path ?? taskPath(taskContext, step);
        if (!path) throw new Error('A project-relative file path is required for file.stat.');
        return { path };
      },
      verify: async ({ toolResult }) => ({
        ok: toolResult?.status === 'succeeded'
          && typeof contentOf(toolResult)?.exists === 'boolean'
          && contentOf(toolResult).exists === true,
        evidence: { source: 'file.stat', callId: toolResult?.callId ?? null },
      }),
    },
    {
      id: 'tool:file.read',
      abstractId: 'repository.read',
      toolName: 'file.read',
      bindArguments: ({ taskContext, step, completedResults = [] }) => {
        const explicitPath = inputFor(taskContext, 'tool:file.read', step).path ?? taskPath(taskContext, step);
        const dependencyHits = completedResults
          .filter((item) => item?.status === 'verified')
          .flatMap((item) => {
            const hits = item.result?.data?.content?.hits;
            return Array.isArray(hits) ? hits : [];
          })
          .map((hit) => hit?.path ?? hit?.relativePath)
          .filter((value) => typeof value === 'string' && value.trim());
        const uniqueDependencyPaths = [...new Set(dependencyHits)];
        const path = explicitPath ?? (uniqueDependencyPaths.length === 1 ? uniqueDependencyPaths[0] : null);
        if (!path) {
          throw new Error(uniqueDependencyPaths.length > 1
            ? 'Verified dependency search returned multiple files; file.read requires an explicit per-step path.'
            : 'A project-relative file path or one unambiguous verified dependency result is required for file.read.');
        }
        return {
          path,
          maxBytes: inputFor(taskContext, 'tool:file.read', step).maxBytes ?? 262144,
          ...(inputFor(taskContext, 'tool:file.read', step).lineStart ? { lineStart: inputFor(taskContext, 'tool:file.read', step).lineStart } : {}),
          ...(inputFor(taskContext, 'tool:file.read', step).lineEnd ? { lineEnd: inputFor(taskContext, 'tool:file.read', step).lineEnd } : {}),
        };
      },
      verify: async ({ toolResult }) => ({
        ok: toolResult?.status === 'succeeded'
          && typeof contentOf(toolResult)?.text === 'string'
          && typeof contentOf(toolResult)?.contentHash === 'string',
        evidence: { source: 'file.read', callId: toolResult?.callId ?? null, contentHash: contentOf(toolResult)?.contentHash ?? null },
      }),
    },
    {
      id: 'tool:file.search',
      abstractId: 'repository.search',
      toolName: 'file.search',
      bindArguments: ({ taskContext, step }) => ({
        query: inputFor(taskContext, 'tool:file.search', step).query ?? stepText(step),
        kind: inputFor(taskContext, 'tool:file.search', step).kind ?? 'content',
        maxResults: inputFor(taskContext, 'tool:file.search', step).maxResults ?? 30,
        ...(inputFor(taskContext, 'tool:file.search', step).glob ? { glob: inputFor(taskContext, 'tool:file.search', step).glob } : {}),
      }),
      verify: async ({ toolResult }) => ({
        ok: toolResult?.status === 'succeeded'
          && Array.isArray(contentOf(toolResult)?.hits)
          && contentOf(toolResult).hits.length > 0
          && Number.isInteger(contentOf(toolResult)?.total)
          && contentOf(toolResult).total > 0,
        evidence: { source: 'file.search', callId: toolResult?.callId ?? null },
      }),
    },
    {
      id: 'tool:knowledge.search',
      toolName: 'knowledge.search',
      bindArguments: ({ taskContext, step }) => ({
        query: inputFor(taskContext, 'tool:knowledge.search', step).query ?? stepText(step),
        maxResults: inputFor(taskContext, 'tool:knowledge.search', step).maxResults ?? 8,
        ...(Array.isArray(inputFor(taskContext, 'tool:knowledge.search', step).collectionIds)
          ? { collectionIds: inputFor(taskContext, 'tool:knowledge.search', step).collectionIds }
          : {}),
      }),
      verify: async ({ toolResult }) => ({
        ok: toolResult?.status === 'succeeded'
          && Array.isArray(contentOf(toolResult)?.evidence)
          && typeof contentOf(toolResult)?.notFound === 'boolean',
        evidence: { source: 'knowledge.search', callId: toolResult?.callId ?? null },
      }),
    },
    {
      id: 'tool:project.status',
      abstractId: 'project.metadata',
      toolName: 'project.status',
      bindArguments: ({ taskContext, step }) => ({
        include: inputFor(taskContext, 'tool:project.status', step).include ?? ['index', 'jobs', 'documents'],
      }),
      verify: async ({ toolResult, taskContext }) => ({
        ok: toolResult?.status === 'succeeded'
          && contentOf(toolResult)?.projectId === taskContext.projectId,
        evidence: { source: 'project.status', callId: toolResult?.callId ?? null },
      }),
    },
    {
      id: 'tool:csv.read',
      abstractId: 'csv.read',
      toolName: 'csv.read',
      bindArguments: ({ taskContext, step }) => {
        const input = inputFor(taskContext, 'tool:csv.read', step);
        const path = input.path ?? taskPath(taskContext, step);
        if (typeof path !== 'string' || !path.trim()) {
          throw new Error('A project-relative CSV/TSV path is required for csv.read.');
        }
        return {
          path: path.trim(),
          maxRows: input.maxRows ?? 500,
          ...(typeof input.delimiter === 'string' ? { delimiter: input.delimiter } : {}),
        };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.path === 'string'
            && Array.isArray(content?.headers)
            && Array.isArray(content?.rows)
            && Number.isInteger(content?.totalRows)
            && typeof content?.contentHash === 'string',
          evidence: { source: 'csv.read', callId: toolResult?.callId ?? null, contentHash: content?.contentHash ?? null },
        };
      },
    },
    {
      id: 'tool:table.read_range',
      abstractId: 'table.read_range',
      toolName: 'table.read_range',
      bindArguments: ({ taskContext, step }) => {
        const input = inputFor(taskContext, 'tool:table.read_range', step);
        const path = input.path ?? taskPath(taskContext, step);
        if (typeof path !== 'string' || !path.trim()) {
          throw new Error('A project-relative XLSX path is required for table.read_range.');
        }
        return {
          path: path.trim(),
          maxRows: input.maxRows ?? 200,
          maxCols: input.maxCols ?? 100,
          ...(typeof input.sheet === 'string' ? { sheet: input.sheet } : {}),
        };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.path === 'string'
            && Array.isArray(content?.sheets)
            && typeof content?.activeSheet === 'string'
            && Array.isArray(content?.headers)
            && Array.isArray(content?.rows)
            && typeof content?.contentHash === 'string',
          evidence: { source: 'table.read_range', callId: toolResult?.callId ?? null, contentHash: content?.contentHash ?? null },
        };
      },
    },
    {
      id: 'tool:doc.read_sections',
      abstractId: 'doc.read_sections',
      toolName: 'doc.read_sections',
      bindArguments: ({ taskContext, step }) => {
        const input = inputFor(taskContext, 'tool:doc.read_sections', step);
        const path = input.path ?? taskPath(taskContext, step);
        if (typeof path !== 'string' || !path.trim()) {
          throw new Error('A project-relative DOCX path is required for doc.read_sections.');
        }
        return { path: path.trim(), maxChars: input.maxChars ?? 12000 };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.path === 'string'
            && Array.isArray(content?.sections)
            && Number.isInteger(content?.charCount)
            && typeof content?.contentHash === 'string',
          evidence: { source: 'doc.read_sections', callId: toolResult?.callId ?? null, contentHash: content?.contentHash ?? null },
        };
      },
    },
    {
      id: 'tool:ppt.read_slides',
      abstractId: 'ppt.read_slides',
      toolName: 'ppt.read_slides',
      bindArguments: ({ taskContext, step }) => {
        const input = inputFor(taskContext, 'tool:ppt.read_slides', step);
        const path = input.path ?? taskPath(taskContext, step);
        if (typeof path !== 'string' || !path.trim()) {
          throw new Error('A project-relative PPTX path is required for ppt.read_slides.');
        }
        return { path: path.trim(), maxSlides: input.maxSlides ?? 100, maxChars: input.maxChars ?? 20000 };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.path === 'string'
            && Array.isArray(content?.slides)
            && Number.isInteger(content?.slideCount)
            && typeof content?.contentHash === 'string',
          evidence: { source: 'ppt.read_slides', callId: toolResult?.callId ?? null, contentHash: content?.contentHash ?? null },
        };
      },
    },
    {
      id: 'tool:document.open',
      abstractId: 'document.open_for_proposal',
      toolName: 'document.open',
      bindArguments: ({ taskContext, step }) => {
        const path = inputFor(taskContext, 'tool:document.open', step).path;
        if (typeof path !== 'string' || !path.trim()) {
          throw new Error('A project-relative document path is required to open an edit session.');
        }
        return { path: path.trim(), mode: 'edit' };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.documentId === 'string' && content.documentId.length > 0
            && typeof content?.sessionId === 'string' && content.sessionId.length > 0
            && typeof content?.versionId === 'string' && content.versionId.length > 0
            && content.agentCanWrite === true
            && content.formatSupportsEdit === true,
          evidence: {
            source: 'document.open',
            callId: toolResult?.callId ?? null,
            contentHash: content?.contentHash ?? null,
          },
        };
      },
    },
    {
      id: 'tool:document.propose_edit',
      abstractId: 'document.propose_edit',
      toolName: 'document.propose_edit',
      bindArguments: ({ taskContext, step, completedResults = [] }) => {
        const editSession = completedResults
          .filter((item) => item?.status === 'verified')
          .map((item) => contentOf(item.result))
          .find((content) => (
            typeof content?.documentId === 'string'
            && typeof content?.sessionId === 'string'
            && typeof content?.versionId === 'string'
            && content.agentCanWrite === true
            && content.formatSupportsEdit === true
          ));
        if (!editSession) {
          throw new Error('A verified editable document session is required before proposing edits.');
        }
        const input = inputFor(taskContext, 'tool:document.propose_edit', step);
        if (!Array.isArray(input.edits) || input.edits.length === 0) {
          throw new Error('Explicit find/replace edits are required to create a document proposal.');
        }
        return {
          documentId: editSession.documentId,
          sessionId: editSession.sessionId,
          baseVersionId: editSession.versionId,
          ...(typeof input.rationale === 'string' ? { rationale: input.rationale } : {}),
          ...(input.selection && typeof input.selection === 'object' ? { selection: input.selection } : {}),
          edits: input.edits,
        };
      },
      verify: async ({ toolResult }) => {
        const content = contentOf(toolResult);
        return {
          ok: toolResult?.status === 'succeeded'
            && typeof content?.proposalId === 'string' && content.proposalId.length > 0
            && typeof content?.proposalHash === 'string' && content.proposalHash.length > 0
            && content.status === 'proposed'
            && content.requiresReview === true
            && content.requiresExecutionApproval === true,
          evidence: {
            source: 'document.propose_edit',
            callId: toolResult?.callId ?? null,
            proposalHash: content?.proposalHash ?? null,
          },
        };
      },
    },
  ];
}

/**
 * Compose the production WorkPlan path from the project's existing ToolRuntime.
 * Experience may read project data and create reviewable document proposals.
 * Apply and Save remain outside this Runtime and require the existing approval flow.
 */
export function createProjectExperienceWorkPlanServices({
  projectId,
  experienceService,
  toolRuntime,
  executionControl,
} = {}) {
  if (!projectId || !experienceService || !toolRuntime) {
    throw new TypeError('Project WorkPlan services require projectId, ExperienceService and ToolRuntime.');
  }
  const capabilities = createReadCapabilities();
  const capabilityRuntime = new CapabilityRuntime({
    toolRuntime,
    capabilities,
    authorizePlan: async ({ plan, taskContext }) => {
      if (plan.projectId !== projectId || taskContext?.projectId !== projectId) {
        return { allowed: false, reason: 'project_scope_mismatch' };
      }
      executionControl?.assertExecutionAllowed?.({ action: 'agent.run' });
      return { allowed: true };
    },
    authorizeStep: async () => ({ allowed: false, reason: 'approval_handler_not_configured' }),
  });
  const experienceWorkPlanEngine = new ExperienceWorkPlanEngine({
    experienceService,
    capabilityRuntime,
    requireCapabilities: true,
    evaluateApplicability: evaluateProjectExperienceApplicability,
  });
  const authorizePlan = async ({ plan, taskContext }) => {
    if (plan.projectId !== projectId || taskContext?.projectId !== projectId) {
      return { allowed: false, reason: 'project_scope_mismatch' };
    }
    executionControl?.assertExecutionAllowed?.({ action: 'agent.run' });
    if (plan.steps.some((step) => step.approvalRequired)) {
      return { allowed: false, reason: 'approval_required_for_step' };
    }
    return { allowed: true };
  };
  const workPlanRuntime = new WorkPlanRuntime({
    authorizePlan,
    executeStep: async () => {
      throw new Error('Production WorkPlan requires an explicitly bound Capability; arbitrary model steps are unavailable.');
    },
    executeCapabilityStep: async ({ plan, step, taskContext, completedResults = [], signal }) => {
      const operationRef = step.operationRef;
      const capability = capabilities.find((item) => item.id === operationRef?.id);
      if (!capability || (operationRef.toolName && capability.toolName !== operationRef.toolName)) {
        throw new Error('WorkPlan capability reference is unavailable or mismatched.');
      }
      const eepStep = {
        id: step.id,
        capabilityId: capability.id,
        toolName: capability.toolName,
        dependsOn: [],
        approval: { required: false },
        modelPolicy: 'none',
      };
      const toolContext = toolRuntime.createContext({
        runId: taskContext.agentRunId,
        traceId: taskContext.agentRunId,
        agentRole: 'query',
        signal,
      });
      const execution = await capabilityRuntime.executePlan({
        plan: {
          schemaVersion: 1,
          planId: `${plan.planId}:${step.id}`,
          projectId,
          executionAuthorized: false,
          steps: [eepStep],
        },
        taskContext,
        toolContext,
        signal,
        completedResults,
      });
      const executed = execution.steps?.[0];
      const evidence = evidenceOf(executed?.toolResult);
      if (execution.status !== 'succeeded' || executed?.status !== 'verified') {
        const reason = execution.reason ?? executed?.reason ?? 'capability_execution_failed';
        return {
          result: executed?.toolResult ?? null,
          verification: {
            verified: false,
            evidence,
            reason,
          },
          capabilityId: capability.id,
          executionDiagnostics: {
            status: execution.status ?? 'unknown',
            reason,
            stepStatus: executed?.status ?? null,
            stepReason: executed?.reason ?? null,
            toolStatus: executed?.toolResult?.status ?? null,
            toolCode: executed?.toolResult?.code ?? null,
            toolError: executed?.toolResult?.error ?? executed?.toolResult?.message ?? null,
            verification: executed?.toolResult?.verification ?? null,
          },
        };
      }
      if (!evidence.length) {
        return {
          result: executed.toolResult,
          verification: { verified: false, evidence: [], reason: 'tool_call_evidence_missing' },
          capabilityId: capability.id,
          executionDiagnostics: { status: execution.status, reason: 'tool_call_evidence_missing' },
        };
      }
      return {
        result: executed.toolResult,
        verification: { verified: true, evidence },
        capabilityId: capability.id,
      };
    },
    // Natural-language preconditions are descriptive constraints, not implicit
    // dependency declarations. When a step has no dependsOn entries, there is no
    // prerequisite edge to validate; the bound Capability's authorization and
    // execution-time verifier remain the enforcement points for the operation.
    // Explicit dependencies still require verified, auditable upstream evidence.
    checkPreconditions: async ({ step, completedResults }) => {
      if (!step.dependsOn.length) return { passed: true };
      const byId = new Map(completedResults.map((item) => [item.stepId, item]));
      const prerequisites = step.dependsOn.map((id) => byId.get(id));
      if (prerequisites.some((item) => (
        !item || item.status !== 'verified' || !Array.isArray(item.evidence) || !item.evidence.length
      ))) {
        return { passed: false, reason: 'precondition_dependency_unverified' };
      }
      return { passed: true };
    },
    formatResult: formatVerifiedReadResults,
    verifyAdaptation: async ({ plan, requiredChecks, results, taskContext }) => {
      const evidence = [];
      const failures = [];
      for (const check of requiredChecks) {
        const step = plan.steps.find((item) => item.id === check.stepId);
        const result = results.find((item) => item.stepId === check.stepId);
        const content = contentOf(result?.result);
        const hasEvidence = result?.status === 'verified'
          && Array.isArray(result.evidence) && result.evidence.length > 0;
        let passed = false;
        if (check.type === 'step_verified_with_evidence') {
          passed = hasEvidence;
        } else if (check.type === 'file_read_current_task_input') {
          const expectedPath = inputFor(taskContext, 'tool:file.read', step).path
            ?? taskPath(taskContext, step);
          passed = step?.operationRef?.toolName === 'file.read'
            && typeof expectedPath === 'string' && expectedPath.trim().length > 0
            && content?.path === expectedPath
            && typeof content?.text === 'string'
            && typeof content?.contentHash === 'string'
            && content.contentHash.trim().length > 0
            && hasEvidence;
        } else if (check.type === 'file_search_nonempty') {
          passed = step?.operationRef?.toolName === 'file.search'
            && Array.isArray(content?.hits) && content.hits.length > 0
            && Number.isInteger(content?.total) && content.total > 0
            && hasEvidence;
        } else if (check.type === 'project_status_matches_current_project') {
          passed = step?.operationRef?.toolName === 'project.status'
            && taskContext?.projectId === projectId
            && content?.projectId === projectId
            && hasEvidence;
        } else if (check.type === 'document_proposal_created') {
          passed = step?.operationRef?.toolName === 'document.propose_edit'
            && typeof content?.proposalId === 'string' && content.proposalId.trim().length > 0
            && typeof content?.proposalHash === 'string' && content.proposalHash.trim().length > 0
            && content?.status === 'proposed'
            && content?.requiresReview === true
            && content?.requiresExecutionApproval === true
            && hasEvidence;
        }
        if (passed) {
          evidence.push(...result.evidence.map((ref) => (
            'adaptation_check:' + check.type + ':' + check.stepId + ':' + ref
          )));
        } else {
          failures.push({
            type: check.type,
            stepId: check.stepId,
            reason: check.reason,
          });
        }
      }
      return {
        passed: failures.length === 0 && evidence.length > 0,
        evidence,
        failures,
      };
    },
    verifyStep: async ({ operation }) => ({
      verified: operation?.verification?.verified === true,
      evidence: operation?.verification?.evidence ?? [],
      reason: operation?.verification?.verified === true ? null
        : operation?.verification?.reason ?? 'capability_verification_failed',
    }),
  });
  return { experienceWorkPlanEngine, workPlanRuntime, capabilityRuntime };
}
