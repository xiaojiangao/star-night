# StartNight Shell 第一阶段 `renderer/` 改造开工包

> **范围硬约束**：本阶段**只修改 `renderer/` 目录**，**绝不改动 `src/core/`、`desktop/` 或既有后端 API 契约**。
> **基准分支**：`m0a-runtime` → **工作分支**：`feat/shell-v1`
> **配套设计**：`docs/startnight-shell-design.md`

---

## 1. 现有 `renderer/src/` 文件基线（已核实）

`m0a-runtime` 分支 `renderer/src/` 共 19 个文件：

- 核心入口与主容器：`main.tsx`、`App.tsx`、`api.ts`、`pure.ts`、`global.d.ts`
- 画布与工作台：`WorkbenchHome.tsx`、`WorkspaceEditor.tsx`
- 审阅与提案：`EditReviewPanel.tsx`、`AgentEditPanel.tsx`、`ChangeProposalDialog.tsx`
- 低频管理弹窗：`TaskPlanDialog.tsx`、`TaskHistoryDialog.tsx`、`TodoDialog.tsx`、`DockingDialog.tsx`、`EnvironmentDialog.tsx`、`EvolutionDialog.tsx`、`WorldDialog.tsx`
- 辅助模块：`taskTemplates.ts`、`todoSource.ts`

---

## 2. 设计令牌（默认浅色 + 可切深色）

建议新建 `renderer/src/styles/shell-tokens.css`（或在现有全局样式中引入），统一外框、纯白画布、圆角、阴影与进度线颜色：

```css
:root,
[data-theme="light"] {
  --sn-shell-bg: #f3f4f6;          /* 淡灰外框底色 */
  --sn-rail-bg: #f3f4f6;           /* 左侧图标栏与外框融合 */
  --sn-panel-bg: #f8f9fb;          /* 目录树侧栏浅底 */
  --sn-canvas-bg: #ffffff;         /* 中央万能画布纯白 */
  --sn-surface-elevated: #ffffff;  /* 浮起标签 / 对话胶囊 */
  --sn-border: #e5e7eb;
  --sn-border-strong: #d1d5db;
  --sn-text: #111827;
  --sn-text-secondary: #4b5563;
  --sn-text-muted: #6b7280;
  --sn-accent: #2563eb;
  --sn-accent-soft: #eff6ff;
  --sn-success: #10b981;
  --sn-warning: #f59e0b;
  --sn-danger: #ef4444;

  --sn-radius-canvas: 12px;
  --sn-radius-tab: 10px;
  --sn-radius-capsule: 16px;
  --sn-shadow-tab: 0 2px 6px rgba(15, 23, 42, 0.06);
  --sn-shadow-capsule: 0 6px 24px rgba(15, 23, 42, 0.08);

  --sn-rail-width: 46px;
  --sn-sidebar-width: 240px;
  --sn-toolbar-height: 36px;
  --sn-statusbar-height: 28px;
  --sn-composer-max-width: 860px;
}

[data-theme="dark"] {
  --sn-shell-bg: #0f1115;
  --sn-rail-bg: #0f1115;
  --sn-panel-bg: #151820;
  --sn-canvas-bg: #1a1e27;
  --sn-surface-elevated: #202531;
  --sn-border: #2a3140;
  --sn-border-strong: #394256;
  --sn-text: #f3f4f6;
  --sn-text-secondary: #cbd5e1;
  --sn-text-muted: #94a3b8;
  --sn-accent: #60a5fa;
  --sn-accent-soft: rgba(96, 165, 250, 0.14);
  --sn-success: #34d399;
  --sn-warning: #fbbf24;
  --sn-danger: #f87171;
  --sn-shadow-tab: 0 2px 8px rgba(0, 0, 0, 0.35);
  --sn-shadow-capsule: 0 8px 28px rgba(0, 0, 0, 0.45);
}
```

---

## 3. 组件拆分方案（建议新建 8 个轻量外壳组件）

全部放在 `renderer/src/shell/` 下，复用现有 `api.ts` 与弹窗组件，不重复造轮子：

