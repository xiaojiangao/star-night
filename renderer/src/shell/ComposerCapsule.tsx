import React from "react";
import { ActionStrip, type ActionStripProps } from "./ActionStrip";

export interface ComposerCapsuleProps extends ActionStripProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop?: () => void;
  activeFileLabel?: string;
  onAddFile: () => void;
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Manus-style bottom integrated capsule:
 * Strictly lives inside `.sn-shell-main` so it never crosses over the left sidebar
 * or covers the bottom edge of the UniversalCanvas.
 */
export const ComposerCapsule: React.FC<ComposerCapsuleProps> = ({
  value,
  onChange,
  onSend,
  onStop,
  activeFileLabel,
  onAddFile,
  placeholder = "输入目标或指令，直接让 StartNight 在文件间协同完成…",
  disabled,
  ...actionStripProps
}) => {
  const isRunning = actionStripProps.runState === "running";
  const stateClass =
    actionStripProps.runState === "running"
      ? "is-running"
      : actionStripProps.runState === "done"
        ? "is-done"
        : actionStripProps.runState === "error"
          ? "is-error"
          : "";

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!isRunning && value.trim()) {
        onSend();
      }
    }
  };

  return (
    <div className="sn-composer-wrap">
      <div className={`sn-capsule ${stateClass}`}>
        <div className="sn-progress-track">
          <div
            className="sn-progress-fill"
            style={{ width: `${Math.max(0, Math.min(100, actionStripProps.progressPercent))}%` }}
          />
        </div>

        <ActionStrip {...actionStripProps} />

        <div className="sn-composer-body">
          <textarea
            className="sn-composer-textarea"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            disabled={disabled}
            rows={2}
          />

          <div className="sn-composer-footer">
            <div className="sn-chip-row">
              {activeFileLabel && (
                <span className="sn-chip is-file">@{activeFileLabel}</span>
              )}
              <button
                type="button"
                className="sn-chip"
                style={{ cursor: "pointer" }}
                onClick={onAddFile}
              >
                + 添加文件
              </button>
            </div>

            {isRunning && onStop ? (
              <button type="button" className="sn-send-btn is-stop" onClick={onStop}>
                停止
              </button>
            ) : (
              <button
                type="button"
                className="sn-send-btn"
                disabled={disabled || !value.trim()}
                onClick={onSend}
              >
                发送
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
