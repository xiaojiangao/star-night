import { useEffect, useRef, useState } from 'react';

import { api } from './api';

type ChangeProposal = {
  id: string;
  goal: string;
  targetFile: string | null;
  status: 'draft' | 'reviewed' | 'approved' | 'rejected';
  currentState: {
    summary: string;
    counts: Record<string, number>;
    permissionBoundaries: { file: string; line: number; text: string }[];
    unknowns: string[];
  };
  files: {
    file: string;
    role: 'target' | 'direct' | 'indirect';
    reason: string;
    lines: number[];
    routes: string[];
    suggestedChange: string;
  }[];
  expectedBehavior: {
    before: string;
    after: string;
    diff: unknown;
    diffStatus: string;
  };
  impact: {
    counts: Record<string, number>;
    features: { name: string; file: string; line: number; routes: { path: string; line: number }[] }[];
    risks: { kind: string; level: string; title: string; detail: string }[];
    blindSpots: string[];
  };
  verificationPlan: {
    kind: string;
    description: string;
    command?: string;
    evidence?: { file: string; line: number; text: string }[];
  }[];
  decision: {
    writePerformed: boolean;
    approvedMeans: string;
    note: string | null;
    reviewedAt: number | null;
    decidedAt: number | null;
  };
  createdAt: number;
  updatedAt: number;
};

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  reviewed: '已审阅',
  approved: '已批准',
  rejected: '已拒绝',
};

