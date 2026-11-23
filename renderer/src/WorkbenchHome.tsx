import {
  useEffect, useMemo, useRef, useState,
  type DragEvent as ReactDragEvent,
} from 'react';
import { api, type ProjectFile } from './api';
import { basename, formatBytes, formatTime } from './pure';
import {
  REVIEW_TEMPLATES,
  buildReviewQuestion,
  type ReviewTemplateId,
} from './taskTemplates';

type TaskSummary = {
  taskId: string;
  goal: string;
  latestRunId: string;
  latestStatus: string;
  latestReportRunId: string | null;
  attemptCount: number;
  planValid: boolean;
  canContinue: boolean;
  updatedAt: number;
  error: { code: string | null; message: string } | null;
};

type Props = {
  root: string;
  files: ProjectFile[];
  refreshKey: number;
  onOpenFile: (file: string) => void;
  onReview: (question: string, file?: string | null) => void;
  onOpenTask: (taskId: string) => void;
};

const OFFICE_EXTS = new Set(['docx', 'xlsx', 'pptx', 'pdf']);

function extOf(file: ProjectFile) {
  return String(file.ext || '').replace(/^\./, '').toLowerCase();
}

export default function WorkbenchHome({
  root,
  files,
  refreshKey,
  onOpenFile,
  onReview,
  onOpenTask,
}: Props) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [selectedDoc, setSelectedDoc] = useState('');
  const [selectedTemplate, setSelectedTemplate] = useState<ReviewTemplateId>('project-risk');
  const [dropError, setDropError] = useState('');
  const loadedRoot = useRef('');

  useEffect(() => {
    if (!root) {
      loadedRoot.current = '';
      setTasks([]);
      setError('');
      return;
    }
    if (loadedRoot.current !== root) {
      // Never show the previous project's tasks while the new list loads.
      loadedRoot.current = root;
      setTasks([]);
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    void api<{ tasks: TaskSummary[] }>(`/api/tasks?root=${encodeURIComponent(root)}&limit=8`)
      .then((data) => {
        if (!cancelled) setTasks(data.tasks);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [root, refreshKey, refresh]);

  const documentOptions = useMemo(() => files
    .filter((file) => OFFICE_EXTS.has(extOf(file)))
    .sort((a, b) => String(a.rel_path).localeCompare(String(b.rel_path))), [files]);
  const documents = useMemo(() => [...documentOptions]
    .sort((a, b) => (Number(b.mtime) || 0) - (Number(a.mtime) || 0))
    .slice(0, 6), [documentOptions]);

  useEffect(() => {
    if (selectedDoc && !documentOptions.some((file) => file.rel_path === selectedDoc)) {
      setSelectedDoc('');
    }
  }, [documentOptions, selectedDoc]);

  function handleDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault();
    const dropped = event.dataTransfer.files?.[0];
    if (!dropped) return;
    const match = documentOptions.find((file) => basename(file.rel_path) === dropped.name)
      ?? documentOptions.find((file) => String(file.rel_path).endsWith(`/${dropped.name}`));
    if (!match) {
      setDropError(`项目内没有找到已索引的 Office/PDF 文档：${dropped.name}`);
      return;
    }
    setSelectedDoc(match.rel_path);
    setDropError('');
  }

  const template = REVIEW_TEMPLATES.find((item) => item.id === selectedTemplate) ?? REVIEW_TEMPLATES[0];

  return (
    <section className="workbench-home" id="workbenchHome">
      <div className="workbench-hero">
        <div>
          <span className="sn-badge-warn">办公工作台</span>
          <h2>从一个文档或一个任务开始</h2>
          <p>
            选择最近文档单独审阅，或让 Agent 审阅整个项目。结果会保存为可查看、
            可继续的任务，并保留 Evidence、引用与 Trace。
          </p>
        </div>
        <div className="workbench-actions">
          <button
            className="btn-primary"
            id="workbenchReviewProject"
            type="button"
            onClick={() => onReview(buildReviewQuestion('project-risk', null), null)}
          >
            审阅整个项目
          </button>
          <button
            className="btn-ghost"
            type="button"
            onClick={() => setRefresh((value) => value + 1)}
          >
            刷新任务
          </button>
        </div>
      </div>

      <section className="workbench-builder" id="workbenchBuilder">
        <div className="workbench-builder-row">
          <label>
            <span>文档</span>
            <select
              id="workbenchDocSelect"
              value={selectedDoc}
              onChange={(event) => { setSelectedDoc(event.target.value); setDropError(''); }}
            >
              <option value="">整个项目</option>
              {documentOptions.map((file) => (
                <option value={file.rel_path} key={file.rel_path}>{file.rel_path}</option>
              ))}
            </select>
          </label>
          <label>
            <span>审阅模板</span>
            <select
              id="workbenchTemplateSelect"
              value={selectedTemplate}
              onChange={(event) => setSelectedTemplate(event.target.value as ReviewTemplateId)}
            >
              {REVIEW_TEMPLATES.map((item) => (
                <option value={item.id} key={item.id}>{item.label}</option>
              ))}
            </select>
          </label>
          <button
            className="btn-primary"
            id="workbenchBuildReview"
            type="button"
            onClick={() => onReview(
              buildReviewQuestion(selectedTemplate, selectedDoc || null),
              selectedDoc || null,
            )}
          >
            生成审阅任务
          </button>
        </div>
        <div
          className="workbench-drop"
          id="workbenchDropZone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={handleDrop}
        >
          也可以把项目内已索引的 Word / Excel / PPT / PDF 拖到这里
        </div>
        {dropError && <p className="sn-bad" id="workbenchDropError">{dropError}</p>}
        <p className="workbench-template-desc">{template.description}</p>
      </section>

      <div className="workbench-grid">
        <section className="workbench-card" id="workbenchRecentDocs">
          <header className="workbench-card-head">
            <h3>最近文档</h3>
            <span>{documents.length} 个 Office / PDF</span>
          </header>
          {documents.length === 0
            ? <p className="help-text">项目里还没有 Word / Excel / PPT / PDF 文档。</p>
            : documents.map((file) => {
              const ext = extOf(file);
              return (
                <div className="workbench-doc" key={file.rel_path}>
                  <button
                    className="workbench-doc-open"
                    type="button"
                    onClick={() => onOpenFile(file.rel_path)}
                  >
                    <span className={`workbench-ext ${ext}`}>{ext.toUpperCase()}</span>
                    <span className="workbench-doc-text">
                      <strong>{basename(file.rel_path)}</strong>
                      <small>{file.rel_path} · {formatBytes(file.size)}</small>
                    </span>
                  </button>
                  <button
                    className="btn-ghost sm"
                    type="button"
                    data-review-file={file.rel_path}
                    onClick={() => onReview(
                      buildReviewQuestion('project-risk', file.rel_path),
                      file.rel_path,
                    )}
                  >
                    审阅
                  </button>
                </div>
              );
            })}
        </section>

        <section className="workbench-card" id="workbenchTaskList">
          <header className="workbench-card-head">
            <h3>最近任务</h3>
            <button className="mini-btn" type="button" onClick={() => setRefresh((value) => value + 1)}>
              刷新
            </button>
          </header>
          {loading && tasks.length === 0 && <div className="loading-line"><span className="spinner" />读取任务…</div>}
          {error && <div className="sn-note sn-bad" id="workbenchTaskError">{error}</div>}
          {!loading && !error && tasks.length === 0 && (
            <p className="help-text">还没有任务。选择上方快捷动作，或打开文档后点「审阅」。</p>
          )}
          {tasks.map((task) => (
            <div className="workbench-task" key={task.taskId} data-task-id={task.taskId}>
              <div className="workbench-task-head">
                <strong>{task.goal}</strong>
                <span className={`task-history-badge ${task.latestStatus}`}>{task.latestStatus}</span>
              </div>
              <div className="workbench-task-meta">
                <span>{task.attemptCount} 次尝试</span>
                <span>{task.latestReportRunId ? '有报告' : '无报告'}</span>
                <span>{formatTime(task.updatedAt)}</span>
              </div>
              {task.error && (
                <small className="sn-bad">
                  错误{task.error.code ? ` [${task.error.code}]` : ''}：{task.error.message}
                </small>
              )}
              <div className="workbench-task-actions">
                <button className="btn-ghost sm" type="button" onClick={() => onOpenTask(task.taskId)}>
                  查看详情
                </button>
                <button
                  className="btn-primary sm"
                  type="button"
                  disabled={!task.canContinue}
                  onClick={() => onOpenTask(task.taskId)}
                >
                  继续执行
                </button>
              </div>
            </div>
          ))}
        </section>
      </div>
    </section>
  );
}
