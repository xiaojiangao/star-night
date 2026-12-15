import { useEffect, useRef, useState } from 'react';

import { api } from './api';

interface EnvironmentCapabilities {
  chromium: { path: string; found: boolean };
  allowed: { file: string; http: string };
  observing: { url: string; startedAt: number } | null;
}

interface Occlusion {
  blocker: string;
  target: string;
  overlapRatio: number;
  blockerZ: number | null;
  blockerPosition: string;
  hitTestAt: string | null;
  actuallyBlocked: boolean;
}

interface Overflow {
  element: string;
  axis?: string;
  note?: string;
  belowViewportBy?: number;
  beyondViewportBy?: number;
}

interface PageObservation {
  url: string;
  kind: string;
  viewport: { w: number; h: number };
  documentSize: { scrollW: number; scrollH: number };
  counts: { elements: number; floatingLayers: number; interactives: number };
  occlusions: Occlusion[];
  suspectOcclusions: Occlusion[];
  overflows: Overflow[];
  durationMs: number;
  source: string;
}

interface FixProposal {
  selector: string;
  declarations: Record<string, string>;
  reason: string;
  expectedEffect: string;
  confidence: number | null;
  risk: string;
}

interface ApplyResult {
  applied: boolean;
  verdict: string;
  file: string;
  markerId: string;
  backupPath: string;
  durationMs: number;
  applyTarget?: { kind: 'css' | 'inline'; file: string };
  after: {
    found: boolean;
    selector?: string;
    rect?: { x: number; y: number; w: number; h: number };
    inViewport?: boolean;
    style?: Record<string, unknown>;
    coveredBy?: { label: string; tag: string; position: string; zIndex: number | null } | null;
    error?: string;
  } | null;
}

interface PickedElement {
  label: string;
  selector: string;
  tag: string;
  id: string | null;
  className: string | null;
  text: string;
  role: string | null;
  ariaLabel: string | null;
  title: string | null;
  href: string | null;
  inputType: string | null;
  name: string | null;
  disabled: boolean | null;
  eventAttributes: Record<string, string>;
  rect: { x: number; y: number; w: number; h: number };
  viewport: { w: number; h: number };
  inViewport: boolean;
  style: Record<string, unknown>;
  ancestors: Array<{ label: string; position: string; zIndex: number | null; display: string }>;
  coveredBy: { label: string; tag: string; position: string; zIndex: number | null } | null;
  matchedStyles?: {
    found: boolean;
    error?: string;
    rules: Array<{
      selector: string | null;
      sourceURL: string | null;
      properties: Array<{ name: string; value: string; important: boolean; disabled: boolean }>;
    }>;
  } | null;
  outerHTML: string;
  pageUrl: string;
  pickedAt: number;
  durationMs: number;
  source: string;
}

