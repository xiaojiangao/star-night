import { randomUUID } from 'node:crypto';

import { expandEvidenceMarkers } from './citations.js';
import { enqueueOutboxEvent, withTransaction } from './outbox.js';
import {
  addCitation,
  addStep,
  finishRun,
  getRun,
  getTrace,
  reopenRun,
} from './trace.js';
import { verifyAnswer } from './verifier.js';

function statusFor(verification) {
  switch (verification.status) {
    case 'verified': return 'completed';
    case 'not_found': return 'not_found';
    case 'partial': return 'partial';
    default: return 'failed';
  }
}

function checkpointsOf(trace) {
  const map = new Map();
  for (const step of trace.steps) {
    if (step.output?.error) continue;
    if (!step.checkpoint) continue;
    map.set(step.kind, step.checkpoint);
  }
  return map;
}

/**
 * Resume an interrupted / failed Query Run from its last checkpoint. Retrieval
 * and the prompt come from persisted steps, so a model failure does not force
 * re-indexing or re-reading the folder.
 */
export async function resumeRun({
  db,
  projectId,
  runId,
  provider,
  model = null,
  messageBus = null,
}) {
  const run = getRun(db, runId);
  if (!run || run.project_id !== projectId) {
    throw new Error('找不到属于当前项目的 Run。');
  }
  if (!['error', 'interrupted'].includes(run.status)) {
    throw new Error(`Run 状态是 ${run.status}，不能恢复。`);
  }

  const trace = getTrace(db, runId);
  const checkpoints = checkpointsOf(trace);
  const evidence = checkpoints.get('retrieve')?.evidence;
  if (!Array.isArray(evidence) || evidence.length === 0) {
    throw new Error('缺少检索检查点，无法恢复；请重新提问。');
  }
  const prompt = checkpoints.get('prompt');
  if (!prompt?.system || !prompt?.user) {
    throw new Error('缺少 Prompt 检查点，无法恢复；请重新提问。');
  }

  reopenRun(db, runId);
  let ordinal = trace.steps.length;
  const startedAt = Date.now();
  const add = (kind, input, output, checkpoint = null) => {
    const now = Date.now();
    addStep(db, {
      runId,
      ordinal: ordinal++,
      kind,
      input,
      output,
      checkpoint,
      startedAt: now,
      finishedAt: now,
    });
  };
  add('resume', { fromStatus: run.status }, { resumed: true, reused: [] });

  const finish = ({ status, answer, verification, payload }) => {
    try {
      withTransaction(db, () => {
        finishRun(db, {
          runId, status, answer, verification,
        });
        enqueueOutboxEvent(db, {
          projectId,
          topic: 'run.finished',
          payload,
        });
      });
    } catch {
      // Best-effort; the caller still gets the generated answer.
    }
    if (messageBus?.db) messageBus.relayPending();
  };

  try {
    let generated = checkpoints.get('generate');
    if (!generated?.text) {
      generated = await provider.generate({
        question: run.question,
        evidence,
        model,
        prompt,
      });
      add('generate', { resumed: true, model }, generated, {
        text: generated.text,
        usage: generated.usage ?? null,
      });
    } else {
      add('generate', { resumed: true, reused: true, model }, generated, generated);
    }

    const expanded = expandEvidenceMarkers(generated.text, evidence);
    const verification = verifyAnswer({
      answer: expanded.answer,
      evidence,
      citations: expanded.citations,
      unresolved: expanded.unresolved,
    });
    add('verify', { resumed: true }, verification, { verification });
    for (const citation of verification.citations) {
      addCitation(db, { runId, citation });
    }

    const status = statusFor(verification);
    finish({
      status,
      answer: expanded.answer,
      verification,
      payload: {
        runId,
        status,
        citations: verification.citations.length,
        resumed: true,
      },
    });

    // Record the resume attempt as its own agent run for observability.
    try {
      const now = Date.now();
      db.prepare(`
        INSERT INTO agent_runs
          (id, project_id, run_id, root_agent, status, verify_spec, budget, used,
           trace_id, created_at, finished_at)
        VALUES (?, ?, ?, 'resume', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        projectId,
        runId,
        status === 'completed' ? 'done' : 'partial',
        JSON.stringify(citationSpec()),
        JSON.stringify({ maxSteps: ordinal, maxMemories: 0, maxToolCalls: 0 }),
        JSON.stringify({ steps: ordinal, memories: 0, toolCalls: 0 }),
        runId,
        startedAt,
        now,
      );
    } catch {
      // Observability is best-effort.
    }

    return {
      runId,
      answer: expanded.answer,
      citations: verification.citations,
      verification,
      evidence,
      model: model ?? run.model,
      resumed: true,
    };
  } catch (err) {
    finish({
      status: 'error',
      answer: null,
      verification: { status: 'failed', reasons: [err.message] },
      payload: { runId, status: 'error', error: err.message, resumed: true },
    });
    throw err;
  }
}

function citationSpec() {
  return {
    kind: 'citation-support',
    requireSupported: true,
    requireQuoteInSource: true,
  };
}
