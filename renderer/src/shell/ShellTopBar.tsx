import React from "react";
import type { ExecutionMode, ShellMode, ShellTheme } from "./types";

export interface ShellTopBarProps {
  mode: ShellMode;
  onModeChange: (mode: ShellMode) => void;
  executionMode: ExecutionMode;
  onExecutionModeChange: (mode: ExecutionMode) => void;
  theme: ShellTheme;
  onToggleTheme: () => void;
  onOpenCommandPalette?: () => void;
  title?: string;
}

const EXECUTION_MODE_OPTIONS: Array<{ value: ExecutionMode; label: string; hint: string }> = [
  { value: "auto", label: "全自动", hint: "面向结果直接执行（L3 外发与硬删除仍需确认）" },
  { value: "high_risk_only", label: "仅高风险", hint: "普通读写自动执行，高风险操作停下确认" },
  { value: "step_review", label: "逐步审阅", hint: "改动逐项审阅后再应用" },
];

export const ShellTopBar: React.FC<ShellTopBarProps> = ({
  mode,
  onModeChange,
  executionMode,
  onExecutionModeChange,
  theme,
  onToggleTheme,
  onOpenCommandPalette,
  title = "StartNight",
}) => {
  return (
    <header className="sn-topbar">
      <div className="sn-topbar-group">
        <span style={{ fontWeight: 600, fontSize: 13.5, letterSpacing: "-0.01em" }}>
          {title}
        </span>
        <div className="sn-segmented" role="tablist" aria-label="视图模式">
          <button
            type="button"
            className={`sn-segmented-btn ${mode === "workbench" ? "is-active" : ""}`}
            onClick={() => onModeChange("workbench")}
          >
            工作台
          </button>
          <button
            type="button"
            className={`sn-segmented-btn ${mode === "overview" ? "is-active" : ""}`}
            onClick={() => onModeChange("overview")}
          >
            任务总览
          </button>
        </div>
      </div>

      <div className="sn-topbar-group">
        <div className="sn-segmented" role="group" aria-label="执行权限模式">
          {EXECUTION_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              title={opt.hint}
              className={`sn-segmented-btn ${executionMode === opt.value ? "is-active" : ""}`}
              onClick={() => onExecutionModeChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {onOpenCommandPalette && (
          <button
            type="button"
            className="sn-pill-btn"
            title="命令面板 (Ctrl+K)"
            onClick={onOpenCommandPalette}
          >
            Ctrl+K
          </button>
        )}

        <button
          type="button"
          className="sn-icon-btn"
          title={theme === "light" ? "切换深色主题" : "切换浅色主题"}
          aria-label="切换主题"
          onClick={onToggleTheme}
        >
          {theme === "light" ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
          )}
        </button>
      </div>
    </header>
  );
};
