import { expandEvidenceMarkers } from './citations.js';
import { claimSummary, extractClaims } from './claims.js';
import { BudgetExceededError, recordLoopEvent } from './loop.js';
import { extractMemories } from './memory-extraction.js';
import { createDefaultContextManager } from './context-manager.js';
import { MessageBus } from './message-bus.js';
import { enqueueOutboxEvent, withTransaction } from './outbox.js';
import { search } from './retrieval.js';
import { extractPhrases } from './text.js';
import {
  addCitation,
  addStep,
  createRun,
  finishRun,
} from './trace.js';
import { verifyAnswer } from './verifier.js';

function publicEvidence(evidence) {
  return evidence.map((item) => ({
    evidenceId: item.evidenceId,
    chunkId: item.chunkId,
    file: item.file,
    locator: item.locator,
    page: item.page,
    startLine: item.startLine,
    endLine: item.endLine,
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
  }));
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
    case 'partial': return 'partial';
    default: return 'failed';
  }
}

function searchKeywords(question, provided) {
  if (Array.isArray(provided) && provided.length) return provided.slice(0, 12);
  return extractPhrases(question).slice(0, 8);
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
  knowledge = null,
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

  try {
    const evidence = await step(
      'retrieve',
      { question, limit, filePath, scope: scopeLabel, keywords: searched.keywords },
      () => (knowledge
        ? (knowledge.searchAsync
          ? knowledge.searchAsync({ query: question, limit, filePath, collectionIds: collections })
          : knowledge.search({ query: question, limit, filePath, collectionIds: collections }))
        : search(db, { query: question, projectId, limit, filePath })),
    );

    runTaint = evidence.some((item) => item.provenance?.trust === 'untrusted-content')
      ? 'mixed'
      : 'trusted';
    recordLoopEvent(db, {
      projectId,
      runId,
      step: ordinal,
      from: 'retrieve',
      to: 'generate',
      reason: 'query-short-circuit',
      budgetUsed: ordinal,
      budgetLimit: maxSteps,
      payload: { evidence: evidence.length },
    });

    if (!evidence.length) {
      const keywordText = searched.keywords.length
        ? searched.keywords.join('、')
        : '（无可检索词）';
      const answer = `未找到：在「${scopeLabel}」中没有检索到与“${question}”匹配的资料。检索词：${keywordText}。`;
      const verification = verifyAnswer({ answer, evidence: [], citations: [] });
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
      };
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
        question,
        evidence,
        memories,
        rules: systemRules,
        history,
        scope: scopeLabel,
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
            question, evidence, model, prompt, signal,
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
        return provider.generate({ question, evidence, model, prompt });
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
