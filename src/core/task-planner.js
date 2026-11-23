import { createHash, randomUUID } from 'node:crypto';

import { evidenceSourceKind } from './cross-file-planner.js';

const READ_ONLY_TOOLS = ['file.discover', 'file.read', 'search', 'verify'];
const FORBIDDEN_TOKENS = /apply|save|write|memory|provider|delete|move|rename/i;
const ACTION_RE = /找出|检查|核对|分析|识别|评估|确认|比较|审阅|列出|整理|生成|给出|撰写|汇总/;
const OUTPUT_RE = /整理|生成|给出|撰写|输出|报告|清单|建议|摘要/;
// A clause that names a concrete file is an evidence step even when the file
// name itself contains an output keyword (e.g. docs/项目报告.docx).
const FILE_REF_RE = /文件\s*[:：]?\s*[^\n，。；;、]+?\.[A-Za-z0-9]{1,10}/;

function isDeliverableClause(clause) {
  return OUTPUT_RE.test(clause) && !FILE_REF_RE.test(clause);
}

const HINTS = [
  { match: /预算|金额|成本|费用|报价/, topic: '预算/金额', sources: ['xlsx', 'pptx'] },
  { match: /接口|代码|实现|鉴权|登录|token|auth/, topic: '接口/代码', sources: ['markdown', 'code'] },
  { match: /未完成|待办|缺口|进度|完成状态/, topic: '未完成事项', sources: ['docx', 'xlsx', 'pptx', 'markdown', 'code'] },
  { match: /风险|严重|问题|不一致|冲突/, topic: '风险/问题', sources: ['pptx', 'docx', 'code'] },
  { match: /范围|交付|需求|包含|不包含/, topic: '范围/交付', sources: ['docx'] },
];

function splitClauses(question) {
  return String(question ?? '')
    .split(/[，。；;、\n]/)
    .map((part) => part.replace(/^(?:帮我|请|麻烦|需要|并|再)\s*/u, '').trim())
    .filter(Boolean);
}

function inferEvidence(text) {
  const hints = HINTS.filter((hint) => hint.match.test(text));
  const topics = hints.length ? hints.map((hint) => hint.topic) : ['任务相关证据'];
  const sources = hints.length
    ? [...new Set(hints.flatMap((hint) => hint.sources))]
    : ['docx', 'xlsx', 'pptx', 'markdown', 'code'];
  return { topics, sources };
}

function makeStep(index, title, text, kind = 'evidence', dependsOn = [], scopedSource = null) {
  const evidence = inferEvidence(text);
  return {
    id: `step-${index}`,
    title,
    purpose: kind === 'deliverable'
      ? '整理并核对交付物结构，不新增事实。'
      : kind === 'discovery'
        ? '确认项目范围、文件来源和可读取性，不形成业务结论。'
        : '收集并核对该工作方向所需的跨文件证据。',
    kind,
    evidenceTopics: evidence.topics,
    requiredSources: scopedSource ? [scopedSource] : evidence.sources,
    allowedTools: READ_ONLY_TOOLS.slice(),
    dependsOn: [...dependsOn],
    completion: kind === 'deliverable'
      ? '交付物包含任务要求的全部章节；每项结论可追溯到证据或标记待确认。'
      : kind === 'discovery'
        ? '每个任务要求来源在项目范围内有一个可读取文件，或明确记录缺失。'
        : '该方向至少有一个可定位证据，或明确记录未找到及缺失来源。',
  };
}

function normalizeScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  if (scope.kind === 'file' && scope.file) {
    return { kind: 'file', file: String(scope.file) };
  }
  if (scope.kind === 'project') return { kind: 'project' };
  return null;
}

function buildPlan({
  question,
  requirementText,
  previousPlan = null,
  adjustment = '',
  scope = null,
}) {
  const clauses = splitClauses(requirementText);
  const requirements = [...new Set([
    ...(previousPlan?.requirements ?? []),
    ...clauses,
  ])];
  const deliverableClauses = clauses.filter(isDeliverableClause);
  const workClauses = clauses.filter((clause) => !isDeliverableClause(clause));
  const normalizedScope = normalizeScope(scope ?? previousPlan?.scope ?? null);
  const scopedSource = normalizedScope?.kind === 'file'
    ? evidenceSourceKind({ file: normalizedScope.file })
    : null;

  const steps = [];
  steps.push(makeStep(
    steps.length + 1,
    '确认任务范围与证据来源',
    `${question} 项目范围 文件类型`,
    'discovery',
    [],
    scopedSource,
  ));
  let previousStepId = steps[0].id;
  for (const clause of workClauses) {
    const step = makeStep(
      steps.length + 1,
      ACTION_RE.test(clause) ? clause : `检查${clause}`,
      clause,
      'evidence',
      [previousStepId],
      scopedSource,
    );
    steps.push(step);
    previousStepId = step.id;
  }
  if (adjustment && !steps.some((step) => step.title.includes(adjustment))) {
    const step = makeStep(
      steps.length + 1,
      adjustment,
      adjustment,
      'evidence',
      [previousStepId],
      scopedSource,
    );
    steps.push(step);
    previousStepId = step.id;
  }
  steps.push(makeStep(
    steps.length + 1,
    '形成并核对交付物',
    deliverableClauses.join(' ') || '整理交付物',
    'deliverable',
    steps.map((step) => step.id),
    scopedSource,
  ));

  const deliverable = deliverableClauses.length
    ? `结构化交付物：${deliverableClauses.join('；')}`
    : '结构化交付物：报告/问题清单，包含结论、证据、冲突、缺失与下一步建议';
  const assumptions = [
    '计划中的检查方向是待验证假设，不代表已经发现问题。',
    '未读取文件前，不把任何风险、冲突或缺失列为已确认事实。',
    '本计划只使用只读工具；未授权不写项目文件、不写 Memory、不调用 Provider。',
  ];
  if (adjustment) assumptions.push(`补充要求：${adjustment}`);
  if (normalizedScope?.kind === 'file') {
    assumptions.push(
      `审阅范围限定为文件 ${normalizedScope.file}；其他项目文件不作为必需证据。`,
    );
  }

  return {
    planId: randomUUID(),
    version: 1,
    status: 'planned',
    executed: false,
    question,
    goal: clauses.find((clause) => ACTION_RE.test(clause)) || question,
    scope: normalizedScope,
    deliverable,
    requirements,
    planningAssumptions: assumptions,
    steps,
    completionCriteria: [
      '每个任务要求都有对应步骤或明确说明不适用。',
      '每个事实性结论有可定位证据；没有证据的内容标记待确认。',
      '冲突、缺失内容、未完成事项分别列出，不合并或掩盖。',
      '交付物结构完整，Verifier 保留 partial 时不冒充 verified。',
    ],
    missingEvidencePolicy: '证据不足时停止该方向的结论生成，标记“未找到/待确认”，列出缺失来源；不猜测、不写 Memory。',
    boundaries: {
      readOnly: true,
      autoApply: false,
      memoryWrite: false,
      providerCall: false,
    },
    validation: validateTaskPlan({ steps, requirements, scope: normalizedScope }),
    replannedFrom: previousPlan?.planId ?? null,
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, stableValue(value[key])]),
    );
  }
  return value;
}

