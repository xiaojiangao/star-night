import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  ContractSessionView,
  DiagnosticIssueView,
  DockSession,
  RegistryEntryView,
} from './api';
import ClusterDashboardTab from './ClusterDashboardTab';
import './styles/docking-v2.css';

type DockProtocol = 'mcp-stdio' | 'mcp-http' | 'a2a' | 'local-worker' | 'service';
type RegistryTab = 'registry' | 'contracts' | 'cluster';

type DockForm = {
  kind: string;
  protocol: DockProtocol;
  name: string;
  endpoint: string;
  identity: string;
  trust: 'unverified';
  capability: string;
  risk: string;
  dataClassification: string;
  approval: string;
  tags: string;
  dataKeys: string;
};

type InvokeForm = {
  capability: string;
  args: string;
  approvalId: string;
  approvedEgress: boolean;
  approvedL3: boolean;
};

const CONTRACT_FLOW: Array<{ state: ContractSessionView['state']; label: string }> = [
  { state: 'draft', label: '草稿' },
  { state: 'negotiating', label: '对齐契约' },
  { state: 'testing', label: '测试中' },
  { state: 'fixing_local', label: '各自改自己' },
  { state: 'retesting', label: '复测中' },
  { state: 'passed', label: '已通过' },
];

const EMPTY_FORM: DockForm = {
  kind: 'tool',
  protocol: 'mcp-http',
  name: '',
  endpoint: '',
  identity: '',
  trust: 'unverified',
  capability: 'echo',
  risk: 'medium',
  dataClassification: 'L1',
  approval: 'per_call',
  tags: '',
  dataKeys: '',
};

function formatTime(ts?: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return '—';
  }
}

function normalizeHealth(status: string): 'online' | 'degraded' | 'offline' {
  const s = status.toLowerCase();
  if (s === 'offline' || s === 'revoked' || s === 'closed' || s === 'error') return 'offline';
  if (s === 'degraded' || s === 'pending' || s === 'registered' || s === 'negotiating') return 'degraded';
  return 'online';
}

