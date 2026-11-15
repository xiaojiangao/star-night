# M4 Workspace Editing Experience 验收记录

> 日期：2026-11-15  
> 状态：**文本范围 PASS / 完整 M4 PARTIAL / 文本编辑闭环冻结**  
> 基线：M1 Document Core、M2 文本保存核心、M3 AI 编辑事务后端  
> 证据：`D:\AI workspace\R1_EVIDENCE_20261114\06_R1_1\M4_EDITOR_20261115\`

## 1. 已实现

### M4.1 文本/代码编辑器

- 支持 TXT、Markdown、JSON、XML、CSV/TSV、代码。
- 通过 `/api/documents/open|read|save` 打开/读取/保存；编辑器不直接写文件。
- 行号、选区、未保存状态、行尾/编码/BOM 状态、Ctrl+S、保存、预览切换。
- 后端会话 Undo/Redo（基于 M2 历史）。
- 未保存关闭提示。

### M4.2 选区上下文

- 编辑器选区返回 start/end/text/locator。
- 右侧显示选区 chip 与文档版本。
- 聊天发送时把“文件 + 版本 + 选区”加入问题上下文。
- 当前版本绑定由 DocumentSession/Version 提供；过期后保存/提案由后端拒绝。

### M4.3 AI 修改面板

- 新增 `/api/documents/proposals/generate`。
- 模型只返回 `{rationale, edits:[{find,replace}]}`；服务端在选区/文件中精确定位原文，拒绝找不到或多次匹配。
- 模型不会直接拿到文件写权限；生成的是 M3 EditProposal。
- 若编辑器有未保存手动修改，UI 要求先保存再生成提案。
- 模型返回非法 JSON 时重试最多 3 次；仍失败显示错误，不生成提案。

### M4.4 Diff 审阅

- 每项修改展示 locator、before/after、状态。
- 支持逐项接受/拒绝、全部接受/全部拒绝。
- 提案显示 rationale、基础版本、状态、已审阅数量。
- 拒绝项不进入 Apply。

### M4.5 事务集成

UI 完整调用：

```text
Generate Proposal → Review → Apply(working copy)
→ Verify(independent) → Save(atomic + version)
```

- Verify 未通过时 Save 按钮不出现。
- Save 成功后编辑器刷新内容、版本与已保存状态。
- 手动编辑/外部修改导致版本冲突时后端拒绝 Apply/Save；UI 显示错误。
- 工作副本与验证结果保留。

### M4.6 工作区（部分）

- 多标签、文件导航与编辑器联动。
- 每个项目最近打开标签与 active tab 写入 localStorage（仅标签布局，不含面板宽度）。
- 未保存关闭保护。
- AI 面板与修改审阅视图。
- **未完成**：面板宽度/缩放布局持久化、多文件并排、外部修改冲突选择/合并 UI。

## 2. 自动化验证

- 全量测试：**283/283 PASS**
- `tests/m4-editor.test.mjs`：真实 Edge/Chrome + 真实服务 + 真实文件：
  - 打开文本文件 → 点击编辑 → 修改 → 保存；
  - 文件内容落盘，版本至少 v2；
  - dirty 状态显示；
  - 未保存关闭保护（取消保留，确认关闭）。
- `tests/edit-service.test.mjs`：M3 后端 9 项（含 Proposal 不可变、部分接受、格式/证据验证、恢复、API 全流程）。
- `npm run arch:lint`：PASS。

## 3. 真实 AI UI smoke

脚本：`scripts/m4-ui-smoke.mjs`  
环境：本机 Edge/Chrome + 真实 Ollama `qwen3:30b-a3b`。

流程：

1. 打开项目与 `note.txt`，进入编辑器。
2. 选择 Ollama。
3. 打开“修改”，输入“把 alpha 改成 ALPHA，其他内容不变。”
4. 生成 1 项候选 diff。
5. 全部接受 → 应用到工作副本 → 独立验证 → 保存。
6. 文件变为 `ALPHA\nbeta\n`，版本 2。

结果：**PASS**  
截图：

- `m4-proposal.png`
- `m4-verified.png`
- `m4-saved.png`

## 4. 边界与未完成

- UI 只覆盖文本类文件；Office/PDF/图片编辑未实现。
- 当前是浏览器渲染层 smoke；Electron 外壳加载同一 React 工作台，但本轮未单独做 Electron 窗口自动化。
- Task Workspace/Handoff 未实现；提案只有可选 `taskId/workPackageId` 字段。
- 多文件并排、布局持久化、面板缩放未实现。
- 外部程序修改冲突的选择/合并 UI 未实现；后端会拒绝静默覆盖。
- 云端模型 L2 编辑需要确认；当前默认本地 Ollama 路径可用。
- 真实模型输出存在非 JSON 概率，服务端有 3 次重试，但仍可能失败；失败不会产生提案。
- 没有把静态 UI、Mock 输出或单元测试当作完整 M4 验收。

## 5. 判定

| 子阶段 | 状态 |
|---|---|
| M4.1 文本/代码编辑器 | ✅ 文本范围 |
| M4.2 选区上下文 | ✅ 基础 |
| M4.3 AI 修改面板 | ✅ 本地模型 smoke |
| M4.4 Diff 审阅 | ✅ 文本范围 |
| M4.5 事务集成 | ✅ |
| M4.6 工作区 | 🟡 多标签/关闭保护；布局/并排/缩放未完成 |
| M4 整体 | 🟡 PARTIAL（文本编辑闭环可用，完整工作区未完成） |

### 5.1 冻结与后续

**M4 文本编辑闭环冻结。** 不再为 M4 扩展 Office/PDF、评论、协同编辑或完整工作区。

M4.6 拆分：

| 项目 | 处理 |
|---|---|
| 外部修改冲突选择/合并 UI | **优先补**（数据安全体验），M5 前/M5 早期 |
| Electron 窗口级自动化 | 发布门禁前补 |
| 版本比较/恢复 UI | 进入后续编辑工作区排期 |
| 面板拖拽缩放、多文件并排、完整布局持久化 | 延后，不作为 M4 文本闭环门禁 |
| Office/PDF/图片编辑 | 独立适配器阶段，不塞回 M4 |

下一步：按 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` 先实现 M5.1 Tool Registry / M5.2 Tool Runtime，再接 tool-calling；不先堆工具数量。
