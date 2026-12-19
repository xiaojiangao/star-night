import React, { useState } from "react";
import type { FileTreeNode } from "./types";

export interface FileTreeSidebarProps {
  title?: string;
  nodes: FileTreeNode[];
  activePath?: string;
  onSelectFile: (node: FileTreeNode) => void;
  onOpenFolder: () => void;
  onOpenFiles: () => void;
  onDropFiles: (files: FileList) => void;
  onCollapse: () => void;
}

const TreeBranch: React.FC<{
  node: FileTreeNode;
  depth: number;
  activePath?: string;
  onSelectFile: (node: FileTreeNode) => void;
}> = ({ node, depth, activePath, onSelectFile }) => {
  const [expanded, setExpanded] = useState(depth < 1);

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          className="sn-tree-row"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span style={{ opacity: 0.65, width: 10, display: "inline-block" }}>
            {expanded ? "▾" : "▸"}
          </span>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{node.name}</span>
        </button>
        {expanded &&
          node.children?.map((child) => (
            <TreeBranch
              key={child.id}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              onSelectFile={onSelectFile}
            />
          ))}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`sn-tree-row ${activePath === node.path ? "is-active" : ""}`}
      style={{ paddingLeft: 22 + depth * 14 }}
      title={node.path}
      onClick={() => onSelectFile(node)}
    >
      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{node.name}</span>
    </button>
  );
};

export const FileTreeSidebar: React.FC<FileTreeSidebarProps> = ({
  title = "文件目录",
  nodes,
  activePath,
  onSelectFile,
  onOpenFolder,
  onOpenFiles,
  onDropFiles,
  onCollapse,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = () => {
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onDropFiles(e.dataTransfer.files);
    }
  };

  return (
    <aside
      className="sn-sidebar"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="sn-sidebar-header">
        <span>{title}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button type="button" className="sn-pill-btn" onClick={onOpenFolder}>
            目录
          </button>
          <button type="button" className="sn-pill-btn" onClick={onOpenFiles}>
            文件
          </button>
          <button
            type="button"
            className="sn-icon-btn"
            style={{ width: 22, height: 22 }}
            title="收起"
            onClick={onCollapse}
          >
            ‹
          </button>
        </div>
      </div>

      <div className="sn-sidebar-scroll">
        {nodes.length === 0 ? (
          <div style={{ padding: "12px 8px", fontSize: 12, color: "var(--sn-text-muted)" }}>
            暂未挂载文件，可点击上方打开目录或直接拖入文件。
          </div>
        ) : (
          nodes.map((node) => (
            <TreeBranch
              key={node.id}
              node={node}
              depth={0}
              activePath={activePath}
              onSelectFile={onSelectFile}
            />
          ))
        )}

        <div className={`sn-dropzone ${isDragOver ? "is-dragover" : ""}`}>
          拖入文件到此直接打开
        </div>
      </div>
    </aside>
  );
};
