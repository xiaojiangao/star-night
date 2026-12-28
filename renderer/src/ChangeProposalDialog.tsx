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

type Candidate = {
  id: string;
  proposalId: string;
  version: number;
  status: 'generated' | 'validated' | 'out_of_scope' | 'failed';
  source: string;
  error?: { code: string; message: string };
  scope: {
    allowedFiles: string[];
    changedFiles: string[];
    violations: { path: string; reason: string }[];
  };
  files: {
    path: string;
    before: string;
    after: string;
    diff: string;
    stats: { added: number; removed: number };
    checks: {
      format: string;
      syntax: { status: string; detail: string };
    };
  }[];
  checks: {
    candidateDiff: { status: string; reasons: string[] };
    static: { status: string; files: { path: string; status: string; detail: string }[] };
    baselineTest: {
      status: string;
      testStatus?: string;
      execution?: string;
      detail?: string;
      command?: string | null;
      exitCode?: number | null;
      durationMs?: number;
      projectUnchanged?: boolean | null;
      changedFiles?: string[];
      copy?: { status: string; detail: string };
      cleanup?: { status: string; detail: string };
    };
    behavior: { status: string; detail: string };
    projectWrite: { status: string; detail: string };
  };
  impact?: {
    basis: string;
    counts?: Record<string, number>;
    features?: { name: string; file: string; line: number; routes: { path: string; line: number }[] }[];
    blindSpots?: string[];
    status?: string;
    reason?: string;
  };
  createdAt: number;
};

type SandboxResult = {
  status: 'PASS' | 'FAIL' | 'INCOMPLETE' | 'BLOCKED';
  candidateId?: string;
  staticChecks?: {
    status: string;
    detail?: string;
    source?: string;
    historical?: string | null;
    files?: { path: string; status: string; detail: string }[];
  };
  apply?: { status: string; error?: string | null };
  targetedTests?: {
    status: string;
    cases?: { name: string; status: string }[];
    detail?: string;
    timedOut?: boolean;
  };
  regressionTests?: {
    status: string;
    detail?: string;
    suites?: {
      file: string;
      status: string;
      testCount?: number;
      failedCount?: number;
      detail?: string;
    }[];
  };
  originalIntegrity?: {
    unchanged: boolean | null;
    changedFiles?: string[];
    snapshotComplete?: boolean;
  };
  sandbox?: {
    isolationLevel: string;
    copyCleanup?: { status: string; detail?: string };
    processTreeCleanup?: { status: string; detail?: string };
  };
  limitations?: string[];
  error?: { code: string; message: string } | null;
};

type CandidateApplyResult = {
  candidateId: string;
  sessionId: string;
  proposalId: string;
  acceptanceId: string;
  approvalId: string;
  transactionId: string;
  transaction?: { status?: string; verification?: unknown; [key: string]: unknown };
  verification?: unknown;
};

type CandidateSaveResult = {
  transactionId: string;
  approvalId: string;
  transaction?: { status?: string; [key: string]: unknown };
  version?: { id?: string } | null;
  idempotent?: boolean;
};

