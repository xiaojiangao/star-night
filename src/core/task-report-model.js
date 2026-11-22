import { assessDeliverableCompleteness } from './task-report.js';

const SYSTEM = `你是 StartNight 的报告润色器。你只能改写已存在报告的措辞，不能新增、删除或推断任何事实。

硬性规则：
1. 只能使用输入 skeleton 中已有的事实、条目、ID、evidenceIds、values、sources、status。
2. 不得新增条目、合并条目、删除条目或修改 ID。
3. 不得修改预算冲突的 values、sources、evidenceIds。
4. 不得把 needs_review 改成 confirmed，不得把 partial 改成完整。
5. 不得编造未出现在 skeleton 中的数字、文件、结论或建议。
6. 信息不足时保留原措辞，不要补充猜测。

只输出严格 JSON，格式：
{
  "summary": "可选，改写后的摘要",
  "entries": {
    "U1": { "text": "改写后的问题描述" },
    "I1": { "text": "改写后的不一致描述" },
    "B1": { "text": "改写后的预算冲突描述" },
    "R1": { "text": "改写后的风险描述" },
    "A1": { "action": "改写后的行动", "reason": "改写后的原因" }
  }
}`;

function parseJson(text) {
  const raw = String(text ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  return JSON.parse(fenced ? fenced[1].trim() : raw);
}

function entryMap(report) {
  const map = new Map();
  for (const section of ['unfinished', 'inconsistencies', 'budgetConflicts', 'risks', 'nextActions']) {
    for (const entry of report[section] ?? []) {
      if (entry.id) map.set(entry.id, { section, entry });
    }
  }
  return map;
}

const MAX_DIAGNOSTIC_KEYS = 8;
const DIAGNOSTIC_SUMMARY_KEYS = new Set(['text', 'evidenceIds']);

function summaryText(candidate) {
  if (typeof candidate.summary === 'string') return candidate.summary.trim();
  if (
    candidate.summary
    && typeof candidate.summary === 'object'
    && !Array.isArray(candidate.summary)
    && typeof candidate.summary.text === 'string'
  ) {
    return candidate.summary.text.trim();
  }
  return '';
}

function summaryDiagnostic(candidate) {
  const summary = candidate?.summary;
  const summaryType = summary === null
    ? 'null'
    : summary === undefined ? 'undefined' : typeof summary;
  const isArray = Array.isArray(summary);
  let keys = [];
  let keysTruncated = false;
  let unknownKeyCount = 0;
  if (summary && typeof summary === 'object' && !isArray) {
    const ownKeys = Object.keys(summary);
    keysTruncated = ownKeys.length > MAX_DIAGNOSTIC_KEYS;
    keys = ownKeys.filter((key) => DIAGNOSTIC_SUMMARY_KEYS.has(key));
    unknownKeyCount = ownKeys.length - keys.length;
  }
  const matchedBranch = typeof summary === 'string'
    ? 'string'
    : summary
      && typeof summary === 'object'
      && !isArray
      && typeof summary.text === 'string'
      ? 'object_text'
      : 'rejected';
  return { summaryType, isArray, keys, keysTruncated, unknownKeyCount, matchedBranch };
}

function validateCandidate(report, candidate) {
  if (!candidate || typeof candidate !== 'object') {
    return { code: 'MODEL_OUTPUT_NOT_OBJECT', message: '模型输出不是对象' };
  }
  if (
    candidate.summary != null
    && typeof candidate.summary !== 'string'
    && !(
      candidate.summary
      && typeof candidate.summary === 'object'
      && !Array.isArray(candidate.summary)
      && typeof candidate.summary.text === 'string'
    )
  ) {
    return { code: 'SUMMARY_TYPE_INVALID', message: 'summary 格式非法' };
  }
  if (candidate.entries != null && (typeof candidate.entries !== 'object' || Array.isArray(candidate.entries))) {
    return { code: 'ENTRIES_TYPE_INVALID', message: 'entries 不是对象' };
  }
  const allowed = entryMap(report);
  for (const [id, value] of Object.entries(candidate.entries ?? {})) {
    if (!allowed.has(id)) {
      return { code: 'ENTRY_UNKNOWN_ID', message: `模型新增了未知条目 ${id}` };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { code: 'ENTRY_INVALID_SHAPE', message: `条目 ${id} 格式非法` };
    }
    for (const key of Object.keys(value)) {
      if (!['text', 'action', 'reason'].includes(key)) {
        return { code: 'ENTRY_FIELD_NOT_ALLOWED', message: `条目 ${id} 修改了不允许的字段 ${key}` };
      }
    }
    for (const key of ['text', 'action', 'reason']) {
      if (value[key] != null && typeof value[key] !== 'string') {
        return { code: 'ENTRY_FIELD_TYPE_INVALID', message: `条目 ${id} 的 ${key} 不是字符串` };
      }
    }
  }
  return null;
}

function mergeCandidate(report, candidate, model) {
  const next = JSON.parse(JSON.stringify(report));
  const summary = summaryText(candidate);
  if (summary) next.summary.text = summary;
  const map = entryMap(next);
  for (const [id, value] of Object.entries(candidate.entries ?? {})) {
    const target = map.get(id)?.entry;
    if (!target) continue;
    if (value.text != null && value.text.trim()) target.text = value.text.trim();
    if (value.action != null && value.action.trim()) target.action = value.action.trim();
    if (value.reason != null && value.reason.trim()) target.reason = value.reason.trim();
  }
  next.model = { status: 'polished', model: model ?? null };
  next.completeness = assessDeliverableCompleteness(next);
  return next;
}

export async function polishTaskReport({ report, provider, model = null, signal = null }) {
  if (!provider?.generate) throw new Error('缺少 Provider。');
  let response;
  try {
    response = await provider.generate({
      prompt: {
        system: SYSTEM,
        user: `skeleton:\n${JSON.stringify(report, null, 2)}\n\n请只改写措辞并返回严格 JSON。`,
      },
      model: model || undefined,
      maxTokens: 3000,
      signal,
    });
  } catch (error) {
    return {
      status: 'fallback',
      report,
      error: `Provider 调用失败：${error.message || error}`,
      usage: null,
      rawText: '',
    };
  }
  let candidate;
  try {
    candidate = parseJson(response?.text);
  } catch (error) {
    return {
      status: 'fallback',
      report,
      error: `模型输出不是有效 JSON：${error.message}`,
      usage: response?.usage ?? null,
      rawText: response?.text ?? '',
    };
  }
  const validationError = validateCandidate(report, candidate);
  if (validationError) {
    return {
      status: 'fallback',
      report,
      error: validationError.message,
      diagnostic: {
        ...summaryDiagnostic(candidate),
        validationError: validationError.code,
      },
      usage: response?.usage ?? null,
      rawText: response?.text ?? '',
    };
  }
  const polished = mergeCandidate(report, candidate, model);
  if (polished.completeness.status !== 'complete') {
    return {
      status: 'fallback',
      report,
      error: `润色后报告完整性失败：${polished.completeness.reason}`,
      usage: response?.usage ?? null,
      rawText: response?.text ?? '',
    };
  }
  return {
    status: 'polished',
    report: polished,
    error: null,
    usage: response?.usage ?? null,
    rawText: response?.text ?? '',
  };
}
