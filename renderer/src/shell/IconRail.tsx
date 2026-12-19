import React from "react";

export interface IconRailProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onOpenFolder: () => void;
  onOpenFiles: () => void;
  onOpenBrowserTab: () => void;
}

/**
 * 46px functional icon rail.
 * Intentionally avoids file-type shortcut icons (XLS/DOC/PY/WEB) per shell design v1.
 */
export const IconRail: React.FC<IconRailProps> = ({
  sidebarOpen,
  onToggleSidebar,
  onOpenFolder,
  onOpenFiles,
  onOpenBrowserTab,
}) => {
  return (
    <nav className="sn-rail" aria-label="工作区功能栏">
      <button
        type="button"
        className={`sn-icon-btn ${sidebarOpen ? "is-active" : ""}`}
        title={sidebarOpen ? "收起文件目录" : "展开文件目录"}
        aria-label={sidebarOpen ? "收起文件目录" : "展开文件目录"}
        onClick={onToggleSidebar}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
      </button>

      <button
        type="button"
        className="sn-icon-btn"
        title="打开本地目录"
        aria-label="打开本地目录"
        onClick={onOpenFolder}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      </button>

      <button
        type="button"
        className="sn-icon-btn"
        title="单独打开文件"
        aria-label="单独打开文件"
        onClick={onOpenFiles}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6M12 11v6M9 14h6" />
        </svg>
      </button>

      <button
        type="button"
        className="sn-icon-btn"
        title="打开内嵌浏览器标签"
        aria-label="打开内嵌浏览器标签"
        onClick={onOpenBrowserTab}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      </button>
    </nav>
  );
};