type CandidateRollbackResult = {
  transactionId: string;
  candidateId: string;
  restoredHash: string;
  documentVersion?: { id?: string; versionNumber?: number } | null;
  rolledBackAt: number;
};

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  reviewed: '已审阅',
  approved: '已批准',
  rejected: '已拒绝',
  generated: '已生成',
  validated: '已验证',
  out_of_scope: '越界',
  failed: '失败',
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
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [sandboxResults, setSandboxResults] = useState<Record<string, SandboxResult>>({});
  const [applyBusy, setApplyBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [applyResults, setApplyResults] = useState<Record<string, CandidateApplyResult>>({});
  const [saveResults, setSaveResults] = useState<Record<string, CandidateSaveResult>>({});
  const [rollbackBusy, setRollbackBusy] = useState(false);
  const [rollbackResults, setRollbackResults] = useState<Record<string, CandidateRollbackResult>>({});
  const [generations, setGenerations] = useState<Record<string, {
    provider?: string;
    model?: string;
    requestCount?: number;
    durationMs?: number;
    usage?: Record<string, unknown> | null;
    error?: string;
  }>>({});
  const [hint, setHint] = useState('');
  const selected = proposals.find((item) => item.id === selectedId) || proposals[0] || null;
  const selectedCandidate = candidates.find((item) => item.id === selectedCandidateId)
    || candidates[0]
    || null;
  const selectedSandbox = selectedCandidate
    ? sandboxResults[selectedCandidate.id] || null
    : null;
  const selectedGeneration = selectedCandidate
    ? generations[selectedCandidate.id] || null
    : null;
  const selectedApply = selectedCandidate
    ? applyResults[selectedCandidate.id] || null
    : null;
  const selectedSave = selectedCandidate
    ? saveResults[selectedCandidate.id] || null
    : null;
  const selectedRollback = selectedCandidate
    ? rollbackResults[selectedCandidate.id] || null
    : null;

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

  async function loadCandidates(proposalId: string) {
    if (!root || !proposalId) {
      setCandidates([]);
      setSelectedCandidateId('');
      return;
    }
    try {
      const data = await api<{ candidates: Candidate[] }>(
        `/api/change-proposals/candidates?root=${encodeURIComponent(root)}&proposalId=${encodeURIComponent(proposalId)}`,
      );
      setCandidates(data.candidates || []);
      setSelectedCandidateId((current) => (
        data.candidates?.some((item) => item.id === current)
          ? current
          : data.candidates?.[0]?.id || ''
      ));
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

  useEffect(() => {
    if (selected?.id) void loadCandidates(selected.id);
    else {
      setCandidates([]);
      setSelectedCandidateId('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, root]);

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

  async function generateCandidate() {
    if (!root || !selected) return;
    if (selected.status !== 'reviewed') {
      setHint('只有已审阅的提案可以生成候选 Diff。');
      return;
    }
    setBusy(true);
    setHint('');
    try {
      const data = await api<{
        candidate: Candidate;
        generation?: {
          provider?: string;
          model?: string;
          requestCount?: number;
          durationMs?: number;
          usage?: Record<string, unknown> | null;
          error?: string;
        };
      }>('/api/change-proposals/candidates', {
        method: 'POST',
        body: JSON.stringify({
          root,
          proposalId: selected.id,
          runBaseline: false,
        }),
      });
      setCandidates((prev) => [data.candidate, ...prev]);
      setSelectedCandidateId(data.candidate.id);
      const generation = data.generation;
      if (generation) {
        setGenerations((prev) => ({ ...prev, [data.candidate.id]: generation }));
      }
      pushToast(
        '候选 Diff 已生成',
        data.candidate.status === 'validated'
          ? generation
            ? `${generation.provider || ''}/${generation.model || ''} · ${generation.durationMs ?? 0}ms · 请求 ${generation.requestCount ?? 0} 次`
            : '范围与静态检查通过；未写入项目文件。'
          : `结果：${STATUS_LABEL[data.candidate.status] || data.candidate.status}`,
        data.candidate.status === 'validated' ? 'success' : 'warn',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function validateCandidate() {
    if (!root || !selectedCandidate) return;
    if (selectedCandidate.status !== 'validated') {
      setHint('只有已验证的候选 Diff 可以进入沙箱验证。');
      return;
    }
    setSandboxBusy(true);
    setHint('');
    try {
      const data = await api<{ result: SandboxResult }>('/api/change-proposals/sandbox', {
        method: 'POST',
        body: JSON.stringify({ root, candidateId: selectedCandidate.id }),
      });
      setSandboxResults((prev) => ({ ...prev, [selectedCandidate.id]: data.result }));
      const result = data.result;
      pushToast(
        `沙箱验证：${result.status}`,
        result.status === 'PASS'
          ? '候选在当前验证范围内通过；不代表允许 Apply。'
          : result.error?.message || '请查看验证结果与限制。',
        result.status === 'PASS' ? 'success' : 'warn',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setSandboxBusy(false);
    }
  }

  async function applyCandidate() {
    if (!root || !selectedCandidate) return;
    if (selectedSandbox?.status !== 'PASS') {
      setHint('必须先完成沙箱验证（PASS）才能 Apply。');
      return;
    }
    setApplyBusy(true);
    setHint('');
    try {
      const data = await api<CandidateApplyResult>('/api/change-proposals/apply', {
        method: 'POST',
        body: JSON.stringify({ root, candidateId: selectedCandidate.id }),
      });
      setApplyResults((prev) => ({ ...prev, [selectedCandidate.id]: data }));
      pushToast(
        '候选已应用到工作副本',
        '尚未写入项目文件；保存需要再次明确确认。',
        'success',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setApplyBusy(false);
    }
  }

  async function saveCandidate() {
    if (!root || !selectedApply) return;
    setSaveBusy(true);
    setHint('');
    try {
      const data = await api<CandidateSaveResult>('/api/change-proposals/save', {
        method: 'POST',
        body: JSON.stringify({
          root,
          transactionId: selectedApply.transactionId,
        }),
      });
      if (selectedCandidate) {
        setSaveResults((prev) => ({ ...prev, [selectedCandidate.id]: data }));
      }
      pushToast(
        '候选已保存到项目',
        data.version?.id ? `版本 ${data.version.id}` : '项目文件已写入。',
        'success',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setSaveBusy(false);
    }
  }

  async function rollbackCandidate() {
    if (!root || !selectedApply || !selectedSave) return;
    setRollbackBusy(true);
    setHint('');
    try {
      const data = await api<CandidateRollbackResult>('/api/change-proposals/rollback', {
        method: 'POST',
        body: JSON.stringify({
          root,
          transactionId: selectedApply.transactionId,
        }),
      });
      if (selectedCandidate) {
        setRollbackResults((prev) => ({ ...prev, [selectedCandidate.id]: data }));
      }
      pushToast(
        '候选已回滚',
        `已恢复原始文件哈希 ${data.restoredHash.slice(0, 12)}…`,
        'success',
      );
    } catch (error) {
      setHint((error as Error).message);
    } finally {
      setRollbackBusy(false);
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
          提案是审查对象，不是自动修改。批准仅代表计划通过；默认不写项目文件，只有候选经沙箱验证并 Apply 后，Save 才会写入当前项目（需全量回归与再次确认）。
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
                      ? '尚未生成候选 Diff。'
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
                    批准只表示计划通过，不代表执行授权；实际写入以候选的沙箱验证、Apply 与 Save 状态为准。
                  </p>
                  {selected.decision.note && <p>备注：{selected.decision.note}</p>}
                  <p className="help-text">
                    提案记录中的写入标记：{selected.decision.writePerformed ? '是' : '否'}
                    （实际结果见候选 Apply/Save 状态）
                  </p>
                </div>

                <div className="sn-change-section">
                  <strong>候选 Diff 验证</strong>
                  <p className="help-text">
                    候选 Diff 只读生成与检查，不应用、不写入项目文件。基线测试针对当前项目，不代表候选代码行为测试。
                  </p>
                  {candidates.length === 0 && (
                    <span className="sn-change-status draft">未生成</span>
                  )}
                  {selected.status === 'reviewed' && (
                    <button className="mini-btn" type="button" disabled={busy}
                      onClick={() => void generateCandidate()}>
                      {busy ? '生成中…' : '生成候选 Diff'}
                    </button>
                  )}
                  {selected.status !== 'reviewed' && (
                    <p className="help-text">只有已审阅提案可以生成候选 Diff。</p>
                  )}

                  {candidates.length > 0 && (
                    <div className="sn-candidate-list">
                      {candidates.map((candidate) => (
                        <button
                          className={`sn-candidate-chip${candidate.id === selectedCandidate?.id ? ' active' : ''}`}
                          type="button"
                          key={candidate.id}
                          onClick={() => setSelectedCandidateId(candidate.id)}
                        >
                          v{candidate.version} · {STATUS_LABEL[candidate.status] || candidate.status}
                        </button>
                      ))}
                    </div>
                  )}

                  {selectedCandidate && (
                    <div className="sn-candidate-detail">
                      {selectedGeneration && (
                        <p className="help-text">
                          生成：{selectedGeneration.provider || 'unknown'}/{selectedGeneration.model || 'unknown'}
                          {' · '}请求 {selectedGeneration.requestCount ?? 0} 次
                          {' · '}{selectedGeneration.durationMs ?? 0}ms
                          {selectedGeneration.error ? ` · ${selectedGeneration.error}` : ''}
                        </p>
                      )}
                      <div className="sn-candidate-checks">
                        <span>候选 Diff 检查：{selectedCandidate.checks.candidateDiff.status.toUpperCase()}</span>
                        <span>静态检查：{selectedCandidate.checks.static.status}</span>
                        <span className={`baseline-${selectedCandidate.checks.baselineTest.status}`}>
                          当前项目基线测试：{selectedCandidate.checks.baselineTest.status}
                          {selectedCandidate.checks.baselineTest.execution === 'temp_copy' ? '（临时副本）' : ''}
                        </span>
                        <span>候选代码行为测试：未执行</span>
                        <span>候选代码实际影响：尚未验证</span>
                        <span>项目文件写入：否</span>
                      </div>
                      {selectedCandidate.checks.baselineTest.execution === 'temp_copy' && (
                        <p className="help-text">基线测试在独立临时副本中执行，原项目目录只读，候选 Diff 未应用到副本。</p>
                      )}
                      {selectedCandidate.checks.baselineTest.detail && (
                        <p className="help-text">{selectedCandidate.checks.baselineTest.detail}</p>
                      )}
                      {(selectedCandidate.checks.baselineTest.changedFiles ?? []).length > 0 && (
                        <p className="sn-bad">
                          原项目文件在基线测试期间发生变化：{(selectedCandidate.checks.baselineTest.changedFiles ?? []).join('、')}
                        </p>
                      )}
                      {selectedCandidate.error && (
                        <p className="sn-bad">{selectedCandidate.error.code}: {selectedCandidate.error.message}</p>
                      )}
                      {selectedCandidate.scope.violations.length > 0 && (
                        <div>
                          <strong>范围越界</strong>
                          {selectedCandidate.scope.violations.map((item) => (
                            <p className="sn-bad" key={`${item.path}:${item.reason}`}>
                              {item.path}：{item.reason}
                            </p>
                          ))}
                        </div>
                      )}

                      <div className="sn-change-section">
                        <strong>沙箱行为验证</strong>
                        <p className="help-text">
                          在隔离临时副本中应用候选并运行定向/回归测试；不写入项目文件，也不授权 Apply。
                        </p>
                        <button
                          className="mini-btn"
                          type="button"
                          id="changeProposalSandboxBtn"
                          disabled={sandboxBusy || selectedCandidate.status !== 'validated'}
                          onClick={() => void validateCandidate()}
                        >
                          {sandboxBusy ? '验证中…' : '沙箱验证'}
                        </button>
                        {selectedCandidate.status !== 'validated' && (
                          <p className="help-text">只有已验证的候选 Diff 可以进入沙箱验证。</p>
                        )}
                        {selectedSandbox && (
                          <div className={`sn-sandbox-result ${selectedSandbox.status.toLowerCase()}`}>
                            <div className="sn-sandbox-head">
                              <strong>沙箱验证：{selectedSandbox.status}</strong>
                              <span>{selectedSandbox.sandbox?.isolationLevel || 'L0'}</span>
                            </div>
                            <p>
                              静态检查：{selectedSandbox.staticChecks?.status || 'n/a'}
                              （副本实际 · 历史 {selectedSandbox.staticChecks?.historical || 'n/a'}）
                            </p>
                            <p>
                              定向测试：{selectedSandbox.targetedTests?.status || 'n/a'}
                              {selectedSandbox.targetedTests?.detail ? ` · ${selectedSandbox.targetedTests.detail}` : ''}
                            </p>
                            <p>
                              回归测试：{selectedSandbox.regressionTests?.status || 'n/a'}
                              {selectedSandbox.regressionTests?.detail ? ` · ${selectedSandbox.regressionTests.detail}` : ''}
                            </p>
                            <p>
                              原项目完整性：{selectedSandbox.originalIntegrity?.unchanged === true ? '未变化' : selectedSandbox.originalIntegrity?.unchanged === false ? '发生变化' : '未确认'}
                              {' · '}副本清理：{selectedSandbox.sandbox?.copyCleanup?.status || 'n/a'}
                              {' · '}进程清理：{selectedSandbox.sandbox?.processTreeCleanup?.status || 'n/a'}
                            </p>
                            {(selectedSandbox.targetedTests?.cases || []).map((item) => (
                              <div className="sn-impact-row" key={`sandbox-case-${item.name}`}>
                                <span className={item.status === 'fail' ? 'sn-bad' : ''}>{item.status.toUpperCase()}</span>
                                <span>{item.name}</span>
                              </div>
                            ))}
                            {(selectedSandbox.regressionTests?.suites || []).map((suite) => (
                              <div className="sn-impact-row" key={`sandbox-suite-${suite.file}`}>
                                <span className={suite.status === 'fail' ? 'sn-bad' : ''}>{suite.status.toUpperCase()}</span>
                                <code>{suite.file}</code>
                                <span>{suite.detail || ''}</span>
                              </div>
                            ))}
                            {selectedSandbox.error && (
                              <p className="sn-bad">
                                {selectedSandbox.error.code}: {selectedSandbox.error.message}
                              </p>
                            )}
                            {(selectedSandbox.limitations || []).map((item, index) => (
                              <div className="sn-impact-empty" key={`sandbox-limit-${index}`}>· {item}</div>
                            ))}
                            {selectedSandbox.status === 'PASS' && !selectedApply && (
                              <button
                                className="mini-btn"
                                type="button"
                                id="changeProposalApplyBtn"
                                disabled={applyBusy}
                                onClick={() => void applyCandidate()}
                              >
                                {applyBusy ? '应用中…' : '应用到工作副本（不写项目文件）'}
                              </button>
                            )}
                            {selectedApply && (
                              <div className="sn-impact-section">
                                <strong>Apply 状态：{selectedApply.transaction?.status || 'verified'}</strong>
                                <p className="help-text">
                                  候选已应用到工作副本，尚未写入项目文件。
                                </p>
                                {!selectedSave && (
                                  <button
                                    className="mini-btn"
                                    type="button"
                                    id="changeProposalSaveBtn"
                                    disabled={saveBusy}
                                    onClick={() => void saveCandidate()}
                                  >
                                    {saveBusy ? '全量回归 / 保存中…' : '保存到项目（全量回归 + 再次确认）'}
                                  </button>
                                )}
                                {selectedSave && (
                                  <>
                                    <p>
                                      已保存到项目
                                      {selectedSave.version?.id
                                        ? ` · 版本 ${selectedSave.version.id}`
                                        : ''}
                                    </p>
                                    {!selectedRollback && (
                                      <button
                                        className="mini-btn"
                                        type="button"
                                        id="changeProposalRollbackBtn"
                                        disabled={rollbackBusy}
                                        onClick={() => void rollbackCandidate()}
                                      >
                                        {rollbackBusy ? '回滚中…' : '撤销已保存候选（恢复原文件）'}
                                      </button>
                                    )}
                                    {selectedRollback && (
                                      <p className="sn-bad">
                                        已回滚 · 原始哈希 {selectedRollback.restoredHash.slice(0, 12)}…
                                        {selectedRollback.documentVersion?.versionNumber
                                          ? ` · 文档版本 ${selectedRollback.documentVersion.versionNumber}`
                                          : ''}
                                      </p>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                            <p className="help-text">
                              沙箱 PASS 只代表当前验证范围通过；Apply 只写工作副本，Save 才会写项目文件。
                              INCOMPLETE / BLOCKED 不是成功。
                            </p>
                          </div>
                        )}
                      </div>

                      {selectedCandidate.files.map((file) => (
                        <details className="sn-candidate-file" key={file.path}>
                          <summary>
                            <code>{file.path}</code>
                            <span>+{file.stats.added} / -{file.stats.removed}</span>
                            <span className={`sn-change-status ${file.checks.syntax.status === 'fail' ? 'rejected' : 'approved'}`}>
                              语法 {file.checks.syntax.status}
                            </span>
                          </summary>
                          <pre className="sn-candidate-diff">{file.diff}</pre>
                          <details>
                            <summary>修改前</summary>
                            <pre className="sn-candidate-code">{file.before}</pre>
                          </details>
                          <details>
                            <summary>修改后</summary>
                            <pre className="sn-candidate-code">{file.after}</pre>
                          </details>
                        </details>
                      ))}

                      {selectedCandidate.impact && (
                        <div className="sn-impact-section">
                          <strong>影响范围重算 · 基于当前代码</strong>
                          {selectedCandidate.impact.counts && (
                            <p>
                              直接 {selectedCandidate.impact.counts.directProduction ?? 0} ·
                              间接 {selectedCandidate.impact.counts.indirectProduction ?? 0} ·
                              用户入口 {selectedCandidate.impact.counts.features ?? 0}
                            </p>
                          )}
                          {selectedCandidate.impact.status === 'not_computed' && (
                            <p className="help-text">{selectedCandidate.impact.reason}</p>
                          )}
                          {(selectedCandidate.impact.features || []).map((feature) => (
                            <div className="sn-impact-row" key={`candidate-${feature.file}:${feature.name}`}>
                              <code>{feature.file}:{feature.line}</code>
                              <span>{feature.name} → {feature.routes.map((route) => route.path).join('、') || '无路由'}</span>
                            </div>
                          ))}
                          {(selectedCandidate.impact.blindSpots || []).map((spot, index) => (
                            <div className="sn-impact-empty" key={`candidate-blind-${index}`}>· {spot}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
