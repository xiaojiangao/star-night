import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from './api';
import type { EditProposalView } from './EditReviewPanel';

type Stage = 'apply' | 'verify' | 'save';

type AgentRunView = {
  runId: string;
  status: string;
  agentRunId?: string | null;
  originRunId?: string | null;
  proposalId?: string | null;
  transactionId?: string | null;
  wait?: {
    waitId: string;
    status: string;
    approvalKind: 'apply' | 'save';
    proposalId?: string | null;
    transactionId?: string | null;
    runId: string;
  } | null;
  execution?: {
    status: string;
    result?: any;
    error?: string | null;
  };
  cleanup?: { status: string; counts?: Record<string, number> };
};

type AgentResult = {
  status?: string;
  toolStatus?: string;
  executionStatus?: string | null;
  verification?: any;
  toolResult?: any;
  error?: any;
};

function storageKey(root: string, file: string, suffix: string) {
  return `startnight.agentEdit:${root}:${file}:${suffix}`;
}

function normalizeTransaction(row: any) {
  if (!row) return row;
  return {
    ...row,
    transactionId: row.transactionId ?? row.id,
  };
}

function newKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function AgentEditPanel({
  root,
  file,
  provider,
  profileId,
  model,
  onSaved,
  onBack,
}: {
  root: string;
  file: string;
  provider: string;
  profileId: string;
  model: string;
  onSaved: () => void;
  onBack: () => void;
}) {
  const [instruction, setInstruction] = useState('');
  const [stage, setStage] = useState<Stage>(() => (
    (localStorage.getItem(storageKey(root, file, 'stage')) as Stage) || 'apply'
  ));
  const [runId, setRunId] = useState(() => localStorage.getItem(storageKey(root, file, 'run')) || '');
  const [run, setRun] = useState<AgentRunView | null>(null);
  const [proposal, setProposal] = useState<EditProposalView | null>(null);
  const [decisions, setDecisions] = useState<Record<string, 'accept' | 'reject'>>({});
  const [transaction, setTransaction] = useState<any>(null);
  const [lastResult, setLastResult] = useState<AgentResult | null>(null);
  const [savedEvidence, setSavedEvidence] = useState<any>(null);
  const [acceptance, setAcceptance] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const approveKeyRef = useRef('');
  const transactionIdRef = useRef(transaction?.transactionId || '');
  const onSavedRef = useRef(onSaved);

  const wait = run?.wait ?? null;

  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  useEffect(() => {
    transactionIdRef.current = transaction?.transactionId || transactionIdRef.current;
  }, [transaction?.transactionId]);

  useEffect(() => {
    if (!runId) return undefined;
    let cancelled = false;
    const tick = async () => {
      try {
        const data = await api<AgentRunView>(
          `/api/agent-tools/run?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(runId)}`,
        );
        if (cancelled) return;
        setRun(data);
        if (data.wait?.proposalId) {
          const body = await api<{ proposal: EditProposalView }>(
            `/api/documents/proposals?root=${encodeURIComponent(root)}&proposalId=${encodeURIComponent(data.wait.proposalId)}`,
          );
          if (!cancelled) {
            setProposal(body.proposal);
            setDecisions((prev) => {
              if (Object.keys(prev).length) return prev;
              return Object.fromEntries(
                body.proposal.operations.map((item) => [item.id, 'accept' as const]),
              );
            });
          }
        }
        if (data.wait) approveKeyRef.current = approveKeyRef.current || newKey();
        if (data.status === 'done') {
          try {
            const accepted = await api<{ acceptance: any }>(
              `/api/agent-tools/run/accept?root=${encodeURIComponent(root)}&runId=${encodeURIComponent(runId)}`,
            );
            if (!cancelled) setAcceptance(accepted.acceptance ?? null);
          } catch {
            // Acceptance is optional until the user records it.
          }
          if (stage === 'apply') {
            const result = data.execution?.result ?? null;
            setLastResult(result);
            const txId = result?.toolResult?.transactionId;
            if (txId) {
              const row = await api<{ transaction: any }>(
                `/api/documents/edit-transactions?root=${encodeURIComponent(root)}&transactionId=${encodeURIComponent(txId)}`,
              );
              if (!cancelled) setTransaction(normalizeTransaction(row.transaction));
            }
          } else if (stage === 'verify') {
            const txId = transactionIdRef.current;
            if (txId) {
              const row = await api<{ transaction: any }>(
                `/api/documents/edit-transactions?root=${encodeURIComponent(root)}&transactionId=${encodeURIComponent(txId)}`,
              );
              if (!cancelled) setTransaction(normalizeTransaction(row.transaction));
            }
          } else if (stage === 'save') {
            setSavedEvidence(data.execution?.result ?? null);
            onSavedRef.current();
          }
        }
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      }
    };
    void tick();
    const timer = setInterval(tick, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runId, root, stage]);

  const persistRun = (nextRunId: string, nextStage: Stage) => {
    setRunId(nextRunId);
    setStage(nextStage);
    localStorage.setItem(storageKey(root, file, 'run'), nextRunId);
    localStorage.setItem(storageKey(root, file, 'stage'), nextStage);
    approveKeyRef.current = '';
  };

  const startRun = async (nextStage: Stage, question: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError('');
    try {
      const key = localStorage.getItem(storageKey(root, file, 'key')) || newKey();
      localStorage.setItem(storageKey(root, file, 'key'), key);
      const data = await api<{ runId: string }>('/api/agent-tools/run', {
        method: 'POST',
        body: JSON.stringify({
          root,
          question,
          idempotencyKey: key,
          provider,
          profileId: profileId || undefined,
          model: provider === 'mock' ? 'mock' : model,
          toolBudget: { maxSteps: 16, maxToolCalls: 24 },
          ...extra,
        }),
      });
      localStorage.removeItem(storageKey(root, file, 'key'));
      persistRun(data.runId, nextStage);
      setRun(null);
      setProposal(null);
      setTransaction(null);
      setLastResult(null);
      setSavedEvidence(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startAgentApply = () => {
    if (!instruction.trim()) {
      setError('请说明要如何修改。');
      return;
    }
    void startRun(
      'apply',
      [
        `请修改文件 ${file}。`,
        `用户要求：${instruction}`,
        '必须使用工具完成：document.open 打开文件，document.propose_edit 基于当前版本创建提案，',
        '然后调用 document.apply_edit 等待宿主审批。不要调用 document.save。',
      ].join('\n'),
    );
  };

  const approveWait = async (deny = false) => {
    if (!wait || !runId) return;
    setBusy(true);
    setError('');
    try {
      if (wait.approvalKind === 'apply') {
        const accepted = Object.entries(decisions)
          .filter(([, decision]) => decision === 'accept')
          .map(([operationId]) => operationId);
        if (deny || accepted.length === 0) {
          await api('/api/agent-tools/wait/deny', {
            method: 'POST',
            body: JSON.stringify({
              root,
              idempotencyKey: newKey(),
              waitId: wait.waitId,
              runId,
              reason: 'rejected by user',
            }),
          });
        } else {
          const data = await api<AgentResult>('/api/agent-tools/wait/approve', {
            method: 'POST',
            body: JSON.stringify({
              root,
              idempotencyKey: approveKeyRef.current || newKey(),
              waitId: wait.waitId,
              runId,
              decisions: Object.entries(decisions).map(([operationId, decision]) => ({
                operationId,
                decision,
              })),
            }),
          });
          setLastResult(data);
          const txId = data.toolResult?.transactionId;
          if (txId) {
            transactionIdRef.current = txId;
            const row = await api<{ transaction: any }>(
              `/api/documents/edit-transactions?root=${encodeURIComponent(root)}&transactionId=${encodeURIComponent(txId)}`,
            );
            setTransaction(normalizeTransaction(row.transaction));
          }
        }
      } else {
        const data = await api<AgentResult>('/api/agent-tools/wait/approve', {
          method: 'POST',
          body: JSON.stringify({
            root,
            idempotencyKey: approveKeyRef.current || newKey(),
            waitId: wait.waitId,
            runId,
          }),
        });
        setLastResult(data);
        setSavedEvidence(data);
        onSavedRef.current();
      }
      approveKeyRef.current = '';
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitAcceptance = async (decision: 'accepted' | 'rejected') => {
    if (!runId) return;
    setBusy(true);
    setError('');
    try {
      const data = await api<{ acceptance: any }>('/api/agent-tools/run/accept', {
        method: 'POST',
        body: JSON.stringify({
          root,
          runId,
          decision,
          idempotencyKey: newKey(),
        }),
      });
      setAcceptance(data.acceptance ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const startVerifyRun = () => {
    if (!transaction?.transactionId) return;
    void startRun(
      'verify',
      `请对编辑事务 ${transaction.transactionId} 调用 document.verify_edit 进行独立验证。不要修改文件，不要保存。`,
      {
        originRunId: runId || null,
        proposalId: transaction.proposal_id,
        transactionId: transaction.transactionId,
      },
    );
  };

  const startSaveRun = () => {
    if (!transaction?.transactionId) return;
    void startRun(
      'save',
      [
        `请对编辑事务 ${transaction.transactionId} 调用 document.save。`,
        `参数：transactionId=${transaction.transactionId}`,
        `expectedVersionId=${transaction.base_version_id}`,
        `contentHash=${transaction.working_content_hash}`,
        '调用后等待宿主审批，不要自行批准。',
      ].join('\n'),
      {
        originRunId: runId || null,
        proposalId: transaction.proposal_id,
        transactionId: transaction.transactionId,
      },
    );
  };

  const clear = () => {
    localStorage.removeItem(storageKey(root, file, 'run'));
    localStorage.removeItem(storageKey(root, file, 'stage'));
    localStorage.removeItem(storageKey(root, file, 'key'));
    setRunId('');
    setRun(null);
    setProposal(null);
    setTransaction(null);
    setLastResult(null);
    setSavedEvidence(null);
    setDecisions({});
    setError('');
    setStage('apply');
  };

  const verified = transaction?.status === 'verified';
  const applied = transaction?.status === 'applied';
  const saved = Boolean(savedEvidence?.toolResult?.versionId) || stage === 'save' && run?.status === 'done';
  const canApprove = Boolean(wait && wait.status === 'pending');
  const verification = lastResult?.verification || run?.execution?.result?.verification || null;
  const technicalStatus = verification?.technical?.status ?? verification?.status ?? null;
  const acceptanceDecision = acceptance?.decision ?? verification?.acceptance?.decision ?? null;
  const finalOutcome = verification?.outcome ?? run?.execution?.result?.outcome ?? null;

  const operationView = useMemo(() => proposal?.operations ?? [], [proposal]);

  return (
    <div className="edit-panel agent-edit-panel">
      <div className="edit-panel-head">
        <div>
          <strong>Agent 编辑</strong>
          <small>{file}</small>
        </div>
        <button className="btn-ghost sm" type="button" onClick={onBack}>返回对话</button>
      </div>

      <div className="edit-context">
        <span className="chip file">{file.split('/').pop()}</span>
        <span className="chip">阶段：{stage === 'apply' ? '应用' : stage === 'verify' ? '验证' : '保存'}</span>
        {runId && <span className="chip">Run {runId.slice(0, 8)}</span>}
        {run?.status && <span className="chip">{run.status}</span>}
      </div>

      {!runId && (
        <>
          <textarea
            className="edit-instruction"
            rows={3}
            value={instruction}
            placeholder="说明要让 Agent 如何修改文件；Agent 会打开文件、生成 Proposal，并在应用前等待你的审批。"
            onChange={(event) => setInstruction(event.target.value)}
            spellCheck={false}
          />
          <div className="edit-actions">
            <button className="btn-primary sm" type="button" onClick={startAgentApply} disabled={busy || !instruction.trim()}>
              {busy ? '启动中…' : '启动 Agent 编辑'}
            </button>
          </div>
        </>
      )}

      {runId && (
        <div className="edit-actions">
          <button className="btn-ghost sm" type="button" onClick={clear} disabled={busy}>清除本次 Run</button>
        </div>
      )}

      {error && <div className="edit-warning error">{error}</div>}

      {run?.status === 'queued' || run?.status === 'running' ? (
        <div className="edit-hint">Agent 正在分析文件并生成提案；可关闭界面后重新进入，本页面会从服务端恢复状态。</div>
      ) : null}

      {wait && canApprove && wait.approvalKind === 'apply' && proposal && (
        <div className="edit-proposal">
          <div className="edit-proposal-head">
            <strong>Proposal · {operationView.length} 项</strong>
            <span className={`proposal-status ${proposal.status}`}>{proposal.status}</span>
          </div>
          <p className="edit-rationale">{proposal.rationale}</p>
          <div className="edit-items">
            {operationView.map((item, index) => (
              <div className={`edit-item ${decisions[item.id] === 'reject' ? 'rejected' : 'accepted'}`} key={item.id}>
                <div className="edit-item-head">
                  <span>#{index + 1} · {item.locator}</span>
                  <span className={`review-state ${decisions[item.id] === 'reject' ? 'rejected' : 'accepted'}`}>
                    {decisions[item.id] === 'reject' ? '拒绝' : '接受'}
                  </span>
                </div>
                <div className="edit-diff">
                  <div className="diff-before"><span>-</span><pre>{item.before || '（空）'}</pre></div>
                  <div className="diff-after"><span>+</span><pre>{item.after || '（空）'}</pre></div>
                </div>
                <div className="edit-item-actions">
                  <button className="btn-ghost sm" type="button" disabled={busy} onClick={() => setDecisions((prev) => ({ ...prev, [item.id]: 'accept' }))}>接受</button>
                  <button className="btn-ghost sm" type="button" disabled={busy} onClick={() => setDecisions((prev) => ({ ...prev, [item.id]: 'reject' }))}>拒绝</button>
                </div>
              </div>
            ))}
          </div>
          <div className="edit-transaction-actions">
            <button className="btn-primary sm" type="button" onClick={() => void approveWait(false)} disabled={busy || !Object.values(decisions).includes('accept')}>
              批准 Apply
            </button>
            <button className="btn-ghost sm" type="button" onClick={() => void approveWait(true)} disabled={busy}>
              拒绝
            </button>
            <span className="edit-count">Apply 与 Save 是两次独立授权</span>
          </div>
        </div>
      )}

      {wait && canApprove && wait.approvalKind === 'save' && (
        <div className="edit-proposal">
          <div className="edit-proposal-head">
            <strong>Save Approval</strong>
            <span className="proposal-status">等待独立保存授权</span>
          </div>
          <p className="edit-rationale">
            将已验证事务 {wait.transactionId || transaction?.transactionId} 写入文件并生成新 Version/Receipt。
          </p>
          <div className="edit-transaction-actions">
            <button className="btn-primary sm" type="button" onClick={() => void approveWait(false)} disabled={busy}>批准 Save</button>
            <button className="btn-ghost sm" type="button" onClick={() => void approveWait(true)} disabled={busy}>拒绝</button>
          </div>
        </div>
      )}

      {applied && (
        <div className="edit-transaction-actions">
          <span className="transaction-state applied">事务：applied</span>
          <button className="btn-primary sm" type="button" onClick={startVerifyRun} disabled={busy}>启动 Agent 验证</button>
        </div>
      )}

      {verified && stage !== 'save' && run?.status === 'done' && (
        <div className="edit-transaction-actions">
          <span className="transaction-state verified">事务：verified</span>
          <button className="btn-primary sm" type="button" onClick={startSaveRun} disabled={busy}>启动 Agent 保存</button>
        </div>
      )}

      {saved && (
        <div className="verification-box verified">
          <strong>保存完成</strong>
          <ul>
            <li className="ok">✓ Version：{savedEvidence?.toolResult?.versionId || savedEvidence?.toolResult?.versionNumber || '已生成'}</li>
            <li className="ok">✓ Receipt：{savedEvidence?.toolResult?.saveReceiptId || '已生成'}</li>
            <li className="ok">✓ 独立授权：Apply 与 Save 分开</li>
          </ul>
        </div>
      )}

      {saved && run?.status === 'done' && (
        <div className="edit-transaction-actions">
          <span className={`transaction-state ${acceptance?.decision === 'accepted' ? 'verified' : acceptance?.decision === 'rejected' ? 'verify_failed' : ''}`}>
            验收：{acceptance?.decision === 'accepted' ? '通过' : acceptance?.decision === 'rejected' ? '退回' : '未验收'}
          </span>
          <button
            className="btn-primary sm"
            type="button"
            onClick={() => void submitAcceptance('accepted')}
            disabled={busy || acceptance?.decision === 'accepted'}
          >
            验收通过
          </button>
          <button
            className="btn-ghost sm"
            type="button"
            onClick={() => void submitAcceptance('rejected')}
            disabled={busy || acceptance?.decision === 'rejected'}
          >
            退回
          </button>
        </div>
      )}

      {transaction && (
        <div className="edit-transaction-actions">
          <span className={`transaction-state ${transaction.status}`}>事务：{transaction.status}</span>
          <span className="chip">TX {String(transaction.id || transaction.transactionId).slice(0, 8)}</span>
        </div>
      )}

      {verification && (
        <div className={`verification-box ${technicalStatus || ''}`}>
          <strong>验证与验收（独立保存）</strong>
          <ul>
            <li className={technicalStatus === 'verified' ? 'ok' : ''}>
              技术验证：{technicalStatus || '未知'}
            </li>
            <li className={acceptanceDecision === 'accepted' ? 'ok' : ''}>
              用户验收：{acceptanceDecision === 'accepted' ? '通过' : acceptanceDecision === 'rejected' ? '退回' : '未验收'}
            </li>
            <li>最终结果：{finalOutcome || '未知'}</li>
          </ul>
          <pre>{JSON.stringify(verification, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}
