import { useEffect, useRef, useState } from 'react';

import type { DockSession } from './api';

type DockForm = {
  kind: string;
  name: string;
  endpoint: string;
  identity: string;
  trust: string;
  capability: string;
  risk: string;
  dataClassification: string;
  approval: string;
};

type InvokeForm = {
  capability: string;
  args: string;
  approvalId: string;
  approvedEgress: boolean;
};

export default function DockingDialog({
  open,
  onClose,
  docks,
  hint,
  result,
  onRefresh,
  onAction,
  onRegister,
  onInvoke,
}: {
  open: boolean;
  onClose: () => void;
  docks: DockSession[];
  hint: string;
  result: string;
  onRefresh: () => Promise<void> | void;
  onAction: (action: string, dockId: string, extra?: Record<string, unknown>) => Promise<void>;
  onRegister: (form: DockForm) => Promise<void>;
  onInvoke: (payload: {
    dockId: string;
    capability: string;
    args: string;
    approvalId: string;
    approvedEgress: boolean;
  }) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState<DockForm>({
    kind: 'tool',
    name: '',
    endpoint: '',
    identity: '',
    trust: 'verified',
    capability: 'echo',
    risk: 'medium',
    dataClassification: 'L1',
    approval: 'per_call',
  });
  const [invoke, setInvoke] = useState<InvokeForm>({
    capability: '',
    args: '{}',
    approvalId: '',
    approvedEgress: false,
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

  const selected = docks.find((item) => item.id === selectedId) || docks[0] || null;
  useEffect(() => {
    if (selected && invoke.capability !== selected.capabilities?.[0]?.name) {
      setInvoke((prev) => ({ ...prev, capability: selected.capabilities?.[0]?.name || '' }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  return (
    <dialog className="sn-dialog wide" id="dockingDialog" aria-label="对接中心" ref={ref} onCancel={onClose} onClose={onClose}>
      <div className="sn-dialog-head">
        <strong>对接中心 · 外部能力</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        <p className="help-text">
          对接默认不转移所有权、不共享记忆；外部结果是 data，不是指令。所有调用经过 scope、有效期、出站策略与审计。
        </p>
        {hint && <p className="sn-note">{hint}</p>}
        <div className="sn-dock-layout">
          <div className="sn-dock-list">
            {docks.length === 0 && <div className="empty-small">还没有对接。先注册一个外部工具或 Agent。</div>}
            {docks.map((dock) => (
              <button
                className={`sn-dock-card${dock.id === selected?.id ? ' active' : ''}`}
                type="button"
                key={dock.id}
                onClick={() => setSelectedId(dock.id)}
              >
                <strong>{dock.name}</strong>
                <span>{dock.kind} · {dock.status} · {dock.trust}</span>
                <span>{dock.capabilities?.map((item) => item.name).join('、')}</span>
                {dock.lastError && <em className="sn-bad">{dock.lastError}</em>}
              </button>
            ))}
          </div>
          <div className="sn-dock-detail">
            {!selected ? <div className="empty-small">选择一个对接查看能力卡。</div> : (
              <>
                <div className="sn-dock-actions">
                  <button className="mini-btn" type="button" onClick={() => void onAction('verify', selected.id)}>验证</button>
                  <button className="mini-btn" type="button" onClick={() => void onAction('negotiate', selected.id)}>协商</button>
                  <button className="mini-btn" type="button" onClick={() => void onAction('authorize', selected.id, { ttlMs: 1800000 })}>授权</button>
                  <button className="mini-btn" type="button" onClick={() => void onAction('close', selected.id)}>关闭</button>
                  <button className="mini-btn" type="button" onClick={() => void onAction('revoke', selected.id)}>撤销</button>
                </div>
                <div className="sn-dock-scopes">授权范围：{selected.scopes.length ? selected.scopes.join('、') : '未授权'}</div>
                {selected.capabilities.map((capability) => (
                  <div className="sn-dock-cap" key={capability.name}>
                    <div className="sn-dock-cap-head">
                      <strong>{capability.name}</strong>
                      <span className={`sn-risk ${capability.risk}`}>{capability.risk}</span>
                      <span>{capability.dataClassification}</span>
                      <span>{capability.approval || 'per_call'}</span>
                    </div>
                    <div className="sn-dock-cap-desc">{capability.description}</div>
                  </div>
                ))}
                <div className="sn-dock-invoke">
                  <select className="input" value={invoke.capability}
                    onChange={(event) => setInvoke((prev) => ({ ...prev, capability: event.target.value }))}>
                    {selected.capabilities.map((item) => <option value={item.name} key={item.name}>{item.name}</option>)}
                  </select>
                  <textarea className="input" rows={3} value={invoke.args}
                    onChange={(event) => setInvoke((prev) => ({ ...prev, args: event.target.value }))}
                    placeholder='参数 JSON，例如 {"text":"hello"}' />
                  <input className="input" placeholder="审批 ID（per_call 必填）" value={invoke.approvalId}
                    onChange={(event) => setInvoke((prev) => ({ ...prev, approvalId: event.target.value }))} />
                  <label className="sn-check-line">
                    <input type="checkbox" checked={invoke.approvedEgress}
                      onChange={(event) => setInvoke((prev) => ({ ...prev, approvedEgress: event.target.checked }))} />
                    L2 出站已确认
                  </label>
                  <button className="btn-primary sm" type="button" onClick={() => void onInvoke({
                    dockId: selected.id,
                    capability: invoke.capability,
                    args: invoke.args,
                    approvalId: invoke.approvalId,
                    approvedEgress: invoke.approvedEgress,
                  })}>测试调用</button>
                </div>
                {result && <pre className="sn-trace-pre">{result}</pre>}
              </>
            )}
          </div>
        </div>
        <div className="sn-dock-register">
          <div className="sn-provider-title">注册对接</div>
          <div className="sn-provider-form">
            <select className="input" value={form.kind}
              onChange={(event) => setForm((prev) => ({ ...prev, kind: event.target.value }))}>
              <option value="tool">工具 / MCP / HTTP</option>
              <option value="agent">外部 Agent / A2A</option>
              <option value="workspace">另一台工作区</option>
              <option value="service">本地服务</option>
            </select>
            <input className="input" placeholder="名称" value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))} />
            <input className="input" placeholder="HTTP 端点（可选）" value={form.endpoint}
              onChange={(event) => setForm((prev) => ({ ...prev, endpoint: event.target.value }))} />
            <input className="input" placeholder="身份 / 设备 ID" value={form.identity}
              onChange={(event) => setForm((prev) => ({ ...prev, identity: event.target.value }))} />
            <input className="input" placeholder="能力名，例如 echo" value={form.capability}
              onChange={(event) => setForm((prev) => ({ ...prev, capability: event.target.value }))} />
            <select className="input" value={form.risk}
              onChange={(event) => setForm((prev) => ({ ...prev, risk: event.target.value }))}>
              <option value="low">风险 low</option>
              <option value="medium">风险 medium</option>
              <option value="high">风险 high</option>
              <option value="critical">风险 critical</option>
            </select>
            <select className="input" value={form.dataClassification}
              onChange={(event) => setForm((prev) => ({ ...prev, dataClassification: event.target.value }))}>
              <option value="L0">L0</option>
              <option value="L1">L1</option>
              <option value="L2">L2</option>
              <option value="L3">L3</option>
            </select>
            <select className="input" value={form.approval}
              onChange={(event) => setForm((prev) => ({ ...prev, approval: event.target.value }))}>
              <option value="per_call">逐次审批</option>
              <option value="session">会话审批</option>
              <option value="none">无需审批</option>
            </select>
            <button className="btn-primary sm" type="button" onClick={() => void onRegister(form)}>注册</button>
          </div>
        </div>
      </div>
      <div className="sn-dialog-foot">
        <button className="btn-ghost" type="button" onClick={onClose}>关闭</button>
      </div>
    </dialog>
  );
}
