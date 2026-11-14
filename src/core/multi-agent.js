import { randomUUID } from 'node:crypto';

import {
  AgentProtocolError,
  Blackboard,
  appendAgentMessage,
  createAgentMessage,
  listAgentMessages,
} from './agent-protocol.js';
import { combineTaint } from './provenance.js';
import { createRoleRegistry } from './roles.js';
import { ask } from './runtime.js';

export class MultiAgentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'MultiAgentError';
    this.code = code;
  }
}

export class AgentBudget {
  constructor({
    maxExperts = 3,
    maxRounds = 8,
    maxMessages = 50,
    maxToolCalls = 12,
  } = {}) {
    this.limits = { maxExperts, maxRounds, maxMessages, maxToolCalls };
    this.used = { experts: 0, rounds: 0, messages: 0, toolCalls: 0 };
  }

  expert() {
    this.used.experts += 1;
    if (this.used.experts > this.limits.maxExperts) {
      throw new MultiAgentError('BUDGET_EXPERTS', `专家数超过 ${this.limits.maxExperts}。`);
    }
  }

  round() {
    this.used.rounds += 1;
    if (this.used.rounds > this.limits.maxRounds) {
      throw new MultiAgentError('BUDGET_ROUNDS', `轮次超过 ${this.limits.maxRounds}。`);
    }
  }

  message() {
    this.used.messages += 1;
    if (this.used.messages > this.limits.maxMessages) {
      throw new MultiAgentError('BUDGET_MESSAGES', `消息数超过 ${this.limits.maxMessages}。`);
    }
  }

  toolCall() {
    this.used.toolCalls += 1;
    if (this.used.toolCalls > this.limits.maxToolCalls) {
      throw new MultiAgentError('BUDGET_TOOLS', `工具调用超过 ${this.limits.maxToolCalls}。`);
    }
  }

  snapshot() {
    return { limits: { ...this.limits }, used: { ...this.used } };
  }
}

/**
 * AGT-08: a small wait-for graph. A cycle means two branches wait on each
 * other; the caller cancels the low-priority branch instead of hanging.
 */
export class WaitGraph {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.edges = new Map();
  }

  wait(from, to, { timeoutMs = 30_000, priority = 1 } = {}) {
    const edges = this.edges.get(from) ?? new Map();
    edges.set(to, { startedAt: this.now(), timeoutMs, priority });
    this.edges.set(from, edges);
    const cycle = this.detectCycle();
    if (cycle) {
      throw new MultiAgentError('DEADLOCK', `检测到循环等待：${cycle.join(' → ')}`);
    }
  }

  resolve(from, to = null) {
    if (to) this.edges.get(from)?.delete(to);
    else this.edges.delete(from);
    for (const edges of this.edges.values()) {
      if (edges.size === 0) this.edges.delete([...this.edges.entries()].find(([, value]) => value === edges)?.[0]);
    }
  }

  expired(now = this.now()) {
    const expired = [];
    for (const [from, edges] of this.edges) {
      for (const [to, edge] of edges) {
        if (now - edge.startedAt > edge.timeoutMs) expired.push({ from, to, ...edge });
      }
    }
    return expired;
  }

  detectCycle() {
    const visiting = new Set();
    const visited = new Set();
    const stack = [];
    const visit = (node) => {
      if (visiting.has(node)) {
        const start = stack.indexOf(node);
        return [...stack.slice(start), node];
      }
      if (visited.has(node)) return null;
      visiting.add(node);
      stack.push(node);
      for (const next of this.edges.get(node)?.keys() ?? []) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
      stack.pop();
      visiting.delete(node);
      visited.add(node);
      return null;
    };
    for (const node of this.edges.keys()) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
    return null;
  }
}

function evidenceTaint(result) {
  const values = (result.evidence ?? []).map((item) => (
    item.provenance?.trust === 'untrusted-content' ? 'untrusted' : 'trusted'
  ));
  return combineTaint(values);
}

function reviewerIssues(result) {
  const issues = [];
  const unsupported = (result.citations ?? []).filter((citation) => citation.supported !== true);
  if (unsupported.length) {
    issues.push(`${unsupported.length} 条引用未通过逐字核验`);
  }
  if (result.verification?.status === 'not_found') {
    issues.push('没有找到可引用证据');
  }
  if (result.verification?.status !== 'verified') {
    const unconfirmed = (result.claims ?? []).filter((claim) => claim.status !== 'confirmed');
    if (unconfirmed.length) {
      issues.push(`${unconfirmed.length} 条结论不是已确认状态`);
    }
  }
  return issues;
}

/**
 * AGT-01..08: a bounded Supervisor + Researcher + Reviewer topology. Experts
 * return structured messages; the Supervisor owns the final answer. No free
 * agent chat, no recursive spawning, no tool-to-tool calls.
 */
