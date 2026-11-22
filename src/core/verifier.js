import { expandCodeQuery } from './code-query-expansion.js';
import { evidenceSourceKind } from './cross-file-planner.js';
import { tokenize } from './text.js';

function comparable(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

const NOT_FOUND_PATTERN = /未找到|找不到|没有找到|无相关(?:资料|证据)|not found/i;
const FILE_TOKEN = /(?:^|[\s"'“”‘’（(])([\w一-龥./\\-]+\.[a-z0-9]{1,12})(?=$|[\s"'“”‘’）)，,。？?：:；;])/i;
const IDENTIFIER_TOKEN = /\b[A-Z0-9]+(?:[-_][A-Z0-9]+){1,}\b/i;
const SUPPORT_STOPWORDS = new Set([
  '文件', '文档', '哪些', '什么', '多少', '几个', '列出', '全部', '所有',
  '项目', '内容', '是否', '已经', '索引', '路径', '哪里', '存在', '一共',
  '总共', '写了', '写的', '介绍', '一下', '这个', '那个', '以及', '还有',
  '怎么', '如何', '为什么', '可以', '请', '帮我', '看看', '告诉我',
]);

function citedItems(evidence, citations) {
  return citations.map((citation) => (
    evidence.find((entry) => entry.evidenceId === citation.evidenceId)
    ?? evidence.find((entry) => entry.chunkId && entry.chunkId === citation.chunkId)
  )).filter(Boolean);
}

/**
 * P0-4: a citation can be textually real and still not support the question.
 * Filenames and marker-like identifiers are hard requirements; for ordinary
 * questions we only reject when none of the significant terms overlap.
 */
export function assessAnswerSupport({ question, evidence, citations }) {
  const items = citedItems(evidence, citations);
  if (!items.length) {
    return { status: 'unknown', reason: '没有可核对的引用证据。', matchedTerms: [] };
  }
  const query = String(question ?? '');
  const fileName = query.match(FILE_TOKEN)?.[1] ?? null;
  if (fileName) {
    const wanted = fileName.replace(/\\/g, '/').toLowerCase();
    const wantedBase = wanted.split('/').pop();
    const matched = items.some((item) => {
      const file = String(item.file ?? '').replace(/\\/g, '/').toLowerCase();
      return file === wanted
        || file.endsWith(`/${wanted}`)
        || file.split('/').pop() === wantedBase
        || String(item.content ?? '').toLowerCase().includes(wanted)
        || String(item.content ?? '').toLowerCase().includes(wantedBase);
    });
    return {
      status: matched ? 'supported' : 'unsupported',
      reason: matched
        ? `引用证据包含问题指定的文件：${fileName}`
        : `引用证据不包含问题指定的文件：${fileName}`,
      matchedTerms: matched ? [fileName] : [],
      requiredFile: fileName,
    };
  }

  const identifier = query.match(IDENTIFIER_TOKEN)?.[0] ?? null;
  if (identifier) {
    const wanted = identifier.toLowerCase();
    const matched = items.some((item) => (
      String(item.content ?? '').toLowerCase().includes(wanted)
      || String(item.file ?? '').toLowerCase().includes(wanted)
    ));
    return {
      status: matched ? 'supported' : 'unsupported',
      reason: matched
        ? `引用证据包含问题中的标识：${identifier}`
        : `引用证据不包含问题中的标识：${identifier}`,
      matchedTerms: matched ? [identifier] : [],
      requiredIdentifier: identifier,
    };
  }

  const terms = [...new Set(tokenize(query))]
    .filter((term) => Array.from(term).length >= 2 && !SUPPORT_STOPWORDS.has(term))
    .slice(0, 12);
  if (!terms.length) {
    return { status: 'unknown', reason: '问题没有可核对的主题词。', matchedTerms: [] };
  }
  const haystack = items
    .map((item) => `${item.file ?? ''}\n${item.heading ?? ''}\n${item.content ?? ''}`)
    .join('\n')
    .toLowerCase();
  const matched = terms.filter((term) => haystack.includes(term.toLowerCase()));
  return {
    status: matched.length ? 'supported' : 'unsupported',
    reason: matched.length
      ? `引用证据覆盖 ${matched.length}/${terms.length} 个问题主题词。`
      : '引用证据与问题主题词没有重合。',
    matchedTerms: matched,
    checkedTerms: terms,
  };
}

const INSUFFICIENT_PATTERN = /证据不足|不足以回答|未找到|找不到|没有找到|无法回答|缺少证据|现有证据不|not enough evidence/i;
const CODE_EVIDENCE_EXT = new Set([
  'java', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'go', 'rs', 'php', 'cs', 'kt', 'kts', 'rb', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cc',
]);

/**
 * Coverage is based on the code concepts present in the question, not on a
 * fixed percentage of every token. A single verified function question can be
 * complete with one topic; a multi-branch question needs every branch group.
 */
export function assessTaskCoverage({ question, evidence, citations }) {
  const expansion = expandCodeQuery(question);
  if (!expansion.concepts.length) {
    return {
      status: 'not_applicable',
      reason: '问题没有代码领域主题，沿用 answerSupport。',
      concepts: [],
      covered: 0,
      total: 0,
    };
  }
  const items = citedItems(evidence, citations);
  const codeItems = items.filter((item) => {
    const ext = String(item.ext ?? '').replace(/^\./, '').toLowerCase();
    return item.kind === 'code' || CODE_EVIDENCE_EXT.has(ext);
  });
  if (!codeItems.length) {
    return {
      status: 'not_applicable',
      reason: '引用证据不是代码，代码主题覆盖度不适用。',
      concepts: [],
      covered: 0,
      total: 0,
    };
  }
  const haystack = codeItems
    .map((item) => `${item.file ?? ''}\n${item.heading ?? ''}\n${item.content ?? ''}`)
    .join('\n')
    .toLowerCase();
  const concepts = expansion.concepts.map((concept) => {
    const matchedTerms = concept.codeTerms.filter((term) => haystack.includes(term.toLowerCase()));
    return {
      key: concept.key,
      label: concept.label,
      matchedTerms,
      covered: matchedTerms.length > 0,
    };
  });
  const covered = concepts.filter((concept) => concept.covered).length;
  const uncovered = concepts.filter((concept) => !concept.covered);
  let status = 'supported';
  if (covered === 0) status = 'unsupported';
  else if (uncovered.length) status = 'partial';
  return {
    status,
    reason: status === 'supported'
      ? `已覆盖问题中的 ${covered}/${concepts.length} 个代码主题。`
      : `只覆盖 ${covered}/${concepts.length} 个代码主题，缺少：${uncovered.map((item) => item.label).join('、')}。`,
    concepts,
    covered,
    total: concepts.length,
  };
}

export function assessTaskSupport({ answer, answerSupport }) {
  const admits = INSUFFICIENT_PATTERN.test(String(answer ?? ''));
  if (answerSupport?.status === 'unsupported') {
    return { status: 'unsupported', reason: answerSupport.reason };
  }
  if (answerSupport?.status === 'unknown') {
    return { status: 'unknown', reason: answerSupport.reason };
  }
  if (admits) {
    return {
      status: 'partial',
      reason: '回答明确说明证据不足，引用可定位不等于任务已完整回答。',
    };
  }
  return {
    status: 'supported',
    reason: '引用与问题主题词有重合，且回答未声明证据不足。',
  };
}

function assessTargetBinding({ target, evidence }) {
  if (!target) {
    return {
      status: 'not_applicable',
      target: null,
      evidenceFiles: evidence.map((item) => item.file),
      reason: '该问题没有指定文件目标。',
    };
  }
  const wanted = String(target).replace(/\\/g, '/').toLowerCase();
  const files = evidence.map((item) => String(item.file ?? '').replace(/\\/g, '/').toLowerCase());
  const matched = files.some((file) => (
    file === wanted || file.endsWith(`/${wanted}`) || wanted.endsWith(`/${file}`)
  ));
  return {
    status: matched ? 'valid' : 'invalid',
    target,
    evidenceFiles: evidence.map((item) => item.file),
    reason: matched
      ? `证据包含目标文件：${target}`
      : `证据不包含目标文件：${target}`,
  };
}

function verificationDimensions({
  targetBinding = null,
  sourceValidity = null,
  citationIntegrity,
  answerSupport,
  taskSupport = null,
  taskCoverage = null,
  taskPlanCoverage = null,
  sourceCompleteness = null,
}) {
  return {
    targetBinding: targetBinding ?? {
      status: 'not_applicable',
      target: null,
      evidenceFiles: [],
      reason: '未执行目标绑定检查。',
    },
    sourceValidity: sourceValidity ?? {
      status: 'unknown',
      checked: [],
      invalid: [],
      reason: '未执行来源有效性检查。',
    },
    citationIntegrity,
    answerSupport,
    taskSupport: taskSupport ?? {
      status: 'unknown',
      reason: '未执行任务支撑度检查。',
    },
    taskCoverage: taskCoverage ?? {
      status: 'unknown',
      reason: '未执行任务覆盖度检查。',
      concepts: [],
      covered: 0,
      total: 0,
    },
    taskPlanCoverage: taskPlanCoverage ?? {
      status: 'not_applicable',
      reason: '没有跨文件任务计划。',
      themes: [],
      missingSources: [],
    },
    sourceCompleteness: sourceCompleteness ?? {
      status: 'unknown',
      reason: '未执行来源完整性检查。',
      files: [],
      warnings: [],
    },
  };
}

/**
 * Deterministic citation check for M0-A:
 * - every cited chunk must be in the evidence pack;
 * - the quote must appear verbatim (whitespace-insensitive) in that chunk;
 * - a no-evidence answer is only "not_found" if it says so explicitly.
 */
function assessTaskPlanCoverage({ answer, evidence, citations, taskPlan }) {
  if (!taskPlan?.themes?.length) {
    return {
      status: 'not_applicable',
      reason: '没有跨文件任务计划。',
      themes: [],
      missingSources: [],
    };
  }
  const citedIds = new Set(citations.map((citation) => citation.evidenceId));
  const citedChunkIds = new Set(citations.map((citation) => citation.chunkId).filter(Boolean));
  const citedEvidence = evidence.filter((item) => (
    citedIds.has(item.evidenceId)
    || (item.chunkId && citedChunkIds.has(item.chunkId))
  ));
  const citedSources = new Set(citedEvidence.map(evidenceSourceKind));
  const text = String(answer ?? '').toLowerCase();
  const themes = taskPlan.themes.map((theme) => {
    const missingSources = (theme.requiredSources ?? []).filter((source) => !citedSources.has(source));
    const answerTerms = theme.answerAny ?? [];
    const answerCovered = answerTerms.length === 0
      || answerTerms.some((term) => text.includes(String(term).toLowerCase()));
    return {
      key: theme.key,
      label: theme.label,
      requiredSources: theme.requiredSources ?? [],
      missingSources,
      answerCovered,
      covered: missingSources.length === 0 && answerCovered,
    };
  });
  const missingSources = [...new Set(themes.flatMap((theme) => theme.missingSources))];
  const missingThemes = themes.filter((theme) => !theme.covered).map((theme) => theme.label);
  const complete = themes.every((theme) => theme.covered);
  return {
    status: complete ? 'complete' : 'partial',
    reason: complete
      ? '任务要求的主题和来源均已覆盖。'
      : `任务覆盖不足：${missingThemes.join('、') || '关键来源缺失'}`,
    themes,
    missingSources,
  };
}

export function verifyAnswer({
  answer,
  evidence,
  citations,
  unresolved = [],
  question = null,
  target = null,
  sourceValidity = null,
  taskPlan = null,
}) {
  const reasons = [];
  const targetBinding = assessTargetBinding({ target, evidence });

  if (!evidence.length) {
    const answerSupport = { status: 'not_applicable', reason: '没有证据，无法评估回答支持度。', matchedTerms: [] };
    const citationIntegrity = { status: 'empty', supportedCount: 0, total: 0 };
    if (NOT_FOUND_PATTERN.test(answer)) {
      return {
        status: 'not_found',
        reasons: ['检索没有命中证据，回答明确说明未找到。'],
        citations: [],
        supportedCount: 0,
        dimensions: verificationDimensions({ targetBinding, sourceValidity, citationIntegrity, answerSupport }),
      };
    }
    return {
      status: 'failed',
      reasons: ['检索没有命中证据，但回答没有明确说明未找到。'],
      citations: [],
      supportedCount: 0,
      dimensions: verificationDimensions({ targetBinding, sourceValidity, citationIntegrity, answerSupport }),
    };
  }

  if (!citations.length) {
    reasons.push('回答没有引用任何证据。');
    if (NOT_FOUND_PATTERN.test(answer)) {
      reasons.push('回答声称未找到，但检索实际命中了证据，需要人工复核。');
    }
    return {
      status: 'failed',
      reasons,
      citations: [],
      supportedCount: 0,
      dimensions: verificationDimensions({
        targetBinding,
        sourceValidity,
        citationIntegrity: { status: 'empty', supportedCount: 0, total: 0 },
        answerSupport: { status: 'unknown', reason: '回答没有引用，无法评估支持度。', matchedTerms: [] },
      }),
    };
  }

  const checked = [];
  for (const citation of citations) {
    const item = evidence.find((entry) => entry.evidenceId === citation.evidenceId)
      ?? evidence.find((entry) => entry.chunkId && entry.chunkId === citation.chunkId);

    if (!item) {
      checked.push({
        ...citation,
        supported: false,
        reason: '引用不在本次证据包中。',
      });
      continue;
    }

    const quote = comparable(citation.quote ?? item.quote);
    const content = comparable(item.content);
    if (!quote || !content.includes(quote)) {
      checked.push({
        ...citation,
        supported: false,
        reason: '引文无法在原文片段中逐字定位。',
      });
      continue;
    }

    checked.push({
      ...citation,
      chunkId: item.chunkId,
      fileId: item.fileId,
      file: item.file,
      locator: item.locator,
      quote: citation.quote ?? item.quote,
      supported: true,
      reason: '引文与原文片段一致。',
    });
  }

  for (const marker of unresolved) {
    reasons.push(`无法解析的引用：${marker}`);
  }

  const supportedCount = checked.filter((citation) => citation.supported).length;
  const citationIntegrity = {
    status: supportedCount === checked.length && unresolved.length === 0
      ? 'valid'
      : supportedCount > 0 ? 'partial' : 'invalid',
    supportedCount,
    total: checked.length,
  };
  const answerSupport = question
    ? assessAnswerSupport({ question, evidence, citations: checked })
    : { status: 'unknown', reason: '未提供原始问题。', matchedTerms: [] };
  const taskCoverage = question
    ? assessTaskCoverage({ question, evidence, citations: checked })
    : {
      status: 'unknown',
      reason: '未提供原始问题。',
      concepts: [],
      covered: 0,
      total: 0,
    };
  const taskSupport = assessTaskSupport({ answer, answerSupport });
  const taskPlanCoverage = assessTaskPlanCoverage({
    answer,
    evidence,
    citations: checked,
    taskPlan,
  });
  const incompleteEvidence = checked
    .map((citation) => (
      evidence.find((item) => item.evidenceId === citation.evidenceId)
      ?? evidence.find((item) => item.chunkId && item.chunkId === citation.chunkId)
    ))
    .filter((item) => Array.isArray(item?.indexWarnings) && item.indexWarnings.length);
  const planMissingSources = taskPlanCoverage.status === 'partial'
    ? taskPlanCoverage.missingSources
    : [];
  const sourceCompleteness = {
    status: incompleteEvidence.length || planMissingSources.length ? 'partial' : 'complete',
    files: [...new Set(incompleteEvidence.map((item) => item.file))],
    warnings: [...new Set([
      ...incompleteEvidence.flatMap((item) => item.indexWarnings),
      ...planMissingSources.map((source) => `任务来源缺失：${source}`),
    ])],
    reason: incompleteEvidence.length
      ? '引用来源包含未索引内容，回答不能视为完整覆盖该文档。'
      : planMissingSources.length
        ? `任务要求来源未纳入引用：${planMissingSources.join('、')}`
        : '引用来源没有已知的未索引内容。',
  };

  let status;
  if (supportedCount === checked.length && unresolved.length === 0) {
    status = 'verified';
  } else if (supportedCount > 0) {
    status = 'partial';
  } else {
    status = 'failed';
  }

  if (status === 'verified') {
    reasons.push(`已核验 ${supportedCount} 条引用，引文均可在原文片段中定位。`);
  } else if (status === 'partial') {
    reasons.push(`${supportedCount}/${checked.length} 条引用通过核验。`);
  } else {
    reasons.push('没有引用通过核验。');
  }

  if (targetBinding.status === 'invalid' && status === 'verified') {
    status = 'partial';
    reasons.push(`证据未绑定到目标文件：${targetBinding.reason}`);
  }
  if (sourceValidity?.status === 'invalid' && status === 'verified') {
    status = 'partial';
    reasons.push('部分引用来源已失效（文件修改或删除），不能标记为完全验证。');
  }
  if (question && answerSupport.status !== 'supported' && status === 'verified') {
    status = 'partial';
    reasons.push(answerSupport.status === 'unsupported'
      ? `引用真实存在，但未支持当前问题：${answerSupport.reason}`
      : `无法确认引用是否支持当前问题：${answerSupport.reason}`);
  }
  if (status === 'verified' && question && taskSupport.status !== 'supported') {
    status = 'partial';
    reasons.push(`任务支撑度不足：${taskSupport.reason}`);
  }
  if (
    status === 'verified'
    && question
    && ['partial', 'unsupported'].includes(taskCoverage.status)
  ) {
    status = 'partial';
    reasons.push(`任务覆盖度不足：${taskCoverage.reason}`);
  }
  if (status === 'verified' && taskPlanCoverage.status === 'partial') {
    status = 'partial';
    reasons.push(`任务覆盖不足：${taskPlanCoverage.reason}`);
  }
  if (status === 'verified' && sourceCompleteness.status === 'partial') {
    status = 'partial';
    reasons.push(`来源不完整：${sourceCompleteness.reason}`);
  }

  return {
    status,
    reasons,
    citations: checked,
    supportedCount,
    dimensions: verificationDimensions({
      targetBinding,
      sourceValidity,
      citationIntegrity,
      answerSupport,
      taskSupport,
      taskCoverage,
      taskPlanCoverage,
      sourceCompleteness,
    }),
  };
}
