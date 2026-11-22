import { evidenceSourceKind } from './cross-file-planner.js';

const REQUIRED_SECTIONS = [
  'summary',
  'unfinished',
  'inconsistencies',
  'budgetConflicts',
  'risks',
  'nextActions',
  'missingEvidence',
  'citations',
];

function textOf(item) {
  return String(item?.content ?? item?.quote ?? '').replace(/\s+/g, ' ').trim();
}

function snippet(value, max = 260) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function citationOf(item) {
  return {
    evidenceId: item.evidenceId,
    file: item.file,
    locator: item.locator ?? item.anchor ?? null,
    quote: snippet(item.quote ?? item.content, 240),
  };
}

function evidenceRef(item) {
  return {
    evidenceIds: [item.evidenceId],
    locators: [item.locator ?? item.anchor ?? null].filter(Boolean),
  };
}

function uniqueEvidence(evidence) {
  const seen = new Set();
  return evidence.filter((item) => {
    const key = `${item.evidenceId}|${item.file}|${item.locator ?? item.anchor ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function budgetValues(evidence) {
  const values = new Map();
  for (const item of evidence) {
    for (const line of String(item.content ?? item.quote ?? '').split('\n')) {
      if (!/预算|金额|费用|成本/.test(line)) continue;
      for (const match of line.matchAll(/\d{4,}/g)) {
        values.set(match[0], item);
      }
    }
  }
  return values;
}

function buildInconsistencies(evidence) {
  const markdown = evidence.find((item) => evidenceSourceKind(item) === 'markdown'
    && /HMAC|验签|verify|接口/i.test(textOf(item)));
  const code = evidence.find((item) => evidenceSourceKind(item) === 'code'
    && /verifyCallback|verify|HMAC|验签/i.test(textOf(item)));
  if (!markdown && !code) return [];
  const refs = [markdown, code].filter(Boolean);
  return [{
    id: 'I1',
    text: `接口/代码证据需要人工核对：${refs.map((item) => snippet(textOf(item), 180)).join('；')}`,
    evidenceIds: refs.map((item) => item.evidenceId),
    locators: refs.map((item) => item.locator ?? item.anchor ?? null).filter(Boolean),
    status: 'needs_review',
  }];
}

function buildUnfinished(evidence) {
  const items = evidence
    .filter((item) => /未完成|未修复|待办|阻塞|缺口/.test(textOf(item)))
    .slice(0, 5);
  return items.map((item, index) => ({
    id: `U${index + 1}`,
    text: snippet(textOf(item)),
    ...evidenceRef(item),
  }));
}

function buildBudgetConflicts(evidence) {
  const values = budgetValues(evidence);
  if (values.size < 2) return [];
  const valuesList = [...values.keys()];
  const refs = [...new Set([...values.values()])];
  const sources = [...new Set(refs.map((item) => item.file))];
  return [{
    id: 'B1',
    text: `预算出现不同数值：${valuesList.join(' / ')}；未合并，需确认口径。`,
    values: valuesList,
    sources,
    evidenceIds: refs.map((item) => item.evidenceId),
    locators: refs.map((item) => item.locator ?? item.anchor ?? null).filter(Boolean),
    status: 'conflict',
  }];
}

function buildMissing(plan, evidence, missingSources) {
  const missing = [];
  const seen = new Set();
  const availableSources = new Set(evidence.map(evidenceSourceKind));
  for (const item of evidence) {
    for (const warning of item.indexWarnings || []) {
      const key = `${item.file}|${warning}`;
      if (seen.has(key)) continue;
      seen.add(key);
      missing.push({
        topic: warning,
        sources: [item.file],
        reason: '来源包含未索引内容',
      });
    }
  }
  for (const source of missingSources || []) {
    if (availableSources.has(source) || (source === 'pptx' && availableSources.has('pptx-notes'))) {
      continue;
    }
    const key = `source|${source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    missing.push({
      topic: `缺少来源：${source}`,
      sources: [source],
      reason: '步骤未覆盖该来源',
    });
  }
  return missing;
}

export function assessDeliverableCompleteness(report) {
  const errors = [];
  const sectionsPresent = REQUIRED_SECTIONS.every((key) => (
    key in report && report[key] != null
  ));
  if (!sectionsPresent) errors.push('报告章节不完整');
  if (!report.summary?.text) errors.push('缺少摘要');

  const factualSections = ['unfinished', 'inconsistencies', 'budgetConflicts', 'risks'];
  const entriesWithEvidence = factualSections.every((key) => (
    (report[key] ?? []).every((entry) => Array.isArray(entry.evidenceIds) && entry.evidenceIds.length > 0)
  ));
  if (!entriesWithEvidence) errors.push('存在没有 evidenceIds 的事实性条目');

  const conflictExplicit = !report.budgetConflicts?.some((entry) => (
    !Array.isArray(entry.values) || entry.values.length < 2
  ));
  if (!conflictExplicit) errors.push('预算冲突未明确列出多个数值');

  const missingExplicit = Array.isArray(report.missingEvidence);
  if (!missingExplicit) errors.push('缺少缺失证据章节');

  const citationsLocatable = (report.citations ?? []).every((citation) => (
    citation.file && citation.locator
  ));
  if (!citationsLocatable) errors.push('存在不可定位引用');

  const complete = errors.length === 0;
  return {
    status: complete ? 'complete' : 'partial',
    sectionsPresent,
    entriesWithEvidence,
    conflictExplicit,
    missingExplicit,
    citationsLocatable,
    errors,
    reason: complete
      ? '报告结构、证据绑定、冲突与引用检查通过。'
      : errors.join('；'),
  };
}

export function buildTaskReport({ plan, evidence = [], missingSources = [] }) {
  const normalizedEvidence = uniqueEvidence(evidence);
  const unfinished = buildUnfinished(normalizedEvidence);
  const inconsistencies = buildInconsistencies(normalizedEvidence);
  const budgetConflicts = buildBudgetConflicts(normalizedEvidence);
  const missingEvidence = buildMissing(plan, normalizedEvidence, missingSources);
  const risks = [
    ...unfinished.slice(0, 3).map((item, index) => ({
      id: `R${index + 1}`,
      severity: /未完成|未修复|阻塞/.test(item.text) ? 'high' : 'medium',
      text: item.text,
      evidenceIds: item.evidenceIds,
      basis: 'evidence',
    })),
    ...budgetConflicts.map((item, index) => ({
      id: `R${unfinished.length + index + 1}`,
      severity: 'medium',
      text: item.text,
      evidenceIds: item.evidenceIds,
      basis: 'evidence',
    })),
    ...inconsistencies.map((item, index) => ({
      id: `R${unfinished.length + budgetConflicts.length + index + 1}`,
      severity: 'medium',
      text: item.text,
      evidenceIds: item.evidenceIds,
      basis: 'needs_review',
    })),
  ];
  const nextActions = [
    ...unfinished.map((item, index) => ({
      id: `A${index + 1}`,
      action: `处理并复核：${snippet(item.text, 160)}`,
      reason: '未完成事项需要收口',
      evidenceIds: item.evidenceIds,
    })),
    ...budgetConflicts.map((item, index) => ({
      id: `A${unfinished.length + index + 1}`,
      action: `确认预算口径：${item.values.join(' / ')}；不得静默合并。`,
      reason: '存在预算口径冲突',
      evidenceIds: item.evidenceIds,
    })),
    ...missingEvidence.map((item, index) => ({
      id: `A${unfinished.length + budgetConflicts.length + index + 1}`,
      action: `补齐或明确无法读取：${item.topic}`,
      reason: item.reason,
      evidenceIds: [],
    })),
  ];
  const citations = normalizedEvidence.map(citationOf);
  const report = {
    taskId: plan.planId,
    status: missingEvidence.length || inconsistencies.some((item) => item.status === 'needs_review')
      ? 'partial'
      : 'completed',
    summary: {
      text: `任务目标：${plan.goal}；交付物：${plan.deliverable}；证据 ${normalizedEvidence.length} 条，覆盖 ${new Set(normalizedEvidence.map((item) => item.file)).size} 个文件；未完成 ${unfinished.length} 项；缺失 ${missingEvidence.length} 项。`,
      evidenceIds: normalizedEvidence.map((item) => item.evidenceId),
    },
    unfinished,
    inconsistencies,
    budgetConflicts,
    risks,
    nextActions,
    missingEvidence,
    citations,
  };
  report.completeness = assessDeliverableCompleteness(report);
  return report;
}