function splitCsv(text: string): string[] {
  return text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function pseudoDigest(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `sha256:${(h >>> 0).toString(16).padStart(8, '0')}…`;
}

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
  registryEntries,
  contractSessions: externalContracts,
  onFreezeContract,
  onMarkSelfFixReady,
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
  registryEntries?: RegistryEntryView[];
  contractSessions?: ContractSessionView[];
  onFreezeContract?: (sessionId: string) => Promise<void>;
  onMarkSelfFixReady?: (sessionId: string, actor: 'local' | 'peer') => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [activeTab, setActiveTab] = useState<RegistryTab>('registry');
  const [selectedId, setSelectedId] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [queryText, setQueryText] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<string[]>([]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState<DockForm>(EMPTY_FORM);
  const [invoke, setInvoke] = useState<InvokeForm>({
    capability: '',
    args: '{}',
    approvalId: '',
    approvedEgress: false,
    approvedL3: false,
  });

  // Local contract session workspace (used when backend does not yet supply contractSessions)
  const [localContracts, setLocalContracts] = useState<ContractSessionView[]>([]);
  const [selectedContractId, setSelectedContractId] = useState('');
  const [contractForm, setContractForm] = useState({
    localSystem: '',
    peerAgentId: '',
    schemaHint: '{"openapi":"3.1.0","paths":{}}',
    maxRounds: 5,
  });
  const [contractError, setContractError] = useState('');

  const contracts = externalContracts ?? localContracts;

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      void onRefresh();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const registryMetaById = useMemo(() => {
    const map = new Map<string, RegistryEntryView>();
    for (const entry of registryEntries ?? []) {
      map.set(entry.id, entry);
    }
    return map;
  }, [registryEntries]);

  const filteredDocks = useMemo(() => {
    const kw = queryText.trim().toLowerCase();
    return docks.filter((dock) => {
      const meta = registryMetaById.get(dock.id);
      const health = meta?.status ?? normalizeHealth(dock.status);
      if (kindFilter !== 'all' && dock.kind !== kindFilter && meta?.kind !== kindFilter) return false;
      if (statusFilter !== 'all' && health !== statusFilter) return false;
      if (!kw) return true;
      const haystack = [
        dock.name,
        dock.kind,
        dock.endpoint ?? '',
        dock.identity ?? '',
        ...(meta?.tags ?? []),
        ...(meta?.dataKeys ?? []),
        ...dock.capabilities.map((c) => c.name),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(kw);
    });
  }, [docks, kindFilter, queryText, registryMetaById, statusFilter]);

  const selected = filteredDocks.find((item) => item.id === selectedId) || filteredDocks[0] || null;
  const selectedMeta = selected ? registryMetaById.get(selected.id) : undefined;
  const selectedCaps = selected?.capabilities ?? [];

  // Fix: keep selected capability synchronized when either selected id OR capabilities list changes.
  useEffect(() => {
    const firstCap = selected?.capabilities?.[0]?.name || '';
    if (!selected) {
      if (invoke.capability) {
        setInvoke((prev) => ({ ...prev, capability: '', approvedL3: false }));
      }
      return;
    }
    const stillValid = selected.capabilities.some((item) => item.name === invoke.capability);
    if (!stillValid) {
      setInvoke((prev) => ({ ...prev, capability: firstCap, approvedL3: false }));
    }
  }, [selected?.id, selected?.capabilities, invoke.capability]);

  useEffect(() => {
    if (!selected) {
      setSelectedScopes([]);
      return;
    }
    setSelectedScopes(selected.scopes.length ? [...selected.scopes] : selected.capabilities.map((c) => c.name));
  }, [selected?.id, selected?.scopes, selected?.capabilities]);

  const activeCap = selectedCaps.find((c) => c.name === invoke.capability) ?? null;
  const isL3 = activeCap?.dataClassification === 'L3';
  const isL2OrAbove = isL3 || activeCap?.dataClassification === 'L2';
  const canInvoke =
    Boolean(selected && activeCap) &&
    (!isL2OrAbove || invoke.approvedEgress) &&
    (!isL3 || invoke.approvedL3);

  const selectedContract =
    contracts.find((item) => item.id === selectedContractId) || contracts[0] || null;

  const isRevokedOrClosed = selected
    ? ['revoked', 'closed'].includes(selected.status.toLowerCase())
    : true;
  const isVerified = selected
    ? ['verified', 'trusted', 'negotiated', 'authorized'].includes(selected.status.toLowerCase()) ||
      selected.trust === 'verified' ||
      selected.trust === 'trusted'
    : false;

  async function handleRegisterSubmit() {
    setFormError('');
    if (!form.name.trim()) {
      setFormError('请填写对接名称。');
      return;
    }
    if ((form.protocol === 'mcp-http' || form.protocol === 'a2a') && !form.endpoint.trim()) {
      setFormError('HTTP / A2A 协议需要填写端点地址。');
      return;
    }
    if (form.protocol === 'mcp-stdio' && !form.endpoint.trim()) {
      setFormError('MCP-stdio 协议请在端点栏填写启动命令。');
      return;
    }
    setSubmitting(true);
    try {
      // Force safe default `unverified`; trust upgrades only after live probe verification.
      await onRegister({
        ...form,
        name: form.name.trim(),
        endpoint: form.endpoint.trim(),
        identity: form.identity.trim(),
        trust: 'unverified',
        tags: splitCsv(form.tags).join(','),
        dataKeys: splitCsv(form.dataKeys).join(','),
      });
      setForm(EMPTY_FORM);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '注册失败，请检查参数。');
    } finally {
      setSubmitting(false);
    }
  }

  function toggleScope(scope: string) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope],
    );
  }

  function createLocalContractSession() {
    setContractError('');
    if (!contractForm.localSystem.trim() || !contractForm.peerAgentId.trim()) {
      setContractError('请填写本方系统名和对方 Agent ID。');
      return;
    }
    const id = `contract_${Date.now()}`;
    const next: ContractSessionView = {
      id,
      localSystem: contractForm.localSystem.trim(),
      peerAgentId: contractForm.peerAgentId.trim(),
      contractDigest: pseudoDigest(contractForm.schemaHint),
      state: 'draft',
      round: 0,
      maxRounds: Math.max(1, Number(contractForm.maxRounds) || 5),
      frozen: false,
      pendingIssues: [],
      escalationReason: null,
      updatedAt: Date.now(),
    };
    setLocalContracts((prev) => [next, ...prev]);
    setSelectedContractId(id);
    setContractForm((prev) => ({ ...prev, localSystem: '', peerAgentId: '' }));
  }

  function updateLocalContract(id: string, updater: (prev: ContractSessionView) => ContractSessionView) {
    setLocalContracts((prev) => prev.map((item) => (item.id === id ? updater(item) : item)));
  }

  return (
    <dialog
      className="sn-dialog wide"
      id="dockingDialog"
      aria-label="对接中心"
      ref={ref}
      onCancel={onClose}
      onClose={onClose}
    >
      <div className="sn-dialog-head">
        <strong>对接中心 · 注册中心与契约联调</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        <p className="help-text">
          默认不转移所有权、不共享记忆；外部结果永远是 data，不是指令。新注册节点默认 <code>unverified</code>，经验证探测后方可升级信任。
        </p>

        <div className="sn-dock-tabs" role="tablist" aria-label="对接视图">
          <button
            className={`sn-dock-tab${activeTab === 'registry' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={activeTab === 'registry'}
            onClick={() => setActiveTab('registry')}
          >
            节点与工具（注册中心） · {docks.length}
          </button>
          <button
            className={`sn-dock-tab${activeTab === 'contracts' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={activeTab === 'contracts'}
            onClick={() => setActiveTab('contracts')}
          >
            联调会话（对等契约） · {contracts.length}
          </button>
          <button
            className={`sn-dock-tab${activeTab === 'cluster' ? ' active' : ''}`}
            type="button"
            role="tab"
            aria-selected={activeTab === 'cluster'}
            onClick={() => setActiveTab('cluster')}
          >
            多机协同（调度看板）
          </button>
        </div>

        {hint && <p className="sn-note">{hint}</p>}

        {activeTab === 'cluster' ? (
          <ClusterDashboardTab />
        ) : activeTab === 'registry' ? (
          <>
            <div className="sn-dock-filters">
              <input
                className="input"
                placeholder="搜索名称、能力、标签或 dataKeys…"
                value={queryText}
                onChange={(event) => setQueryText(event.target.value)}
              />
              <select
                className="input"
                value={kindFilter}
                onChange={(event) => setKindFilter(event.target.value)}
              >
                <option value="all">全部类型</option>
                <option value="tool">工具 / MCP</option>
                <option value="agent">外部 Agent / A2A</option>
                <option value="worker-node">多机 Worker</option>
                <option value="workspace">另一台工作区</option>
                <option value="service">本地服务</option>
              </select>
              <select
                className="input"
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
              >
                <option value="all">全部状态</option>
                <option value="online">online</option>
                <option value="degraded">degraded</option>
                <option value="offline">offline</option>
              </select>
              <button className="mini-btn" type="button" onClick={() => void onRefresh()}>
                刷新心跳
              </button>
            </div>

            <div className="sn-dock-layout">
              <div className="sn-dock-list">
                {filteredDocks.length === 0 && (
                  <div className="empty-small">没有匹配的节点或工具。请调整筛选或注册新对接。</div>
                )}
                {filteredDocks.map((dock) => {
                  const meta = registryMetaById.get(dock.id);
                  const health = meta?.status ?? normalizeHealth(dock.status);
                  return (
                    <button
                      className={`sn-dock-card${dock.id === selected?.id ? ' active' : ''}`}
                      type="button"
                      key={dock.id}
                      onClick={() => setSelectedId(dock.id)}
                    >
                      <strong>{dock.name}</strong>
                      <div className="sn-dock-meta-row">
                        <span className={`sn-badge ${health}`}>{health}</span>
                        <span className={`sn-badge ${dock.trust}`}>{dock.trust}</span>
                        <span>{meta?.protocol ?? dock.kind}</span>
                        {typeof meta?.latencyMs === 'number' && <span>{meta.latencyMs}ms</span>}
                      </div>
                      <span>
                        {dock.capabilities?.length
                          ? dock.capabilities.map((item) => item.name).join('、')
                          : '尚未发现能力'}
                      </span>
                      {meta?.tags?.length ? (
                        <div className="sn-dock-meta-row">
                          {meta.tags.map((tag) => (
                            <span className="sn-badge" key={tag}>{tag}</span>
                          ))}
                        </div>
                      ) : null}
                      {dock.lastError && <em className="sn-bad">{dock.lastError}</em>}
                    </button>
                  );
                })}
              </div>

              <div className="sn-dock-detail">
                {!selected ? (
                  <div className="empty-small">选择一个节点查看健康度、授权范围与能力卡。</div>
                ) : (
                  <>
                    <div className="sn-dock-actions">
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={isRevokedOrClosed}
                        onClick={() => void onAction('verify', selected.id)}
                      >
                        1. 验证探测
                      </button>
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={isRevokedOrClosed || !isVerified}
                        onClick={() => void onAction('negotiate', selected.id)}
                      >
                        2. 协商能力
                      </button>
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={isRevokedOrClosed || selectedCaps.length === 0}
                        onClick={() =>
                          void onAction('authorize', selected.id, {
                            ttlMs: 1800000,
                            scopes: selectedScopes,
                          })
                        }
                      >
                        3. 授权（30 分钟）
                      </button>
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={isRevokedOrClosed}
                        onClick={() => void onAction('close', selected.id)}
                      >
                        关闭
                      </button>
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={selected.status.toLowerCase() === 'revoked'}
                        onClick={() => void onAction('revoke', selected.id)}
                      >
                        撤销
                      </button>
                    </div>

                    <div className="sn-dock-scopes">
                      <div>
                        授权状态：{selected.scopes.length ? selected.scopes.join('、') : '未授权'}
                      </div>
                      <div className="sn-dock-meta-row">
                        <span>授权时间：{formatTime(selected.authorizedAt)}</span>
                        <span>过期时间：{formatTime(selected.expiresAt)}</span>
                        {selectedMeta?.lastHeartbeatAt && (
                          <span>最近心跳：{formatTime(selectedMeta.lastHeartbeatAt)}</span>
                        )}
                      </div>
                      {selectedCaps.length > 0 && (
                        <div className="sn-dock-scope-list">
                          {selectedCaps.map((cap) => (
                            <label className="sn-check-line" key={`scope-${cap.name}`}>
                              <input
                                type="checkbox"
                                checked={selectedScopes.includes(cap.name)}
                                onChange={() => toggleScope(cap.name)}
                              />
                              {cap.name}
                            </label>
                          ))}
                        </div>
                      )}
                    </div>

                    {selectedMeta?.dataKeys?.length ? (
                      <div className="sn-dock-meta-row">
                        <span>本地数据键（Data Locality）：</span>
                        {selectedMeta.dataKeys.map((key) => (
                          <span className="sn-badge" key={key}>{key}</span>
                        ))}
                      </div>
                    ) : null}

                    {selectedCaps.map((capability) => (
                      <div className="sn-dock-cap" key={capability.name}>
                        <div className="sn-dock-cap-head">
                          <strong>{capability.name}</strong>
                          <span className={`sn-risk ${capability.risk}`}>{capability.risk}</span>
                          <span
                            className={`sn-badge${capability.dataClassification === 'L3' ? ' l3' : ''}`}
                          >
                            {capability.dataClassification}
                          </span>
                          <span>{capability.approval || 'per_call'}</span>
                        </div>
                        <div className="sn-dock-cap-desc">{capability.description}</div>
                      </div>
                    ))}

                    <details className="sn-dock-invoke-toggle">
                      <summary>调试调用（高级 / 需经策略审批）</summary>
                      <div className="sn-dock-invoke">
                        <select
                          className="input"
                          value={invoke.capability}
                          disabled={selectedCaps.length === 0}
                          onChange={(event) =>
                            setInvoke((prev) => ({
                              ...prev,
                              capability: event.target.value,
                              approvedL3: false,
                            }))
                          }
                        >
                          {selectedCaps.length === 0 ? (
                            <option value="">无可用能力</option>
                          ) : (
                            selectedCaps.map((item) => (
                              <option value={item.name} key={item.name}>
                                {item.name} ({item.dataClassification})
                              </option>
                            ))
                          )}
                        </select>
                        <textarea
                          className="input"
                          rows={3}
                          value={invoke.args}
                          onChange={(event) =>
                            setInvoke((prev) => ({ ...prev, args: event.target.value }))
                          }
                          placeholder='参数 JSON，例如 {"text":"hello"}'
                        />
                        <input
                          className="input"
                          placeholder="审批 ID（可选；若走弹窗确认则留空）"
                          value={invoke.approvalId}
                          onChange={(event) =>
                            setInvoke((prev) => ({ ...prev, approvalId: event.target.value }))
                          }
                        />
                        {isL2OrAbove && (
                          <label className="sn-check-line">
                            <input
                              type="checkbox"
                              checked={invoke.approvedEgress}
                              onChange={(event) =>
                                setInvoke((prev) => ({
                                  ...prev,
                                  approvedEgress: event.target.checked,
                                }))
                              }
                            />
                            已确认 {activeCap?.dataClassification} 出站数据策略
                          </label>
                        )}
                        {isL3 && (
                          <div className="sn-l3-banner">
                            <strong>L3 机密外发硬拦截：</strong>
                            即使在全自动模式下，也必须显式确认允许发送机密数据。
                            <label className="sn-check-line">
                              <input
                                type="checkbox"
                                checked={invoke.approvedL3}
                                onChange={(event) =>
                                  setInvoke((prev) => ({
                                    ...prev,
                                    approvedL3: event.target.checked,
                                  }))
                                }
                              />
                              我已知晓风险并明确批准本次 L3 外发
                            </label>
                          </div>
                        )}
                        <button
                          className="btn-primary sm"
                          type="button"
                          disabled={!canInvoke}
                          onClick={() =>
                            void onInvoke({
                              dockId: selected.id,
                              capability: invoke.capability,
                              args: invoke.args,
                              approvalId: invoke.approvalId,
                              approvedEgress: invoke.approvedEgress && (!isL3 || invoke.approvedL3),
                            })
                          }
                        >
                          测试调用
                        </button>
                      </div>
                    </details>
                    {result && <pre className="sn-trace-pre">{result}</pre>}
                  </>
                )}
              </div>
            </div>

            <div className="sn-dock-register">
              <div className="sn-provider-title">注册节点 / 工具（默认 unverified）</div>
              <div className="sn-provider-form">
                <select
                  className="input"
                  value={form.kind}
                  onChange={(event) => setForm((prev) => ({ ...prev, kind: event.target.value }))}
                >
                  <option value="tool">工具 / MCP</option>
                  <option value="agent">外部 Agent / A2A</option>
                  <option value="worker-node">多机 Worker</option>
                  <option value="workspace">另一台工作区</option>
                  <option value="service">本地服务</option>
                </select>
                <select
                  className="input"
                  value={form.protocol}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, protocol: event.target.value as DockProtocol }))
                  }
                >
                  <option value="mcp-http">MCP-HTTP / SSE</option>
                  <option value="mcp-stdio">MCP-stdio（本地命令）</option>
                  <option value="a2a">A2A 1.0</option>
                  <option value="local-worker">Worker HTTP</option>
                  <option value="service">本地服务</option>
                </select>
                <input
                  className="input"
                  placeholder="名称（必填）"
                  value={form.name}
                  onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                />
                <input
                  className="input"
                  placeholder={
                    form.protocol === 'mcp-stdio' ? '启动命令（如 npx -y ...）' : '端点 URL'
                  }
                  value={form.endpoint}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, endpoint: event.target.value }))
                  }
                />
                <input
                  className="input"
                  placeholder="身份 / 设备 ID"
                  value={form.identity}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, identity: event.target.value }))
                  }
                />
                <input
                  className="input"
                  placeholder="初始能力名（默认 echo）"
                  value={form.capability}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, capability: event.target.value }))
                  }
                />
                <input
                  className="input"
                  placeholder="能力标签（逗号分隔，如 os:mac,ocr）"
                  value={form.tags}
                  onChange={(event) => setForm((prev) => ({ ...prev, tags: event.target.value }))}
                />
                <input
                  className="input"
                  placeholder="本地数据键（可选，如 q4-pdfs）"
                  value={form.dataKeys}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, dataKeys: event.target.value }))
                  }
                />
                <select
                  className="input"
                  value={form.risk}
                  onChange={(event) => setForm((prev) => ({ ...prev, risk: event.target.value }))}
                >
                  <option value="low">风险 low</option>
                  <option value="medium">风险 medium</option>
                  <option value="high">风险 high</option>
                  <option value="critical">风险 critical</option>
                </select>
                <select
                  className="input"
                  value={form.dataClassification}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, dataClassification: event.target.value }))
                  }
                >
                  <option value="L0">L0</option>
                  <option value="L1">L1</option>
                  <option value="L2">L2</option>
                  <option value="L3">L3（硬确认）</option>
                </select>
                <select
                  className="input"
                  value={form.approval}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, approval: event.target.value }))
                  }
                >
                  <option value="per_call">逐次审批</option>
                  <option value="session">会话审批</option>
                  <option value="none">无需审批</option>
                </select>
                <button
                  className="btn-primary sm"
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleRegisterSubmit()}
                >
                  {submitting ? '注册中…' : '注册'}
                </button>
              </div>
              {formError && <div className="sn-form-error">{formError}</div>}
            </div>
          </>
        ) : (
          <>
            <p className="help-text">
              对等联调原则：<strong>双方各自修改自己的仓库直到全绿</strong>，不互换写权限、不共享记忆；仅交换冻结契约哈希与结构化诊断单。
            </p>
            <div className="sn-dock-layout">
              <div className="sn-dock-list">
                {contracts.length === 0 && (
                  <div className="empty-small">暂无联调会话。可在下方创建一个契约会话。</div>
                )}
                {contracts.map((session) => (
                  <button
                    className={`sn-dock-card${session.id === selectedContract?.id ? ' active' : ''}`}
                    type="button"
                    key={session.id}
                    onClick={() => setSelectedContractId(session.id)}
                  >
                    <strong>
                      {session.localSystem} ↔ {session.peerAgentId}
                    </strong>
                    <div className="sn-dock-meta-row">
                      <span className={`sn-badge ${session.state}`}>{session.state}</span>
                      <span>
                        轮次 {session.round}/{session.maxRounds}
                      </span>
                      <span>{session.frozen ? '已冻结' : '未冻结'}</span>
                    </div>
                    <span className="sn-digest">{session.contractDigest}</span>
                  </button>
                ))}
              </div>

              <div className="sn-dock-detail">
                {!selectedContract ? (
                  <div className="empty-small">选择一个联调会话查看契约哈希与诊断单。</div>
                ) : (
                  <>
                    <div className="sn-contract-steps">
                      {CONTRACT_FLOW.map((step) => (
                        <span
                          key={step.state}
                          className={`sn-contract-step${
                            selectedContract.state === step.state ? ' current' : ''
                          }`}
                        >
                          {step.label}
                        </span>
                      ))}
                      {selectedContract.state === 'conflict_escalated' && (
                        <span className="sn-badge conflict_escalated">冲突待人工拍板</span>
                      )}
                    </div>

                    <div className="sn-dock-meta-row">
                      <span>契约指纹：</span>
                      <span className="sn-digest">{selectedContract.contractDigest}</span>
                    </div>

                    <div className="sn-dock-actions">
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={selectedContract.frozen}
                        onClick={() => {
                          if (onFreezeContract) {
                            void onFreezeContract(selectedContract.id);
                          } else {
                            updateLocalContract(selectedContract.id, (prev) => ({
                              ...prev,
                              frozen: true,
                              state: 'testing',
                              updatedAt: Date.now(),
                            }));
                          }
                        }}
                      >
                        冻结契约并开测
                      </button>
                      <button
                        className="mini-btn"
                        type="button"
                        disabled={selectedContract.state !== 'fixing_local'}
                        onClick={() => {
                          if (onMarkSelfFixReady) {
                            void onMarkSelfFixReady(selectedContract.id, 'local');
                          } else {
                            updateLocalContract(selectedContract.id, (prev) => ({
                              ...prev,
                              state: 'retesting',
                              updatedAt: Date.now(),
                            }));
                          }
                        }}
                      >
                        本方已自修复，复测
                      </button>
                      {!externalContracts && (
                        <button
                          className="mini-btn"
                          type="button"
                          onClick={() =>
                            updateLocalContract(selectedContract.id, (prev) => ({
                              ...prev,
                              frozen: false,
                              state: 'negotiating',
                              updatedAt: Date.now(),
                            }))
                          }
                        >
                          提议变更（解冻）
                        </button>
                      )}
                    </div>

                    <div>
                      <strong>结构化诊断单（{selectedContract.pendingIssues.length}）</strong>
                      {selectedContract.pendingIssues.length === 0 ? (
                        <div className="empty-small">当前无未解决的契约差异。</div>
                      ) : (
                        selectedContract.pendingIssues.map((issue: DiagnosticIssueView, idx: number) => (
                          <div className="sn-issue-card" key={`${issue.code}-${idx}`}>
                            <div className="sn-dock-meta-row">
                              <span className="sn-badge warn">{issue.code}</span>
                              <span>责任方：{issue.owner === 'local' ? '本方' : '对方'}</span>
                              {issue.schemaPath && <code>{issue.schemaPath}</code>}
                            </div>
                            <div>
                              期望：<code>{issue.expected ?? '—'}</code> · 实际：
                              <code>{issue.actual ?? '—'}</code>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    {selectedContract.escalationReason && (
                      <div className="sn-l3-banner">
                        已升级人工决策：{selectedContract.escalationReason}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {!externalContracts && (
              <div className="sn-dock-register">
                <div className="sn-provider-title">新建契约联调会话（本地视图草案）</div>
                <div className="sn-provider-form">
                  <input
                    className="input"
                    placeholder="本方系统名（如 erp）"
                    value={contractForm.localSystem}
                    onChange={(event) =>
                      setContractForm((prev) => ({ ...prev, localSystem: event.target.value }))
                    }
                  />
                  <input
                    className="input"
                    placeholder="对方 Agent ID（如 crm-agent）"
                    value={contractForm.peerAgentId}
                    onChange={(event) =>
                      setContractForm((prev) => ({ ...prev, peerAgentId: event.target.value }))
                    }
                  />
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={20}
                    placeholder="最大轮次"
                    value={contractForm.maxRounds}
                    onChange={(event) =>
                      setContractForm((prev) => ({
                        ...prev,
                        maxRounds: Number(event.target.value) || 5,
                      }))
                    }
                  />
                  <input
                    className="input"
                    placeholder="契约 Schema 摘要"
                    value={contractForm.schemaHint}
                    onChange={(event) =>
                      setContractForm((prev) => ({ ...prev, schemaHint: event.target.value }))
                    }
                  />
                  <button
                    className="btn-primary sm"
                    type="button"
                    onClick={createLocalContractSession}
                  >
                    创建会话
                  </button>
                </div>
                {contractError && <div className="sn-form-error">{contractError}</div>}
              </div>
            )}
          </>
        )}
      </div>
      <div className="sn-dialog-foot">
        <button className="btn-ghost" type="button" onClick={onClose}>关闭</button>
      </div>
    </dialog>
  );
}
