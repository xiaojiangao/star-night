import { expandEvidenceMarkers } from './citations.js';
import { claimSummary, extractClaims } from './claims.js';
import { compareByPathLength } from './file-discovery.js';
import { classifyQuestion } from './intent-router.js';
import { parseDocx } from './docx.js';
import { parseXlsx } from './xlsx.js';
import { parsePptx } from './pptx.js';
import { parseLegacyDoc } from './legacy-doc.js';
import { buildFormulaDependencies } from './xlsx-dependencies.js';
import { applyCrossFilePlan } from './cross-file-planner.js';
import { hasZipHeader, looksLikeZip, unsupportedOfficeBinary } from './binary.js';
import { expandCodeQuery } from './code-query-expansion.js';
import { BudgetExceededError, recordLoopEvent } from './loop.js';
import { extractMemories } from './memory-extraction.js';
import { createDefaultContextManager } from './context-manager.js';
import {
  analyzeImpact, formatImpactForPrompt, isImpactQuestion, mergeImpactEvidence, publicImpact,
} from './impact-analysis.js';
import { MessageBus } from './message-bus.js';
import { enqueueOutboxEvent, withTransaction } from './outbox.js';
import { parseDisambiguationReply } from './pending-disambiguation.js';
import { search } from './retrieval.js';
import { extractPhrases, snippetFor } from './text.js';
import {
  addCitation,
  addStep,
  createRun,
  finishRun,
} from './trace.js';
import { assessAnswerSupport, verifyAnswer } from './verifier.js';

function publicEvidence(evidence) {
  return evidence.map((item) => ({
    evidenceId: item.evidenceId,
    chunkId: item.chunkId,
    file: item.file,
    locator: item.locator,
    page: item.page,
    startLine: item.startLine,
    endLine: item.endLine,
    anchor: item.anchor ?? null,
    blockKind: item.blockKind ?? null,
    headingPath: item.headingPath ?? null,
    indexWarnings: item.indexWarnings ?? [],
    heading: item.heading,
    quote: item.quote,
    rank: item.rank,
    collectionId: item.collectionId,
    collectionName: item.collectionName ?? null,
    sources: item.sources ?? null,
    dedupedCount: item.dedupedCount ?? 0,
    conflictsWith: item.conflictsWith ?? [],
    version: item.version ?? null,
    staleVersion: item.staleVersion === true,
    injection: item.injection ?? null,
    provenance: item.provenance ?? null,
    sourceKind: item.sourceKind ?? null,
    evidenceType: item.evidenceType ?? null,
    derivedFromEvidenceId: item.derivedFromEvidenceId ?? null,
    methodExpansion: item.methodExpansion ?? null,
    relations: item.relations ?? [],
    relationSummary: item.relationSummary ?? '',
    impact: item.impact ?? null,
  }));
}

function docxEvidence(parsed, record, question) {
  return parsed.chunks.slice(0, 40).map((chunk, index) => ({
    evidenceId: `E${index + 1}`,
    chunkId: null,
    fileId: record.fileId,
    file: record.path,
    ext: record.ext,
    kind: 'docx',
    heading: chunk.heading ?? null,
    startLine: chunk.startLine ?? null,
    endLine: chunk.endLine ?? null,
    page: null,
    anchor: chunk.anchor,
    blockKind: chunk.blockKind ?? null,
    headingPath: chunk.headingPath ?? null,
    indexWarnings: parsed.warnings,
    locator: chunk.anchor,
    quote: snippetFor(chunk.content, question) || chunk.content.slice(0, 240),
    content: chunk.content,
    rank: 1,
    collectionId: record.collectionId,
    collectionName: null,
    sources: [{ file: record.path, locator: chunk.anchor, chunkId: null }],
    dedupedCount: 0,
    conflictsWith: [],
    version: null,
    staleVersion: false,
    injection: null,
    provenance: {
      source: 'workspace',
      authority: 'file',
      trust: 'untrusted-content',
      classification: 'L1',
      sensitivity: 'L1',
      path: record.path,
      derivedFrom: [record.path],
    },
    sourceStatus: 'CURRENT',
    readSource: 'filesystem',
  }));
}

function xlsxEvidence(parsed, record, question) {
  return parsed.chunks.slice(0, 40).map((chunk, index) => ({
    evidenceId: `E${index + 1}`,
    chunkId: null,
    fileId: record.fileId,
    file: record.path,
    ext: record.ext,
    kind: 'xlsx',
    heading: chunk.heading ?? null,
    startLine: chunk.startLine ?? null,
    endLine: chunk.endLine ?? null,
    page: null,
    anchor: chunk.anchor,
    blockKind: chunk.blockKind ?? null,
    headingPath: chunk.headingPath ?? null,
    indexWarnings: parsed.warnings,
    locator: chunk.anchor,
    quote: chunk.content.slice(0, 500),
    content: chunk.content,
    rank: 1,
    collectionId: record.collectionId,
    collectionName: null,
    sources: [{ file: record.path, locator: chunk.anchor, chunkId: null }],
    dedupedCount: 0,
    conflictsWith: [],
    version: null,
    staleVersion: false,
    injection: null,
    provenance: {
      source: 'workspace',
      authority: 'file',
      trust: 'untrusted-content',
      classification: 'L1',
      sensitivity: 'L1',
      path: record.path,
      derivedFrom: [record.path],
    },
    sourceStatus: 'CURRENT',
    readSource: 'filesystem',
  }));
}

function pptxEvidence(parsed, record, question) {
  return parsed.chunks.slice(0, 80).map((chunk, index) => ({
    evidenceId: `E${index + 1}`,
    chunkId: null,
    fileId: record.fileId,
    file: record.path,
    ext: record.ext,
    kind: 'pptx',
    heading: chunk.heading ?? null,
    startLine: chunk.startLine ?? null,
    endLine: chunk.endLine ?? null,
    page: null,
    anchor: chunk.anchor,
    blockKind: chunk.blockKind ?? null,
    headingPath: chunk.headingPath ?? null,
    indexWarnings: parsed.warnings,
    locator: chunk.anchor,
    quote: chunk.content.slice(0, 500),
    content: chunk.content,
    rank: 1,
    collectionId: record.collectionId,
    collectionName: null,
    sources: [{ file: record.path, locator: chunk.anchor, chunkId: null }],
    dedupedCount: 0,
    conflictsWith: [],
    version: null,
    staleVersion: false,
    injection: null,
    provenance: {
      source: 'workspace',
      authority: 'file',
      trust: 'untrusted-content',
      classification: 'L1',
      sensitivity: 'L1',
      path: record.path,
      derivedFrom: [record.path],
    },
    sourceStatus: 'CURRENT',
    readSource: 'filesystem',
  }));
}

