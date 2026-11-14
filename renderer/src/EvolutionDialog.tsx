import { useEffect, useRef, useState } from 'react';

import type { EvolutionProposal } from './api';

type ProposalForm = {
  kind: string;
  risk: string;
  title: string;
  source: string;
  diff: string;
  regressionSet: string;
  score: string;
  artifact: string;
};

export default function EvolutionDialog({
  open,
  onClose,
  proposals,
  hint,
  onRefresh,
  onAction,
  onPropose,
}: {
  open: boolean;
  onClose: () => void;
  proposals: EvolutionProposal[];
  hint: string;
  onRefresh: () => Promise<void> | void;
  onAction: (action: string, id: string, extra?: Record<string, unknown>) => Promise<void>;
  onPropose: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [selectedId, setSelectedId] = useState('');
  const [metric, setMetric] = useState({ baseline: '1', candidate: '1' });
  const [form, setForm] = useState<ProposalForm>({
    kind: 'memory',
    risk: 'low',
    title: '',
    source: '',
    diff: '',
    regressionSet: 'answer-fixture-v1',
    score: '0.9',
    artifact: '',
  });

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      void onRefresh();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const selected = proposals.find((item) => item.id === selectedId) || proposals[0] || null;

  async function submitProposal() {
    await onPropose({
      kind: form.kind,
      risk: form.risk,
      title: form.title,
      sourceSamples: [{ ref: form.source || 'manual', quote: form.source || form.title }],
      diff: { text: form.diff || form.title },
      evaluation: {
        regressionSet: form.regressionSet,
        score: Number(form.score) || 0,
      },
      artifact: form.artifact
        ? {
          kind: form.kind === 'rule' ? 'rules' : form.kind === 'skill' ? 'skill' : 'json',
          content: form.artifact,
        }
        : null,
      autoDeploy: false,
    });
  }

  return (
    <dialog className="sn-dialog wide" id="evolutionDialog" ref={ref} aria-label="受控自进化" onCancel={onClose} onClose={onClose}>
      <div className="sn-dialog-head">
        <strong>受控自进化</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        <p className="help-text">
          变更必须有来源样本、diff、回归评测与风险等级；低风险可自动生效并可撤销，中风险必须批准；安全、权限、审计、代码对象不可进化。
        </p>
        {hint && <p className="sn-note">{hint}</p>}
        <div className="sn-dock-layout">
          <div className="sn-dock-list">
            {proposals.length === 0 && <div className="empty-small">还没有提案。</div>}
            {proposals.map((proposal) => (
              <button className={`sn-dock-card${proposal.id === selected?.id ? ' active' : ''}`}
                type="button" key={proposal.id} onClick={() => setSelectedId(proposal.id)}>
                <strong>{proposal.title}</strong>
                <span>{proposal.kind} · {proposal.risk} · {proposal.status}</span>
                <span>{proposal.evaluation?.regressionSet} · {proposal.evaluation?.score}</span>
                {proposal.error && <em className="sn-bad">{proposal.error}</em>}
              </button>
            ))}
          </div>
          <div className="sn-dock-detail">
            {!selected ? <div className="empty-small">选择一个提案。</div> : (
              <>
                <div className="sn-dock-actions">
                  {['proposed', 'shadow'].includes(selected.status) && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('approve', selected.id)}>批准</button>
                  )}
                  {selected.status === 'proposed' && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('shadow', selected.id)}>进入 shadow</button>
                  )}
                  {selected.status === 'approved' && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('shadow', selected.id)}>进入 shadow</button>
                  )}
                  {selected.status === 'approved' && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('deploy', selected.id)}>部署</button>
                  )}
                  {selected.status === 'shadow' && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('activate', selected.id)}>激活</button>
                  )}
                  {['deployed', 'shadow'].includes(selected.status) && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('rollback', selected.id)}>撤销</button>
                  )}
                  {selected.status === 'proposed' && (
                    <button className="mini-btn" type="button" onClick={() => void onAction('reject', selected.id)}>拒绝</button>
                  )}
                </div>
                <div className="sn-dock-scopes">
                  diff：<code>{JSON.stringify(selected.diff)}</code>
                </div>
                <div className="sn-dock-scopes">
                  来源：{selected.sourceSamples.map((sample) => sample.quote || sample.ref).join('、')}
                </div>
                {selected.metrics && (
                  <div className="sn-dock-scopes">
                    指标：baseline {selected.metrics.baseline} → candidate {selected.metrics.candidate}
                  </div>
                )}
                {selected.status === 'shadow' && (
                  <div className="sn-provider-form">
                    <input className="input" value={metric.baseline}
                      onChange={(event) => setMetric((prev) => ({ ...prev, baseline: event.target.value }))}
                      placeholder="baseline" />
                    <input className="input" value={metric.candidate}
                      onChange={(event) => setMetric((prev) => ({ ...prev, candidate: event.target.value }))}
                      placeholder="candidate" />
                    <button className="btn-primary sm" type="button" onClick={() => void onAction('metric', selected.id, {
                      baseline: Number(metric.baseline),
                      candidate: Number(metric.candidate),
                    })}>记录 shadow 指标</button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        <div className="sn-dock-register">
          <div className="sn-provider-title">新建提案</div>
          <div className="sn-provider-form">
            <select className="input" value={form.kind}
              onChange={(event) => setForm((prev) => ({
                ...prev,
                kind: event.target.value,
                risk: ['rule', 'skill', 'prompt'].includes(event.target.value) ? 'medium' : prev.risk,
              }))}>
              <option value="memory">记忆合并</option>
              <option value="route">路由调整</option>
              <option value="retrieval">检索权重</option>
              <option value="rule">项目规则</option>
              <option value="skill">技能草稿</option>
              <option value="prompt">Prompt 模板</option>
            </select>
            <select className="input" value={form.risk}
              onChange={(event) => setForm((prev) => ({ ...prev, risk: event.target.value }))}>
              <option value="low">低风险</option>
              <option value="medium">中风险</option>
              <option value="high">高风险</option>
            </select>
            <input className="input" placeholder="标题" value={form.title}
              onChange={(event) => setForm((prev) => ({ ...prev, title: event.target.value }))} />
            <input className="input" placeholder="来源样本 / 引用" value={form.source}
              onChange={(event) => setForm((prev) => ({ ...prev, source: event.target.value }))} />
            <input className="input" placeholder="diff 说明" value={form.diff}
              onChange={(event) => setForm((prev) => ({ ...prev, diff: event.target.value }))} />
            <input className="input" placeholder="回归集" value={form.regressionSet}
              onChange={(event) => setForm((prev) => ({ ...prev, regressionSet: event.target.value }))} />
            <input className="input" placeholder="评测分数 0-1" value={form.score}
              onChange={(event) => setForm((prev) => ({ ...prev, score: event.target.value }))} />
            <textarea className="input" rows={3} placeholder="工件内容（规则/技能；可选）" value={form.artifact}
              onChange={(event) => setForm((prev) => ({ ...prev, artifact: event.target.value }))} />
            <button className="btn-primary sm" type="button" onClick={() => void submitProposal()}>提交提案</button>
          </div>
        </div>
      </div>
      <div className="sn-dialog-foot">
        <button className="btn-ghost" type="button" onClick={onClose}>关闭</button>
      </div>
    </dialog>
  );
}
