import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type TodoItem } from './api';
import {
  cleanTodoTitle,
  formatTodoNotes,
  legacyTodoSourceKey,
  parseTodoSource,
  stripTodoSource,
  todoSourceKey,
} from './todoSource';

type TaskError = { code: string | null; message: string; runId?: string | null };

type TaskSummary = {
  taskId: string;
  goal: string;
  latestRunId: string;
  latestStatus: string;
  latestStartedAt: number;
  latestFinishedAt: number | null;
  latestReportRunId: string | null;
  latestReportStatus: string | null;
  attemptCount: number;
  planHash: string | null;
  planValid: boolean;
  updatedAt: number;
  error: TaskError | null;
};

type PlanStep = {
  id: string;
  title: string;
  kind: string;
  dependsOn?: string[];
  allowedTools?: string[];
};

type TaskPlan = {
  planId: string;
  goal: string;
  deliverable: string;
  requirements: string[];
  steps: PlanStep[];
};

type TaskStep = {
  stepId: string;
  title?: string | null;
  kind?: string;
  status: string;
  action?: string | null;
  sourceRunId?: string | null;
  dependsOn?: string[];
  dependencyResultRefs?: { stepId: string; sourceRunId: string | null }[];
  evidenceIds?: string[];
  missingSources?: string[];
  reused?: boolean;
  skipped?: boolean;
};

type EvidenceItem = {
  evidenceId: string;
  file: string | null;
  locator: string | null;
  quote?: string;
  content?: string;
  originRunId?: string | null;
};

type ReportEntry = {
  id?: string;
  text?: string;
  action?: string;
  topic?: string;
  severity?: string;
  evidenceIds?: string[];
  values?: string[];
};

type TaskReport = {
  status: string;
  summary: { text: string; evidenceIds: string[] };
  unfinished: ReportEntry[];
  inconsistencies: ReportEntry[];
  budgetConflicts: ReportEntry[];
  risks: ReportEntry[];
  nextActions: ReportEntry[];
  missingEvidence: ReportEntry[];
  citations: { evidenceId: string; file: string; locator: string | null; quote: string }[];
  completeness: { status: string; reason: string };
};

type TaskAttempt = {
  runId: string;
  status: string;
  question: string;
  kind: string | null;
  previousRunId: string | null;
  continuationIndex: number | null;
  startedAt: number;
  finishedAt: number | null;
  reportRunId: string | null;
  hasReport: boolean;
  planValid: boolean;
  error: TaskError | null;
};

type TraceStep = {
  ordinal: number;
  kind: string;
  stepId: string | null;
  status: string | null;
  code: string | null;
  message: string | null;
};

type ContinuationPreview = {
  taskId: string;
  previousRunId: string;
  originalRunId: string;
  continuationIndex: number;
  continuationHash: string;
  includeBlocked: boolean;
  latestRunStatus: string;
  latestReportRunId: string | null;
  steps: TaskStep[];
  stepsToRun: string[];
  stepsToReuse: string[];
  stepsToSkip: string[];
  warnings: string[];
};

type TaskDetail = {
  taskId: string;
  goal: string;
  plan: TaskPlan | null;
  planHash: string | null;
  latestAttempt: TaskAttempt;
  latestReportRunId: string | null;
  latestReportStatus: string | null;
  reportIsLatest: boolean;
  report: TaskReport | null;
  citations: TaskReport['citations'];
  evidence: EvidenceItem[];
  steps: TaskStep[];
  attempts: TaskAttempt[];
  traceSteps: TraceStep[];
  latestError: TaskError | null;
  canContinue: boolean;
  reason: string | null;
  continuation: ContinuationPreview | null;
};

type Props = {
  open: boolean;
  root?: string;
  initialTaskId?: string;
  onClose: () => void;
  onOpenFile?: (file: string, locator: string) => void;
  onOpenTrace?: (runId: string) => void;
  onCreateTodo?: (payload: { title: string; notes: string }) => Promise<void>;
  onProposeChange?: (goal: string, targetFile: string) => void;
};