export function canonicalPlanHash(plan) {
  const payload = {
    planId: plan?.planId ?? null,
    goal: plan?.goal ?? null,
    deliverable: plan?.deliverable ?? null,
    requirements: plan?.requirements ?? [],
    planningAssumptions: plan?.planningAssumptions ?? [],
    steps: plan?.steps ?? [],
    completionCriteria: plan?.completionCriteria ?? [],
    missingEvidencePolicy: plan?.missingEvidencePolicy ?? null,
  };
  // Only new plans carry a scope; omitting it for legacy plans keeps their
  // persisted hashes valid.
  if (plan?.scope) payload.scope = plan.scope;
  return createHash('sha256').update(JSON.stringify(stableValue(payload))).digest('hex');
}

export function validateTaskPlan({ steps, requirements, scope = null }) {
  const errors = [];
  if (scope && scope.kind === 'file' && !scope.file) {
    errors.push('文件范围缺少文件路径。');
  }
  if (!Array.isArray(requirements) || requirements.length === 0) errors.push('任务要求不能为空。');
  if (!Array.isArray(steps) || steps.length === 0) errors.push('任务步骤不能为空。');
  const indexById = new Map();
  for (const [index, step] of (steps ?? []).entries()) {
    if (step?.id) indexById.set(step.id, index);
  }
  for (const [index, step] of (steps ?? []).entries()) {
    if (!step.title || !step.completion) errors.push(`步骤 ${step.id || '?'} 缺少标题或完成条件。`);
    if (!Array.isArray(step.allowedTools) || step.allowedTools.length === 0) {
      errors.push(`步骤 ${step.id || '?'} 缺少工具白名单。`);
    }
    for (const tool of step.allowedTools ?? []) {
      if (!READ_ONLY_TOOLS.includes(tool) || FORBIDDEN_TOKENS.test(tool)) {
        errors.push(`步骤 ${step.id || '?'} 使用了非只读工具：${tool}`);
      }
    }
    if (!Array.isArray(step.dependsOn)) {
      errors.push(`步骤 ${step.id || '?'} 缺少显式依赖。`);
      continue;
    }
    for (const dependency of step.dependsOn) {
      if (dependency === step.id) {
        errors.push(`步骤 ${step.id} 不能依赖自身。`);
        continue;
      }
      const dependencyIndex = indexById.get(dependency);
      if (dependencyIndex == null) {
        errors.push(`步骤 ${step.id} 依赖了不存在的步骤：${dependency}`);
        continue;
      }
      if (dependencyIndex >= index) {
        errors.push(`步骤 ${step.id} 依赖了非前序步骤：${dependency}`);
      }
    }
  }
  const deliverable = (steps ?? []).find((step) => step.kind === 'deliverable');
  if (deliverable) {
    const evidenceIds = (steps ?? [])
      .filter((step) => step.kind !== 'deliverable')
      .map((step) => step.id);
    const declared = new Set(Array.isArray(deliverable.dependsOn) ? deliverable.dependsOn : []);
    const missing = evidenceIds.filter((id) => !declared.has(id));
    if (missing.length) {
      errors.push(`交付步骤必须依赖全部证据步骤，缺少：${missing.join('、')}`);
    }
  }
  return { valid: errors.length === 0, errors, readOnly: errors.length === 0 };
}

export function createTaskPlan({
  question,
  adjustment = '',
  previousPlan = null,
  scope = null,
}) {
  const text = String(question ?? '').trim();
  if (!text) throw new Error('任务描述不能为空。');
  const requirementText = adjustment
    ? `${text}；${adjustment}`
    : text;
  return buildPlan({
    question: text,
    requirementText,
    previousPlan,
    adjustment: String(adjustment ?? '').trim(),
    scope,
  });
}
