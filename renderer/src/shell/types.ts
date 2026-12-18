export type ShellTheme = "light" | "dark";

export type ShellMode = "workbench" | "overview";

/**
 * Execution permission modes mapped to PolicyEngine / ToolGateway.
 * Note: L3 confidential egress and irreversible hard deletes always require confirmation,
 * even when mode === "auto".
 */
export type ExecutionMode = "auto" | "high_risk_only" | "step_review";

export type CanvasTabKind = "code" | "text" | "excel" | "word" | "pdf" | "browser";

export interface ShellTab {
  id: string;
  title: string;
  path?: string;
  kind: CanvasTabKind;
  dirty?: boolean;
  /** Non-empty while Agent is actively reading, editing, or browsing this tab */
  agentActivity?: "reading" | "editing" | "browsing";
}

export interface FileTreeNode {
  id: string;
  name: string;
  path: string;
  isDir: boolean;
  children?: FileTreeNode[];
}

export type ActionStepStatus = "pending" | "running" | "done" | "error";

export interface ActionStep {
  id: string;
  label: string;
  detail?: string;
  status: ActionStepStatus;
  targetTabId?: string;
}

export type ActionRunState = "idle" | "running" | "done" | "error";

export interface TraceStageSummary {
  stage: "retrieve" | "prompt" | "generate" | "verify";
  summary: string;
  durationMs?: number;
}
