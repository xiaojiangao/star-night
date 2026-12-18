import React from "react";
import type { ShellTab } from "./types";

export interface CanvasTabBarProps {
  tabs: ShellTab[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onAddTab?: () => void;
}

const ACTIVITY_LABEL: Record<NonNullable<ShellTab["agentActivity"]>, string> = {
  reading: "Agent 正在读取",
  editing: "Agent 正在编辑",
  browsing: "Agent 正在浏览",
};

export const CanvasTabBar: React.FC<CanvasTabBarProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onAddTab,
}) => {
  return (
    <div className="sn-tabbar" role="tablist" aria-label="已打开标签">
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            tabIndex={0}
            className={`sn-tab ${isActive ? "is-active" : ""}`}
            onClick={() => onSelectTab(tab.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectTab(tab.id);
              }
            }}
          >
            {tab.agentActivity && (
              <span
                className="sn-tab-dot"
                title={ACTIVITY_LABEL[tab.agentActivity]}
              />
            )}
            <span className="sn-tab-label">
              {tab.title}
              {tab.dirty ? " •" : ""}
            </span>
            <button
              type="button"
              className="sn-tab-close"
              aria-label={`关闭 ${tab.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.id);
              }}
            >
              ×
            </button>
          </div>
        );
      })}

      {onAddTab && (
        <button
          type="button"
          className="sn-icon-btn"
          style={{ width: 26, height: 26, flexShrink: 0 }}
          title="新建或打开标签"
          aria-label="新建或打开标签"
          onClick={onAddTab}
        >
          +
        </button>
      )}
    </div>
  );
};