export async function runMultiAgent({
  db,
  projectId,
  question,
  provider,
  model = null,
  knowledge = null,
  memoryService = null,
  messageBus = null,
  systemRules = '',
  history = [],
  collections = null,
  budgetLimits = {},
  roles = createRoleRegistry(),
  signal = null,
  maxResearcherMs = 120_000,
} = {}) {
  if (!db) throw new MultiAgentError('DB_REQUIRED', '多 Agent 运行需要数据库连接。');
  if (!provider) throw new MultiAgentError('PROVIDER_REQUIRED', '多 Agent 运行需要 Provider。');

  const runId = randomUUID();
  const traceId = runId;
  const budget = new AgentBudget(budgetLimits);
  const waits = new WaitGraph();
  const blackboard = new Blackboard({ db, runId });
  const startedAt = Date.now();
  db.prepare(`
    INSERT INTO agent_runs
      (id, project_id, root_agent, status, verify_spec, budget, trace_id, created_at)
    VALUES (?, ?, 'supervisor', 'running', ?, ?, ?, ?)
  `).run(
    runId,
    projectId,
    JSON.stringify({ kind: 'claim-support', requireSupported: true }),
    JSON.stringify(budget.snapshot()),
    traceId,
    startedAt,
  );

  const send = (from, to, kind, intent, payload, {
    taint = 'trusted',
    evidence = null,
    confidence = null,
  } = {}) => {
    budget.message();
    const message = createAgentMessage({
      runId,
      traceId,
      from,
      to,
      kind,
      intent,
      payload,
      evidence,
      confidence,
      taint,
    });
    appendAgentMessage(db, message);
    return message;
  };

  let result = null;
  let stopReason = null;
  try {
    send('supervisor', 'researcher', 'request', 'task.request', {
      goal: 'answer-with-evidence',
      question,
      scope: collections ? collections.join(',') : 'project',
    });
    budget.expert();
    budget.round();
    waits.wait('supervisor', 'researcher', { timeoutMs: maxResearcherMs, priority: 2 });
    result = await Promise.race([
      ask({
        db,
        projectId,
        question,
        provider,
        model,
        knowledge,
        memoryService,
        messageBus,
        systemRules: [roles.get('researcher').systemRules, systemRules]
          .filter(Boolean).join('\n\n'),
        history,
        collections,
        signal,
      }),
      new Promise((_, reject) => {
        const timer = setTimeout(
          () => reject(new MultiAgentError('RESEARCH_TIMEOUT', 'Researcher 超时')),
          maxResearcherMs,
        );
        timer.unref?.();
      }),
    ]);
    waits.resolve('supervisor', 'researcher');

    const taint = evidenceTaint(result);
    blackboard.set('draft', {
      answer: result.answer,
      runId: result.runId,
      verification: result.verification?.status,
    }, { updatedBy: 'researcher' });
    send('researcher', 'supervisor', 'response', 'task.result', {
      answer: result.answer,
      runId: result.runId,
      citations: result.citations?.map((citation) => ({
        evidenceId: citation.evidenceId,
        file: citation.file,
        locator: citation.locator,
        supported: citation.supported === true,
      })) ?? [],
      claims: result.claims ?? [],
      evidenceIds: result.evidence?.map((item) => item.evidenceId) ?? [],
      verification: result.verification ?? { status: 'failed' },
    }, { taint, evidence: result.evidence?.map((item) => item.evidenceId) ?? [], confidence: 0.8 });

    const issues = reviewerIssues(result);
    budget.expert();
    if (issues.length) {
      send('supervisor', 'reviewer', 'request', 'task.request', {
        goal: 'challenge-or-approve',
        question,
      }, { taint });
      send('reviewer', 'supervisor', 'challenge', 'review.challenge', {
        reason: issues.join('；'),
        claims: (result.claims ?? []).filter((claim) => claim.status !== 'confirmed'),
        evidenceIds: result.evidence?.map((item) => item.evidenceId) ?? [],
      }, { taint });

      // AGT-04: at most 2 arbitration rounds; disagreement is shown, not
      // silently resolved in the model's favour.
      for (let round = 0; round < 2 && issues.length; round += 1) {
        budget.round();
        send('supervisor', 'reviewer', 'response', 'arbitration', {
          decision: result.verification?.status === 'verified' ? 'accept-with-caveat' : 'partial',
          rationale: issues.join('；'),
          rounds: round + 1,
        }, { taint });
        if (result.verification?.status === 'verified' && (result.citations ?? []).every((c) => c.supported)) {
          break;
        }
      }
      send('reviewer', 'supervisor', 'response', 'review.verdict', {
        approved: false,
        issues,
        reason: '证据不足，结论降级为 partial',
      }, { taint });
      stopReason = 'reviewer-veto';
    } else {
      budget.expert();
      send('supervisor', 'reviewer', 'request', 'task.request', {
        goal: 'final-check',
        question,
      }, { taint });
      send('reviewer', 'supervisor', 'response', 'review.verdict', {
        approved: true,
        issues: [],
      }, { taint });
    }

    blackboard.set('final', {
      status: stopReason ? 'partial' : 'done',
      stopReason,
      answer: result.answer,
    }, { updatedBy: 'supervisor' });
  } catch (err) {
    stopReason = `${err.code ?? 'ERROR'}: ${err.message}`;
    blackboard.set('final', {
      status: 'partial',
      stopReason,
      answer: result?.answer ?? '',
    }, { updatedBy: 'supervisor' });
    if (!(err instanceof MultiAgentError) && err.name !== 'AgentProtocolError') throw err;
  }

  const status = stopReason ? 'partial' : 'done';
  db.prepare(`
    UPDATE agent_runs
    SET status = ?, used = ?, trace_id = ?, finished_at = ?
    WHERE id = ? AND status = 'running'
  `).run(status, JSON.stringify(budget.snapshot()), traceId, Date.now(), runId);

  return {
    agentRunId: runId,
    traceId,
    status,
    stopReason,
    question,
    answer: result?.answer ?? '',
    citations: result?.citations ?? [],
    claims: result?.claims ?? [],
    verification: result?.verification ?? { status: 'partial', reasons: [stopReason] },
    evidence: result?.evidence ?? [],
    runId: result?.runId ?? null,
    budget: budget.snapshot(),
    blackboard: blackboard.list(),
    messages: listAgentMessages(db, runId),
    multiAgent: true,
  };
}
