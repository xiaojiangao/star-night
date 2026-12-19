import React from "react";
import type { ExecutionMode, TraceStageSummary } from "./types";

export interface StatusBarAndDrawerProps {
  indexLabel: string;
  modelLabel: string;
  executionMode: ExecutionMode;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  traceStages?: TraceStageSummary[];
  logs?: string[];
}

const MODE_TEXT: Record<ExecutionMode, string> = {
  auto: "全自动",
  high_risk_only: "仅高风险确认",
  step_review: "逐步审阅",
};

export const StatusBarAndDrawer: React.FC<StatusBarAndDrawerProps> = ({
  indexLabel,
  modelLabel,
  executionMode,
  drawerOpen,
  onToggleDrawer,
  traceStages = [],
  logs = [],
}) => {
  return (
    <>
      {drawerOpen && (
        <div className="sn-trace-drawer" role="region" aria-label="执行 Trace 与日志">
          <div style={{ marginBottom: 6, fontWeight: 600 }}>
            Trace（retrieve → prompt → generate → verify）
          </div>
          {traceStages.length === 0 ? (
            <div style={{ opacity: 0.7 }}>暂无最近一次运行的 Trace 数据。</div>
          ) : (
            <div style={{ display: "grid", gap: 4, marginBottom: 8 }}>
              {traceStages.map((s) => (
                <div key={s.stage}>
                  <strong>{s.stage}</strong>
                  {typeof s.durationMs === "number" ? ` (${s.durationMs}ms)` : ""}: {s.summary}
                </div>
              ))}
            </div>
          )}

          {logs.length > 0 && (
            <div style={{ borderTop: "1px solid var(--sn-border)", paddingTop: 6 }}>
              {logs.map((line, idx) => (
                <div key={idx}>{line}</div>
              ))}
            </div>
          )}
        </div>
      )}

      <footer
        className="sn-statusbar"
        role="button"
        tabIndex={0}
        onClick={onToggleDrawer}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggleDrawer();
          }
        }}
        title="点击展开或收起 Trace 与运行日志"
      >
        <span>
          {indexLabel} · {modelLabel}
        </span>
        <span>
          权限：{MODE_TEXT[executionMode]} · {drawerOpen ? "收起日志 ▾" : "Trace ▴"}
        </span>
      </footer>
    </>
  );
};
