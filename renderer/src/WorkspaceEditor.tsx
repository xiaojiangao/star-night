import { useRef } from 'react';

export type EditorViewState = {
  loading?: boolean;
  error?: string | null;
  content: string;
  savedContent: string;
  dirty: boolean;
  saving?: boolean;
  document?: any;
  session?: any;
  version?: any;
  format?: any;
  selection?: { start: number; end: number; text: string; locator: string } | null;
};

export default function WorkspaceEditor({
  file,
  state,
  onChange,
  onSelection,
  onSave,
  onUndo,
  onRedo,
  onPreview,
  onReload,
}: {
  file: string;
  state: EditorViewState;
  onChange: (value: string) => void;
  onSelection: (selection: EditorViewState['selection']) => void;
  onSave: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onPreview: () => void;
  onReload: () => void;
}) {
  const gutterRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lines = state.content.split('\n');
  const lineCount = Math.max(lines.length, 1);
  const canUndo = (state.version?.versionNumber ?? 0) > 0 || state.dirty;

  function selectionFromTextarea() {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start === end) {
      onSelection(null);
      return;
    }
    const text = textarea.value.slice(start, end);
    if (!text.trim()) {
      onSelection(null);
      return;
    }
    const startLine = textarea.value.slice(0, start).split('\n').length;
    const endLine = textarea.value.slice(0, end).split('\n').length;
    onSelection({
      start,
      end,
      text: text.slice(0, 4000),
      locator: startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`,
    });
  }

  return (
    <div
      className="workspace-editor"
      data-session-id={state.session?.sessionId || ''}
      data-document-id={state.document?.documentId || ''}
      data-version-id={state.version?.id || ''}
      data-version-number={state.version?.versionNumber || ''}
    >
      <div className="editor-toolbar">
        <div className="editor-title">
          <strong>{file.split('/').pop()}</strong>
          <span className={`editor-state ${state.dirty ? 'dirty' : 'saved'}`}>
            {state.saving ? '保存中…' : state.dirty ? '未保存' : '已保存'}
          </span>
          {state.version && <span className="editor-version">v{state.version.versionNumber}</span>}
        </div>
        <div className="editor-actions">
          <button className="btn-ghost sm" type="button" onClick={onPreview}>预览</button>
          <button className="btn-ghost sm" type="button" onClick={onUndo} disabled={!canUndo} title="撤销最近保存的历史">撤销</button>
          <button className="btn-ghost sm" type="button" onClick={onRedo} title="重做">重做</button>
          <button className="btn-ghost sm" type="button" onClick={onReload}>重新加载</button>
          <button className="btn-primary sm" type="button" onClick={onSave} disabled={!state.dirty || state.saving}>保存</button>
        </div>
      </div>
      {state.error && <div className="editor-error">{state.error}</div>}
      {state.loading ? (
        <div className="editor-loading">加载文档…</div>
      ) : (
        <div className="editor-body">
          <div className="editor-gutter" ref={gutterRef} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, index) => (
              <div key={index}>{index + 1}</div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            className="editor-textarea"
            value={state.content}
            spellCheck={false}
            wrap="off"
            onChange={(event) => onChange(event.target.value)}
            onSelect={selectionFromTextarea}
            onKeyUp={selectionFromTextarea}
            onScroll={() => {
              if (gutterRef.current && textareaRef.current) {
                gutterRef.current.scrollTop = textareaRef.current.scrollTop;
              }
            }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                onSave();
              }
              if (event.key === 'Tab') {
                event.preventDefault();
                const target = event.currentTarget;
                const start = target.selectionStart;
                const end = target.selectionEnd;
                const next = `${state.content.slice(0, start)}  ${state.content.slice(end)}`;
                onChange(next);
                requestAnimationFrame(() => {
                  target.selectionStart = start + 2;
                  target.selectionEnd = start + 2;
                });
              }
            }}
          />
        </div>
      )}
      <div className="editor-footer">
        <span>{state.format?.encoding || 'utf8'}{state.format?.bom ? ' · BOM' : ''}{state.format?.lineEnding ? ` · ${state.format.lineEnding}` : ''}</span>
        <span>{state.selection ? `已选 ${state.selection.text.length} 字 · ${state.selection.locator}` : '选中内容可交给 AI 修改'}</span>
      </div>
    </div>
  );
}