| 组件文件 | 职责说明 | 复用的现有模块 |
| :--- | :--- | :--- |
| `ShellTopBar.tsx` | 模式切换（工作台 / 任务总览）、权限三档开关（`全自动 / 仅高风险确认 / 逐步审阅`）、深浅色切换按钮（默认浅色） | 现有主题状态与策略枚举 |
| `IconRail.tsx` | `46px` 常驻窄图标栏：仅放「展开/收起目录树」「打开目录」「打开文件」「打开浏览器(占位入口)」四个功能图标 | 现有文件/目录选择回调 |
| `FileTreeSidebar.tsx` | 可折叠目录树 + 紧贴树下方的拖拽投放区（拖入文件自动挂载并开标签） | 现有项目文件树与 `/api/file` |
| `CanvasTabBar.tsx` | 浮起圆角胶囊标签栏、悬停显示 `×` 关闭、Agent 活动呼吸点指示、柔和切换动画 | 现有打开标签列表状态 |
| `UniversalCanvas.tsx` | `12px` 圆角纯白独立画布卡片，顶部统一 `36px` 轻量工具栏，内容区按类型挂载 `WorkspaceEditor.tsx` / XLSX 预览 / DOCX·PDF 预览 / 浏览器占位视图 | `WorkspaceEditor.tsx`、`WorkbenchHome.tsx` |
| `ComposerCapsule.tsx` | 严格收在右栏（不越过左栏）的底部一体化大对话胶囊（`max-width: 860px`），含 `@当前文件` 自动芯片、`+ 添加文件`、SSE 流式发送与停止按钮 | 现有对话状态与 `api.ts` 流式接口 |
| `ActionStrip.tsx` | 与 `ComposerCapsule` 无缝融合成同一张卡片的可收缩动作条：顶边 `2px` 渐变进度线、折叠一行状态、`跟随视角` 开关、展开显示目标与可跳标签的步骤时间线、完成后提供「查看改动 / 核验（可选）」与「一键撤销」 | 现有工具观测/运行状态与备份回滚接口 |
| `StatusBarAndDrawer.tsx` | `28px` 极简底栏（`FTS5 已索引 · 当前模型 · 当前权限模式`），点击向上展开四步 Trace（`retrieve → prompt → generate → verify`）与运行日志 | 现有 Trace 与索引统计接口 |

### 既有弹窗收口规则
- **按需核验弹窗**：把 `EditReviewPanel.tsx` 与 `ChangeProposalDialog.tsx` 包入按需弹窗，仅在点击「查看改动 / 核验（可选）」或触发 L3 外发 / 不可恢复硬删除兜底时打开。
- **`Ctrl+K` 命令面板 / 任务总览**：将 `DockingDialog.tsx`、`EnvironmentDialog.tsx`、`EvolutionDialog.tsx`、`TaskHistoryDialog.tsx`、`TaskPlanDialog.tsx`、`TodoDialog.tsx`、`WorldDialog.tsx`、项目规则（`.startnight/rules.md`）与 Provider 配置统一收口，不在工作台默认主视野常驻平铺。

---

## 4. 7 步执行顺序

1. **注入设计令牌与默认浅色主题**：新增 `shell-tokens.css`，在 `main.tsx` 引入，将默认主题切为 `light`（保留 `data-theme="dark"` 切换）。
2. **搭建三段式骨架**：在 `App.tsx` 中用 `ShellTopBar` +（`IconRail` + `FileTreeSidebar` + 右侧主列容器）+ `StatusBarAndDrawer` 替换原左右固定三栏结构，确保主列容器使用 flex 纵排布局。
3. **落位 `CanvasTabBar` + `UniversalCanvas`**：将主画布做成独立 `12px` 圆角纯白卡片（与左侧栏留出呼吸间距），接入统一 `36px` 轻量工具栏和浮起胶囊标签。
4. **迁入 `WorkspaceEditor` 与预览视图**：确保代码/文本编辑、XLSX/DOCX 预览在同一个画布容器内无缝切换；取消 Word 视图“白盒套白纸”的嵌套样式。
5. **落位 Manus 式 `ActionStrip` + `ComposerCapsule`**：作为主列容器的 `flex-shrink: 0` 底栏，严格保证宽度不越过左侧文件栏、不遮挡画布底部内容（如 Excel Sheet 标签）；接通 `2px` 进度线、`@当前文件`、`+ 添加文件` 与 SSE 流式对话。
6. **弹窗化审阅与收口低频入口**：将 `EditReviewPanel` / `ChangeProposalDialog` 改为按需弹窗触发；保留 L3 机密外发与硬删除硬确认护栏；隐藏所有前台「经验/记忆」展示文案。
7. **接入 `28px` 底栏与 `Ctrl+K` 命令面板验证**：核对 `FTS5`、模型名称、权限模式展示与点击展开 Trace 抽屉。

