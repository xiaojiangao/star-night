import { useEffect, useRef, useState } from 'react';

import { api } from './api';

interface WorldObject {
  id: string;
  type: string;
  subtype: string;
  label: string;
  state: string;
  updatedAt: number | null;
  source: { table: string; id: string };
  facts: Record<string, unknown>;
}

interface WorldRelation {
  id: string;
  from: string;
  type: string;
  to: string;
  label?: string;
}

interface WorldSnapshot {
  projectId: string;
  project: WorldObject;
  objects: WorldObject[];
  relations: WorldRelation[];
  counts: Record<string, number>;
  truncated: boolean;
}

interface WorldDetail {
  object: WorldObject;
  relations: WorldRelation[];
}

const TYPE_LABELS: Record<string, string> = {
  project: '项目',
  file: '文件',
  document: '文档',
  symbol: '符号',
  job: '任务',
  todo: '待办',
  memory: '记忆',
  run: '运行',
  citation: '证据',
  proposal: '提案',
};

const TYPE_ORDER = [
  'project', 'file', 'document', 'symbol', 'job', 'todo', 'memory', 'run', 'citation', 'proposal',
];

export default function WorldDialog({
  open,
  onClose,
  root,
}: {
  open: boolean;
  onClose: () => void;
  root: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [snapshot, setSnapshot] = useState<WorldSnapshot | null>(null);
  const [detail, setDetail] = useState<WorldDetail | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('all');

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      void load();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, root, filter]);

  async function load() {
    setDetail(null);
    setError('');
    if (!root) {
      setSnapshot(null);
      return;
    }
    setLoading(true);
    try {
      const typed = filter === 'all' ? '' : `&types=${encodeURIComponent(filter)}`;
      const data = await api<WorldSnapshot>(
        `/api/world/objects?root=${encodeURIComponent(root)}&limit=2000${typed}`,
      );
      setSnapshot(data);
    } catch (err) {
      setError((err as Error).message);
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  }

  async function openObject(id: string) {
    try {
      const data = await api<WorldDetail>(
        `/api/world/object?root=${encodeURIComponent(root)}&id=${encodeURIComponent(id)}`,
      );
      setDetail(data);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const labelOf = (id: string) => {
    if (detail?.object.id === id) return detail.object.label;
    const found = snapshot?.objects.find((o) => o.id === id);
    return found ? found.label : id;
  };

  const shown = snapshot
    ? (filter === 'all' ? snapshot.objects : snapshot.objects.filter((o) => o.type === filter))
    : [];
  const presentTypes = snapshot
    ? TYPE_ORDER.filter((type) => (snapshot.counts[type] || 0) > 0)
    : [];

  return (
    <dialog
      className="sn-dialog wide"
      id="worldDialog"
      ref={ref}
      aria-label="工作对象"
      onCancel={onClose}
      onClose={onClose}
    >
      <div className="sn-dialog-head">
        <strong>工作对象</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        {!root && <div className="empty-small">还没有打开项目。先打开一个项目，再查看它包含的对象。</div>}
        {loading && <div className="loading-line"><span className="spinner" />正在读取对象…</div>}
        {error && <div className="empty-small sn-bad">{error}</div>}
        {snapshot && !loading && (
          <>
            <div className="sn-dialog-actions">
              <button
                className="mini-btn"
                type="button"
                onClick={() => setFilter('all')}
                aria-pressed={filter === 'all'}
              >
                全部 {snapshot.objects.length}
              </button>
              {presentTypes.map((type) => (
                <button
                  className="mini-btn"
                  type="button"
                  key={type}
                  onClick={() => setFilter(type)}
                  aria-pressed={filter === type}
                >
                  {TYPE_LABELS[type] || type} {snapshot.counts[type]}
                </button>
              ))}
            </div>
            {snapshot.truncated && <p className="sn-note">对象数量超过上限，已截断显示。</p>}
            <div className="world-grid">
              <div className="world-list">
                {shown.length === 0 && <div className="empty-small">没有这类对象。</div>}
                {shown.map((object) => (
                  <button
                    className="world-item"
                    type="button"
                    key={object.id}
                    onClick={() => void openObject(object.id)}
                    aria-pressed={detail?.object.id === object.id}
                  >
                    <span className="world-type">{TYPE_LABELS[object.type] || object.type}</span>
                    <span className="world-label">{object.label}</span>
                    <span className="world-state">{object.state}</span>
                  </button>
                ))}
              </div>
              <div className="world-detail">
                {!detail ? (
                  <div className="empty-small">选择左侧对象，查看它的来源、状态和关系。</div>
                ) : (
                  <>
                    <h4 className="world-title">{TYPE_LABELS[detail.object.type] || detail.object.type} · {detail.object.label}</h4>
                    <div className="sn-trace-summary">
                      <span className="sn-trace-chip">{detail.object.type}</span>
                      <span className="sn-trace-chip">{detail.object.state}</span>
                      {detail.object.updatedAt && (
                        <span className="sn-trace-chip">{new Date(detail.object.updatedAt).toLocaleString()}</span>
                      )}
                    </div>
                    <p className="sn-note">来源：{detail.object.source.table} / {detail.object.source.id}</p>
                    <pre className="sn-trace-pre">{JSON.stringify(detail.object.facts ?? {}, null, 2)}</pre>
                    <h5 className="world-title">关系 · {detail.relations.length}</h5>
                    {detail.relations.length === 0 && <div className="empty-small">这个对象暂时没有已记录的关系。</div>}
                    {detail.relations.map((item) => {
                      const outgoing = item.from === detail.object.id;
                      return (
                        <div className="world-rel" key={item.id}>
                          <span className="world-rel-type">{outgoing ? '→' : '←'} {item.type}</span>
                          <span>{labelOf(outgoing ? item.to : item.from)}</span>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
