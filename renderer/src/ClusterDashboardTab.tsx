import { useEffect, useMemo, useState } from 'react';

import type { RegistryEntryView } from './api';

export interface ClusterArtifactView {
  uri: string;
  sha256: string;
  sizeBytes: number;
  mediaType?: string;
}

export interface ClusterTaskView {
  taskId: string;
  contextId?: string;
  kind: string;
  state: string;
  assignedWorkerId?: string | null;
  requiredTags?: string[];
  preferredDataKeys?: string[];
  resourceKey?: string | null;
  artifacts?: ClusterArtifactView[];
  error?: string | null;
  leaseExpiresAt?: number | null;
  updatedAt?: number;
}

export interface ClusterLeaseView {
  resourceKey: string;
  taskId: string;
  workerId: string;
  expiresAt: number;
}

function formatRemaining(expiresAt?: number | null, now = Date.now()): string {
  if (!expiresAt) return '—';
  const sec = Math.max(0, Math.round((expiresAt - now) / 1000));
  return sec > 0 ? `${sec}s` : '已到期';
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function shortState(state: string): string {
  return state.replace(/^TASK_STATE_/, '');
}

const PREVIEW_NODES: RegistryEntryView[] = [
  {
    id: 'mac-office',
    kind: 'worker-node',
    name: 'Mac Office（预览）',
    protocol: 'local-worker',
    tags: ['os:mac', 'has:libreoffice', 'has:ffmpeg'],
    dataKeys: ['q4-pdfs'],
    trust: 'verified',
    status: 'online',
    latencyMs: 12,
    activeTaskCount: 1,
    lastHeartbeatAt: Date.now() - 4_000,
  },
  {
    id: 'win-home',
    kind: 'worker-node',
    name: 'Win Home（预览）',
    protocol: 'local-worker',
    tags: ['os:win', 'has:excel'],
    dataKeys: ['finance-2026'],
    trust: 'unverified',
    status: 'online',
    latencyMs: 28,
    activeTaskCount: 0,
    lastHeartbeatAt: Date.now() - 8_000,
  },
];

export default function ClusterDashboardTab() {
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8787');
  const [token, setToken] = useState('');
  const [mode, setMode] = useState<'preview' | 'live'>('preview');
  const [statusMsg, setStatusMsg] = useState('当前显示只读预览数据；填入 Coordinator 地址并拉取即可查看真实多机状态。');
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const [nodes, setNodes] = useState<RegistryEntryView[]>(PREVIEW_NODES);
  const [tasks, setTasks] = useState<ClusterTaskView[]>(() => [
    {
      taskId: 'task_preview_01',
      kind: 'ocr-batch',
      state: 'TASK_STATE_WORKING',
      assignedWorkerId: 'mac-office',
      resourceKey: 'batch:q4-pdfs',
      preferredDataKeys: ['q4-pdfs'],
      leaseExpiresAt: Date.now() + 45_000,
      artifacts: [],
      updatedAt: Date.now(),
    },
  ]);
  const [leases, setLeases] = useState<ClusterLeaseView[]>(() => [
    {
      resourceKey: 'batch:q4-pdfs',
      taskId: 'task_preview_01',
      workerId: 'mac-office',
      expiresAt: Date.now() + 45_000,
    },
  ]);

  const [dispatchForm, setDispatchForm] = useState({
    kind: 'subtask',
    requiredTags: '',
    preferredDataKeys: '',
    resourceKey: '',
  });
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const kpis = useMemo(() => {
    const workers = nodes.filter((n) => n.kind === 'worker-node');
    const online = workers.filter((n) => n.status === 'online').length;
    const degraded = workers.filter((n) => n.status === 'degraded').length;
    const activeTasks = tasks.filter(
      (t) => t.state === 'TASK_STATE_WORKING' || t.state === 'TASK_STATE_SUBMITTED',
    ).length;
    const artifactCount = tasks.reduce((acc, t) => acc + (t.artifacts?.length ?? 0), 0);
    return { totalWorkers: workers.length, online, degraded, activeTasks, leaseCount: leases.length, artifactCount };
  }, [leases.length, nodes, tasks]);

  async function pullSnapshot() {
    setErrorMsg('');
    setLoading(true);
    const root = baseUrl.trim().replace(/\/+$/, '');
    const headers: Record<string, string> = {};
    if (token.trim()) headers.authorization = `Bearer ${token.trim()}`;

    try {
      // Prefer unified snapshot endpoint; fall back to /registry/nodes on older servers.
      const snapRes = await fetch(`${root}/cluster/snapshot`, { headers });
      if (snapRes.ok) {
        const data = (await snapRes.json()) as {
          entries?: RegistryEntryView[];
          tasks?: ClusterTaskView[];
          leases?: ClusterLeaseView[];
        };
        setNodes(Array.isArray(data.entries) ? data.entries : []);
        setTasks(Array.isArray(data.tasks) ? data.tasks : []);
        setLeases(Array.isArray(data.leases) ? data.leases : []);
        setMode('live');
        setStatusMsg(`已连接 ${root}（实时快照）`);
        return;
      }

      if (snapRes.status === 401) {
        throw new Error('鉴权失败（HTTP 401），请检查 Bearer Token。');
      }

      const nodesRes = await fetch(`${root}/registry/nodes`, { headers });
      if (!nodesRes.ok) {
        throw new Error(`拉取失败（HTTP ${nodesRes.status}）`);
      }
      const nodesData = (await nodesRes.json()) as { entries?: RegistryEntryView[] };
      setNodes(Array.isArray(nodesData.entries) ? nodesData.entries : []);
      setTasks([]);
      setLeases([]);
      setMode('live');
      setStatusMsg(`已连接 ${root}（仅节点列表；升级 coordinator 可启用任务与租约快照）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '连接 Coordinator 失败');
    } finally {
      setLoading(false);
    }
  }

  async function submitTestTask() {
    setErrorMsg('');
    const requiredTags = dispatchForm.requiredTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const preferredDataKeys = dispatchForm.preferredDataKeys
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const resourceKey = dispatchForm.resourceKey.trim() || null;

    if (mode === 'preview') {
      const candidates = nodes.filter(
        (n) => n.kind === 'worker-node' && n.status === 'online' && requiredTags.every((t) => n.tags.includes(t)),
      );
      candidates.sort((a, b) => {
        const sa = a.dataKeys.filter((k) => preferredDataKeys.includes(k)).length;
        const sb = b.dataKeys.filter((k) => preferredDataKeys.includes(k)).length;
        return sb - sa;
      });
      const assigned = candidates[0] ?? null;
      const taskId = `task_preview_${Date.now()}`;
      const expiresAt = assigned ? Date.now() + 60_000 : null;
      const created: ClusterTaskView = {
        taskId,
        kind: dispatchForm.kind.trim() || 'subtask',
        state: assigned ? 'TASK_STATE_WORKING' : 'TASK_STATE_SUBMITTED',
        assignedWorkerId: assigned?.id ?? null,
        requiredTags,
        preferredDataKeys,
        resourceKey,
        leaseExpiresAt: expiresAt,
        artifacts: [],
        updatedAt: Date.now(),
      };
      setTasks((prev) => [created, ...prev]);
      if (resourceKey && assigned && expiresAt) {
        setLeases((prev) => [
          { resourceKey, taskId, workerId: assigned.id, expiresAt },
          ...prev.filter((l) => l.resourceKey !== resourceKey),
        ]);
      }
      setStatusMsg(
        assigned ? `预览派发：命中节点 ${assigned.id}` : '预览派发：无匹配在线节点，已入队 SUBMITTED',
      );
      return;
    }

    const root = baseUrl.trim().replace(/\/+$/, '');
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token.trim()) headers.authorization = `Bearer ${token.trim()}`;

    try {
      const res = await fetch(`${root}/tasks/submit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind: dispatchForm.kind.trim() || 'subtask',
          requiredTags,
          preferredDataKeys,
          resourceKey,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string; task?: ClusterTaskView };
      if (!res.ok || !data.ok) {
        throw new Error(data.reason || `派发失败（HTTP ${res.status}）`);
      }
      setStatusMsg(`已派发任务 ${data.task?.taskId ?? ''} → ${data.task?.assignedWorkerId ?? '待认领'}`);
      await pullSnapshot();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '派发任务失败');
    }
  }

  const allArtifacts = useMemo(() => {
    const rows: Array<ClusterArtifactView & { taskId: string; workerId?: string | null }> = [];
    for (const task of tasks) {
      for (const art of task.artifacts ?? []) {
        rows.push({ ...art, taskId: task.taskId, workerId: task.assignedWorkerId });
      }
    }
    return rows;
  }, [tasks]);

  return (
    <div className="sn-cluster-panel">
      <div className="sn-dock-filters">
        <input
          className="input"
          placeholder="Coordinator URL（如 http://127.0.0.1:8787）"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
        <input
          className="input"
          type="password"
          placeholder="Bearer Token（可选）"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <button className="mini-btn" type="button" disabled={loading} onClick={() => void pullSnapshot()}>
          {loading ? '拉取中…' : '拉取集群快照'}
        </button>
        {mode === 'live' && (
          <button
            className="mini-btn"
            type="button"
            onClick={() => {
              setMode('preview');
              setNodes(PREVIEW_NODES);
              setStatusMsg('已切换回预览数据。');
            }}
          >
            切回预览
          </button>
        )}
      </div>

      <div className="sn-dock-meta-row">
        <span className={`sn-badge ${mode === 'live' ? 'online' : 'warn'}`}>
          {mode === 'live' ? '实时连接' : '预览模式'}
        </span>
        <span>{statusMsg}</span>
      </div>
      {errorMsg && <div className="sn-form-error">{errorMsg}</div>}

      <div className="sn-cluster-kpis">
        <div className="sn-kpi-card">
          <span>在线 Worker</span>
          <strong>
            {kpis.online}/{kpis.totalWorkers}
          </strong>
        </div>
        <div className="sn-kpi-card">
          <span>降级节点</span>
          <strong>{kpis.degraded}</strong>
        </div>
        <div className="sn-kpi-card">
          <span>活跃任务</span>
          <strong>{kpis.activeTasks}</strong>
        </div>
        <div className="sn-kpi-card">
          <span>持有租约</span>
          <strong>{kpis.leaseCount}</strong>
        </div>
        <div className="sn-kpi-card">
          <span>回传产物</span>
          <strong>{kpis.artifactCount}</strong>
        </div>
      </div>

      <div className="sn-cluster-section">
        <div className="sn-provider-title">多机拓扑（Coordinator → Workers）</div>
        <div className="sn-cluster-grid">
          {nodes.length === 0 ? (
            <div className="empty-small">暂无注册节点。请在副机运行 start-worker.mjs。</div>
          ) : (
            nodes.map((node) => (
              <div className="sn-node-card" key={node.id}>
                <div className="sn-dock-meta-row">
                  <strong>{node.name || node.id}</strong>
                  <span className={`sn-badge ${node.status}`}>{node.status}</span>
                  <span className={`sn-badge ${node.trust}`}>{node.trust}</span>
                </div>
                <div className="sn-dock-meta-row">
                  <span>负载：{node.activeTaskCount ?? 0}</span>
                  <span>延迟：{typeof node.latencyMs === 'number' ? `${node.latencyMs}ms` : '—'}</span>
                </div>
                {node.tags.length > 0 && (
                  <div className="sn-dock-meta-row">
                    {node.tags.map((tag) => (
                      <span className="sn-badge" key={tag}>{tag}</span>
                    ))}
                  </div>
                )}
                {node.dataKeys.length > 0 && (
                  <div className="sn-dock-meta-row">
                    <span>本地数据：</span>
                    {node.dataKeys.map((dk) => (
                      <span className="sn-badge" key={dk}>{dk}</span>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="sn-cluster-two-col">
        <div className="sn-cluster-section">
          <div className="sn-provider-title">任务队列（A2A 状态）</div>
          {tasks.length === 0 ? (
            <div className="empty-small">当前无任务。</div>
          ) : (
            tasks.map((task) => (
              <div className="sn-issue-card" key={task.taskId}>
                <div className="sn-dock-meta-row">
                  <strong>{task.kind}</strong>
                  <span
                    className={`sn-badge ${
                      task.state === 'TASK_STATE_COMPLETED'
                        ? 'online'
                        : task.state === 'TASK_STATE_FAILED'
                          ? 'offline'
                          : 'warn'
                    }`}
                  >
                    {shortState(task.state)}
                  </span>
                  <span>节点：{task.assignedWorkerId ?? '待分配'}</span>
                </div>
                <div className="sn-dock-meta-row">
                  <code>{task.taskId}</code>
                  {task.leaseExpiresAt && <span>租约剩余：{formatRemaining(task.leaseExpiresAt, nowTick)}</span>}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="sn-cluster-section">
          <div className="sn-provider-title">写租约与回传产物</div>
          {leases.length === 0 ? (
            <div className="empty-small">当前无活跃写租约。</div>
          ) : (
            leases.map((lease) => (
              <div className="sn-issue-card" key={lease.resourceKey}>
                <div className="sn-dock-meta-row">
                  <code>{lease.resourceKey}</code>
                  <span>持有者：{lease.workerId}</span>
                  <span>剩余：{formatRemaining(lease.expiresAt, nowTick)}</span>
                </div>
              </div>
            ))
          )}

          {allArtifacts.length > 0 && (
            <div style={{ marginTop: 8 }}>
              {allArtifacts.map((art) => (
                <div className="sn-issue-card" key={`${art.taskId}-${art.sha256}`}>
                  <div className="sn-dock-meta-row">
                    <span className="sn-badge ok">CAS</span>
                    <span>{formatBytes(art.sizeBytes)}</span>
                    <span>来源：{art.workerId ?? '—'}</span>
                  </div>
                  <span className="sn-digest">sha256:{art.sha256}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="sn-dock-register">
        <div className="sn-provider-title">派发测试任务（按标签与数据本地性路由）</div>
        <div className="sn-provider-form">
          <input
            className="input"
            placeholder="任务类型（如 ocr-batch）"
            value={dispatchForm.kind}
            onChange={(e) => setDispatchForm((p) => ({ ...p, kind: e.target.value }))}
          />
          <input
            className="input"
            placeholder="必需标签（逗号分隔，如 has:excel）"
            value={dispatchForm.requiredTags}
            onChange={(e) => setDispatchForm((p) => ({ ...p, requiredTags: e.target.value }))}
          />
          <input
            className="input"
            placeholder="偏好数据键（如 q4-pdfs）"
            value={dispatchForm.preferredDataKeys}
            onChange={(e) => setDispatchForm((p) => ({ ...p, preferredDataKeys: e.target.value }))}
          />
          <input
            className="input"
            placeholder="写租约键 resourceKey（可选）"
            value={dispatchForm.resourceKey}
            onChange={(e) => setDispatchForm((p) => ({ ...p, resourceKey: e.target.value }))}
          />
          <button className="btn-primary sm" type="button" onClick={() => void submitTestTask()}>
            派发任务
          </button>
        </div>
      </div>
    </div>
  );
}