export default function ChangeProposalDialog({
  open,
  root,
  initialGoal = '',
  initialTargetFile = '',
  onClose,
  pushToast,
}: {
  open: boolean;
  root: string | null;
  initialGoal?: string;
  initialTargetFile?: string;
  onClose: () => void;
  pushToast: (title: string, desc?: string, type?: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [goal, setGoal] = useState('');
  const [targetFile, setTargetFile] = useState('');
  const [proposals, setProposals] = useState<ChangeProposal[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');
  const selected = proposals.find((item) => item.id === selectedId) || proposals[0] || null;

  async function load() {
    if (!root) return;
    try {
      const data = await api<{ proposals: ChangeProposal[] }>(
        `/api/change-proposals?root=${encodeURIComponent(root)}`,
      );
      setProposals(data.proposals || []);
      setSelectedId((current) => current || data.proposals?.[0]?.id || '');
    } catch (error) {
      setHint((error as Error).message);
    }
  }

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      if (initialGoal) setGoal(initialGoal);
      if (initialTargetFile) setTargetFile(initialTargetFile);
      void load();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, root, initialGoal, initialTargetFile]);

  async function createProposal() {
    if (!root) {
      setHint('先打开项目。');
      return;
    }
    if (!goal.trim()) {
      setHint('填写修改目标。');
      return;
    }
    setBusy(true);
    setHint('');
    try {
      const data = await api<{ proposal: ChangeProposal }>('/api/change-proposals', {
        method: 'POST',
        body: JSON.stringify({
          root,
          action: 'create',
          goal,
          targetFile: targetFile.trim() || undefined,
        }),
      });
      setProposals((prev) => [data.proposal, ...prev]);
      setSelectedId(data.proposal.id);
      setGoal('');
      setTargetFile('');
      pushToast('变更提案已生成', '当前为草稿，尚未写入任何项目文件。', 'success');
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function act(action: 'review' | 'approve' | 'reject', id: string) {
    if (!root) return;
    setBusy(true);
    setHint('');
    try {
      const data = await api<{ proposal: ChangeProposal }>('/api/change-proposals', {
        method: 'POST',
        body: JSON.stringify({ root, action, id, note: '' }),
      });
      setProposals((prev) => prev.map((item) => (item.id === id ? data.proposal : item)));
      pushToast(
        action === 'review' ? '提案已标记审阅' : action === 'approve' ? '计划已批准' : '提案已拒绝',
        action === 'approve' ? '批准仅代表计划通过，不会写入项目文件。' : '',
        action === 'reject' ? 'warn' : 'success',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog className="sn-dialog wide" id="changeProposalDialog" ref={ref}
      aria-label="变更提案" onCancel={onClose} onClose={onClose}>
      <div className="sn-dialog-head">
        <strong>变更提案</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        <p className="help-text">
          提案是审查对象，不是自动修改。批准仅代表计划通过；本版本不会写入项目文件。
        </p>
        {!root && <p className="sn-note">先打开一个已索引项目。</p>}
        {hint && <p className="sn-note sn-bad">{hint}</p>}

        <div className="sn-change-form">
          <textarea className="input" rows={3} placeholder="修改目标，例如：调整 ToolGateway 的审批行为"
            value={goal} onChange={(event) => setGoal(event.target.value)} />
          <input className="input" placeholder="目标文件（可选），例如 src/core/tool-gateway.js"
            value={targetFile} onChange={(event) => setTargetFile(event.target.value)} />
          <button className="btn-primary sm" type="button" disabled={busy || !root}
            onClick={() => void createProposal()}>
            {busy ? '生成中…' : '生成文件级变更提案'}
          </button>
        </div>

        <div className="sn-dock-layout">
          <div className="sn-dock-list">
            {proposals.length === 0 && <div className="empty-small">还没有变更提案。</div>}
            {proposals.map((proposal) => (
              <button
                className={`sn-dock-card${proposal.id === selected?.id ? ' active' : ''}`}
                type="button"
                key={proposal.id}
                onClick={() => setSelectedId(proposal.id)}
              >
                <strong>{proposal.goal}</strong>
                <span>{proposal.targetFile || '未解析目标'}</span>
                <span className={`sn-change-status ${proposal.status}`}>
                  {STATUS_LABEL[proposal.status] || proposal.status}
                </span>
              </button>
            ))}
          </div>

          <div className="sn-dock-detail">
            {!selected ? <div className="empty-small">选择或生成一个提案。</div> : (
              <>
                <div className="sn-dock-actions">
                  {selected.status === 'draft' && (
                    <button className="mini-btn" type="button" disabled={busy}
                      onClick={() => void act('review', selected.id)}>标记已审阅</button>
                  )}
                  {selected.status === 'reviewed' && (
                    <button className="mini-btn" type="button" disabled={busy}
                      onClick={() => void act('approve', selected.id)}>批准计划</button>
                  )}
                  {['draft', 'reviewed'].includes(selected.status) && (
                    <button className="mini-btn" type="button" disabled={busy}
                      onClick={() => void act('reject', selected.id)}>拒绝</button>
                  )}
                  <span className={`sn-change-status ${selected.status}`}>
                    {STATUS_LABEL[selected.status] || selected.status}
                  </span>
                </div>

                <div className="sn-change-section">
                  <strong>1. 当前状态</strong>
                  <p>{selected.currentState.summary}</p>
                  {selected.currentState.permissionBoundaries.length > 0 && (
                    <details open>
                      <summary>权限 / 审批边界证据</summary>
                      {selected.currentState.permissionBoundaries.map((item) => (
                        <div className="sn-impact-row" key={`${item.file}:${item.line}:${item.text}`}>
                          <code>{item.file}:{item.line}</code>
                          <span>{item.text}</span>
                        </div>
                      ))}
                    </details>
                  )}
                </div>

                <div className="sn-change-section">
                  <strong>2. 文件级变更计划</strong>
                  {selected.files.map((item) => (
                    <div className="sn-change-file" key={item.file}>
                      <div>
                        <code>{item.file}</code>
                        <span className="sn-change-role">{item.role}</span>
                      </div>
                      <p>{item.suggestedChange}</p>
                      {item.routes.length > 0 && <p className="help-text">用户入口：{item.routes.join('、')}</p>}
                    </div>
                  ))}
                </div>

                <div className="sn-change-section">
                  <strong>3. 预期行为</strong>
                  <p><b>当前：</b>{selected.expectedBehavior.before}</p>
                  <p><b>目标：</b>{selected.expectedBehavior.after}</p>
                  <p className="help-text">
                    候选 diff：{selected.expectedBehavior.diffStatus === 'not_generated'
                      ? '尚未生成；本版本只给出文件级计划。'
                      : selected.expectedBehavior.diffStatus}
                  </p>
                </div>

                <div className="sn-change-section">
                  <strong>4. 影响范围</strong>
                  <p>
                    直接 {selected.impact.counts.directProduction ?? 0} ·
                    间接 {selected.impact.counts.indirectProduction ?? 0} ·
                    用户入口 {selected.impact.counts.features ?? 0}
                  </p>
                  {selected.impact.features.map((feature) => (
                    <div className="sn-impact-row" key={`${feature.file}:${feature.name}`}>
                      <code>{feature.file}:{feature.line}</code>
                      <span>{feature.name} → {feature.routes.map((route) => route.path).join('、') || '无路由'}</span>
                    </div>
                  ))}
                  {selected.impact.risks.map((risk) => (
                    <div className="sn-impact-row" key={risk.kind}>
                      <code>{risk.level}</code>
                      <span>{risk.title}：{risk.detail}</span>
                    </div>
                  ))}
                  {selected.impact.blindSpots.map((spot, index) => (
                    <div className="sn-impact-empty" key={`blind-${index}`}>· {spot}</div>
                  ))}
                </div>

                <div className="sn-change-section">
                  <strong>5. 验证方案</strong>
                  {selected.verificationPlan.map((item, index) => (
                    <div className="sn-impact-row" key={`verify-${index}`}>
                      <code>{item.kind}</code>
                      <span>{item.description}{item.command ? `：${item.command}` : ''}</span>
                    </div>
                  ))}
                </div>

                <div className="sn-change-section">
                  <strong>6. 用户决策</strong>
                  <p className="help-text">
                    批准只表示计划通过，不代表执行授权；写入项目文件需要后续独立阶段。
                  </p>
                  {selected.decision.note && <p>备注：{selected.decision.note}</p>}
                  <p className="help-text">写入项目文件：{selected.decision.writePerformed ? '是' : '否'}</p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
