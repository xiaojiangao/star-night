import { useEffect, useRef, useState } from 'react';
import { api } from './api';

type TaskStep = {
  id: string;
  title: string;
  purpose: string;
  kind: string;
  evidenceTopics: string[];
  requiredSources: string[];
  allowedTools: string[];
  completion: string;
};

type TaskPlan = {
  planId: string;
  version: number;
  status: string;
  executed: boolean;
  question: string;
  goal: string;
  scope?: { kind: string; file?: string } | null;
  deliverable: string;
  requirements: string[];
  planningAssumptions: string[];
  steps: TaskStep[];
  completionCriteria: string[];
  missingEvidencePolicy: string;
  boundaries: {
    readOnly: boolean;
    autoApply: boolean;
    memoryWrite: boolean;
    providerCall: boolean;
  };
  validation: {
    valid: boolean;
    errors: string[];
    readOnly: boolean;
  };
  replannedFrom: string | null;
};

type TaskExecutionStep = {
  stepId: string;
  title: string;
  status: string;
  evidenceIds?: string[];
  missingSources?: string[];
  warnings?: string[];
};

type TaskReportEntry = {
  id?: string;
  text?: string;
  action?: string;
  topic?: string;
  severity?: string;
  values?: string[];
  evidenceIds?: string[];
};

type TaskReport = {
  taskId: string;
  status: string;
  summary: { text: string; evidenceIds: string[] };
  unfinished: TaskReportEntry[];
  inconsistencies: TaskReportEntry[];
  budgetConflicts: TaskReportEntry[];
  risks: TaskReportEntry[];
  nextActions: TaskReportEntry[];
  missingEvidence: TaskReportEntry[];
  citations: Array<{ evidenceId: string; file: string; locator: string | null; quote: string }>;
  completeness: { status: string; reason: string };
};

type TaskExecution = {
  runId: string;
  taskId?: string;
  status: string;
  steps: TaskExecutionStep[];
  missingSources: string[];
  deliverable: { status: string; reason?: string; completeness?: { status: string } };
  report?: TaskReport;
};

type TaskReportPolish = {
  status: 'polished' | 'fallback' | string;
  report?: TaskReport;
  error?: string | null;
  model?: string | null;
  provider?: string | null;
  profileId?: string | null;
  usage?: { inputTokens?: number; outputTokens?: number } | null;
};

const RUN_STATUS_LABEL: Record<string, string> = {
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  error: '错误',
  cancelled: '已取消',
  interrupted: '已中断',
  not_found: '未找到',
  running: '执行中',
};

type Props = {
  open: boolean;
  root?: string;
  seed?: { question: string; file?: string; nonce: number } | null;
  onClose: () => void;
  onOpenFile?: (file: string, locator: string) => void;
  onOpenHistory?: (taskId?: string) => void;
};

