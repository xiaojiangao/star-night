export type EditOperationView = {
  id: string;
  op: string;
  locator: string;
  before: string;
  after: string;
  reviewStatus: 'pending' | 'accepted' | 'rejected';
  unified: string;
};

export type EditProposalView = {
  proposalId: string;
  documentId: string;
  sessionId: string;
  baseVersionId: string;
  baseContentHash: string;
  rationale: string;
  status: string;
  operations: EditOperationView[];
};

export default function EditReviewPanel({
  file,
  hasEditor,
  editorDirty,
  version,
  selection,
  instruction,
  setInstruction,
  proposal,
  transaction,
  busy,
  error,
  cloudConfirm,
  onGenerate,
  onGenerateConfirmed,
  onCancelCloudConfirm,
  onReview,
  onApply,
  onVerify,
  onSave,
  onClear,
  onBack,
}: {
  file: string | null;
  hasEditor: boolean;
  editorDirty: boolean;
  version: any;
  selection: any;
  instruction: string;
  setInstruction: (value: string) => void;
  proposal: EditProposalView | null;
  transaction: any;
  busy: boolean;
  error: string;
  cloudConfirm: boolean;
  onGenerate: () => void;
  onGenerateConfirmed: () => void;
  onCancelCloudConfirm: () => void;
  onReview: (decisions: Array<{ operationId: string; decision: 'accept' | 'reject' }>) => void;
  onApply: () => void;
  onVerify: () => void;
  onSave: () => void;
  onClear: () => void;
  onBack: () => void;
}) {
  const accepted = proposal?.operations.filter((item) => item.reviewStatus === 'accepted') ?? [];
  const reviewed = proposal?.operations.filter((item) => item.reviewStatus !== 'pending') ?? [];
  const allAccepted = Boolean(proposal?.operations.length)
    && accepted.length === proposal?.operations.length;
  const allRejected = Boolean(proposal?.operations.length)
    && reviewed.length === proposal?.operations.length
    && accepted.length === 0;
  const verification = transaction?.verification;

  return (
    <div className="edit-panel">
      <div className="edit-panel-head">
        <div>
          <strong>AI 修改</strong>
          <small>{file || '先打开一个可编辑文件'}</small>
        </div>
        <button className="btn-ghost sm" type="button" onClick={onBack}>返回对话</button>
      </div>
      {!hasEditor ? (
        <div className="edit-empty">
          <p>在中间打开文本、Markdown、JSON/XML、CSV 或代码文件，点击“编辑”后即可让 AI 提出修改。</p>
        </div>
      ) : (
        <>
          <div className="edit-context">
            <span className="chip file">{file?.split('/').pop()}</span>
            {version && <span className="chip">v{version.versionNumber}</span>}
            {selection && <span className="chip selection">选中 {selection.text.length} 字 · {selection.locator}</span>}
            {editorDirty && <span className="chip warn">有未保存手动修改</span>}
          </div>
          {editorDirty && (
            <div className="edit-warning">请先保存手动修改，再生成 AI 提案；否则提案会基于旧版本。</div>
          )}
          <textarea
            className="edit-instruction"
            rows={3}
            value={instruction}
            placeholder="说明要怎么修改，例如：把选中段落改得更简洁，不改变原意。"
            onChange={(event) => setInstruction(event.target.value)}
            spellCheck={false}
          />
          <div className="edit-actions">
            <button className="btn-primary sm" type="button" onClick={onGenerate} disabled={busy || editorDirty || !instruction.trim()}>
              {busy ? '处理中…' : '生成修改提案'}
            </button>
            {proposal && <button className="btn-ghost sm" type="button" onClick={onClear}>清除提案</button>}
          </div>
          {cloudConfirm && (
            <div className="edit-warning edit-cloud-confirm">
              本次会把当前文件内容（L2）发送到云端模型处理，确认后才会发送。
              <div className="edit-actions">
                <button className="btn-primary sm" type="button" data-action="confirm" onClick={onGenerateConfirmed} disabled={busy}>
                   确认并发送
                </button>
                <button className="btn-ghost sm" type="button" data-action="cancel" onClick={onCancelCloudConfirm} disabled={busy}>
                  取消
                </button>
              </div>
            </div>
          )}
          {error && <div className="edit-warning error">{error}</div>}
          {proposal && (
            <div className="edit-proposal">
              <div className="edit-proposal-head">
                <strong>修改提案 · {proposal.operations.length} 项</strong>
                <span className={`proposal-status ${proposal.status}`}>{proposal.status}</span>
              </div>
              <p className="edit-rationale">{proposal.rationale}</p>
              <div className="edit-proposal-actions">
                <button
                  className="btn-ghost sm"
                  type="button"
                  disabled={busy}
                  onClick={() => onReview(proposal.operations.map((item) => ({ operationId: item.id, decision: 'accept' })))}
                >
                  全部接受
                </button>
                <button
                  className="btn-ghost sm"
                  type="button"
                  disabled={busy}
                  onClick={() => onReview(proposal.operations.map((item) => ({ operationId: item.id, decision: 'reject' })))}
                >
                  全部拒绝
                </button>
                <span className="edit-count">{accepted.length} 接受 · {reviewed.length}/{proposal.operations.length} 已审阅</span>
              </div>
              <div className="edit-items">
                {proposal.operations.map((item, index) => (
                  <div className={`edit-item ${item.reviewStatus}`} key={item.id}>
                    <div className="edit-item-head">
                      <span>#{index + 1} · {item.locator}</span>
                      <span className={`review-state ${item.reviewStatus}`}>{item.reviewStatus}</span>
                    </div>
                    <div className="edit-diff">
                      <div className="diff-before"><span>-</span><pre>{item.before || '（空）'}</pre></div>
                      <div className="diff-after"><span>+</span><pre>{item.after || '（空）'}</pre></div>
                    </div>
                    <div className="edit-item-actions">
                      <button
                        className="btn-ghost sm"
                        type="button"
                        disabled={busy || item.reviewStatus === 'accepted'}
                        onClick={() => onReview([{ operationId: item.id, decision: 'accept' }])}
                      >
                        接受
                      </button>
                      <button
                        className="btn-ghost sm"
                        type="button"
                        disabled={busy || item.reviewStatus === 'rejected'}
                        onClick={() => onReview([{ operationId: item.id, decision: 'reject' }])}
                      >
                        拒绝
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="edit-transaction-actions">
                <button className="btn-primary sm" type="button" onClick={onApply} disabled={busy || accepted.length === 0 || Boolean(transaction)}>
                  应用到工作副本
                </button>
                {transaction && (
                  <span className={`transaction-state ${transaction.status}`}>事务：{transaction.status}</span>
                )}
                {transaction?.status === 'applied' && (
                  <button className="btn-primary sm" type="button" onClick={onVerify} disabled={busy}>独立验证</button>
                )}
                {transaction?.status === 'verified' && (
                  <button className="btn-primary sm" type="button" onClick={onSave} disabled={busy}>保存到文件</button>
                )}
              </div>
              {verification && (
                <div className={`verification-box ${verification.status}`}>
                  <strong>验证 {verification.status}</strong>
                  <ul>
                    {verification.checks?.map((check: any, index: number) => (
                      <li key={index} className={check.ok ? 'ok' : 'fail'}>
                        {check.ok ? '✓' : '✕'} {check.check}{check.error ? `：${check.error}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {allRejected && <div className="edit-warning">全部修改已被拒绝；不会写入文件。</div>}
              {allAccepted && !transaction && <div className="edit-hint">全部接受后可应用到受控工作副本。</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
