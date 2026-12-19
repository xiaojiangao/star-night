import React from "react";
import type { ActionRunState, ActionStep } from "./types";

export interface ActionStripProps {
  runState: ActionRunState;
  summaryText: string;
  goalText?: string;
  progressPercent: number;
  steps: ActionStep[];
  expanded: boolean;
  onToggleExpand: () => void;
  followAgent: boolean;
  onToggleFollowAgent: () => void;
  onSelectStepTarget?: (tabId: string) => void;
  onOpenVerifyDialog?: () => void;
  onUndoLastRun?: () => void;
}

const STEP_ICON: Record<ActionStep["status"], string> = {
  pending: "○",
  running: "◔",
  done: "●",
  error: "!",
};

export const ActionStrip: React.FC<ActionStripProps> = ({
  runState,
  summaryText,
  goalText,
  progressPercent,
  steps,
  expanded,
  onToggleExpand,
  followAgent,
  onToggleFollowAgent,
  onSelectStepTarget,
  onOpenVerifyDialog,
  onUndoLastRun,
}) => {
  const clampedProgress = Math.max(0, Math.min(100, progressPercent));

  return (
    <div className="sn-action-strip">
      <div className="sn-action-bar">
        <div className="sn-action-status">
          {runState === "running" && <span className="sn-tab-dot" />}
          <span>{summaryText}</span>
        </div>

        <div className="sn-action-controls">
          {runState === "done" && onOpenVerifyDialog && (
            <button type="button" className="sn-pill-btn" onClick={onOpenVerifyDialog}>
              查看改动 / 核验（可选）
            </button>
          )}
          {runState === "done" && onUndoLastRun && (
            <button type="button" className="sn-pill-btn" onClick={onUndoLastRun}>
              一键撤销
            </button>
          )}
          <button
            type="button"
            className={`sn-pill-btn ${followAgent ? "is-active" : ""}`}
            onClick={onToggleFollowAgent}
          >
            跟随视角
          </button>
          <button type="button" className="sn-pill-btn" onClick={onToggleExpand}>
            {expanded ? "收起 ▾" : "详情 ▴"}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="sn-action-drawer">
          {goalText && (
            <div style={{ fontSize: 12, color: "var(--sn-text-secondary)" }}>
              目标：{goalText}
            </div>
          )}

          {steps.length === 0 ? (
            <div style={{ fontSize: 12, color: "var(--sn-text-muted)" }}>
              当前暂无执行步骤。
            </div>
          ) : (
            steps.map((step) => (
              <button
                key={step.id}
                type="button"
                className="sn-step-item"
                onClick={() => {
                  if (step.targetTabId && onSelectStepTarget) {
                    onSelectStepTarget(step.targetTabId);
                  }
                }}
              >
                <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span
                    style={{
                      color:
                        step.status === "done"
                          ? "var(--sn-success)"
                          : step.status === "running"
                            ? "var(--sn-accent)"
                            : step.status === "error"
                              ? "var(--sn-danger)"
                              : "var(--sn-text-muted)",
                    }}
                  >
                    {STEP_ICON[step.status]}
                  </span>
                  <span>{step.label}</span>
                </span>
                {step.detail && (
                  <span style={{ fontSize: 11.5, color: "var(--sn-text-muted)" }}>
                    {step.detail}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}

      {/* Hidden accessibility readout for progress */}
      <span className="sr-only" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
        {clampedProgress}%
      </span>
    </div>
  );
};