export default function TaskPlanDialog({
  open,
  root = '',
  seed = null,
  onClose,
  onOpenFile,
  onOpenHistory,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [question, setQuestion] = useState('');
  const [adjustment, setAdjustment] = useState('');
  const [plan, setPlan] = useState<TaskPlan | null>(null);
  const [planHash, setPlanHash] = useState('');
  const [execution, setExecution] = useState<TaskExecution | null>(null);
  const [polish, setPolish] = useState<TaskReportPolish | null>(null);
  const [polishing, setPolishing] = useState(false);
  const polishRequest = useRef(0);
  const executeRequest = useRef(0);
  const activeExecute = useRef(0);
  const generateRequest = useRef(0);
  const executionRef = useRef<HTMLElement>(null);
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState('');
  const [failedAttempt, setFailedAttempt] = useState<{ runId: string; status: string } | null>(null);

  useEffect(() => {
    if (open) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [open]);

  useEffect(() => {
    if (execution) {
      executionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [execution]);

  useEffect(() => {
    if (!open || !seed?.question) return;
    // A seeded task (from the workbench) starts a fresh plan and invalidates
    // any request that belonged to the previous plan.
    generateRequest.current += 1;
    executeRequest.current += 1;
    activeExecute.current = 0;
    polishRequest.current += 1;
    setQuestion(seed.question);
    setAdjustment('');
    setPlan(null);
    setPlanHash('');
    setExecution(null);
    setFailedAttempt(null);
    setPolish(null);
    setPolishing(false);
    setExecuting(false);
    setLoading(false);
    setError('');
  }, [open, seed]);

  async function generate(replan = false) {
    const text = question.trim();
    if (!text) {
      setError('请先描述要完成的任务。');
      return;
    }
    const requestId = generateRequest.current + 1;
    generateRequest.current = requestId;
    setLoading(true);
    setError('');
    // A plan change invalidates any in-flight execution for the old plan.
    executeRequest.current += 1;
    try {
      const data = await api<{ plan: TaskPlan; planHash: string }>('/api/task-plan', {
        method: 'POST',
        body: JSON.stringify({
          root: root || undefined,
          question: text,
          adjustment: replan ? adjustment.trim() : '',
          previousPlan: replan ? plan : null,
          scope: replan
            ? (plan?.scope ?? null)
            : (seed?.file
              ? { kind: 'file', file: seed.file }
              : (plan?.scope?.kind === 'file'
                && plan.scope.file
                && text.includes(plan.scope.file)
                ? plan.scope
                : null)),
        }),
      });
      if (requestId !== generateRequest.current) return;
      // Installing a new plan also invalidates any execution that may have
      // started against the previous plan while this request was in flight.
      executeRequest.current += 1;
      setPlan(data.plan);
      setPlanHash(data.planHash);
      setExecution(null);
      setFailedAttempt(null);
      polishRequest.current += 1;
      setPolish(null);
      setPolishing(false);
      if (replan) setAdjustment('');
    } catch (err) {
      if (requestId === generateRequest.current) setError((err as Error).message);
    } finally {
      if (requestId === generateRequest.current) setLoading(false);
    }
  }

  async function execute() {
    if (!plan || !planHash || !plan.validation.valid) return;
    if (activeExecute.current !== 0) return;
    const requestId = executeRequest.current + 1;
    executeRequest.current = requestId;
    activeExecute.current = requestId;
    setExecuting(true);
    setError('');
    setFailedAttempt(null);
    // P2-B: a retry must not keep showing the previous run's report.
    setExecution(null);
    polishRequest.current += 1;
    setPolish(null);
    setPolishing(false);
    try {
      const data = await api<TaskExecution>('/api/task-execute', {
        method: 'POST',
        body: JSON.stringify({
          root: root || undefined,
          plan,
          planHash,
          confirmed: true,
          question: plan.question,
        }),
      });
      if (requestId === executeRequest.current) setExecution(data);
    } catch (err) {
      if (requestId !== executeRequest.current) return;
      setError((err as Error).message);
      // A failed execution may still have created a failed/interrupted Run;
      // surface it instead of leaving a "not executed" plan.
      if (root) {
        try {
          const detail = await api<{ latestAttempt: { runId: string; status: string } }>(
            `/api/task?root=${encodeURIComponent(root)}&taskId=${encodeURIComponent(plan.planId)}`,
          );
          if (requestId === executeRequest.current) {
            setFailedAttempt({
              runId: detail.latestAttempt.runId,
              status: detail.latestAttempt.status,
            });
          }
        } catch {
          // No attempt exists (e.g. validation failed before Run creation).
        }
      }
    } finally {
      if (activeExecute.current === requestId) {
        activeExecute.current = 0;
        if (requestId === executeRequest.current) setExecuting(false);
      }
    }
  }

  async function polishReport() {
    const original = execution?.report;
    if (!original || polishing || polish) return;
    const requestId = polishRequest.current + 1;
    polishRequest.current = requestId;
    setPolishing(true);
    setError('');
    try {
      const data = await api<TaskReportPolish>('/api/task-report/polish', {
        method: 'POST',
        body: JSON.stringify({
          report: original,
          confirmed: true,
          root: root || undefined,
          runId: execution?.runId,
        }),
      });
      if (requestId !== polishRequest.current) return;
      setPolish(data.report ? data : { ...data, report: original });
    } catch (err) {
      if (requestId !== polishRequest.current) return;
      setPolish({ status: 'fallback', report: original, error: (err as Error).message });
    } finally {
      if (requestId === polishRequest.current) setPolishing(false);
    }
  }

  const displayReport = polish?.status === 'polished' && polish.report
    ? polish.report
    : execution?.report || null;
  const executedInfo = execution
    ? { status: execution.status, runId: execution.runId }
    : failedAttempt;

  return (
    <dialog className="sn-dialog task-plan-dialog" id="taskPlanDialog" ref={dialogRef} aria-label="任务规划" onCancel={onClose}>
      <div className="sn-dialog-head">
        <strong>任务规划</strong>
        <button className="icon-btn" type="button" onClick={onClose} aria-label="关闭任务规划">×</button>
      </div>
      <div className="sn-dialog-body" id="taskPlanBody">
        <p className="sn-note">
          只生成可检查的计划，不执行检索、不读取文件、不调用 Provider、不写 Memory。
        </p>
        <textarea
          className="input task-plan-input"
          id="taskPlanQuestion"
          rows={4}
          placeholder="例如：帮我审阅这个项目，找出尚未完成的事项、接口实现风险、预算口径问题，按严重程度整理，并给出下一步处理建议。"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <div className="task-plan-actions">
          <button className="btn-primary" id="taskPlanGenerate" type="button" onClick={() => void generate(false)} disabled={loading || executing}>
            {loading ? '生成中…' : '生成计划'}
          </button>
          {plan && (
            <>
              <button className="btn-ghost" id="taskPlanReset" type="button" onClick={() => { generateRequest.current += 1; executeRequest.current += 1; activeExecute.current = 0; setExecuting(false); setLoading(false); setPlan(null); setPlanHash(''); setExecution(null); setFailedAttempt(null); polishRequest.current += 1; setPolish(null); setPolishing(false); setError(''); }}>
                清空计划
              </button>
              {executedInfo ? (
                onOpenHistory ? (
                  <button
                    className="btn-primary"
                    id="taskOpenHistoryBtnTop"
                    type="button"
                    onClick={() => onOpenHistory(plan.planId)}
                  >
                    查看任务历史
                  </button>
                ) : (
                  <span className="sn-note">该计划已执行；请到任务历史查看结果。</span>
                )
              ) : (
                <button
                  className="btn-primary"
                  id="taskExecuteBtn"
                  type="button"
                  disabled={executing || loading || !planHash || !plan.validation.valid || !root}
                  onClick={() => void execute()}
                >
                  {executing ? '执行中…' : '确认并执行（只读）'}
                </button>
              )}
            </>
          )}
        </div>
        {error && <div className="sn-note sn-bad">{error}</div>}
        {failedAttempt && !execution && (
          <div className="sn-note sn-bad" id="taskExecuteFailedNotice">
            本次执行已创建尝试（Run {failedAttempt.runId}，状态 {RUN_STATUS_LABEL[failedAttempt.status] ?? failedAttempt.status}）；
            请到任务历史查看错误 Trace，必要时继续执行。
          </div>
        )}
        {plan && (
          <section className="task-plan-result" id="taskPlanResult">
            <div className="task-plan-summary">
              <span
                className={executing
                  ? 'sn-badge-warn'
                  : executedInfo
                    ? (executedInfo.status === 'completed' ? 'sn-ok' : executedInfo.status === 'failed' ? 'sn-bad' : 'sn-badge-warn')
                    : 'sn-badge-warn'}
                id="taskExecutionStatus"
              >
                {executing
                  ? '执行中…'
                  : executedInfo
                    ? `已执行 · ${RUN_STATUS_LABEL[executedInfo.status] ?? executedInfo.status}`
                    : '仅规划 · 未执行'}
              </span>
              {plan.validation.valid
                ? <span className="sn-ok">计划校验通过</span>
                : <span className="sn-bad">计划校验失败</span>}
            </div>
            <h3>{plan.goal}</h3>
            <p className="sn-note">
              范围：{plan.scope?.kind === 'file' ? `文件 ${plan.scope.file}` : '整个项目'}
            </p>
            <p><strong>交付物：</strong>{plan.deliverable}</p>
            <div className="task-plan-grid">
              <div>
                <h4>任务要求</h4>
                <ul>{plan.requirements.map((item) => <li key={item}>{item}</li>)}</ul>
              </div>
              <div>
                <h4>规划假设（未验证）</h4>
                <ul>{plan.planningAssumptions.map((item) => <li key={item}>{item}</li>)}</ul>
              </div>
            </div>
            <h4>步骤</h4>
            <div className="task-plan-steps">
              {plan.steps.map((step, index) => (
                <article className="task-plan-step" key={step.id}>
                  <div className="task-plan-step-head">
                    <strong>{index + 1}. {step.title}</strong>
                    <span>{step.kind === 'deliverable' ? '交付' : '证据'}</span>
                  </div>
                  <p>{step.purpose}</p>
                  <div className="task-plan-meta">
                    <span>证据主题：{step.evidenceTopics.join('、')}</span>
                    <span>来源：{step.requiredSources.join('、')}</span>
                    <span>工具：{step.allowedTools.join('、')}</span>
                  </div>
                  <p className="task-plan-completion"><strong>完成条件：</strong>{step.completion}</p>
                </article>
              ))}
            </div>
            <div className="task-plan-grid">
              <div>
                <h4>总体验收</h4>
                <ul>{plan.completionCriteria.map((item) => <li key={item}>{item}</li>)}</ul>
              </div>
              <div>
                <h4>证据不足处理</h4>
                <p>{plan.missingEvidencePolicy}</p>
              </div>
            </div>
            <div className="task-plan-boundaries">
              只读：{plan.boundaries.readOnly ? '是' : '否'} ·
              Apply：{plan.boundaries.autoApply ? '是' : '否'} ·
              Memory：{plan.boundaries.memoryWrite ? '是' : '否'} ·
              Provider：{plan.boundaries.providerCall ? '是' : '否'}
            </div>
            <div className="task-plan-replan">
              <input
                className="input"
                id="taskPlanAdjustment"
                placeholder="补充要求，例如：增加测试报告检查"
                value={adjustment}
                onChange={(event) => setAdjustment(event.target.value)}
              />
              <button className="btn-ghost" id="taskPlanReplan" type="button" onClick={() => void generate(true)} disabled={loading || executing || !adjustment.trim()}>
                重新规划
              </button>
            </div>
            {execution && (
              <section className="task-execution-result" id="taskExecutionResult" ref={executionRef}>
                <div className="task-plan-summary">
                  <strong>执行结果：{RUN_STATUS_LABEL[execution.status] ?? execution.status}</strong>
                  <span className="sn-run-meta">Run {execution.runId}</span>
                  {onOpenHistory && (
                    <button
                      className="btn-ghost"
                      id="taskOpenHistoryBtn"
                      type="button"
                      onClick={() => onOpenHistory(execution.taskId)}
                    >
                      查看任务历史
                    </button>
                  )}
                </div>
                <div className="task-execution-steps">
                  {execution.steps.map((step) => (
                    <div className={`task-execution-step ${step.status}`} key={step.stepId}>
                      <strong>{step.title}</strong>
                      <span>{step.status}</span>
                      <small>
                        证据 {step.evidenceIds?.length || 0}
                        {step.missingSources?.length ? ` · 缺失 ${step.missingSources.join('、')}` : ''}
                      </small>
                    </div>
                  ))}
                </div>
                <p className="sn-note">
                  交付物：{execution.deliverable.status}
                  {execution.deliverable.reason ? ` · ${execution.deliverable.reason}` : ''}
                </p>
                {execution.missingSources.length > 0 && (
                  <p className="sn-note sn-bad">缺失来源：{execution.missingSources.join('、')}</p>
                )}
                {displayReport && (
                  <section className="task-report" id="taskReport">
                    <div className="task-plan-summary">
                      <strong>
                        结构化报告{polish?.status === 'polished' ? '（模型润色）' : ''} · {displayReport.status}
                      </strong>
                      <span className="sn-run-meta">
                        完整性：{displayReport.completeness.status}
                      </span>
                    </div>
                    <div className="task-report-polish">
                      <button
                        className="btn-ghost"
                        id="taskReportPolishBtn"
                        type="button"
                        onClick={() => void polishReport()}
                        disabled={polishing || !!polish}
                        title="调用当前默认模型润色报告；失败时保留原始报告，不自动重试"
                      >
                        {polishing ? '润色中…' : polish ? '已处理' : '润色报告'}
                      </button>
                      <span
                        className={`task-report-polish-status${polish?.status === 'fallback' ? ' fallback' : polish?.status === 'polished' ? ' polished' : ''}`}
                        id="taskReportPolishStatus"
                        data-status={polishing ? 'polishing' : polish?.status || 'idle'}
                        aria-live="polite"
                      >
                        {polishing
                          ? '正在调用已配置模型；不会自动重试。'
                          : polish?.status === 'polished'
                            ? `润色成功${polish.model ? ` · ${polish.model}` : ''}`
                            : polish?.status === 'fallback'
                              ? `润色失败，已保留原始报告${polish.error ? `：${polish.error}` : ''}`
                              : '可选：模型只改措辞，不改变事实、证据和状态。'}
                      </span>
                      <span className="help-text">
                        润色会把报告文字发送给当前默认模型；失败时仍展示原始确定性报告。
                      </span>
                    </div>
                    <p>{displayReport.summary.text}</p>
                    {[
                      ['未完成事项', displayReport.unfinished],
                      ['接口/代码不一致', displayReport.inconsistencies],
                      ['预算冲突', displayReport.budgetConflicts],
                      ['风险', displayReport.risks],
                      ['下一步建议', displayReport.nextActions],
                      ['缺失证据', displayReport.missingEvidence],
                    ].map(([label, entries]) => (
                      <div className="task-report-section" key={String(label)}>
                        <h4>{String(label)}</h4>
                        {(entries as TaskReportEntry[]).length === 0
                          ? <p className="help-text">未发现相关条目。</p>
                          : (entries as TaskReportEntry[]).map((entry, index) => (
                            <div className="task-report-entry" key={entry.id || `${String(label)}-${index}`}>
                              <span>{entry.severity ? `[${entry.severity}] ` : ''}{entry.text || entry.action || entry.topic}</span>
                              {(entry.evidenceIds || []).map((id) => <code key={id}>{id}</code>)}
                            </div>
                          ))}
                      </div>
                    ))}
                    <div className="task-report-section">
                      <h4>引用</h4>
                      {displayReport.citations.length === 0
                        ? <p className="help-text">没有可定位引用。</p>
                        : displayReport.citations.map((citation) => (
                          <button
                            className="cite"
                            type="button"
                            key={citation.evidenceId}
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
              </section>
            )}
            {plan.validation.errors.length > 0 && (
              <div className="sn-note sn-bad">{plan.validation.errors.join('；')}</div>
            )}
          </section>
        )}
      </div>
    </dialog>
  );
}