---

## 5. 验收清单

- [ ] 默认打开为清爽浅色主题，右上角可切换深色主题，无对比度异常或未替换硬编码颜色。
- [ ] 中央万能画布与左侧文件栏有明显呼吸间距和 `12px` 圆角，Word / Excel / 代码视图顶栏统一为 `36px`。
- [ ] 顶部标签为浮起圆角胶囊，悬停出现 `×`，关闭后可从左侧目录树重新打开，切换过渡平滑。
- [ ] 左侧窄图标栏仅保留功能图标（展开/收起树、打开目录、打开文件、浏览器入口），无 `XLS / DOC / PY / WEB` 占位按钮。
- [ ] 对话框与可收缩动作条融合成一张一体化卡片，顶边有 `2px` 渐变进度线；**在任意窗口宽度下均不越过左侧文件栏**，也不遮挡画布底部内容。
- [ ] 动作条收起时仅占一行，展开后可查看步骤并点击跳转对应标签；开启「跟随视角」自动切换，手动切标签自动暂停跟随。
- [ ] 顶栏可切换 `全自动 / 仅高风险确认 / 逐步审阅`；切到 `全自动` 时，L3 机密外发与硬删除仍强制弹窗确认。
- [ ] 主工作台界面上**不出现**「经验命中 / 记忆库」等前台干扰元素。
- [ ] `EditReviewPanel` 不常驻占屏，点击「查看改动 / 核验（可选）」才弹出。
- [ ] 底部状态条固定 `28px`，点击可展开四步 Trace 与日志。
- [ ] `git diff --stat` 确认**未修改 `src/core/` 下任何文件**，TypeScript 编译与 Vite 构建通过（`npm run build` / `tsc --noEmit`）。


## 6. 实现状态复核（2026-12-29）

当前分支已补入一轮最小可运行的旧工作台 Shell 接线：

- `App.tsx` 根节点增加 `sn-v1`，默认主题改为浅色（仍允许用户已保存的主题偏好覆盖默认值）。
- 主画布列增加 `sn-main-col`，预览工具栏与内容区包入 `sn-canvas-card`，使现有 DOM 能实际命中 Shell v1 的布局与画布样式。
- `shell-v1.css` 已通过 `main.tsx` 引入；新增 CSS 模块声明，确保 TypeScript 能识别样式导入。
- 新增 Shell React 组件仍未接入主工作台；当前 AI 对话面板仍位于右侧栏，尚未改造成底部一体化 Composer Capsule。
- 三档权限开关、真实 Agent ActionStrip、审阅弹窗化、状态抽屉等交互仍未完成接线。

因此目前属于“基础视觉接线已落地，完整 Shell 交互尚未验收”。合并前仍需完成 Composer/ActionStrip 与权限模式接线，并进行真实窗口尺寸与关键交互检查。


## 7. 集成分支收敛（2026-12-29）

Shell UI 已从原混合分支拆分为独立 PR #35（`feat/shell-v1-integration`）。本 PR 只承载 renderer、Shell 样式和必要的 UI 类型修复；未接线的独立 Shell 组件、第二套 Office/Browser ToolRegistry、Cluster Registry、Desktop 脚手架均不随 UI 合入。

- 本 PR 在创建后已同步最新 `m0a-runtime`，无落后提交；UI 改动仍仅限上述 10 个文件。