async function addXlsxFormulaEvidence({ evidence, knowledge, parsedByFile = new Map() }) {
  const anchors = new Set(evidence.map((item) => item.anchor).filter(Boolean));
  const records = [];
  let nextId = evidence.reduce((max, item) => {
    const match = /^E(\d+)$/.exec(String(item.evidenceId ?? ''));
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;
  for (const item of [...evidence]) {
    if (!String(item.file ?? '').toLowerCase().endsWith('.xlsx')) continue;
    if (!/公式/.test(String(item.content ?? '')) && !parsedByFile.has(item.file)) continue;
    const sourceRecord = {
      sourceEvidenceId: item.evidenceId,
      sourceAnchor: item.anchor ?? item.locator ?? null,
      warnings: [],
      dependencies: [],
      addedEvidenceIds: [],
    };
    let parsed = parsedByFile.get(item.file);
    if (!parsed) {
      if (!knowledge?.readDocument) continue;
      try {
        const read = await knowledge.readDocument(item.file);
        parsed = parseXlsx(read.buffer);
      } catch (error) {
        const warning = `公式依赖读取失败：${error.message}`;
        item.indexWarnings = [...new Set([
          ...(item.indexWarnings || []),
          warning,
        ])];
        sourceRecord.warnings.push(warning);
        records.push(sourceRecord);
        continue;
      }
      parsedByFile.set(item.file, parsed);
    }
    const result = buildFormulaDependencies({
      parsed,
      item,
      existingAnchors: anchors,
    });
    if (result.warnings.length) {
      item.indexWarnings = [...new Set([...(item.indexWarnings || []), ...result.warnings])];
      sourceRecord.warnings.push(...result.warnings);
    }
    for (const dependency of result.dependencies) {
      if (anchors.has(dependency.chunk.anchor)) continue;
      const supplemental = {
        evidenceId: `E${nextId}`,
        chunkId: null,
        fileId: item.fileId ?? null,
        file: item.file,
        ext: item.ext ?? '.xlsx',
        kind: 'xlsx',
        heading: dependency.chunk.heading ?? dependency.sheetName,
        startLine: dependency.chunk.startLine ?? dependency.row,
        endLine: dependency.chunk.endLine ?? dependency.row,
        page: null,
        anchor: dependency.chunk.anchor,
        blockKind: 'table',
        headingPath: dependency.chunk.headingPath ?? dependency.sheetName,
        indexWarnings: parsed.warnings ?? [],
        locator: dependency.chunk.anchor,
        quote: dependency.chunk.content.slice(0, 500),
        content: dependency.chunk.content,
        rank: item.rank ?? 1,
        collectionId: item.collectionId ?? null,
        collectionName: item.collectionName ?? null,
        sources: [{
          file: item.file,
          locator: dependency.chunk.anchor,
          chunkId: null,
        }],
        dedupedCount: 0,
        conflictsWith: [],
        version: null,
        staleVersion: false,
        injection: null,
        provenance: item.provenance ?? null,
        sourceStatus: 'CURRENT',
        readSource: 'filesystem',
        evidenceType: 'xlsx-formula-dependency',
        derivedFromEvidenceId: item.evidenceId,
      };
      nextId += 1;
      anchors.add(supplemental.anchor);
      evidence.push(supplemental);
      sourceRecord.dependencies.push({
        anchor: supplemental.anchor,
        evidenceType: supplemental.evidenceType,
        derivedFromEvidenceId: supplemental.derivedFromEvidenceId,
        addedEvidenceId: supplemental.evidenceId,
      });
      sourceRecord.addedEvidenceIds.push(supplemental.evidenceId);
    }
    if (sourceRecord.warnings.length || sourceRecord.dependencies.length) {
      records.push(sourceRecord);
    }
  }
  return { evidence, records };
}

function checkpointFor(kind, output) {
  if (kind === 'retrieve') {
    return {
      evidence: publicEvidence(output).map((item, index) => ({
        ...item,
        content: output[index].content,
      })),
    };
  }
  if (kind === 'prompt') {
    return {
      system: output.system,
      user: output.user,
      evidenceIds: output.evidenceIds,
    };
  }
  if (kind === 'generate') return { text: output.text, usage: output.usage ?? null };
  if (kind === 'verify') return { verification: output };
  return null;
}

function runStatusFor(verification) {
  switch (verification.status) {
    case 'verified': return 'completed';
    case 'not_found': return 'not_found';
    case 'ambiguous': return 'partial';
    case 'out_of_scope': return 'partial';
    case 'scan_incomplete': return 'partial';
    case 'access_denied': return 'partial';
    case 'cancelled': return 'partial';
    case 'partial': return 'partial';
    default: return 'failed';
  }
}

function searchKeywords(question, provided) {
  if (Array.isArray(provided) && provided.length) return provided.slice(0, 12);
  return extractPhrases(question).slice(0, 8);
}

const NOT_APPLICABLE_DIMENSIONS = {
  targetBinding: {
    status: 'not_applicable',
    target: null,
    evidenceFiles: [],
    reason: '该回答没有指定文件目标。',
  },
  sourceValidity: {
    status: 'not_applicable',
    checked: [],
    invalid: [],
    reason: '该回答来自运行时元数据或文件清单，不涉及 Chunk 引用。',
  },
  citationIntegrity: {
    status: 'not_applicable',
    supportedCount: 0,
    total: 0,
  },
  answerSupport: {
    status: 'not_applicable',
    matchedTerms: [],
    reason: '该回答由确定性文件/运行时数据生成。',
  },
};

function deterministicVerification(kind, status = 'verified', reasons = [], targetBinding = null) {
  return {
    status,
    kind,
    reasons,
    citations: [],
    supportedCount: 0,
    dimensions: {
      ...NOT_APPLICABLE_DIMENSIONS,
      targetBinding: targetBinding ?? NOT_APPLICABLE_DIMENSIONS.targetBinding,
    },
  };
}

function inventoryLabel(extensions) {
  if (!extensions) return '文件';
  const set = new Set(extensions);
  if (set.has('.doc') || set.has('.docx')) return 'Word 文档';
  if (set.has('.md')) return 'Markdown 文件';
  if (set.has('.pdf')) return 'PDF 文件';
  return '文件';
}

function formatScope(scope) {
  if (!scope) return '';
  const names = [
    ...(scope.excludeNames ?? []),
    ...(scope.includeDefaultExcludes === false ? [] : (scope.defaultExcludeNames ?? [])),
  ];
  const parts = [
    ...(scope.excludes ?? []),
    ...names.map((name) => `${name}/`),
  ];
  const excludes = parts.length ? `；排除：${parts.join('、')}` : '';
  return `范围：${scope.root}${excludes}`;
}

function formatInventoryAnswer(files, {
  extensions = null, countOnly = false, scope = null, stats = null,
} = {}) {
  const label = inventoryLabel(extensions);
  const gap = /^[A-Za-z]/.test(label) ? ' ' : '';
  const scopeText = scope ? `${formatScope(scope)}\n\n` : '';
  const countsText = stats
    ? `文件系统发现：${stats.filesystem}；Scope 允许：${stats.inScope}；Scope 排除：${stats.excluded}。\n`
    : '';
  if (countOnly) {
    const indexed = files.filter((file) => file.status === 'CURRENT').length;
    const notIndexed = files.filter((file) => (
      !file.exists || ['NOT_INDEXED', 'SKIPPED', 'FAILED'].includes(file.status)
    )).length;
    return `${scopeText}${countsText}项目内共 ${files.length} 个${gap}${label}；其中索引与文件一致 ${indexed} 个，未索引或不支持 ${notIndexed} 个。`
      + (files.length ? '\n\n' + files.map((file) => `- ${file.path}（${file.status}）`).join('\n') : '');
  }
  if (!files.length) return `${scopeText}${countsText}项目内没有找到${gap}${label}。`;
  return `${scopeText}${countsText}项目内共 ${files.length} 个${gap}${label}：\n\n`
    + files.map((file) => {
      const state = file.status === 'CURRENT'
        ? `已索引，${file.chunkCount} 个 Chunk`
        : `${file.status}：${file.reason}`;
      return `- ${file.path}（${file.format}；${state}）`;
    }).join('\n');
}

function formatFileMetadata(file, scope = null) {
  if (!file) return '文件不存在。';
  return [
    `文件：${file.path}`,
    `存在：${file.exists ? '是' : '否'}`,
    `路径：${file.path}`,
    `格式：${file.format}${file.ext ? `（${file.ext}）` : ''}`,
    `索引状态：${file.status}`,
    `Chunk：${file.chunkCount}`,
    `原因：${file.reason}`,
    ...(scope ? [formatScope(scope)] : []),
  ].join('\n');
}

function formatAmbiguous(target, resolution) {
  const candidates = resolution.inScopeCandidates ?? resolution.candidates ?? [];
  const excluded = resolution.excludedCandidates ?? [];
  return [
    `找到 ${candidates.length} 个可访问的 ${target} 同名文件，无法确定目标，未读取任何文件：`,
    '',
    ...candidates.map((file) => `- ${file.path}（${file.format}；${file.status}）`),
    ...(excluded.length
      ? ['', `另有 ${excluded.length} 个同名文件被 Scope 排除：`, ...excluded.map((file) => `- ${file.path}（${file.excludeReason}）`)]
      : []),
    '',
    '请使用完整相对路径重试。',
  ].join('\n');
}

function formatOutOfScope(target, resolution, scope) {
  const excluded = resolution.excludedCandidates ?? resolution.candidates ?? [];
  return [
    formatScope(scope),
    '',
    `文件存在，但不在当前 Scope：${target}`,
    '',
    `文件系统发现：${resolution.filesystemCandidates ?? excluded.length}；Scope 允许：0；Scope 排除：${excluded.length}。`,
    '',
    ...excluded.map((file) => `- ${file.path}（${file.excludeReason || file.status}）`),
    '',
    '处理：请提供完整相对路径，或调整 .startnight/scope.json 后重试。',
  ].join('\n');
}

function formatScanIncomplete(target, resolution, scope) {
  const errors = resolution.scanErrors ?? [];
  return [
    formatScope(scope),
    '',
    `无法确认 ${target} 是否存在：文件扫描不完整（SCAN_INCOMPLETE）。`,
    ...errors.slice(0, 5).map((error) => `- ${error.path}: ${error.code}`),
    '',
    '请检查目录权限后重试，不能据此判断文件不存在。',
  ].join('\n');
}

function directEvidence(read, record, question) {
  const pages = Array.isArray(read?.pages) ? read.pages : null;
  const bufferText = read?.buffer
    ? Buffer.from(read.buffer).toString('utf8')
    : '';
  const content = pages
    ? pages.map((page) => page.text).join('\n\n')
    : String(read?.content ?? bufferText);
  const page = pages?.[0]?.page ?? null;
  const lineCount = content.split('\n').length;
  const locator = page != null ? `p${page}` : `1-${Math.max(1, lineCount)}`;
  return {
    evidenceId: 'E1',
    chunkId: null,
    fileId: record.fileId,
    file: record.path,
    ext: record.ext,
    kind: pages ? 'pdf' : 'text',
    heading: null,
    startLine: page != null ? null : 1,
    endLine: page != null ? null : Math.max(1, lineCount),
    page,
    locator,
    quote: snippetFor(content, question) || content.slice(0, 240),
    content,
    rank: 1,
    collectionId: record.collectionId,
    collectionName: null,
    sources: [{ file: record.path, locator, chunkId: null }],
    dedupedCount: 0,
    conflictsWith: [],
    version: null,
    staleVersion: false,
    injection: null,
    provenance: {
      source: 'workspace',
      authority: 'file',
      trust: 'untrusted-content',
      classification: 'L1',
      sensitivity: 'L1',
      path: record.path,
      derivedFrom: [record.path],
    },
    sourceStatus: 'CURRENT',
    readSource: 'filesystem',
  };
}

/**
 * M0-A vertical slice:
 * question → retrieval → ContextManager → model answer → citation verification
 * → run/step/citation trace. Lifecycle events are published on the MessageBus
 * so the UI (or a future Agent) can observe the run without polling.
 */
export async function ask({
  db,
  projectId,
  question,
  provider,
  model = null,
  limit = 8,
  systemRules = '',
  filePath = null,
  collections = null,
  scopeLabel = '当前项目',
  keywords = null,
  history = [],
  experiences = [],
  knowledge = null,
  fileDiscovery = null,
  pendingStore = null,
  sessionId = null,
  memoryService = null,
  contextManager = createDefaultContextManager(),
  messageBus = new MessageBus(),
  stream = false,
  onToken = null,
  signal = null,
  maxSteps = null,
  assumption = null,
}) {
  if (!provider) throw new Error('ask() 需要一个 provider（ollama 或 mock）。');
  const verifySpec = {
    kind: 'citation-support',
    requireSupported: true,
    requireQuoteInSource: true,
  };
  const runId = createRun(db, {
    projectId, question, model, verifySpec,
  });
  let ordinal = 0;
  let runTaint = 'trusted';
  const searched = {
    scope: scopeLabel,
    filePath,
    collections,
    keywords: searchKeywords(question, keywords),
  };
  const runtimeMetadata = {
    providerId: provider?.name ?? null,
    configuredModelId: model ?? null,
    requestModelId: model ?? null,
    serverReportedModel: null,
    source: 'runtime_metadata',
  };

  messageBus.publish('run.started', { runId, projectId, question, model, filePath, scope: scopeLabel, taint: runTaint });

  const finishWithEvent = ({
    status, answer, verification, claims = null, assumption: runAssumption = assumption, payload,
  }) => {
    let committed = false;
    try {
      withTransaction(db, () => {
        finishRun(db, {
          runId, status, answer, verification, claims, assumption: runAssumption,
        });
        enqueueOutboxEvent(db, {
          projectId,
          topic: 'run.finished',
          payload,
        });
      });
      committed = true;
    } catch {
      // The run may already be terminal; do not mask the original failure.
    }
    if (!committed) return;
    if (messageBus?.db) {
      messageBus.relayPending();
    } else {
      messageBus.publish('run.finished', payload);
    }
  };

  const step = async (kind, input, fn) => {
    if (maxSteps && ordinal >= maxSteps) {
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'running',
        to: 'budget-exhausted',
        reason: `步骤预算 ${maxSteps} 已耗尽`,
        budgetUsed: ordinal,
        budgetLimit: maxSteps,
      });
      throw new BudgetExceededError(`步骤预算 ${maxSteps} 已耗尽，停止并返回 partial。`);
    }
    const startedAt = Date.now();
    try {
      const output = await fn();
      const finishedAt = Date.now();
      addStep(db, {
        runId,
        ordinal: ordinal++,
        kind,
        input,
        output,
        checkpoint: checkpointFor(kind, output),
        startedAt,
        finishedAt,
      });
      messageBus.publish('step.completed', {
        runId, kind, durationMs: finishedAt - startedAt, taint: runTaint,
      });
      return output;
    } catch (err) {
      const finishedAt = Date.now();
      addStep(db, {
        runId,
        ordinal: ordinal++,
        kind,
        input,
        output: { error: err.message },
        startedAt,
        finishedAt,
      });
      messageBus.publish('step.failed', { runId, kind, error: err.message, taint: runTaint });
      throw err;
    }
  };

  const finishDeterministic = async ({
    answer, verification, evidence = [], extra = {},
  }) => {
    await step('verify', {
      kind: verification.kind ?? 'deterministic',
      evidenceCount: evidence.length,
      searched,
    }, () => verification);
    const claims = extractClaims({
      answer, citations: [], verification, sourceKind: verification.kind,
    });
    const status = runStatusFor(verification);
    finishWithEvent({
      status,
      answer,
      verification,
      claims,
      payload: {
        runId, status, citations: 0, taint: runTaint, ...extra,
      },
    });
    return {
      runId,
      answer,
      citations: [],
      verification,
      claims,
      claimSummary: claimSummary(claims),
      assumption,
      evidence,
      searched,
      memories: [],
      stepCount: ordinal,
      intent: searched.intent,
      scope: searched.workspaceScope ?? null,
      target: targetFile ?? searched.target ?? null,
      candidates: extra.candidates ?? [],
      pendingDisambiguation: extra.pendingDisambiguation ?? null,
      action: extra.action ?? null,
      runtimeMetadata,
    };
  };

  let evidence = [];
  let crossFilePlan = null;
  let sourceValidity = null;
  let targetFile = null;
  let supportQuestion = question;
  let answerQuestion = question;

  try {
    const scope = fileDiscovery?.scope() ?? null;
    if (scope) searched.workspaceScope = scope;
    let forcedIntent = null;
    const pending = fileDiscovery && pendingStore && sessionId
      ? pendingStore.getContext(projectId, sessionId)
      : null;

    if (pending) {
      searched.intent = 'conversational-reference';
      const reply = parseDisambiguationReply(question, pending.candidates);
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'input',
        to: 'route',
        reason: 'conversational_reference',
        payload: {
          pendingId: pending.id,
          reply: reply.kind,
          index: reply.index ?? null,
          path: reply.path ?? null,
          candidateCount: pending.candidates.length,
        },
      });
      if (reply.kind === 'other') {
        pendingStore.cancel(projectId, sessionId);
      } else if (reply.kind === 'cancel' || reply.kind === 'restart') {
        pendingStore.cancel(projectId, sessionId);
        return await finishDeterministic({
          answer: reply.kind === 'cancel'
            ? '已取消本次文件选择。'
            : '已结束本次消歧；请重新描述要读取的文件。',
          verification: deterministicVerification(
            'pending-disambiguation',
            'cancelled',
            [reply.kind === 'cancel' ? '用户取消待消歧任务。' : '用户要求重新选择文件。'],
          ),
          extra: { intent: 'conversational-reference', pendingStatus: reply.kind === 'cancel' ? 'CANCELLED' : 'RESTARTED' },
        });
      } else if (reply.kind === 'path-ambiguous') {
        return await finishDeterministic({
          answer: `你给出的路径匹配多个候选：\n\n${reply.paths.map((item) => `- ${item}`).join('\n')}\n\n请给出更完整的相对路径。`,
          verification: deterministicVerification(
            'pending-disambiguation',
            'ambiguous',
            ['路径后缀匹配多个候选。'],
            {
              status: 'ambiguous',
              target: pending.target,
              evidenceFiles: [],
              reason: '路径后缀匹配多个候选。',
            },
          ),
          extra: { intent: 'conversational-reference', candidates: reply.paths },
        });
      } else {
        let selected = null;
        let referenceIndex = null;
        if (reply.kind === 'ordinal') {
          referenceIndex = reply.index;
          if (reply.index < 1 || reply.index > pending.candidates.length) {
            return await finishDeterministic({
              answer: `候选只有 ${pending.candidates.length} 个，无法选择第 ${reply.index} 个。\n\n`
                + pending.candidates.map((item) => `${item.index}. ${item.path}`).join('\n'),
              verification: deterministicVerification(
                'pending-disambiguation',
                'ambiguous',
                ['选择的序号超出候选范围。'],
                {
                  status: 'ambiguous',
                  target: pending.target,
                  evidenceFiles: [],
                  reason: '选择的序号超出候选范围。',
                },
              ),
              extra: { intent: 'conversational-reference', candidates: pending.candidates.map((item) => item.path) },
            });
          }
          selected = pending.candidates[reply.index - 1];
        } else if (reply.kind === 'path') {
          selected = pending.candidates.find((item) => item.path === reply.path);
          referenceIndex = selected?.index ?? null;
        }

        if (selected) {
          const revalidated = fileDiscovery.resolveCandidates(selected.path, { allowScopeExtension: false });
          recordLoopEvent(db, {
            projectId,
            runId,
            step: ordinal,
            from: 'input',
            to: 'route',
            reason: 'conversational_reference_resolution',
            payload: {
              pendingId: pending.id,
              reference: referenceIndex ? 'ordinal' : 'path',
              resolvedCandidate: referenceIndex,
              target: selected.path,
              scopeRevalidation: revalidated.status,
            },
          });
          if (revalidated.status === 'found' && revalidated.file?.exists) {
            forcedIntent = {
              kind: (reply.action || pending.intent === 'file-open') ? 'file-open' : 'file-content',
              fileName: revalidated.file.path,
              actionTarget: revalidated.file.path,
              exactTarget: revalidated.file.path,
              target: revalidated.file.path,
              sourceKind: 'filesystem',
              confidence: 'high',
            };
            supportQuestion = pending.question || question;
            answerQuestion = `${pending.question || question}\n（用户已选择候选 ${referenceIndex ?? ''}：${revalidated.file.path}）`;
            searched.pendingResolution = {
              pendingId: pending.id,
              index: referenceIndex,
              path: revalidated.file.path,
              scopeRevalidation: 'passed',
            };
            pendingStore.resolve(projectId, sessionId, referenceIndex);
          } else {
            pendingStore.cancel(projectId, sessionId);
            const fresh = fileDiscovery.resolveCandidates(pending.target);
            if (fresh.status === 'ambiguous') {
              const nextPending = pendingStore.set({
                projectId,
                sessionId,
                intent: 'file-content',
                target: pending.target,
                candidates: fresh.inScopeCandidates,
                question,
              });
              return await finishDeterministic({
                answer: `${formatAmbiguous(pending.target, fresh)}\n\n候选已变化，请重新选择。`,
                verification: deterministicVerification(
                  'pending-disambiguation',
                  'ambiguous',
                  ['目标候选已变化，重新消歧。'],
                  {
                    status: 'ambiguous',
                    target: pending.target,
                    evidenceFiles: [],
                    reason: '候选状态变化，重新消歧。',
                  },
                ),
                extra: { intent: 'conversational-reference', candidates: fresh.inScopeCandidates.map((item) => item.path), pendingDisambiguation: nextPending },
              });
            }
            if (fresh.status === 'out_of_scope') {
              return await finishDeterministic({
                answer: formatOutOfScope(pending.target, fresh, scope),
                verification: deterministicVerification(
                  'pending-disambiguation',
                  'out_of_scope',
                  ['Scope 已变化，候选不再可访问。'],
                  {
                    status: 'out_of_scope',
                    target: pending.target,
                    evidenceFiles: [],
                    reason: 'Scope 已变化。',
                  },
                ),
                extra: { intent: 'conversational-reference', target: pending.target },
              });
            }
            if (fresh.status === 'scan_incomplete') {
              return await finishDeterministic({
                answer: formatScanIncomplete(pending.target, fresh, scope),
                verification: deterministicVerification(
                  'pending-disambiguation',
                  'scan_incomplete',
                  ['重新校验时扫描不完整。'],
                  {
                    status: 'unknown',
                    target: pending.target,
                    evidenceFiles: [],
                    reason: '扫描不完整。',
                  },
                ),
                extra: { intent: 'conversational-reference', target: pending.target },
              });
            }
            return await finishDeterministic({
              answer: `目标 ${selected.path} 已不可用（${revalidated.status}），未读取旧文件。`,
              verification: deterministicVerification(
                'pending-disambiguation',
                'not_found',
                ['候选在读取前失效，未按旧序号读取。'],
                {
                  status: 'invalid',
                  target: selected.path,
                  evidenceFiles: [],
                  reason: '候选在读取前失效。',
                },
              ),
              extra: { intent: 'conversational-reference', target: selected.path },
            });
          }
        }
      }
    }

    const intent = forcedIntent ?? (fileDiscovery
      ? classifyQuestion(question, { fileName: filePath })
      : { kind: 'knowledge' });
    searched.intent = intent.kind;
    if (
      fileDiscovery
      && pendingStore
      && sessionId
      && !['file-open', 'file-search'].includes(intent.kind)
    ) {
      pendingStore.clearSearch?.(projectId, sessionId);
    }
    if (intent.target) {
      searched.target = intent.target;
      if (intent.kind === 'knowledge') targetFile = intent.target;
    }
    recordLoopEvent(db, {
      projectId,
      runId,
      step: ordinal,
      from: 'input',
      to: 'route',
      reason: 'intent-router',
      budgetUsed: ordinal,
      budgetLimit: maxSteps,
      payload: { question, intent, scope },
    });

    if (fileDiscovery && intent.kind === 'runtime-metadata') {
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'runtime-metadata',
        payload: { tool: 'RuntimeMetadata', field: intent.field },
      });
      const answer = intent.field === 'provider'
        ? `当前 Provider：${runtimeMetadata.providerId || '未知'}。该信息来自运行时元数据；服务端实际部署版本未知。`
        : `当前模型：${model || '未知'}。该信息来自请求运行时配置；服务端实际部署版本未知。`;
      return await finishDeterministic({
        answer,
        verification: deterministicVerification(
          'runtime-metadata',
          'verified',
          ['模型身份来自运行时元数据，不依赖文件检索；服务端实际版本未提供。'],
        ),
        extra: { intent: intent.kind, runtimeMetadata },
      });
    }

    if (fileDiscovery && intent.kind === 'session-recall') {
      const last = pendingStore && sessionId
        ? pendingStore.lastOpen(projectId, sessionId)
        : null;
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'session-recall',
        payload: {
          tool: 'SessionContext',
          field: intent.field,
          result: last ? { path: last.path, at: last.at, via: last.via } : null,
        },
      });
      if (intent.field === 'last-open') {
        if (!last) {
          return await finishDeterministic({
            answer: '当前会话还没有打开记录。',
            verification: deterministicVerification(
              'session-recall',
              'not_found',
              ['当前 session 没有文件打开记录。'],
            ),
            extra: { intent: intent.kind, field: intent.field },
          });
        }
        return await finishDeterministic({
          answer: `你上次打开的是：${last.path}`,
          verification: deterministicVerification(
            'session-recall',
            'verified',
            ['来自当前会话的文件打开记录。'],
            {
              status: 'valid',
              target: last.path,
              evidenceFiles: [],
              reason: `当前会话最近打开：${last.path}`,
            },
          ),
          extra: {
            intent: intent.kind,
            field: intent.field,
            file: last.path,
            lastOpened: last,
          },
        });
      }
      return await finishDeterministic({
        answer: last
          ? `当前会话没有“未完成”状态记录；最近打开的是：${last.path}。请说明要打开的文件或未完成任务。`
          : '当前会话没有打开记录，也没有可确定的“上次未完成”目标。请说明文件或任务。',
        verification: deterministicVerification(
          'session-recall',
          'partial',
          ['“未完成”状态尚未在当前会话中建模，不能猜测。'],
          {
            status: 'unknown',
            target: last?.path ?? null,
            evidenceFiles: [],
            reason: '无法确定“上次未完成”的目标。',
          },
        ),
        extra: { intent: intent.kind, field: intent.field, lastOpened: last },
      });
    }

    if (fileDiscovery && intent.kind === 'file-enumeration') {
      const files = fileDiscovery.inventory({ extensions: intent.extensions });
      const stats = fileDiscovery.inventoryStats({ extensions: intent.extensions });
      const answer = formatInventoryAnswer(files, {
        extensions: intent.extensions,
        countOnly: intent.countOnly,
        scope,
        stats,
      });
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'file-discovery',
        payload: {
          tool: 'FileDiscovery',
          args: { extensions: intent.extensions, countOnly: intent.countOnly },
          result: { count: files.length, stats, scope },
        },
      });
      return await finishDeterministic({
        answer,
        verification: deterministicVerification(
          'file-inventory',
          'verified',
          [`文件清单来自真实文件系统扫描，共 ${files.length} 个匹配文件。`],
        ),
        extra: { intent: intent.kind, fileCount: files.length, scope },
      });
    }

    if (fileDiscovery && intent.kind === 'file-search') {
      const files = fileDiscovery.inventory({ extensions: intent.extensions });
      const stats = fileDiscovery.inventoryStats({ extensions: intent.extensions });
      const descriptor = String(intent.descriptor ?? '')
        .replace(/(?:文档|文件)$/g, '')
        .trim();
      const terms = [...new Set([
        descriptor,
        ...extractPhrases(descriptor),
      ])].filter((term) => term.length >= 2 && !['文档', '文件'].includes(term));
      const readable = new Set(['.md', '.markdown', '.mdx', '.txt', '.log', '.json', '.jsonc', '.pdf']);
      const matches = [];
      const unsupported = [];
      const unreadableCandidates = [];
      for (const file of files.slice(0, 24)) {
        const pathMatched = terms.some((term) => file.path.toLowerCase().includes(term.toLowerCase()));
        let contentMatched = false;
        if (readable.has(file.ext) && knowledge?.readDocument) {
          try {
            const read = await knowledge.readDocument(file.path);
            const pages = Array.isArray(read?.pages) ? read.pages.map((page) => page.text).join('\n') : '';
            const content = String(read?.content ?? (read?.buffer ? Buffer.from(read.buffer).toString('utf8') : pages));
            contentMatched = terms.some((term) => content.toLowerCase().includes(term.toLowerCase()));
          } catch {
            // A single unreadable file must not fake a classification.
          }
        } else if (!readable.has(file.ext)) {
          unreadableCandidates.push(file);
          if (pathMatched) unsupported.push(file);
        }
        if (pathMatched || contentMatched) {
          matches.push({
            path: file.path,
            format: file.format,
            status: file.status,
            pathMatched,
            contentMatched,
          });
        }
      }
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'file-search',
        payload: {
          tool: 'FileDiscovery',
          args: { extensions: intent.extensions, descriptor, terms },
          result: {
            filesystem: stats.filesystem,
            inScope: stats.inScope,
            excluded: stats.excluded,
            matched: matches.map((item) => item.path),
            unsupported: unsupported.map((item) => item.path),
          },
          scope,
        },
      });
      const scopeText = formatScope(scope);
      const counts = `文件系统发现：${stats.filesystem}；Scope 允许：${stats.inScope}；Scope 排除：${stats.excluded}。`;
      pendingStore?.recordSearch?.(projectId, sessionId, {
        files: matches.map((item) => item.path),
        descriptor,
      });
      if (matches.length) {
        const answer = [
          scopeText,
          counts,
          `找到 ${matches.length} 个与“${descriptor}”匹配的文件：`,
          '',
          ...matches.map((item) => `- ${item.path}（${item.format}；${[
            item.pathMatched ? '文件名匹配' : null,
            item.contentMatched ? '内容匹配' : null,
          ].filter(Boolean).join('、')}）`),
          ...(unsupported.length
            ? ['', `另有 ${unsupported.length} 个候选格式暂不支持内容解析：${unsupported.map((item) => item.path).join('、')}`]
            : []),
        ].join('\n');
        return await finishDeterministic({
          answer,
          verification: deterministicVerification(
            'file-search',
            'verified',
            ['文件搜索来自真实文件系统，并由文件名或当前内容匹配。'],
          ),
          extra: { intent: intent.kind, files: matches.map((item) => item.path), scope },
        });
      }
      const answer = [
        scopeText,
        counts,
        `没有找到与“${descriptor}”匹配的文件。`,
        ...(unreadableCandidates.length
          ? [`其中 ${unreadableCandidates.length} 个候选格式暂不支持内容解析：${unreadableCandidates.map((item) => item.path).join('、')}`]
          : []),
      ].join('\n');
      return await finishDeterministic({
        answer,
        verification: deterministicVerification(
          'file-search',
          unreadableCandidates.length ? 'partial' : 'not_found',
          unreadableCandidates.length
            ? ['候选存在但格式不支持内容解析，不能判定。']
            : ['完整文件清单中没有名称或内容匹配。'],
        ),
        extra: { intent: intent.kind, files: [], scope },
      });
    }

    if (fileDiscovery && intent.kind === 'file-metadata') {
      const resolution = fileDiscovery.resolveCandidates(intent.fileName, { preferredPath: filePath });
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'file-metadata',
        payload: {
          tool: 'FileDiscovery',
          args: { target: intent.fileName, preferredPath: filePath },
          result: {
            status: resolution.status,
            resolution: resolution.resolution ?? null,
            candidates: resolution.candidates?.map((file) => file.path) ?? [],
            scope,
          },
        },
      });
      if (resolution.status === 'ambiguous') {
        const pendingDisambiguation = pendingStore && sessionId
          ? pendingStore.set({
            projectId,
            sessionId,
            intent: intent.kind,
            target: intent.fileName,
            candidates: resolution.inScopeCandidates ?? resolution.candidates,
            question,
          })
          : null;
        return await finishDeterministic({
          answer: formatAmbiguous(intent.fileName, resolution),
          verification: deterministicVerification(
            'file-resolution',
            'ambiguous',
            [`${resolution.candidateCount} 个可访问同名文件，未选择目标。`],
            {
              status: 'ambiguous',
              target: intent.fileName,
              evidenceFiles: [],
              reason: `存在 ${resolution.candidateCount} 个可访问同名文件，未读取任何目标。`,
            },
          ),
          extra: {
            intent: intent.kind,
            target: intent.fileName,
            candidates: (resolution.inScopeCandidates ?? resolution.candidates).map((file) => file.path),
            excludedCandidates: (resolution.excludedCandidates ?? []).map((file) => file.path),
            pendingDisambiguation,
            scope,
          },
        });
      }
      if (resolution.status === 'out_of_scope') {
        return await finishDeterministic({
          answer: formatOutOfScope(intent.fileName, resolution, scope),
          verification: deterministicVerification(
            'file-resolution',
            'out_of_scope',
            ['文件存在，但被 Scope 排除；未读取。'],
            {
              status: 'out_of_scope',
              target: intent.fileName,
              evidenceFiles: [],
              reason: '目标文件存在，但不在当前 Scope。',
            },
          ),
          extra: {
            intent: intent.kind,
            target: intent.fileName,
            candidates: (resolution.excludedCandidates ?? []).map((file) => file.path),
            scope,
          },
        });
      }
      if (resolution.status === 'scan_incomplete') {
        return await finishDeterministic({
          answer: formatScanIncomplete(intent.fileName, resolution, scope),
          verification: deterministicVerification(
            'file-resolution',
            'scan_incomplete',
            ['文件扫描不完整，不能确认目标是否存在。'],
            {
              status: 'unknown',
              target: intent.fileName,
              evidenceFiles: [],
              reason: '扫描不完整。',
            },
          ),
          extra: { intent: intent.kind, target: intent.fileName, scope },
        });
      }
      if (resolution.status === 'access_denied') {
        return await finishDeterministic({
          answer: `${formatScope(scope)}\n\n拒绝访问：${intent.fileName} 超出授权 Workspace。`,
          verification: deterministicVerification(
            'file-resolution',
            'access_denied',
            [resolution.reason],
            {
              status: 'invalid',
              target: intent.fileName,
              evidenceFiles: [],
              reason: resolution.reason,
            },
          ),
          extra: { intent: intent.kind, target: intent.fileName, scope },
        });
      }
      searched.resolution = resolution.resolution ?? null;
      const file = resolution.file;
      if (file) searched.target = file.path;
      if (resolution.scopeExtended) searched.scopeExtended = true;
      if (!file) {
        return await finishDeterministic({
          answer: `${formatScope(scope)}\n\n文件不存在：${intent.fileName}`,
          verification: deterministicVerification(
            'file-metadata',
            'not_found',
            [`文件系统中没有找到 ${intent.fileName}。`],
            {
              status: 'invalid',
              target: intent.fileName,
              evidenceFiles: [],
              reason: `目标文件不存在：${intent.fileName}`,
            },
          ),
          extra: { intent: intent.kind, file: null, scope },
        });
      }
      const status = !file.exists
        ? 'not_found'
        : file.status === 'CURRENT' ? 'verified' : 'partial';
      return await finishDeterministic({
        answer: formatFileMetadata(file, scope),
        verification: deterministicVerification(
          'file-metadata',
          status,
          [file.reason],
          {
            status: 'valid',
            target: file.path,
            evidenceFiles: [file.path],
            reason: `元数据来自目标文件：${file.path}`,
          },
        ),
        extra: { intent: intent.kind, file: file.path, scope },
      });
    }

    if (fileDiscovery && intent.kind === 'file-open') {
      const finishOpenFile = async (file) => {
        recordLoopEvent(db, {
          projectId,
          runId,
          step: ordinal,
          from: 'route',
          to: 'tool',
          reason: 'file-open',
          payload: {
            tool: 'FileDiscovery',
            args: { target: file.path },
            result: { status: file.exists ? 'found' : 'missing', path: file.path },
            scope,
          },
        });
        if (!file.exists) {
          return await finishDeterministic({
            answer: `文件已删除：${file.path}。`,
            verification: deterministicVerification('file-open', 'not_found', [file.reason], {
              status: 'invalid', target: file.path, evidenceFiles: [], reason: file.reason,
            }),
            extra: { intent: intent.kind, file: file.path, scope },
          });
        }
        const unsupported = Boolean(unsupportedOfficeBinary(file.path));
        const unknownZip = !unsupported
          && !['.docx', '.xlsx', '.pptx'].includes(String(file.ext).toLowerCase())
          && hasZipHeader(file.absolutePath);
        if (unsupported || unknownZip) {
          return await finishDeterministic({
            answer: `已定位 ${file.path}，但当前不支持打开 ${file.format} 格式（UNSUPPORTED_FORMAT）。`,
            verification: deterministicVerification('file-open', 'partial', [`UNSUPPORTED_FORMAT：${file.format}`], {
              status: 'valid', target: file.path, evidenceFiles: [], reason: '目标已定位，但格式不支持打开。',
            }),
            extra: { intent: intent.kind, file: file.path, scope },
          });
        }
        pendingStore?.recordOpen?.(projectId, sessionId, {
          path: file.path,
          format: file.format,
          via: 'file-open',
        });
        return await finishDeterministic({
          answer: `已定位文件：\n\n${formatFileMetadata(file, scope)}`,
          verification: deterministicVerification('file-open', 'verified', ['文件已在当前 Scope 内定位。'], {
            status: 'valid', target: file.path, evidenceFiles: [file.path], reason: `已定位 ${file.path}`,
          }),
          extra: {
            intent: intent.kind,
            file: file.path,
            target: file.path,
            action: { type: 'open-file', path: file.path, format: file.format },
            scope,
          },
        });
      };

      if (intent.bare) {
        const last = pendingStore && sessionId
          ? pendingStore.lastSearch(projectId, sessionId)
          : null;
        if (!last || !last.files.length) {
          return await finishDeterministic({
            answer: '没有可打开的上一次文件搜索结果，请先说明要查找或打开的文件。',
            verification: deterministicVerification('file-open', 'not_found', ['当前会话没有可用的文件搜索结果。'], {
              status: 'invalid', target: null, evidenceFiles: [], reason: '没有可用的文件搜索结果。',
            }),
            extra: { intent: intent.kind, target: null, scope },
          });
        }
        const resolvedFiles = [];
        for (const filePath of last.files) {
          const resolved = fileDiscovery.resolveCandidates(filePath, { allowScopeExtension: false });
          if (resolved.status === 'found' && resolved.file?.exists) resolvedFiles.push(resolved.file);
        }
        if (resolvedFiles.length === 1) {
          return await finishOpenFile(resolvedFiles[0]);
        }
        if (resolvedFiles.length > 1) {
          const pendingDisambiguation = pendingStore && sessionId
            ? pendingStore.set({
              projectId,
              sessionId,
              intent: 'file-open',
              target: last.descriptor || 'last-search',
              candidates: resolvedFiles,
              question,
            })
            : null;
          return await finishDeterministic({
            answer: formatAmbiguous(last.descriptor || '上一次文件搜索结果', {
              inScopeCandidates: resolvedFiles,
              excludedCandidates: [],
            }),
            verification: deterministicVerification(
              'file-open',
              'ambiguous',
              ['上一次搜索命中多个文件，未打开。'],
              {
                status: 'ambiguous',
                target: last.descriptor || null,
                evidenceFiles: [],
                reason: '上一次搜索命中多个文件。',
              },
            ),
            extra: {
              intent: intent.kind,
              target: last.descriptor || null,
              candidates: resolvedFiles.map((file) => file.path),
              pendingDisambiguation,
              scope,
            },
          });
        }
        return await finishDeterministic({
          answer: '上一次文件搜索结果中的文件已不可用，请重新查找。',
          verification: deterministicVerification('file-open', 'not_found', ['上一次搜索结果已失效。'], {
            status: 'invalid', target: null, evidenceFiles: [], reason: '上一次搜索结果已失效。',
          }),
          extra: { intent: intent.kind, target: null, scope },
        });
      }

      const attempts = [];
      const seenTargets = new Set();
      const addAttempt = (label, target) => {
        const normalized = String(target ?? '').trim();
        if (!normalized) return;
        const key = normalized.toLowerCase();
        if (seenTargets.has(key)) return;
        seenTargets.add(key);
        attempts.push({
          label,
          target: normalized,
          resolution: fileDiscovery.resolveCandidates(normalized),
        });
      };
      // The action interpretation is the default: "打开t.md" means open t.md.
      // A literal file named 打开t.md is only used when the action target does
      // not resolve at all. Users can still address it explicitly by path.
      if (intent.actionTarget) addAttempt('action-target', intent.actionTarget);
      if (intent.exactTarget) addAttempt('literal-filename', intent.exactTarget);

      const actionAttempt = attempts.find((attempt) => attempt.label === 'action-target') ?? null;
      const literalAttempt = attempts.find((attempt) => attempt.label === 'literal-filename') ?? null;
      const chosenAttempt = actionAttempt && actionAttempt.resolution.status !== 'not_found'
        ? actionAttempt
        : (literalAttempt ?? actionAttempt ?? null);
      const foundFiles = chosenAttempt?.resolution.status === 'found' && chosenAttempt.resolution.file
        ? [{ ...chosenAttempt, file: chosenAttempt.resolution.file }]
        : [];

      if (foundFiles.length > 1) {
        const candidates = foundFiles.map((item) => item.file).sort(compareByPathLength);
        const pendingDisambiguation = pendingStore && sessionId
          ? pendingStore.set({
            projectId,
            sessionId,
            intent: 'file-open',
            target: intent.fileName,
            candidates,
            question,
          })
          : null;
        return await finishDeterministic({
          answer: formatAmbiguous(intent.fileName, {
            inScopeCandidates: candidates,
            excludedCandidates: [],
          }),
          verification: deterministicVerification(
            'file-open',
            'ambiguous',
            ['字面文件名与“动作+文件名”指向不同文件，未打开。'],
            {
              status: 'ambiguous',
              target: intent.fileName,
              evidenceFiles: [],
              reason: '存在字面文件与动作目标两个不同文件。',
            },
          ),
          extra: {
            intent: intent.kind,
            target: intent.fileName,
            candidates: candidates.map((file) => file.path),
            pendingDisambiguation,
            scope,
          },
        });
      }

      if (foundFiles.length === 1) {
        return await finishOpenFile(foundFiles[0].file);
      }

      const preferred = chosenAttempt;
      if (!preferred) {
        return await finishDeterministic({
          answer: `文件不存在：${intent.fileName}`,
          verification: deterministicVerification('file-open', 'not_found', ['没有可解析的目标。'], {
            status: 'invalid', target: intent.fileName, evidenceFiles: [], reason: '没有可解析的目标。',
          }),
          extra: { intent: intent.kind, target: intent.fileName, scope },
        });
      }
      if (preferred.resolution.status === 'ambiguous') {
        const pendingDisambiguation = pendingStore && sessionId
          ? pendingStore.set({
            projectId,
            sessionId,
            intent: 'file-open',
            target: preferred.target,
            candidates: preferred.resolution.inScopeCandidates,
            question,
          })
          : null;
        return await finishDeterministic({
          answer: formatAmbiguous(preferred.target, preferred.resolution),
          verification: deterministicVerification(
            'file-open',
            'ambiguous',
            ['多个同名文件，未打开。'],
            {
              status: 'ambiguous',
              target: preferred.target,
              evidenceFiles: [],
              reason: '多个可访问同名文件。',
            },
          ),
          extra: {
            intent: intent.kind,
            target: preferred.target,
            candidates: preferred.resolution.inScopeCandidates.map((file) => file.path),
            pendingDisambiguation,
            scope,
          },
        });
      }
      if (preferred.resolution.status === 'out_of_scope') {
        return await finishDeterministic({
          answer: formatOutOfScope(preferred.target, preferred.resolution, scope),
          verification: deterministicVerification('file-open', 'out_of_scope', ['文件存在但不在 Scope。'], {
            status: 'out_of_scope', target: preferred.target, evidenceFiles: [], reason: '文件存在但不在 Scope。',
          }),
          extra: { intent: intent.kind, target: preferred.target, scope },
        });
      }
      if (preferred.resolution.status === 'scan_incomplete') {
        return await finishDeterministic({
          answer: formatScanIncomplete(preferred.target, preferred.resolution, scope),
          verification: deterministicVerification('file-open', 'scan_incomplete', ['扫描不完整。'], {
            status: 'unknown', target: preferred.target, evidenceFiles: [], reason: '扫描不完整。',
          }),
          extra: { intent: intent.kind, target: preferred.target, scope },
        });
      }
      return await finishDeterministic({
        answer: `${formatScope(scope)}\n\n文件不存在：${preferred.target}`,
        verification: deterministicVerification('file-open', 'not_found', ['文件不存在。'], {
          status: 'invalid', target: preferred.target, evidenceFiles: [], reason: '文件不存在。',
        }),
        extra: { intent: intent.kind, target: preferred.target, scope },
      });
    }

    if (fileDiscovery && intent.kind === 'file-content') {
      const resolution = fileDiscovery.resolveCandidates(intent.fileName, { preferredPath: filePath });
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'file-content',
        payload: {
          tool: 'FileDiscovery',
          args: { target: intent.fileName, preferredPath: filePath },
          result: {
            status: resolution.status,
            resolution: resolution.resolution ?? null,
            candidates: resolution.candidates?.map((file) => file.path) ?? [],
            scope,
          },
        },
      });
      if (resolution.status === 'ambiguous') {
        const pendingDisambiguation = pendingStore && sessionId
          ? pendingStore.set({
            projectId,
            sessionId,
            intent: intent.kind,
            target: intent.fileName,
            candidates: resolution.inScopeCandidates ?? resolution.candidates,
            question,
          })
          : null;
        return await finishDeterministic({
          answer: formatAmbiguous(intent.fileName, resolution),
          verification: deterministicVerification(
            'file-resolution',
            'ambiguous',
            [`${resolution.candidateCount} 个可访问同名文件，未读取任何目标。`],
            {
              status: 'ambiguous',
              target: intent.fileName,
              evidenceFiles: [],
              reason: `存在 ${resolution.candidateCount} 个可访问同名文件，未读取任何目标。`,
            },
          ),
          extra: {
            intent: intent.kind,
            target: intent.fileName,
            candidates: (resolution.inScopeCandidates ?? resolution.candidates).map((file) => file.path),
            excludedCandidates: (resolution.excludedCandidates ?? []).map((file) => file.path),
            pendingDisambiguation,
            scope,
          },
        });
      }
      if (resolution.status === 'out_of_scope') {
        return await finishDeterministic({
          answer: formatOutOfScope(intent.fileName, resolution, scope),
          verification: deterministicVerification(
            'file-resolution',
            'out_of_scope',
            ['文件存在，但被 Scope 排除；未读取。'],
            {
              status: 'out_of_scope',
              target: intent.fileName,
              evidenceFiles: [],
              reason: '目标文件存在，但不在当前 Scope。',
            },
          ),
          extra: {
            intent: intent.kind,
            target: intent.fileName,
            candidates: (resolution.excludedCandidates ?? []).map((file) => file.path),
            scope,
          },
        });
      }
      if (resolution.status === 'scan_incomplete') {
        return await finishDeterministic({
          answer: formatScanIncomplete(intent.fileName, resolution, scope),
          verification: deterministicVerification(
            'file-resolution',
            'scan_incomplete',
            ['文件扫描不完整，不能确认目标是否存在。'],
            {
              status: 'unknown',
              target: intent.fileName,
              evidenceFiles: [],
              reason: '扫描不完整。',
            },
          ),
          extra: { intent: intent.kind, target: intent.fileName, scope },
        });
      }
      if (resolution.status === 'access_denied') {
        return await finishDeterministic({
          answer: `${formatScope(scope)}\n\n拒绝访问：${intent.fileName} 超出授权 Workspace。`,
          verification: deterministicVerification(
            'file-resolution',
            'access_denied',
            [resolution.reason],
            {
              status: 'invalid',
              target: intent.fileName,
              evidenceFiles: [],
              reason: resolution.reason,
            },
          ),
          extra: { intent: intent.kind, target: intent.fileName, scope },
        });
      }
      searched.resolution = resolution.resolution ?? null;
      const file = resolution.file;
      if (file) searched.target = file.path;
      if (resolution.scopeExtended) searched.scopeExtended = true;
      if (!file || !file.exists) {
        return await finishDeterministic({
          answer: file
            ? `文件已删除：${file.path}。索引中的旧内容不能作为当前证据。`
            : `${formatScope(scope)}\n\n文件不存在：${intent.fileName}`,
          verification: deterministicVerification(
            'file-content',
            'not_found',
            [file?.reason ?? `文件系统中没有找到 ${intent.fileName}。`],
            {
              status: 'invalid',
              target: intent.fileName,
              evidenceFiles: [],
              reason: file ? `目标文件已删除：${file.path}` : `目标文件不存在：${intent.fileName}`,
            },
          ),
          extra: { intent: intent.kind, file: file?.path ?? null, scope },
        });
      }
      const unsupported = Boolean(unsupportedOfficeBinary(file.path));
      if (unsupported) {
        return await finishDeterministic({
          answer: `已发现 ${file.path}，但当前不支持解析 ${file.format} 格式（UNSUPPORTED_FORMAT）。文件存在，不代表没有内容；请先转换为可读取格式或等待格式支持。`,
          verification: deterministicVerification(
            'file-content',
            'partial',
            [`UNSUPPORTED_FORMAT：${file.format}`],
            {
              status: 'valid',
              target: file.path,
              evidenceFiles: [],
              reason: `目标文件已解析：${file.path}；格式暂不支持读取。`,
            },
          ),
          extra: { intent: intent.kind, file: file.path, unsupportedFormat: file.ext },
        });
      }
      if (!knowledge?.readDocument) {
        return await finishDeterministic({
          answer: `已发现 ${file.path}，但当前没有可用的直接读取通道。`,
          verification: deterministicVerification('file-content', 'partial', ['NO_DIRECT_READ']),
          extra: { intent: intent.kind, file: file.path },
        });
      }
      let read;
      try {
        read = await knowledge.readDocument(file.path);
      } catch (err) {
        return await finishDeterministic({
          answer: `已发现 ${file.path}，但直接读取失败：${err.message}`,
          verification: deterministicVerification('file-content', 'partial', [err.message]),
          extra: { intent: intent.kind, file: file.path },
        });
      }
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'direct-read',
        payload: {
          tool: 'DirectRead',
          target: file.path,
          result: {
            status: 'ok',
            bytes: read?.size ?? null,
            pages: Array.isArray(read?.pages) ? read.pages.length : null,
          },
          scope,
        },
      });
      let direct;
      if (String(file.ext).toLowerCase() === '.docx') {
        let parsed;
        try {
          parsed = parseDocx(read.buffer);
        } catch (error) {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但 DOCX 解析失败：${error.message}`,
            verification: deterministicVerification('file-content', 'partial', [error.message]),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        if (parsed.status === 'unsupported') {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但没有可读取的 DOCX 正文。`,
            verification: deterministicVerification(
              'file-content',
              'partial',
              parsed.warnings.length ? parsed.warnings : ['DOCX 没有可索引正文。'],
            ),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        evidence = docxEvidence(parsed, file, question);
        if (!evidence.length) {
          return await finishDeterministic({
            answer: `文件 ${file.path} 存在，但没有可读取的 DOCX 正文。`,
            verification: deterministicVerification('file-content', 'partial', parsed.warnings),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        direct = evidence[0];
      } else if (String(file.ext).toLowerCase() === '.xlsx') {
        let parsed;
        try {
          parsed = parseXlsx(read.buffer);
        } catch (error) {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但 XLSX 解析失败：${error.message}`,
            verification: deterministicVerification('file-content', 'partial', [error.message]),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        if (parsed.status === 'unsupported') {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但没有可读取的 XLSX 单元格。`,
            verification: deterministicVerification(
              'file-content',
              'partial',
              parsed.warnings.length ? parsed.warnings : ['XLSX 没有可索引单元格。'],
            ),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        evidence = xlsxEvidence(parsed, file, question);
        if (!evidence.length) {
          return await finishDeterministic({
            answer: `文件 ${file.path} 存在，但没有可读取的 XLSX 单元格。`,
            verification: deterministicVerification('file-content', 'partial', parsed.warnings),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        const dependencyResult = await addXlsxFormulaEvidence({
          evidence,
          parsedByFile: new Map([[file.path, parsed]]),
        });
        evidence = dependencyResult.evidence;
        if (dependencyResult.records.length) {
          const traceOutput = {
            trigger: 'direct-read',
            sources: dependencyResult.records,
            addedEvidenceIds: dependencyResult.records.flatMap((record) => record.addedEvidenceIds),
            warnings: [...new Set(dependencyResult.records.flatMap((record) => record.warnings))],
          };
          await step(
            'xlsx_formula_dependencies',
            { trigger: 'direct-read', sourceEvidenceIds: dependencyResult.records.map((record) => record.sourceEvidenceId) },
            () => traceOutput,
          );
        }
        direct = evidence[0];
      } else if (String(file.ext).toLowerCase() === '.pptx') {
        let parsed;
        try {
          parsed = parsePptx(read.buffer);
        } catch (error) {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但 PPTX 解析失败：${error.message}`,
            verification: deterministicVerification('file-content', 'partial', [error.message]),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        if (parsed.status === 'unsupported') {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但没有可读取的 PPTX 文本。`,
            verification: deterministicVerification(
              'file-content',
              'partial',
              parsed.warnings.length ? parsed.warnings : ['PPTX 没有可索引文本。'],
            ),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        evidence = pptxEvidence(parsed, file, question);
        if (!evidence.length) {
          return await finishDeterministic({
            answer: `文件 ${file.path} 存在，但没有可读取的 PPTX 文本。`,
            verification: deterministicVerification('file-content', 'partial', parsed.warnings),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        direct = evidence[0];
      } else if (String(file.ext).toLowerCase() === '.doc') {
        let parsed;
        try {
          parsed = await parseLegacyDoc(read.buffer);
        } catch (error) {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但 DOC 解析失败：${error.message}`,
            verification: deterministicVerification('file-content', 'partial', [error.message]),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        direct = directEvidence(
          { buffer: Buffer.from(parsed.text, 'utf8') },
          file,
          question,
        );
        direct.kind = 'doc';
        evidence = [direct];
      } else {
        if (looksLikeZip(read?.buffer)) {
          return await finishDeterministic({
            answer: `已发现 ${file.path}，但这是未支持的 ZIP/Office 二进制容器；不会按 UTF-8 文本读取。`,
            verification: deterministicVerification('file-content', 'partial', ['UNSUPPORTED_BINARY']),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        direct = directEvidence(read, file, question);
        if (!direct.content.trim()) {
          return await finishDeterministic({
            answer: `文件 ${file.path} 存在，但内容为空。`,
            verification: deterministicVerification('file-content', 'verified', ['文件内容为空。']),
            extra: { intent: intent.kind, file: file.path },
          });
        }
        evidence = [direct];
      }
      targetFile = file.path;
      sourceValidity = {
        status: 'valid',
        checked: [{
          file: file.path,
          status: 'CURRENT',
          source: 'filesystem',
          reason: '问答前直接读取当前文件，未使用旧 Chunk。',
        }],
        invalid: [],
      };
      await step('retrieve', {
        intent: 'file-content', file: file.path, source: 'filesystem',
      }, () => evidence);
      runTaint = 'mixed';
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'retrieve',
        to: 'generate',
        reason: 'file-content-direct-read',
        budgetUsed: ordinal,
        budgetLimit: maxSteps,
        payload: { evidence: evidence.length, file: file.path },
      });
    } else {
      const expansion = expandCodeQuery(question);
      searched.originalQuery = question;
      searched.retrievalQuery = expansion.expandedQuery;
      searched.expansion = {
        expanded: expansion.expanded,
        terms: expansion.terms,
        concepts: expansion.concepts,
      };
      evidence = await step(
        'retrieve',
        {
          question,
          retrievalQuery: expansion.expandedQuery,
          expandedTerms: expansion.terms,
          limit,
          filePath,
          scope: scopeLabel,
          keywords: searched.keywords,
        },
        () => (knowledge
          ? (knowledge.searchAsync
            ? knowledge.searchAsync({
              query: expansion.expandedQuery, limit, filePath, collectionIds: collections,
            })
            : knowledge.search({
              query: expansion.expandedQuery, limit, filePath, collectionIds: collections,
            }))
          : search(db, {
            query: expansion.expandedQuery, projectId, limit, filePath,
          })),
      );

      const searchForPlan = async (query, limit) => {
        if (knowledge) {
          return knowledge.searchAsync
            ? knowledge.searchAsync({ query, limit, filePath, collectionIds: collections })
            : knowledge.search({ query, limit, filePath, collectionIds: collections });
        }
        return search(db, { query, projectId, limit, filePath });
      };
      const planned = await applyCrossFilePlan({
        question,
        evidence,
        search: searchForPlan,
      });
      evidence = planned.evidence;
      crossFilePlan = planned.plan;
      if (crossFilePlan) {
        const traceOutput = {
          themes: planned.records,
          addedEvidenceIds: planned.records.flatMap((record) => record.addedEvidenceIds),
          warnings: [...new Set(planned.records.flatMap((record) => record.warnings))],
          plan: crossFilePlan.themes.map((theme) => ({
            key: theme.key,
            label: theme.label,
            requiredSources: theme.requiredSources,
            queries: theme.queries,
          })),
        };
        await step(
          'cross_file_evidence_plan',
          { question, themes: crossFilePlan.themes.map((theme) => theme.key) },
          () => traceOutput,
        );
      }

      if (fileDiscovery && (!collections || !collections.length || collections.includes(projectId))) {
        const checked = [];
        const invalid = [];
        const kept = [];
        for (const item of evidence) {
          const status = fileDiscovery.get(item.file);
          const sourceStatus = status?.status ?? 'UNKNOWN';
          checked.push({
            file: item.file,
            status: sourceStatus,
            reason: status?.reason ?? '无法确认文件当前状态',
          });
          if (sourceStatus === 'CURRENT') {
            kept.push(item);
          } else {
            invalid.push({ file: item.file, status: sourceStatus });
          }
        }
        sourceValidity = {
          status: invalid.length ? 'invalid' : 'valid',
          checked,
          invalid,
        };
        searched.excludedInvalidSources = invalid;
        evidence = kept;
      }
    }

    // Change-impact questions get a static reachability pass over the same
    // code-relation tables, then its evidence is merged ahead of normal hits.
    let impact = null;
    if (isImpactQuestion(question)) {
      try {
        impact = analyzeImpact(db, {
          projectId, question, collectionIds: collections,
        });
      } catch {
        impact = null;
      }
      if (impact?.evidence?.length) {
        evidence = mergeImpactEvidence(impact.evidence, evidence);
      } else {
        impact = null;
      }
    }

    if (searched.intent === 'knowledge' && evidence.some((item) => (
      String(item.file ?? '').toLowerCase().endsWith('.xlsx')
      && /公式/.test(String(item.content ?? ''))
    ))) {
      const dependencyResult = await addXlsxFormulaEvidence({ evidence, knowledge });
      evidence = dependencyResult.evidence;
      if (dependencyResult.records.length) {
        const traceOutput = {
          trigger: 'retrieval',
          sources: dependencyResult.records,
          addedEvidenceIds: dependencyResult.records.flatMap((record) => record.addedEvidenceIds),
          warnings: [...new Set(dependencyResult.records.flatMap((record) => record.warnings))],
        };
        await step(
          'xlsx_formula_dependencies',
          { trigger: 'retrieval', sourceEvidenceIds: dependencyResult.records.map((record) => record.sourceEvidenceId) },
          () => traceOutput,
        );
      }
    }

    runTaint = evidence.some((item) => item.provenance?.trust === 'untrusted-content')
      ? 'mixed'
      : 'trusted';
    if (searched.intent === 'knowledge') {
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'route',
        to: 'tool',
        reason: 'rag-retrieval',
        payload: {
          tool: 'RAG',
          args: { question, limit, filePath, collections },
          result: {
            evidenceCount: evidence.length,
            files: evidence.map((item) => item.file),
          },
          scope,
        },
      });
    }
    recordLoopEvent(db, {
      projectId,
      runId,
      step: ordinal,
      from: 'retrieve',
      to: 'generate',
      reason: 'query-short-circuit',
      budgetUsed: ordinal,
      budgetLimit: maxSteps,
      payload: { evidence: evidence.length, intent: searched.intent },
    });

    if (!evidence.length) {
      const invalid = sourceValidity?.invalid ?? [];
      const keywordText = searched.keywords.length
        ? searched.keywords.join('、')
        : '（无可检索词）';
      const answer = invalid.length
        ? `未找到可用证据：检索命中的 ${invalid.length} 个文件已修改或删除，旧索引不能作为当前事实。${invalid.map((item) => `${item.file}（${item.status}）`).join('、')}。`
        : `未找到：在「${scopeLabel}」中没有检索到与“${question}”匹配的资料。检索词：${keywordText}。`;
      const verification = verifyAnswer({
        answer, evidence: [], citations: [], question, target: targetFile, sourceValidity,
      });
      await step('verify', { evidenceCount: 0, searched }, () => verification);
      const claims = extractClaims({ answer, citations: [], verification });
      finishWithEvent({
        status: 'not_found',
        answer,
        verification,
        claims,
        payload: {
          runId, status: 'not_found', citations: 0, taint: runTaint,
        },
      });
      return {
        runId,
        answer,
        citations: [],
        verification,
        claims,
        claimSummary: claimSummary(claims),
        assumption,
        evidence: [],
        searched,
        memories: [],
        stepCount: ordinal,
        intent: searched.intent,
        scope: searched.workspaceScope ?? null,
        target: targetFile ?? searched.target ?? null,
        runtimeMetadata,
      };
    }

    if (fileDiscovery && evidence.length && searched.intent === 'knowledge') {
      const support = assessAnswerSupport({
        question,
        evidence,
        citations: evidence.map((item) => ({
          evidenceId: item.evidenceId,
          chunkId: item.chunkId,
        })),
      });
      if (
        support.status === 'unsupported'
        && (support.requiredIdentifier || support.requiredFile)
      ) {
        const required = support.requiredIdentifier || support.requiredFile;
        const answer = `未找到支持该问题的有效证据：检索结果不包含 ${required}。相关文件可能已修改、删除，或该内容尚未建立索引。`;
        const verification = {
          status: 'not_found',
          kind: 'answer-support',
          reasons: [support.reason],
          citations: [],
          supportedCount: 0,
          dimensions: {
            sourceValidity: sourceValidity ?? {
              status: 'unknown', checked: [], invalid: [], reason: '未执行来源检查。',
            },
            citationIntegrity: {
              status: 'not_applicable', supportedCount: 0, total: 0,
            },
            answerSupport: support,
          },
        };
        return await finishDeterministic({
          answer,
          verification,
          evidence: [],
          extra: { intent: searched.intent, required },
        });
      }
    }

    let memories = [];
    if (memoryService) {
      try {
        memories = memoryService.retrieve(question, { limit: 6 });
      } catch {
        memories = [];
      }
    }

    const prompt = await step(
      'prompt',
      {
        evidenceIds: evidence.map((item) => item.evidenceId),
        memoryIds: memories.map((memory) => memory.id),
        historyTurns: history.length,
      },
      () => contextManager.assemble({
        question: answerQuestion,
        evidence,
        memories,
        experiences,
        rules: systemRules,
        history,
        scope: scopeLabel,
        impactAnalysis: impact ? formatImpactForPrompt(impact, evidence) : null,
      }),
    );

    const generated = await step(
      'generate',
      { model, evidenceCount: evidence.length, stream },
      async () => {
        if (stream && typeof provider.generateStream === 'function') {
          let text = '';
          let usage = null;
          for await (const chunk of provider.generateStream({
            question: answerQuestion, evidence, model, prompt, signal,
          })) {
            const delta = typeof chunk === 'string' ? chunk : chunk?.delta;
            if (delta) {
              text += delta;
              onToken?.(delta);
            }
            if (chunk?.usage) usage = chunk.usage;
          }
          return { text, usage };
        }
        return provider.generate({ question: answerQuestion, evidence, model, prompt });
      },
    );

    recordLoopEvent(db, {
      projectId,
      runId,
      step: ordinal,
      from: 'generate',
      to: 'verify',
      reason: 'citation-verification',
      budgetUsed: ordinal,
      budgetLimit: maxSteps,
    });
    const expanded = expandEvidenceMarkers(generated.text, evidence);
    const verification = await step(
      'verify',
      { citations: expanded.citations.length, unresolved: expanded.unresolved },
      () => verifyAnswer({
        answer: expanded.answer,
        evidence,
        citations: expanded.citations,
        unresolved: expanded.unresolved,
        question: supportQuestion,
        target: targetFile,
        sourceValidity,
        taskPlan: crossFilePlan,
      }),
    );

    for (const citation of verification.citations) {
      addCitation(db, { runId, citation });
    }

    const claims = extractClaims({
      answer: expanded.answer,
      citations: verification.citations,
      verification,
    });
    const extractedMemories = memoryService
      ? extractMemories({
        memoryService,
        question,
        answer: expanded.answer,
        citations: verification.citations,
        taint: runTaint,
        runId,
      })
      : [];
    recordLoopEvent(db, {
      projectId,
      runId,
      step: ordinal,
      from: 'verify',
      to: verification.status === 'verified' ? 'done' : 'partial',
      reason: `verification:${verification.status}`,
      budgetUsed: ordinal,
      budgetLimit: maxSteps,
      payload: { citations: verification.citations.length },
    });
    const status = runStatusFor(verification);
    finishWithEvent({
      status,
      answer: expanded.answer,
      verification,
      claims,
      payload: {
        runId, status, citations: verification.citations.length, taint: runTaint,
      },
    });

    return {
      runId,
      answer: expanded.answer,
      citations: verification.citations,
      verification,
      claims,
      claimSummary: claimSummary(claims),
      assumption,
      extractedMemories,
      evidence: publicEvidence(evidence),
      usage: generated.usage ?? null,
      searched,
      collections,
      intent: searched.intent,
      scope: searched.workspaceScope ?? null,
      target: targetFile ?? searched.target ?? null,
      pendingDisambiguation: null,
      action: null,
      runtimeMetadata,
      impact: publicImpact(impact),
      experiences: prompt.experiences ?? [],
      experienceIds: prompt.experienceIds ?? [],
      memories: memories.map((memory) => ({
        id: memory.id,
        type: memory.type,
        content: memory.content,
        confidence: memory.confidence,
        scope: memory.scope,
      })),
      stepCount: ordinal,
    };
  } catch (err) {
    if (err.name === 'BudgetExceeded' || err.code === 'BUDGET_EXCEEDED') {
      recordLoopEvent(db, {
        projectId,
        runId,
        step: ordinal,
        from: 'running',
        to: 'partial',
        reason: err.message,
        budgetUsed: ordinal,
        budgetLimit: maxSteps,
      });
      const verification = { status: 'partial', reasons: [err.message] };
      const claims = [];
      finishWithEvent({
        status: 'partial',
        answer: null,
        verification,
        claims,
        payload: { runId, status: 'partial', citations: 0, taint: runTaint },
      });
      return {
        runId,
        answer: '',
        citations: [],
        verification,
        claims,
        claimSummary: claimSummary(claims),
        assumption,
        evidence: [],
        searched,
        memories: [],
        partial: true,
        stepCount: ordinal,
      };
    }
    const aborted = err.name === 'AbortError' || /abort/i.test(err.message);
    const status = aborted ? 'cancelled' : 'error';
    finishWithEvent({
      status,
      answer: null,
      verification: { status: 'failed', reasons: [err.message] },
      payload: {
        runId, status, error: err.message, taint: runTaint,
      },
    });
    throw err;
  }
}

export function askStream(options) {
  return ask({ ...options, stream: true });
}
