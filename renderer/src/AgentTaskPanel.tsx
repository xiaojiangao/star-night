import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from './api';
import { renderMarkdown } from './pure';

type AgentTaskStep = {
  stepId?: string;
  status?: string;
  reason?: string | null;
  evidence?: string[];
};

type AgentTaskResult = {
  status?: string;
  outcome?: string;
  answer?: string | null;
  error?: string | null;
  experienceIdsUsed?: string[];
  workPlan?: { planId?: string | null; experienceId?: string | null; stepCount?: number } | null;
  workPlanExecution?: { status?: string | null; reason?: string | null; steps?: AgentTaskStep[] } | null;
  used?: { modelCalls?: number; toolCalls?: number; steps?: number; inputTokens?: number; outputTokens?: number } | null;
  toolResult?: {
    command?: string; args?: string[]; cwd?: string; exitCode?: number; signal?: string;
    stdout?: string; stderr?: string; stdoutTruncated?: boolean; stderrTruncated?: boolean;
    success?: boolean; path?: string; sizeBytes?: number; changed?: boolean;
    count?: number; totalBytes?: number;
    updated?: { path?: string; sizeBytes?: number; changed?: boolean; contentHash?: string }[];
  } | null;
  verification?: {
    status?: string;
    outcome?: string;
    evidenceRefs?: string[];
    technical?: { status?: string; checks?: { name?: string; ok?: boolean; detail?: string }[]; evidenceRefs?: string[] };
  } | null;
};

type AgentTaskRun = {
  runId: string;
  status: string;
  question?: string | null;
  wait?: {
    waitId: string;
    status: string;
    approvalKind: 'apply' | 'save' | 'exec';
    tool?: string;
    commandSummary?: string | null;
    proposalId?: string | null;
    transactionId?: string | null;
  } | null;
  execution?: { result?: AgentTaskResult | null; error?: string | null };
  workflowHistory?: {
    agentRunId: string;
    question?: string;
    status?: string;
    outcome?: string | null;
    answer?: string | null;
    verification?: unknown;
    technicalVerification?: unknown;
    observations?: {
      tool?: string;
      status?: string;
      summary?: string | null;
      content?: string | null;
      contentHash?: string | null;
      truncated?: boolean;
    }[];
  }[];
};

function runStorageKey(root: string) {
  return `startnight.agentTask:${root}:run`;
}


function newKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function AgentTaskPanel({
  root,
  fileContext,
  provider,
  profileId,
  model,
  onBack,
}: {
  root: string;
  fileContext?: string | null;
  provider: string;
  profileId: string;
  model: string;
  onBack: () => void;
}) {
  const [question, setQuestion] = useState('');
  const [runId, setRunId] = useState(() => root ? localStorage.getItem(runStorageKey(root)) || '' : '');
  const [run, setRun] = useState<AgentTaskRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [acceptance, setAcceptance] = useState<string | null>(null);
  const [approvalExecuting, setApprovalExecuting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const approveKeyRef = useRef<{ waitId: string; key: string } | null>(null);
  const continueKeyRef = useRef<{ originRunId: string; key: string } | null>(null);

  useEffect(() => {
    if (!runId || !root) return undefined;
    let cancelled = false;
    let inFlight = false;
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const data = await api<AgentTaskRun>(
          `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(runId)}`,
        );
        if (!cancelled) setRun(data);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        inFlight = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [runId, root]);

  const result = run?.execution?.result ?? null;
  const steps = useMemo(() => result?.workPlanExecution?.steps ?? [], [result?.workPlanExecution?.steps]);
  const visibleWait = run?.wait ?? null;
  const approvedExecution = visibleWait?.approvalKind === 'exec'
    && visibleWait.status === 'approved'
    && run?.status === 'waiting_approval';

  const startRun = async () => {
    if (!root) {
      setError('请先打开一个项目。');
      return;
    }
    if (!question.trim()) {
      setError('请先描述要完成的任务。');
      return;
    }
    setBusy(true);
    setError('');
    setAcceptance(null);
    try {
      const data = await api<{ runId: string }>('/api/agent-tools/run', {
        method: 'POST',
        body: JSON.stringify({
          root,
          question: question.trim(),
          role: 'developer',
          idempotencyKey: newKey(),
          provider,
          profileId: profileId || undefined,
          model: provider === 'mock' ? 'mock' : model,
          toolBudget: { maxSteps: 12, maxToolCalls: 20 },
          workPlanTaskContext: fileContext ? { filePath: fileContext } : {},
        }),
      });
      setRunId(data.runId);
      localStorage.setItem(runStorageKey(root), data.runId);
      setRun(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const cancelRun = async () => {
    if (!runId) return;
    setCanceling(true);
    setError('');
    try {
      await api('/api/agent-tools/run/cancel', {
        method: 'POST',
        body: JSON.stringify({ root, runId }),
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCanceling(false);
    }
  };

  const continueTask = async () => {
    const originalQuestion = question.trim() || run?.workflowHistory?.[0]?.question || run?.question || '';
    if (!root || !runId || !originalQuestion) return;
    setBusy(true);
    setError('');
    setAcceptance(null);
    try {
      const idempotencyKey = continueKeyRef.current?.originRunId === runId
        ? continueKeyRef.current.key
        : newKey();
      continueKeyRef.current = { originRunId: runId, key: idempotencyKey };
      // Continue from the durable root-workflow ledger, not just the latest
      // child run's projection. Earlier diagnosis, approved edits, command
      // outputs and verification remain available across multiple Continue
      // Task turns.
      const previousEvidence = JSON.stringify({
        workflowHistory: run?.workflowHistory ?? [],
        latestRun: {
          answer: result?.answer ?? null,
          toolResult: result?.toolResult ?? null,
          verification: result?.verification ?? null,
        },
      }).slice(0, 20000);
      const lastCommand = result?.toolResult;
      const commandAlreadyPassed = lastCommand?.success === true
        && lastCommand?.exitCode === 0
        && typeof lastCommand?.command === 'string';
      const passedCommand = commandAlreadyPassed
        ? [lastCommand.command, ...(lastCommand.args ?? [])].join(' ')
        : null;
      const continuationQuestion = [
        '继续完成以下原始任务。必须把上一轮工具结果作为已经发生的事实，不得把它当作建议或待执行步骤。',
        '原始任务：' + originalQuestion,
        '整个 Root Workflow 的有序执行历史与验证证据（包含此前轮次，不只最后一轮）：' + previousEvidence,
        '最终报告必须根据完整历史回顾：初始问题与诊断、每次审批和实际执行、文件变更、失败与成功输出、最终验证。区分已执行事实、未执行建议和未完成事项；若历史证据与最新回答冲突，以持久化工具观察和验证记录为准，不得声称“未发现问题”来抹去已记录的失败或修复。',
        commandAlreadyPassed
          ? '重要：上一轮已实际执行命令 "' + passedCommand + '"，退出码为 0，工具 success=true。这是已完成的验证，不要再次执行该命令、不要再次申请相同命令的审批，也不要为了生成总结而重复测试。若此后没有修改被测代码/配置，直接基于已有成功证据完成任务并给出最终总结。只有后续确实发生了相关代码变更，才需要重新验证。'
          : '如果上一步失败，请先分析错误输出，再决定如何修复；修改后重新运行相关测试或构建。若上一轮工具已经成功完成，不要重复相同操作。',
        '每次文件写入和命令执行仍须等待用户审批。',
      ].join('\\n\\n');
      const data = await api<{ runId: string }>('/api/agent-tools/run', {
        method: 'POST',
        body: JSON.stringify({
          root,
          question: continuationQuestion,
          // A successful final command is the verification checkpoint. The
          // follow-up is a report-only turn, not another developer execution
          // loop that can re-run the same test/build command.
          role: commandAlreadyPassed ? 'query' : 'developer',
          idempotencyKey,
          provider,
          profileId: profileId || undefined,
          model: provider === 'mock' ? 'mock' : model,
          toolBudget: commandAlreadyPassed
            ? { maxSteps: 1, maxToolCalls: 0 }
            : { maxSteps: 12, maxToolCalls: 20 },
          originRunId: runId,
          workPlanTaskContext: fileContext ? { filePath: fileContext } : {},
        }),
      });
      setRunId(data.runId);
      localStorage.setItem(runStorageKey(root), data.runId);
      continueKeyRef.current = null;
      setRun(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const denyWait = async () => {
    if (!run?.wait || !runId) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/agent-tools/wait/deny', {
        method: 'POST',
        body: JSON.stringify({
          root,
          idempotencyKey: newKey(),
          waitId: run.wait.waitId,
          runId,
          reason: 'generic_agent_task_panel_does_not_approve_write_operations',
        }),
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const approveWait = async () => {
    if (!run?.wait || !runId || run.wait.approvalKind !== 'exec') return;
    setBusy(true);
    setApprovalExecuting(true);
    setError('');
    try {
      const idempotencyKey = approveKeyRef.current?.waitId === run.wait.waitId
        ? approveKeyRef.current.key
        : newKey();
      approveKeyRef.current = { waitId: run.wait.waitId, key: idempotencyKey };
      await api('/api/agent-tools/wait/approve', {
        method: 'POST',
        body: JSON.stringify({
          root,
          idempotencyKey,
          waitId: run.wait.waitId,
          runId,
        }),
      });
      approveKeyRef.current = null;
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setApprovalExecuting(false);
    }
  };

  const recordAcceptance = async (decision: 'accepted' | 'rejected') => {
    if (!runId) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/agent-tools/run/accept', {
        method: 'POST',
        body: JSON.stringify({
          root,
          runId,
          decision,
          idempotencyKey: newKey(),
        }),
      });
      setAcceptance(decision);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const clearRun = () => {
    if (root) localStorage.removeItem(runStorageKey(root));
    setRunId('');
    setRun(null);
    setAcceptance(null);
    approveKeyRef.current = null;
    continueKeyRef.current = null;
    setError('');
  };

  return (
    <section className="agent-task-panel">
      <div className="edit-panel-head">
        <div>
          <strong>Agent 任务</strong>
          <small>{fileContext ? `当前文件 · ${fileContext}` : '当前项目范围'}</small>
        </div>
        <button className="btn-ghost sm" type="button" onClick={onBack}>返回对话</button>
      </div>

      {!runId && (
        <>
          <textarea
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="描述要完成的项目任务。Agent 会优先检查适用的 Experience，经授权工具执行，并返回结果与证据。"
            spellCheck={false}
          />
          <div className="agent-task-actions">
            <button className="btn-primary sm" type="button" onClick={() => void startRun()} disabled={busy || !question.trim()}>
              {busy ? '启动中…' : '启动 Agent 任务'}
            </button>
            <span className="agent-task-muted">文件写入与外部操作仍需独立授权。</span>
          </div>
        </>
      )}

      {runId && (
        <>
          <div className="agent-task-actions">
            <span className="chip">Run {runId.slice(0, 8)}</span>
            <span className="chip">{run?.status || '连接中'}</span>
            <button className="btn-ghost sm" type="button" onClick={clearRun} disabled={busy}>清除本次任务</button>
          </div>
          {(run?.status === 'queued' || run?.status === 'running') && (
            <div className="agent-task-actions">
              <span className="agent-task-muted">Agent 正在执行；可以取消任务，或关闭面板后稍后恢复查看。</span>
              <button className="btn-ghost sm" type="button" onClick={() => void cancelRun()} disabled={canceling}>取消任务</button>
            </div>
          )}
          {visibleWait && (visibleWait.status === 'pending' || approvedExecution) && (
            <div className="agent-task-result">
              {visibleWait.approvalKind === 'exec' ? (
                <>
                  <strong>{approvedExecution ? '正在执行 · ' : '待确认执行 · '}{visibleWait.tool || '项目操作'}</strong>
                  <p>{approvedExecution
                    ? '操作已获批准，进程仍在执行。可以随时取消；取消会终止命令及其子进程。'
                    : '请先检查下面的命令或文件变更预览。确认后才会执行；拒绝不会修改项目。'}</p>
                  <pre className="agent-task-command">{visibleWait.commandSummary || visibleWait.tool || '未提供操作摘要'}</pre>
                  <div className="agent-task-actions">
                    {approvedExecution ? (
                      <>
                        <span className="agent-task-muted">操作正在执行。</span>
                        <button className="btn-ghost sm" type="button" onClick={() => void cancelRun()} disabled={canceling}>
                          {canceling ? '正在取消…' : '取消执行'}
                        </button>
                      </>
                    ) : approvalExecuting ? (
                      <span className="agent-task-muted">正在提交审批…</span>
                    ) : (
                      <>
                        <button className="btn-primary sm" type="button" onClick={() => void approveWait()} disabled={busy}>确认执行</button>
                        <button className="btn-ghost sm" type="button" onClick={() => void denyWait()} disabled={busy}>拒绝</button>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <strong>等待 {visibleWait.approvalKind === 'apply' ? 'Apply' : 'Save'} 授权</strong>
                  <p>通用任务面板不代替文档审阅流程。请在专门的审阅流程中处理，或拒绝本次授权。</p>
                  <button className="btn-ghost sm" type="button" onClick={() => void denyWait()} disabled={busy}>拒绝本次授权</button>
                </>
              )}
            </div>
          )}
          {result?.workPlan && (
            <div className="agent-task-result">
              <strong>Experience WorkPlan</strong>
              <div className="agent-task-muted">
                Experience {result.workPlan.experienceId || '未知'} · {result.workPlan.stepCount ?? steps.length} 步 · {result.workPlanExecution?.status || '未执行'}
              </div>
              {steps.length > 0 && (
                <ol className="agent-task-steps">
                  {steps.map((step, index) => (
                    <li key={step.stepId || index}>
                      <strong>{step.status || 'unknown'}</strong> · {step.stepId || `step ${index + 1}`}
                      {step.reason ? ` · ${step.reason}` : ''}
                      {step.evidence?.length ? <div className="agent-task-muted">证据：{step.evidence.join('、')}</div> : null}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
          {result?.answer && (
            <div className="agent-task-result">
              <strong>执行结果</strong>
              <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(result.answer) }} />
            </div>
          )}
          {result?.toolResult && (
            <div className="agent-task-result">
              <strong>工具执行结果 · {result.toolResult.command || result.toolResult.path || '项目操作'}</strong>
              {typeof result.toolResult.exitCode === 'number' && (
                <div className="agent-task-muted">退出码 {result.toolResult.exitCode} · {result.toolResult.success ? '成功' : '失败'}</div>
              )}
              {result.toolResult.path && (
                <div className="agent-task-muted">{result.toolResult.path} · {result.toolResult.sizeBytes ?? 0} bytes · {result.toolResult.changed ? '已修改' : '无变化'}</div>
              )}
              {result.toolResult.updated?.map((item) => (
                <div className="agent-task-muted" key={item.path}>
                  {item.path} · {item.sizeBytes ?? 0} bytes · {item.changed ? '已修改' : '无变化'}
                </div>
              ))}
              {result.toolResult.stdout && (
                <details open>
                  <summary>标准输出</summary>
                  <pre className="agent-task-command">{result.toolResult.stdout}{result.toolResult.stdoutTruncated ? '\n…（输出已截断）' : ''}</pre>
                </details>
              )}
              {result.toolResult.stderr && (
                <details open>
                  <summary>错误输出</summary>
                  <pre className="agent-task-command">{result.toolResult.stderr}{result.toolResult.stderrTruncated ? '\n…（输出已截断）' : ''}</pre>
                </details>
              )}
            </div>
          )}
          {result?.verification && (
            <div className="agent-task-result">
              <strong>技术验证 · {result.verification.technical?.status || result.verification.status || 'unknown'}</strong>
              {result.verification.technical?.checks?.length ? (
                <ul className="agent-task-steps">
                  {result.verification.technical.checks.map((item, index) => (
                    <li key={item.name || index}>
                      <strong>{item.ok ? '通过' : '未通过'}</strong> · {item.name || `check ${index + 1}`}
                      {item.detail ? ` · ${item.detail}` : ''}
                    </li>
                  ))}
                </ul>
              ) : null}
              {(result.verification.technical?.evidenceRefs || result.verification.evidenceRefs || []).length > 0 && (
                <details>
                  <summary>执行证据（{(result.verification.technical?.evidenceRefs || result.verification.evidenceRefs || []).length}）</summary>
                  <ul className="agent-task-steps">
                    {(result.verification.technical?.evidenceRefs || result.verification.evidenceRefs || []).map((ref) => (
                      <li key={ref}><code>{ref}</code></li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
          {result?.used && (
            <div className="agent-task-muted">
              模型调用 {result.used.modelCalls ?? 0} · 工具调用 {result.used.toolCalls ?? 0} · 步骤 {result.used.steps ?? 0}
            </div>
          )}
          {run?.execution?.error && <div className="edit-warning error">{run.execution.error}</div>}
          {error && <div className="edit-warning error">{error}</div>}
          {['done', 'partial', 'failed'].includes(run?.status || '') && !run?.wait && (
            <div className="agent-task-actions">
              <button className="btn-primary sm" type="button" onClick={() => void continueTask()} disabled={busy}>
                {busy ? '继续中…' : '继续任务'}
              </button>
              <span className="agent-task-muted">可基于上一轮命令输出继续定位、修复和复测。</span>
            </div>
          )}
          {run?.status === 'done' && !run.wait && (
            <div className="agent-task-actions">
              <span className="agent-task-muted">任务已完成，记录你的验收结果：</span>
              <button className="btn-primary sm" type="button" onClick={() => void recordAcceptance('accepted')} disabled={busy || acceptance === 'accepted'}>验收通过</button>
              <button className="btn-ghost sm" type="button" onClick={() => void recordAcceptance('rejected')} disabled={busy || acceptance === 'rejected'}>退回</button>
              {acceptance && <span className="chip">已{acceptance === 'accepted' ? '验收' : '退回'}</span>}
            </div>
          )}
        </>
      )}
      {!runId && error && <div className="edit-warning error">{error}</div>}
    </section>
  );
}