const REPORT_SECTIONS: Array<[string, keyof TaskReport]> = [
  ['未完成事项', 'unfinished'],
  ['接口/代码不一致', 'inconsistencies'],
  ['预算冲突', 'budgetConflicts'],
  ['风险', 'risks'],
  ['下一步建议', 'nextActions'],
  ['缺失证据', 'missingEvidence'],
];

const TRACE_KINDS = new Set([
  'task_plan_confirmed',
  'task_step_started',
  'task_step_completed',
  'task_step_partial',
  'task_step_blocked',
  'task_step_reused',
  'task_step_skipped',
  'task_deliverable',
  'task_execution_summary',
  'task_execution_error',
]);

function snippet(value: unknown, max = 180) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function formatTime(value: number | null | undefined) {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function reportEntryText(entry: ReportEntry) {
  return entry.text || entry.action || entry.topic || '(无内容)';
}

export default function TaskHistoryDialog({
  open,
  root = '',
  initialTaskId = '',
  onClose,
  onOpenFile,
  onOpenTrace,
  onCreateTodo,
  onProposeChange,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const detailRequest = useRef(0);
  const previewRequest = useRef(0);
  const selectedIdRef = useRef('');
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [listError, setListError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [preview, setPreview] = useState<ContinuationPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [includeBlocked, setIncludeBlocked] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeError, setExecuteError] = useState('');
  const [todoBusy, setTodoBusy] = useState<Record<string, boolean>>({});
  const [converted, setConverted] = useState<{ exact: Set<string>; legacy: Set<string> }>({
    exact: new Set(),
    legacy: new Set(),
  });
  const [todoDedupeLoaded, setTodoDedupeLoaded] = useState(false);
  const [todoError, setTodoError] = useState('');
  const todoBusyRef = useRef(new Set<string>());
  const detailKeyRef = useRef('');
  const planRef = useRef<HTMLElement>(null);
  const reportRef = useRef<HTMLElement>(null);
  const evidenceRef = useRef<HTMLElement>(null);
  const traceRef = useRef<HTMLElement>(null);

  function jumpTo(ref: { current: HTMLElement | null }) {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  useEffect(() => {
    if (open) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [open]);

  const loadTasks = useCallback(async (preferredId?: string) => {
    if (!root) {
      setTasks([]);
      setSelectedId('');
      setListError('');
      return;
    }
    const expectedSelection = selectedIdRef.current;
    setLoadingTasks(true);
    setListError('');
    try {
      const data = await api<{ tasks: TaskSummary[] }>(
        `/api/tasks?root=${encodeURIComponent(root)}&limit=1000`,
      );
      setTasks(data.tasks);
      if (preferredId && !data.tasks.some((task) => task.taskId === preferredId)) {
        selectedIdRef.current = '';
        setSelectedId('');
        setDetail(null);
        setDetailError(`任务来源不可用：${preferredId}`);
        return;
      }
      setSelectedId((current) => {
        // Only honor a caller's preferred task if the user has not moved on
        // since the request started.
        const candidate = preferredId && current === expectedSelection ? preferredId : current;
        if (candidate && data.tasks.some((task) => task.taskId === candidate)) return candidate;
        return data.tasks[0]?.taskId || '';
      });
    } catch (err) {
      setListError((err as Error).message);
    } finally {
      setLoadingTasks(false);
    }
  }, [root]);

  useEffect(() => {
    if (!open) return;
    selectedIdRef.current = '';
    setDetail(null);
    setSelectedId('');
    setPreview(null);
    setPreviewBusy(false);
    setExecuteError('');
    setDetailError('');
    setIncludeBlocked(false);
    todoBusyRef.current.clear();
    setTodoBusy({});
    setConverted({ exact: new Set(), legacy: new Set() });
    setTodoDedupeLoaded(false);
    setTodoError('');
    void loadTasks(initialTaskId || undefined);
  }, [open, initialTaskId, loadTasks]);

  const loadDetail = useCallback(async (taskId: string) => {
    if (!root || !taskId) return;
    const requestId = detailRequest.current + 1;
    detailRequest.current = requestId;
    setLoadingDetail(true);
    setDetailError('');
    try {
      const data = await api<TaskDetail>(
        `/api/task?root=${encodeURIComponent(root)}&taskId=${encodeURIComponent(taskId)}`,
      );
      if (requestId === detailRequest.current) setDetail(data);
    } catch (err) {
      if (requestId === detailRequest.current) {
        setDetailError((err as Error).message);
        setDetail(null);
      }
    } finally {
      if (requestId === detailRequest.current) setLoadingDetail(false);
    }
  }, [root]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
    if (!open || !selectedId) return;
    // Any preview owned by the previous task is no longer valid.
    previewRequest.current += 1;
    setDetail(null);
    setPreview(null);
    setPreviewBusy(false);
    setExecuteError('');
    void loadDetail(selectedId);
  }, [open, selectedId, loadDetail]);

  async function refresh(taskId = selectedIdRef.current) {
    previewRequest.current += 1;
    setPreview(null);
    setPreviewBusy(false);
    await loadTasks(taskId || undefined);
    if (taskId && selectedIdRef.current === taskId) await loadDetail(taskId);
  }

  async function previewContinuation(nextInclude = includeBlocked) {
    if (!detail || !root) return;
    const taskId = detail.taskId;
    const requestId = previewRequest.current + 1;
    previewRequest.current = requestId;
    setPreviewBusy(true);
    setExecuteError('');
    setPreview(null);
    try {
      const data = await api<ContinuationPreview>('/api/task-continuation/preview', {
        method: 'POST',
        body: JSON.stringify({
          root,
          taskId,
          previousRunId: detail.latestAttempt.runId,
          includeBlocked: nextInclude,
        }),
      });
      if (requestId !== previewRequest.current || selectedIdRef.current !== taskId) return;
      setIncludeBlocked(nextInclude);
      setPreview(data);
    } catch (err) {
      if (requestId !== previewRequest.current || selectedIdRef.current !== taskId) return;
      setExecuteError((err as Error).message);
    } finally {
      if (requestId === previewRequest.current) setPreviewBusy(false);
    }
  }

  async function confirmContinuation() {
    if (!preview || !detail || !root) return;
    if (preview.taskId !== detail.taskId || selectedIdRef.current !== detail.taskId) return;
    setExecuting(true);
    setExecuteError('');
    try {
      await api('/api/task-continuation/continue', {
        method: 'POST',
        body: JSON.stringify({
          root,
          taskId: detail.taskId,
          previousRunId: preview.previousRunId,
          continuationHash: preview.continuationHash,
          includeBlocked: preview.includeBlocked,
          confirmed: true,
        }),
      });
      setPreview(null);
      await loadTasks();
      if (selectedIdRef.current === detail.taskId) await loadDetail(detail.taskId);
    } catch (err) {
      setExecuteError((err as Error).message);
      setPreview(null);
      // A failed continuation still creates a failed attempt, so the list's
      // latest status/attempt count must be refreshed as well.
      await loadTasks();
      if (selectedIdRef.current === detail.taskId) await loadDetail(detail.taskId);
    } finally {
      setExecuting(false);
    }
  }

  const evidenceFiles = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of detail?.evidence ?? []) {
      if (item.file) map.set(item.evidenceId, item.file);
    }
    return map;
  }, [detail]);

  const detailKey = detail ? `${detail.taskId}:${detail.latestReportRunId ?? 'none'}` : '';

  useEffect(() => {
    detailKeyRef.current = detailKey;
    // Todo feedback belongs to one task/report; report ids restart per run.
    todoBusyRef.current.clear();
    setTodoBusy({});
    setConverted({ exact: new Set(), legacy: new Set() });
    setTodoDedupeLoaded(false);
    setTodoError('');
    if (!detail || !root) {
      setTodoDedupeLoaded(true);
      return undefined;
    }
    let cancelled = false;
    // Persisted todos are the source of truth for duplicate protection. Until
    // this read completes, todo actions stay disabled so a slow response cannot
    // allow a duplicate creation.
    void api<{ todos: TodoItem[] }>(`/api/todos?root=${encodeURIComponent(root)}`)
      .then((data) => {
        if (cancelled) return;
        const exact = new Set<string>();
        const legacy = new Set<string>();
        for (const todo of data.todos ?? []) {
          const source = parseTodoSource(todo.notes);
          if (!source) continue;
          if (source.entryId) exact.add(todoSourceKey(source));
          else legacy.add(legacyTodoSourceKey(source, stripTodoSource(todo.notes)));
        }
        // Merge with local conversions created while this read was in flight.
        setConverted((previous) => ({
          exact: new Set([...previous.exact, ...exact]),
          legacy: new Set([...previous.legacy, ...legacy]),
        }));
        setTodoDedupeLoaded(true);
      })
      .catch(() => {
        // A read failure must not block creating a todo; it only loses dedupe.
        if (!cancelled) setTodoDedupeLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [detailKey, root]);

  function entryConverted(entryKey: string, text: string) {
    if (!detail) return false;
    const runId = detail.latestReportRunId ?? 'none';
    return converted.exact.has(`${detail.taskId}:${runId}:${entryKey}`)
      || converted.legacy.has(`${detail.taskId}:${runId}:${text.trim()}`);
  }

  async function createTodo(entry: ReportEntry, key: string) {
    if (!onCreateTodo || !detail || !todoDedupeLoaded) return;
    const text = reportEntryText(entry);
    if (entryConverted(key, text)) return;
    const owner = detailKeyRef.current;
    const runId = detail.latestReportRunId ?? 'none';
    const busyKey = `${owner}::${key}`;
    if (todoBusyRef.current.has(busyKey)) return;
    todoBusyRef.current.add(busyKey);
    setTodoBusy((previous) => ({ ...previous, [key]: true }));
    setTodoError('');
    try {
      await onCreateTodo({
        title: cleanTodoTitle(text).slice(0, 160),
        notes: formatTodoNotes(
          { taskId: detail.taskId, runId, entryId: key },
          '',
        ),
      });
      if (detailKeyRef.current === owner) {
        setConverted((previous) => ({
          exact: new Set(previous.exact).add(`${detail.taskId}:${runId}:${key}`),
          legacy: previous.legacy,
        }));
      }
    } catch (err) {
      if (detailKeyRef.current === owner) setTodoError((err as Error).message);
    } finally {
      todoBusyRef.current.delete(busyKey);
      if (detailKeyRef.current === owner) {
        setTodoBusy((previous) => {
          const next = { ...previous };
          delete next[key];
          return next;
        });
      }
    }
  }

  const shownSteps = preview?.steps ?? detail?.steps ?? [];
  const latestError = executeError
    ? { code: 'REQUEST_FAILED', message: executeError }
    : detail?.latestError ?? null;

  return (
    <dialog
      className="sn-dialog task-history-dialog"
      id="taskHistoryDialog"
      ref={dialogRef}
      aria-label="任务历史"
      onCancel={onClose}
    >
      <div className="sn-dialog-head">
        <strong>任务历史</strong>
        <div className="task-history-head-actions">
          <button className="btn-ghost" id="taskHistoryRefresh" type="button" onClick={() => void refresh()}>
            刷新
          </button>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭任务历史">×</button>
        </div>
      </div>
      <div className="sn-dialog-body task-history-body">
        {!root && <p className="sn-note">先打开一个项目，才能查看任务历史。</p>}
        {root && (
          <div className="task-history-layout">
            <aside className="task-history-list" id="taskHistoryList">
              {loadingTasks && tasks.length === 0 && <div className="loading-line"><span className="spinner" />读取任务…</div>}
              {listError && <div className="sn-note sn-bad" id="taskHistoryError">{listError}</div>}
              {!loadingTasks && !listError && tasks.length === 0 && (
                <p className="sn-note">还没有任务记录。先执行一个任务计划。</p>
              )}
              {tasks.map((task) => (
                <button
                  className={`task-history-item${task.taskId === selectedId ? ' selected' : ''}`}
                  type="button"
                  key={task.taskId}
                  data-task-id={task.taskId}
                  onClick={() => {
                    if (task.taskId === selectedId) return;
                    previewRequest.current += 1;
                    selectedIdRef.current = task.taskId;
                    setPreview(null);
                    setPreviewBusy(false);
                    setDetail(null);
                    setExecuteError('');
                    setSelectedId(task.taskId);
                  }}
                >
                  <span className="task-history-item-title">{task.goal}</span>
                  <span className="task-history-item-meta">
                    <span className={`task-history-badge ${task.latestStatus}`}>{task.latestStatus}</span>
                    <span>{task.attemptCount} 次尝试</span>
                    {task.latestReportRunId
                      ? <span className="sn-ok">有报告</span>
                      : <span className="sn-note">无报告</span>}
                  </span>
                  <span className="task-history-item-time">{formatTime(task.updatedAt)}</span>
                </button>
              ))}
            </aside>

            <section className="task-history-detail" id="taskHistoryDetail">
              {loadingDetail && !detail && <div className="loading-line"><span className="spinner" />读取任务详情…</div>}
              {detailError && <div className="sn-note sn-bad" id="taskHistoryDetailError">{detailError}</div>}
              {!selectedId && !loadingDetail && !detailError && <p className="sn-note">选择一个任务查看详情。</p>}
              {detail && (
                <>
                  <div className="task-plan-summary">
                    <strong>{detail.goal}</strong>
                    <span className={`task-history-badge ${detail.latestAttempt.status}`}>{detail.latestAttempt.status}</span>
                    <span className="sn-run-meta">Task {detail.taskId.slice(0, 8)}</span>
                  </div>
                  <p className="sn-note">
                    最新尝试 Run {detail.latestAttempt.runId}
                    {detail.latestAttempt.continuationIndex != null
                      ? ` · 第 ${detail.latestAttempt.continuationIndex} 次尝试`
                      : ''}
                    {' · '}
                    {detail.latestReportRunId
                      ? `最近报告 Run ${detail.latestReportRunId}${detail.reportIsLatest ? '（即最新尝试）' : '（不是最新尝试）'}`
                      : '暂无报告'}
                  </p>
                  {detail.report && !detail.reportIsLatest && (
                    <p className="sn-note sn-bad" id="taskReportNotLatest">
                      最新尝试没有生成报告；下方报告来自 Run {detail.latestReportRunId}，不代表最新尝试结果。
                    </p>
                  )}
                  {latestError && (
                    <div className="sn-note sn-bad" id="taskLatestError">
                      错误 {latestError.code ? `[${latestError.code}] ` : ''}
                      {latestError.message}
                    </div>
                  )}
                  {!detail.canContinue && detail.reason && (
                    <p className="sn-note">不可继续：{detail.reason}</p>
                  )}

                  <nav className="task-history-nav" id="taskHistoryNav">
                    <button className="btn-ghost sm" type="button" data-history-jump="plan" onClick={() => jumpTo(planRef)}>
                      计划
                    </button>
                    {detail.report && (
                      <button className="btn-ghost sm" type="button" data-history-jump="report" onClick={() => jumpTo(reportRef)}>
                        报告
                      </button>
                    )}
                    <button className="btn-ghost sm" type="button" data-history-jump="evidence" onClick={() => jumpTo(evidenceRef)}>
                      Evidence
                    </button>
                    <button className="btn-ghost sm" type="button" data-history-jump="trace" onClick={() => jumpTo(traceRef)}>
                      Trace
                    </button>
                  </nav>

                  <div className="task-history-actions">
                    <button
                      className="btn-primary"
                      id="taskContinueBtn"
                      type="button"
                      disabled={!detail.canContinue || previewBusy || executing || loadingDetail}
                      onClick={() => void previewContinuation()}
                    >
                      {previewBusy ? '准备预览…' : '继续执行'}
                    </button>
                    <label className="task-history-include">
                      <input
                        type="checkbox"
                        id="taskIncludeBlocked"
                        checked={includeBlocked}
                        disabled={!detail.canContinue || executing || loadingDetail}
                        onChange={(event) => {
                          const next = event.target.checked;
                          setIncludeBlocked(next);
                          void previewContinuation(next);
                        }}
                      />
                      重试 blocked 步骤
                    </label>
                    {executing && <span className="sn-note">执行中…</span>}
                  </div>

                  {preview && (
                    <section className="task-continuation-preview" id="taskContinuationPreview">
                      <div className="task-plan-summary">
                        <strong>续跑预览</strong>
                        <span className="sn-run-meta">基于 Run {preview.previousRunId}</span>
                      </div>
                      <div className="task-continuation-groups">
                        <div>
                          <h4>复用（{preview.stepsToReuse.length}）</h4>
                          <p>{preview.stepsToReuse.join('、') || '无'}</p>
                        </div>
                        <div>
                          <h4>执行（{preview.stepsToRun.length}）</h4>
                          <p>{preview.stepsToRun.join('、') || '无'}</p>
                        </div>
                        <div>
                          <h4>跳过（{preview.stepsToSkip.length}）</h4>
                          <p>{preview.stepsToSkip.join('、') || '无'}</p>
                        </div>
                      </div>
                      {preview.warnings.length > 0 && (
                        <ul className="task-continuation-warnings">
                          {preview.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                        </ul>
                      )}
                      <p className="task-continuation-hash" id="taskContinuationHash">
                        确认哈希：<code>{preview.continuationHash}</code>
                      </p>
                      <div className="task-history-actions">
                        <button
                          className="btn-primary"
                          id="taskContinuationConfirm"
                          type="button"
                          disabled={executing || loadingDetail || preview.taskId !== detail.taskId}
                          onClick={() => void confirmContinuation()}
                        >
                          {executing ? '执行中…' : '确认继续'}
                        </button>
                        <button
                          className="btn-ghost"
                          id="taskContinuationCancel"
                          type="button"
                          disabled={executing}
                          onClick={() => setPreview(null)}
                        >
                          取消
                        </button>
                      </div>
                    </section>
                  )}

                  <section className="task-history-section" ref={planRef}>
                    <h4>计划与步骤</h4>
                    {detail.plan ? (
                      <>
                        <p className="sn-note">
                          交付物：{detail.plan.deliverable}
                          {' · '}
                          计划哈希 {detail.planHash?.slice(0, 12)}…
                        </p>
                        {(detail.plan.requirements || []).length > 0 && (
                          <div className="task-history-requirements">
                            <h5>任务要求</h5>
                            <ul>{(detail.plan.requirements || []).map((item) => <li key={item}>{item}</li>)}</ul>
                          </div>
                        )}
                        <div className="task-plan-steps">
                          {shownSteps.map((step) => (
                            <article className="task-plan-step" key={step.stepId}>
                              <div className="task-plan-step-head">
                                <strong>{step.title || step.stepId}</strong>
                                <span>
                                  {step.kind === 'deliverable' ? '交付' : '证据'}
                                  {step.action ? ` · ${step.action}` : ''}
                                </span>
                              </div>
                              <div className="task-plan-meta">
                                <span>状态：{step.status}</span>
                                <span>依赖：{(step.dependsOn || []).join('、') || '无'}</span>
                                <span>证据：{(step.evidenceIds || []).join('、') || '无'}</span>
                                {step.missingSources?.length ? (
                                  <span>缺失：{step.missingSources.join('、')}</span>
                                ) : null}
                              </div>
                            </article>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="sn-note">旧任务没有完整计划，只能查看已有报告与 Trace。</p>
                    )}
                  </section>

                  <section className="task-history-section" ref={evidenceRef}>
                    <h4>Evidence（{detail.evidence.length}）</h4>
                    {detail.evidence.length === 0
                      ? <p className="help-text">没有证据记录。</p>
                      : detail.evidence.map((item) => (
                        <div className="task-history-evidence" key={item.evidenceId}>
                          <code>{item.evidenceId}</code>
                          <span>{item.file || '未知文件'}:{item.locator || '全文'}</span>
                          <small>{snippet(item.quote || item.content)}</small>
                        </div>
                      ))}
                  </section>

                  {detail.report && (
                    <section className="task-report" id="taskHistoryReport" ref={reportRef}>
                      <div className="task-plan-summary">
                        <strong>结构化报告 · {detail.report.status}</strong>
                        <span className="sn-run-meta">完整性：{detail.report.completeness.status}</span>
                      </div>
                      <p>{detail.report.summary.text}</p>
                      {todoError && <p className="sn-note sn-bad" id="taskTodoError">{todoError}</p>}
                      {REPORT_SECTIONS.map(([label, key]) => {
                        const entries = (detail.report![key] as ReportEntry[] | undefined) ?? [];
                        return (
                          <div className="task-report-section" key={label}>
                            <h4>{label}</h4>
                            {entries.length === 0
                              ? <p className="help-text">未发现相关条目。</p>
                              : entries.map((entry, index) => {
                                const entryKey = entry.id || `${label}-${index}`;
                                const targetFile = (entry.evidenceIds || [])
                                  .map((id) => evidenceFiles.get(id))
                                  .find(Boolean) || null;
                                const entryText = reportEntryText(entry);
                                const alreadyConverted = entryConverted(entryKey, entryText);
                                const canTodo = (key === 'nextActions' || key === 'unfinished') && onCreateTodo;
                                const canPropose = Boolean(targetFile)
                                  && ['inconsistencies', 'risks', 'nextActions'].includes(String(key))
                                  && onProposeChange;
                                return (
                                  <div className="task-report-entry" key={entryKey}>
                                    <span>{entry.severity ? `[${entry.severity}] ` : ''}{reportEntryText(entry)}</span>
                                    {(entry.evidenceIds || []).map((id) => <code key={id}>{id}</code>)}
                                    <div className="task-report-entry-actions">
                                      {canTodo && (
                                        <button
                                          className="btn-ghost sm"
                                          type="button"
                                          data-todo-entry={entryKey}
                                          disabled={!todoDedupeLoaded || todoBusy[entryKey] === true || alreadyConverted}
                                          onClick={() => void createTodo(entry, entryKey)}
                                        >
                                          {!todoDedupeLoaded
                                            ? '检查中…'
                                            : alreadyConverted
                                              ? '已转待办'
                                              : todoBusy[entryKey] ? '创建中…' : '转为待办'}
                                        </button>
                                      )}
                                      {canPropose && (
                                        <button
                                          className="btn-ghost sm"
                                          type="button"
                                          data-propose-entry={entryKey}
                                          onClick={() => onProposeChange!(reportEntryText(entry), targetFile!)}
                                        >
                                          修改建议
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        );
                      })}
                      <div className="task-report-section">
                        <h4>引用</h4>
                        {detail.report.citations.length === 0
                          ? <p className="help-text">没有可定位引用。</p>
                          : detail.report.citations.map((citation) => (
                            <button
                              className="cite"
                              type="button"
                              key={`${citation.evidenceId}-${citation.file}-${citation.locator}`}
                              onClick={() => {
                                if (citation.locator && onOpenFile) {
                                  onOpenFile(citation.file, citation.locator);
                                  onClose();
                                }
                              }}
                            >
                              {citation.file}:{citation.locator || '全文'}
                            </button>
                          ))}
                      </div>
                    </section>
                  )}

                  <section className="task-history-section">
                    <h4>尝试链</h4>
                    <div className="task-history-attempts">
                      {detail.attempts.map((attempt) => (
                        <div className="task-history-attempt" key={attempt.runId}>
                          <span className={`task-history-badge ${attempt.status}`}>{attempt.status}</span>
                          <span>{attempt.kind || 'task'}</span>
                          <span>Run {attempt.runId.slice(0, 8)}</span>
                          <span>{attempt.previousRunId ? `← ${attempt.previousRunId.slice(0, 8)}` : '起点'}</span>
                          <span>{attempt.hasReport ? '有报告' : '无报告'}</span>
                          <span>{formatTime(attempt.finishedAt || attempt.startedAt)}</span>
                          {onOpenTrace && (
                            <button
                              className="btn-ghost"
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenTrace(attempt.runId);
                              }}
                            >
                              Trace
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>

                  <section className="task-history-section" ref={traceRef}>
                    <h4>最新尝试 Trace</h4>
                    <div className="task-history-trace">
                      {detail.traceSteps
                        .filter((step) => TRACE_KINDS.has(step.kind))
                        .map((step, index) => (
                          <div className={`task-history-trace-step${step.code ? ' failed' : ''}`} key={`${step.ordinal}-${step.kind}-${index}`}>
                            <code>{step.kind}</code>
                            <span>{step.stepId || '—'}</span>
                            <span>{step.status || step.code || '—'}</span>
                            {step.message && <small>{snippet(step.message, 140)}</small>}
                          </div>
                        ))}
                    </div>
                  </section>
                </>
              )}
            </section>
          </div>
        )}
      </div>
    </dialog>
  );
}