export default function EnvironmentDialog({
  open,
  onClose,
  root,
}: {
  open: boolean;
  onClose: () => void;
  root: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [caps, setCaps] = useState<EnvironmentCapabilities | null>(null);
  const [url, setUrl] = useState('');
  const [result, setResult] = useState<PageObservation | null>(null);
  const [picked, setPicked] = useState<PickedElement | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [intentBusy, setIntentBusy] = useState(false);
  const [answer, setAnswer] = useState<{
    answer: string;
    provider: string;
    model: string;
    degraded?: boolean;
  } | null>(null);
  const [proposal, setProposal] = useState<FixProposal | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  useEffect(() => {
    if (open) {
      ref.current?.showModal();
      setUrl((prev) => prev || `${window.location.origin}/`);
      void loadCaps();
    } else {
      ref.current?.close();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function loadCaps() {
    try {
      setCaps(await api<EnvironmentCapabilities>('/api/environment/capabilities'));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function observe() {
    if (!root) {
      setError('先打开一个项目，再观察页面。');
      return;
    }
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await api<PageObservation>('/api/environment/observe', {
        method: 'POST',
        body: JSON.stringify({ root, url }),
      }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function pickOnPage() {
    if (!root) {
      setError('先打开一个项目，再指认页面元素。');
      return;
    }
    setPicking(true);
    setError('');
    setPicked(null);
    setAnswer(null);
    setInstruction('');
    setProposal(null);
    setApplyResult(null);
    try {
      setPicked(await api<PickedElement>('/api/environment/pick', {
        method: 'POST',
        body: JSON.stringify({ root, url, timeoutMs: 120000 }),
      }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPicking(false);
    }
  }

  async function ask(intent?: string) {
    if (!picked) {
      setError('先指认一个元素，再提问。');
      return;
    }
    const text = String(intent ?? instruction).trim();
    if (!text) {
      setError('请输入你要做什么，或想问什么。');
      return;
    }
    if (intent) setInstruction(intent);
    setIntentBusy(true);
    setError('');
    setAnswer(null);
    try {
      setAnswer(await api<{
        answer: string;
        provider: string;
        model: string;
        degraded?: boolean;
      }>('/api/environment/intent', {
        method: 'POST',
        body: JSON.stringify({ root, picked, instruction: text }),
      }));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setIntentBusy(false);
    }
  }

  async function proposeFix() {
    if (!picked) {
      setError('先指认一个元素，再生成修改提案。');
      return;
    }
    setProposalBusy(true);
    setError('');
    setApplyResult(null);
    try {
      const data = await api<{ proposal: FixProposal }>('/api/environment/propose', {
        method: 'POST',
        body: JSON.stringify({
          root,
          picked,
          instruction: instruction.trim() || '修好这个元素的位置或遮挡问题',
        }),
      });
      setProposal(data.proposal);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setProposalBusy(false);
    }
  }

  async function applyFix() {
    if (!picked || !proposal) return;
    if (!window.confirm('将修改页面源文件，并先备份到 .startnight/environment/backups。确认应用？')) {
      return;
    }
    setApplyBusy(true);
    setError('');
    try {
      const data = await api<ApplyResult>('/api/environment/apply', {
        method: 'POST',
        body: JSON.stringify({
          root,
          url: picked.pageUrl,
          before: picked,
          proposal,
          authorized: true,
        }),
      });
      setApplyResult(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setApplyBusy(false);
    }
  }

  async function rollbackFix() {
    if (!applyResult) return;
    setApplyBusy(true);
    setError('');
    try {
      await api('/api/environment/rollback', {
        method: 'POST',
        body: JSON.stringify({
          root,
          file: applyResult.file,
          backupPath: applyResult.backupPath,
        }),
      });
      setApplyResult(null);
      setProposal(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setApplyBusy(false);
    }
  }

  const cssSource = picked?.matchedStyles?.rules
    .find((rule) => rule.sourceURL && /\.css(\?|$)/i.test(rule.sourceURL))?.sourceURL || null;

  return (
    <dialog
      className="sn-dialog wide"
      id="environmentDialog"
      ref={ref}
      aria-label="页面感知"
      onCancel={onClose}
      onClose={onClose}
    >
      <div className="sn-dialog-head">
        <strong>页面感知</strong>
        <button className="icon-btn" type="button" onClick={onClose}>×</button>
      </div>
      <div className="sn-dialog-body">
        <div className="env-form">
          <input
            className="input"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="file:///当前项目内的页面 或 http://127.0.0.1:端口"
            aria-label="页面地址"
          />
          <button className="btn-primary sm" type="button" onClick={() => void observe()} disabled={busy}>
            {busy ? '观察中…' : '观察'}
          </button>
        </div>
        <div className="sn-dialog-actions">
          <button className="btn-ghost sm" type="button" onClick={() => setUrl(`${window.location.origin}/`)}>
            当前工作台
          </button>
          {caps && (
            <span className="sn-note">
              Chromium：{caps.chromium.found ? '已找到' : '未找到'} · {caps.chromium.path}
            </span>
          )}
        </div>
        <p className="sn-note">
          只允许当前项目目录内的本地页面，以及本机 localhost / 127.0.0.1。观察是无头浏览器的只读审计；指认会打开一个可见窗口。
        </p>

        <div className="env-pick">
          <button className="btn-primary sm" type="button" onClick={() => void pickOnPage()} disabled={picking || !root}>
            {picking ? '等待你在页面上选择…' : '在页面里指认元素（右键选择）'}
          </button>
          <span className="sn-note">
            鼠标移到元素看高亮，右键确认，Esc 取消。不用截图，也不用文字描述。
          </span>
        </div>
        {picking && <div className="loading-line"><span className="spinner" />浏览器已打开，请在页面上右键选择元素。</div>}
        {error && <div className="empty-small sn-bad">{error}</div>}

        {picked && (
          <div className="env-pick-result">
            <div className="sn-trace-summary">
              <span className="sn-trace-chip">{picked.tag}</span>
              {picked.role && <span className="sn-trace-chip">role {picked.role}</span>}
              <span className="sn-trace-chip">{picked.rect.w}×{picked.rect.h}</span>
              <span className="sn-trace-chip">{picked.inViewport ? '在视口内' : '超出视口'}</span>
              <span className="sn-trace-chip">{picked.durationMs}ms</span>
            </div>
            <p className="sn-note">选择器：{picked.selector}</p>
            {picked.text && <p className="sn-note">文本：{picked.text}</p>}
            {picked.href && <p className="sn-note">链接：{picked.href}</p>}
            {picked.ariaLabel && <p className="sn-note">aria-label：{picked.ariaLabel}</p>}
            {picked.coveredBy && (
              <div className="env-item env-covered">
                被 <strong>{picked.coveredBy.label}</strong> 盖住
                （position {picked.coveredBy.position} · z-index {picked.coveredBy.zIndex ?? 'auto'}）
              </div>
            )}
            <h5 className="world-title">位置与样式</h5>
            <pre className="sn-trace-pre">
              {JSON.stringify({ rect: picked.rect, style: picked.style, eventAttributes: picked.eventAttributes }, null, 2)}
            </pre>
            <h5 className="world-title">祖先链</h5>
            {picked.ancestors.length === 0 && <div className="empty-small">没有祖先元素。</div>}
            {picked.ancestors.map((item, index) => (
              <div className="env-item" key={`anc-${index}`}>
                {item.label} · {item.position} · z-index {item.zIndex ?? 'auto'}
              </div>
            ))}
            <h5 className="world-title">命中的 CSS 规则 · {picked.matchedStyles?.rules.length ?? 0}</h5>
            {(!picked.matchedStyles || picked.matchedStyles.rules.length === 0) && (
              <div className="empty-small">
                没有拿到 CSS 规则（可能是页面内联样式，或样式表跨域不可读）。
              </div>
            )}
            {picked.matchedStyles?.rules.map((rule, index) => (
              <div className="env-item" key={`css-${index}`}>
                <div><strong>{rule.selector || '(inline)'}</strong> · {rule.sourceURL || '页面内联样式'}</div>
                <div className="sn-note">
                  {rule.properties.map((item) => `${item.name}: ${item.value}${item.important ? ' !important' : ''}`).join('; ')}
                </div>
              </div>
            ))}

            <h5 className="world-title">outerHTML</h5>
            <pre className="sn-trace-pre">{picked.outerHTML}</pre>
            <p className="sn-note">{picked.source}</p>

            <div className="env-intent">
              <h5 className="world-title">选中这块，接下来做什么？</h5>
              <div className="sn-dialog-actions">
                <button className="btn-ghost sm" type="button" onClick={() => void ask('这是干什么的？')} disabled={intentBusy}>
                  这是干什么的
                </button>
                <button className="btn-ghost sm" type="button" onClick={() => void ask('这块位置不对或被遮挡，为什么？')} disabled={intentBusy}>
                  为什么位置不对
                </button>
                <button className="btn-ghost sm" type="button" onClick={() => void ask('给我一个修改建议，并说明怎么验证')} disabled={intentBusy}>
                  给修改建议
                </button>
              </div>
              <div className="env-form">
                <input
                  className="input"
                  value={instruction}
                  onChange={(event) => setInstruction(event.target.value)}
                  placeholder="输入你要做什么，或想问什么，例如：这块 logo 位置不对"
                  aria-label="元素意图或问题"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void ask();
                  }}
                />
                <button className="btn-primary sm" type="button" onClick={() => void ask()} disabled={intentBusy}>
                  {intentBusy ? '思考中…' : '提问'}
                </button>
              </div>
              {answer && (
                <div className="env-answer">
                  <pre>{answer.answer}</pre>
                  <p className="sn-note">
                    模型：{answer.model}（{answer.provider}）
                    {answer.degraded ? ' · 离线摘要' : ''} · 依据 DOM/几何事实，非截图
                  </p>
                </div>
              )}

              <div className="env-fix">
                <div className="sn-dialog-actions">
                  <button className="btn-primary sm" type="button" onClick={() => void proposeFix()} disabled={proposalBusy || applyBusy}>
                    {proposalBusy ? '生成中…' : '生成修改提案'}
                  </button>
                  {proposal && (
                    <button className="btn-primary sm" type="button" onClick={() => void applyFix()} disabled={applyBusy}>
                      {applyBusy ? '应用中…' : '应用修改（先备份）'}
                    </button>
                  )}
                  {applyResult && (
                    <button className="btn-ghost sm" type="button" onClick={() => void rollbackFix()} disabled={applyBusy}>
                      撤销修改
                    </button>
                  )}
                </div>
                {proposal && (
                  <div className="env-proposal">
                    <p className="sn-note">
                      选择器 {proposal.selector} · 风险 {proposal.risk}
                      {proposal.confidence != null ? ` · 置信度 ${Math.round(proposal.confidence * 100)}%` : ''}
                    </p>
                    <pre className="sn-trace-pre">
                      {`${proposal.selector} {\n${Object.entries(proposal.declarations).map(([key, value]) => `  ${key}: ${value};`).join('\n')}\n}`}
                    </pre>
                    {proposal.reason && <p className="sn-note">理由：{proposal.reason}</p>}
                    {proposal.expectedEffect && <p className="sn-note">预期：{proposal.expectedEffect}</p>}
                  </div>
                )}
                {applyResult && (
                  <div className="env-verdict">
                    <div className="sn-trace-summary">
                      <span className="sn-trace-chip">判定 {applyResult.verdict}</span>
                      <span className="sn-trace-chip">{applyResult.durationMs}ms</span>
                    </div>
                    {applyResult.applyTarget && (
                      <p className="sn-note">
                        写入：{applyResult.applyTarget.kind === 'css' ? 'CSS 文件' : '页面内联'} · {applyResult.applyTarget.file}
                      </p>
                    )}
                    <p className="sn-note">备份：{applyResult.backupPath}</p>
                    {applyResult.after && (
                      <pre className="sn-trace-pre">
                        {JSON.stringify({
                          found: applyResult.after.found,
                          rect: applyResult.after.rect,
                          inViewport: applyResult.after.inViewport,
                          coveredBy: applyResult.after.coveredBy,
                          style: applyResult.after.style,
                          error: applyResult.after.error,
                        }, null, 2)}
                      </pre>
                    )}
                  </div>
                )}
                <p className="sn-note">
                  {cssSource
                    ? `应用会优先写回命中的 CSS 文件：${cssSource}`
                    : '未命中外部 CSS，应用会写入页面内联覆盖样式。'}
                  写前备份到 .startnight/environment/backups；应用后会用新浏览器重新指认同一元素验证。
                </p>
              </div>
            </div>
          </div>
        )}
        {result && (
          <>
            <div className="sn-trace-summary">
              <span className="sn-trace-chip">{result.kind}</span>
              <span className="sn-trace-chip">视口 {result.viewport.w}×{result.viewport.h}</span>
              <span className="sn-trace-chip">元素 {result.counts.elements}</span>
              <span className="sn-trace-chip">浮层 {result.counts.floatingLayers}</span>
              <span className="sn-trace-chip">交互 {result.counts.interactives}</span>
              <span className="sn-trace-chip">{result.durationMs}ms</span>
            </div>
            <p className="sn-note">{result.source} · {result.url}</p>

            <h5 className="world-title">遮挡 · {result.occlusions.length}</h5>
            {result.occlusions.length === 0 && <div className="empty-small">没有检出真实遮挡。</div>}
            {result.occlusions.map((item, index) => (
              <div className="env-item" key={`occ-${index}`}>
                <div><strong>{item.blocker}</strong> 盖住 <strong>{item.target}</strong></div>
                <div className="sn-note">
                  重叠 {Math.round(item.overlapRatio * 100)}% · z-index {item.blockerZ ?? 'auto'} · 命中 {item.hitTestAt ?? '无'}
                </div>
              </div>
            ))}
            {result.suspectOcclusions.length > 0 && (
              <p className="sn-note">
                另有 {result.suspectOcclusions.length} 处重叠但命中测试未确认，列为待复核。
              </p>
            )}

            <h5 className="world-title">溢出 · {result.overflows.length}</h5>
            {result.overflows.length === 0 && <div className="empty-small">没有检出溢出。</div>}
            {result.overflows.map((item, index) => (
              <div className="env-item" key={`ov-${index}`}>
                <div><strong>{item.element}</strong></div>
                <div className="sn-note">
                  {item.note || `${item.axis || 'vertical'} 超出 ${item.belowViewportBy ?? item.beyondViewportBy ?? '?'}px`}
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </dialog>
  );
}
