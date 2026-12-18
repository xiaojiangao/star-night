import React from "react";

export interface UniversalCanvasProps {
  /** Unified 36px toolbar left content (file path, format controls, etc.) */
  toolbarLeft?: React.ReactNode;
  /** Unified 36px toolbar right content (verify button, run button, etc.) */
  toolbarRight?: React.ReactNode;
  /** Keyed by activeTabId to trigger gentle view switch animation */
  activeKey?: string;
  children: React.ReactNode;
}

export const UniversalCanvas: React.FC<UniversalCanvasProps> = ({
  toolbarLeft,
  toolbarRight,
  activeKey,
  children,
}) => {
  return (
    <section className="sn-canvas-card" aria-label="万能工作画布">
      <div className="sn-canvas-toolbar">
        <div className="sn-topbar-group" style={{ minWidth: 0, overflow: "hidden" }}>
          {toolbarLeft}
        </div>
        <div className="sn-topbar-group" style={{ flexShrink: 0 }}>
          {toolbarRight}
        </div>
      </div>

      <div key={activeKey} className="sn-canvas-content">
        {children}
      </div>
    </section>
  );
};
