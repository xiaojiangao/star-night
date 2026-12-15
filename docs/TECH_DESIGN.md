# StartNight 技术设计文档

> 版本：v0.2 · 2026-11-15  
> 关联：`docs/PRODUCT_VISION.md`、`docs/PRD.md`、`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`、`docs/KERNEL_ARCHITECTURE_V1.4.md`、`docs/adr/ADR-001-KERNEL-MEMORY-ARCHITECTURE.md`、`docs/adr/ADR-002-MULTIFORMAT-INGESTION.md`  
> 状态：Kernel First 架构 + Workspace Document Model。当前代码已落地 **M1 Document Core**、**M2 文本保存/撤销**、**M3 AI 编辑事务**、**M4 文本编辑工作区**、**M5.1 Tool Registry**、**M5.2 只读 Tool Runtime**、**M5 C1 双授权服务层**、**M5 C2.1 执行意图 Schema**、**M5 C2.2 Apply Intent**；Save Handler、恢复/多文件、M5.3 tool-calling 仍为设计。EditorAdapter（Office/PDF）、Task Workspace/Handoff 尚未实现。本文明确区分“已有实现 / 设计目标 / 未实现”。
>
> 命名说明：文档中的旧路线 M0/M1–M6 是 Kernel/productization 编号；“新 v0.1 文档能力 M1–M5”是文档编辑闭环编号。二者不是同一序列。M5 Agent Tool Runtime 也不同于历史“M5 受控自进化”；冲突处以“新 v0.1/M5 Tool Runtime”上下文为准。
>
> **实现状态校准（2026-12-15）**：`agent-tool-loop.js`、`runToolLoop()`、Provider Tool Adapter、多轮工具循环与审批 checkpoint 源码已落地；工具路径 Work Verification 已实现（`work-verification.js`），按交付事务逐个验证，`agent_runs.technical_verification` 与 `agent_run_acceptances` 分别持久化；流式工具循环仍未完成。P0 已新增 `agent_tool_observations`、`agent_run_acceptances`、`agent_runs.outcome/verification`，并修复 `document.verify_edit` 的独立复读。MessageBus outbox 采用至少一次投递；有副作用订阅者必须基于 `event.eventId` 幂等消费（`createIdempotentConsumer` 仅支持同步 Handler，AsyncFunction 在调用前拒绝）。P1 最小经验切片已落地：不可变 Episode 快照与哈希、统一经验领域表（Episode / 经验 / 版本 / Claim / 证据 / 关系 / 分阶段 Usage / 事件）与迁移 63 旧库映射、Candidate 提炼与代码校验、迟到验收证据、Verified/Accepted 检索、Runtime 上下文注入与分阶段使用记录；未实现类比迁移、冲突治理、权重训练。本文中“M5.3 tool-calling 仍为设计”是历史描述，以本校准为准。

---

## 1. 技术选型与现状

### 1.1 已落地技术栈

| 层 | 当前实现 | 说明 |
|---|---|---|
| 桌面壳 | Electron 45.3.2 | Windows 首发；contextIsolation + sandbox；typed preload |
| 前端 | React 19 + TypeScript + Vite 8 | 三栏工作台 + 对话 + 任务抽屉 |
| 状态 | React state + localStorage | **未使用** Zustand / TanStack Query；复杂状态仍在 App.tsx |
| 样式 | CSS Variables + 单一样式表 | 主题切换；无 CSS Modules/Tailwind |
| 数据库 | Node 24 `node:sqlite` `DatabaseSync` | 单文件 SQLite、WAL、FTS5；无 better-sqlite3 |
| 检索 | SQLite FTS5 BM25 + CJK bigram | 可选 embedding；hash 默认 |
| 模型 | 原生 `fetch` + Provider 适配 | Mock / Ollama / Anthropic / OpenAI-compatible / DeepSeek |
| 解析 | JS 原生解析 | PDF 文本页、XLSX ZIP/XML、Markdown/代码/CSV；**无 Python sidecar** |
| 打包 | electron-builder 26.18.0 + NSIS | 自签名 Authenticode；真实 NSIS 更新/回滚本机通过 |
| 测试 | Node test runner | 333 项测试；无 Vitest/Playwright 依赖 |
| 运行依赖 | 无 | `package.json` 无 runtime dependencies；只依赖 Node/Electron 内置能力 |

> 旧版本文档中列出的 Zustand、TanStack Query、CodeMirror 6、sqlite-vec、jieba、Python sidecar 等是**目标/候选**，不是当前已安装实现。不得在验收中把它们当作既有能力。

### 1.2 编辑能力候选

| 能力 | 候选 | 状态 |
|---|---|---|
| 文本/代码编辑器 | 当前自研 textarea + 行号 | ✅ M4 文本范围；CodeMirror 6 未安装，作为后续增强候选 |
| Markdown 预览/编辑 | 自研轻量渲染 + 自研 textarea | ✅ 预览 + 文本编辑；富文本/所见即所得未实现 |
| Office 文档编辑 | ONLYOFFICE / Collabora / 其他 | 🧪 待许可证、离线、嵌入、商业分发评估 |
| PDF 编辑 | PDF.js 预览 + 独立编辑组件 | ✅ 预览；⛔ 编辑 |
| 图片编辑 | 浏览器 Canvas / 原生组件 | ⛔ |
| 表格编辑 | 轻量表格组件 / Office 引擎 | ⛔ |

### 1.3 为什么不是 Tauri（当前决定不变）

全格式预览、Office 嵌入、文件系统、SQLite、更新器在 Electron 上综合成本更低。未来若体积成为问题，Renderer 与服务层可迁移；Kernel Contracts 与 EditorAdapters 不绑定 Electron。

---

## 2. 架构总览

### 2.1 进程与模块

```text
┌──────────────────────────────────────────────────────────────────┐
│ Renderer (Chromium, sandbox)                                      │
│  文件工作区 · 编辑器/预览 · AI 面板 · 任务/验证 · Trace            │
│  只通过 typed preload / HTTP loopback 调用主进程                   │
└───────────────────────────┬──────────────────────────────────────┘
                            │
┌───────────────────────────┴──────────────────────────────────────┐
│ Main Process (Node)                                               │
│  Window / Menu / IPC / Update                                     │
│  Kernel: Memory · AgentRuntime · MessageBus · Interaction · Verifier│
│  Workspace: DocumentService · EditorAdapters · EditTransactions   │
│  Services: Project · Index · Knowledge · Provider · Job · Sync    │
│  ToolGateway · PolicyEngine · Ownership · Audit                   │
│  SQLite (WAL, single writer) · Worker threads                     │
└───────┬───────────────────┬───────────────────┬──────────────────┘
        │                   │                   │
┌───────┴────────┐  ┌───────┴────────┐  ┌───────┴──────────────────┐
│ Index Workers  │  │ Task Workers   │  │ External Providers        │
│ 解析/分块/嵌入  │  │ Agent/批处理    │  │ Ollama / OpenAI 兼容 / ... │
└────────────────┘  └────────────────┘  └──────────────────────────┘
```

依赖方向：

```text
UI
  → Workspace Document API / Kernel Contracts
  → DocumentService / ToolGateway / JobScheduler / SyncService
  → SQLite / 文件系统 / Provider / Worker
```

功能代码不得直接写 SQLite、直接改文件、直接调用 Provider，或让 Agent 直接操作编辑器私有 API。

### 2.2 内核与插件：先定骨架，再长功能

保留五个内核：

1. **Memory**：上下文归属、记忆候选、冲突、导出。
2. **AgentRuntime**：Run/Step、模型调用、工具编排、验证、Trace。
3. **MessageBus**：结构化消息、持久化、重放。
4. **Interaction**：澄清、流式、停止、恢复、选区上下文。
5. **Verifier**：引用、claim、来源、支持、完成门禁。

横切骨架：

- **JobScheduler / LaneScheduler / WriteScheduler**：并发、背压、恢复。
- **SyncService / Ownership / Handoff**：同步、所有权、交接。

新增能力必须通过契约接入：

- 文件编辑 → `DocumentService`，不直连编辑器。
- 工具副作用 → `ToolGateway`。
- 长期结论 → Memory 候选，不直接写事实。
- 外部消息 → Interaction，不直接进 MessageBus。
- 新格式 → EditorAdapter，不改 AgentRuntime。

### 2.3 Workspace Document Model（新增核心抽象）

#### 2.3.1 目标

让 Agent、UI、任务、编辑器共享同一套文档语义：

- 文件是什么、当前版本是什么；
- 谁打开了什么、选区是什么；
- 修改提案是什么、如何校验、如何应用；
- 保存后版本、失败恢复、外部修改冲突如何处理。

#### 2.3.2 核心对象

```ts
type DocumentId = string;
type DocumentVersionId = string;
type EditTransactionId = string;

interface DocumentRef {
  projectId: string;
  relPath: string;
  contentHash: string;
  size: number;
  mtime: number;
  kind: 'text'|'markdown'|'code'|'table'|'pdf'|'docx'|'pptx'|'image'|'other';
}

interface DocumentSession {
  id: string;
  documentId: DocumentId;
  baseVersion: DocumentVersionId;
  mode: 'edit'|'read';
  dirty: boolean;
  externalChange?: ExternalChange;
}

interface DocumentSnapshot {
  versionId: DocumentVersionId;
  contentHash: string;
  bytes?: Buffer;
  source: 'disk'|'save'|'undo'|'external';
  createdAt: number;
}

interface Selection {
  kind: 'text'|'cells'|'pages'|'image';
  locator: string;
  text?: string;
  contentHash: string;
}

interface EditOperation {
  op: 'replace_text'|'insert_text'|'delete_text'|'set_cell'|'add_row'|'remove_row'|
      'replace_slide'|'comment'|'move_page'|'image_edit';
  target: string;
  before?: string;
  after?: string;
  formula?: string;
  metadata?: Record<string, unknown>;
}

interface EditProposal {
  id: string;
  documentId: DocumentId;
  baseVersion: DocumentVersionId;
  baseContentHash: string;
  selection?: Selection;
  operations: EditOperation[];
  reasoning: string;
  diff: DocumentDiff;
  risk: 'low'|'medium'|'high';
  requiresApproval: boolean;
  validation: ValidationResult;
  createdAt: number;
  expiresAt: number;
}

interface EditTransaction {
  id: EditTransactionId;
  documentId: DocumentId;
  proposalId?: string;
  baseVersion: DocumentVersionId;
  targetVersion: DocumentVersionId;
  operations: EditOperation[];
  appliedAt: number;
  savedAt?: number;
  status: 'proposed'|'approved'|'applied'|'saved'|'failed'|'rolled_back';
}
```

#### 2.3.3 不变量

1. 任何应用写入必须带 `baseVersion + baseContentHash`；版本过期必须重新提案。
2. 同一文档同一时刻只有一个 `apply` 写入者；并发提案排队或冲突。
3. 保存前必须生成新版本；保存后旧版本可恢复。
4. `diff` 与 `applied operations` 必须可互相验证。
5. 外部修改不静默覆盖；未保存 buffer 不丢失。
6. 失败保存不得破坏磁盘原文件；先写临时文件/快照，再原子替换。
7. 撤销是编辑历史操作；版本恢复是创建新版本，两者都留审计。

### 2.4 DocumentService API

```ts
interface DocumentService {
  open(input: { projectId; relPath; mode?: 'edit'|'read' }): Promise<DocumentSession>;
  read(input: { sessionId; range?: Selection }): Promise<{ content; version; selection? }>;
  snapshot(input: { sessionId }): Promise<DocumentSnapshot>;
  propose(input: {
    sessionId;
    selection: Selection;
    instruction: string;
    provider?: string;
    model?: string;
    budget?: number;
  }): Promise<EditProposal>;
  validate(input: { proposalId }): Promise<ValidationResult>;
  diff(input: { proposalId }): Promise<DocumentDiff>;
  apply(input: { proposalId; acceptedOperations?: string[]; approvalToken?: string }): Promise<EditTransaction>;
  save(input: { sessionId; transactionId?; expectedVersion?: string }): Promise<SaveReceipt>;
  undo(input: { sessionId }): Promise<EditTransaction>;
  redo(input: { sessionId }): Promise<EditTransaction>;
  versions(input: { documentId }): Promise<DocumentVersionSummary[]>;
  restore(input: { documentId; versionId }): Promise<DocumentVersionId>;
  close(input: { sessionId }): Promise<void>;
  onExternalChange(cb: (event: ExternalChange) => void): () => void;
}
```

Agent 侧只暴露受控工具：

| 工具 | 语义 |
|---|---|
| `document.read` | 读取当前版本/选区，只读 |
| `document.search` | 在文档内检索，带 locator |
| `document.propose_edit` | 生成结构化提案，不写盘 |
| `document.apply_edit` | 需审批，应用提案 |
| `document.verify_edit` | 独立验证 |
| `document.save` | 需审批，原子保存 + 版本 |

Agent 不得直接获得编辑器实例、DOM、文件句柄或底层 SQLite 写入权。

### 2.5 EditorAdapter 协议

```ts
interface EditorAdapter {
  kind: DocumentRef['kind'];
  capabilities: {
    open: boolean;
    edit: boolean;
    diff: boolean;
    applyPatch: boolean;
    save: boolean;
    structure: boolean;
    search: boolean;
  };

  load(ref: DocumentRef): Promise<DocumentSession>;
  read(session: DocumentSession, range?: Selection): Promise<string | StructuredDocument>;
  apply(operations: EditOperation[]): Promise<ApplyResult>;
  diff(before: unknown, after: unknown): DocumentDiff;
  save(session: DocumentSession, bytes?: Buffer): Promise<SaveReceipt>;
  close(session: DocumentSession): Promise<void>;
}
```

适配器实现：

| kind | 当前 | 目标实现 | 备注 |
|---|---|---|---|
| text/markdown/code | 只读渲染 | CodeMirror 6（首选） | 自有轻量编辑器 |
| table (csv/tsv/xlsx) | 只读表格 | 轻量表格 + 后续 Office 引擎 | 公式/格式需引擎 |
| docx | 未解析 | ONLYOFFICE/Collabora 适配器 | 许可证/离线/嵌入评估 |
| pptx | 未解析 | Office 引擎 | 后置 |
| pdf | PDF 文本页只读 | PDF.js + 注解/表单适配器 | 内容编辑后置 |
| image | 未实现 | Canvas/图像组件 | OCR 作为工具 |
| other | 文本兜底 | 系统打开/扩展适配器 | 不自动编辑 |

适配器边界：

- 不把 Office 引擎私有对象泄漏给 Agent；统一转换为 `EditOperation`/`DocumentDiff`。
- 引擎升级不改变 DocumentService 合约。
- 任何适配器必须支持取消、超时、错误码与版本校验。

### 2.6 AI 编辑协议

```text
instruction
  → DocumentService.read(selection)
  → Model/Agent proposes structured operations
  → schema validation
  → target/version validation
  → DocumentService.diff
  → user approval (per operation)
  → DocumentService.apply (serialized, transaction)
  → DocumentService.verify (independent)
  → DocumentService.save (atomic + version)
```

编辑提案 JSON（示意）：

```json
{
  "documentId": "doc_...",
  "baseVersion": "v12",
  "baseContentHash": "...",
  "selection": { "kind": "text", "locator": "L10-L18", "contentHash": "..." },
  "operations": [
    { "op": "replace_text", "target": "L10-L18", "before": "...", "after": "..." }
  ],
  "reasoning": "…",
  "risk": "medium",
  "requiresApproval": true
}
```

校验：

- schema / operation allowlist；
- target 是否存在；
- baseVersion 是否当前；
- 是否越过路径/权限；
- 是否修改只读/受保护区域；
- 变更大小/格式限制；
- 是否产生非法结构（表格公式、Markdown、代码语法可选）；
- 是否会在保存时覆盖外部修改。

### 2.7 版本、并发与崩溃恢复

- 版本：`document_versions`（hash、父版本、来源、事务、时间、字节/摘要）。
- 保存：temp file + fsync + atomic rename；保留前版本；失败不破坏原文件。
- 未保存：`document_sessions.draft` 或本地草稿；崩溃后恢复提示。
- 外部修改：watcher + hash/mtime 检测；冲突进入 `document_conflicts`；可选择保留/合并/另存。
- 并发：每文档串行应用队列；不同文档可并行；Agent 提案不持有写锁。
- 撤销/重做：事务级命令栈；恢复版本创建新版本，不删除历史。
- 多 Agent：同一文档的提案按版本串行；Reviewer 通过后才允许保存。

---

### 2.8 Task Workspace & Handoff（设计）

复杂任务使用独立的 Task Workspace（`.startnight/tasks/<taskId>/`）保存过程事实：

```text
Task
  ├── TaskWorkspace: PLAN / QUESTIONS / DECISIONS / PROGRESS / EVIDENCE / RESULT
  ├── work packages（pending → assigned → running → review → completed）
  ├── handoffs（proposed → delivered → accepted / returned / rejected）
  └── artifacts / attachments
```

边界：

- **TaskOrchestrator** 调度；**AgentRuntime** 执行；**TaskWorkspaceService** 持久化；
- **HandoffService** 负责交接包、接受/退回、sourceVersions 校验；
- **Verifier** 独立验证结论、证据、artifacts 和完成门禁；
- Task Workspace 不复制 Agent 聊天、不替代 Memory、不直接写用户文件；
- Agent 只接收 `TaskContextPacket`（目标、工作包、依赖 handoff、证据、问题、决策、版本、能力），不接收完整会话。

数据库负责状态/事件/版本/交接；Markdown 负责可读、可编辑、可审阅。用户编辑 PLAN/QUESTIONS/DECISIONS 产生新版本与 stale 工作包；handoffs 是只读投影，退回/新交接生成新包。

完整数据模型、服务接口、Handoff JSON、状态机、任务接手和 TW-01～20 验收见 `docs/TASK_WORKSPACE_AND_HANDOFF_DESIGN.md`。实现阶段：M3 预留 `taskId`；M4 工作空间 UI；M5 Agent 自动事件与 handoff；M6 TaskWorkspaceService/恢复/接手。

### 2.9 M3 AI 编辑事务实现

已实现 `src/core/edit-service.js`：

```text
EditProposal（不可变）
  → edit_operations（稳定 ID / 逐项审阅）
  → apply（受控工作副本，不改原文件）
  → verify（独立重算 + 格式/证据检查）
  → save（显式 DocumentService 原子写入 + 新版本）
```

已落地约束：

- Proposal hash 持久化并在读取/审阅/应用前复算；篡改即 `PROPOSAL_TAMPERED`。
- `taskId` / `workPackageId` 可空，为 Task Workspace 预留。
- 每个操作有独立 ID、`before/after`、review 状态；接受/拒绝互不影响。
- Apply 只写 `.startnight/edit-transactions/<tx>/working.bin`，不碰用户文件。
- Verify 从基础版本重算接受操作，不信任 Agent 报告；检查 JSON/XML/CSV/JS 语法与证据时效。
- Save 前必须 `verified`；DocumentService 再做外部修改/版本校验和原子保存。
- `edit_transactions` 幂等、可恢复状态；`edit_verifications` 留验证证据。
- API：`/api/documents/proposals`、`/review`、`/apply`、`/edit-transactions/verify`、`/save`。

M3 的边界内已闭环；M4 已接编辑器 UI 与实际模型生成。仍缺：多文件统一提案/事务、Task Workspace/Handoff、Office 适配器。

### 2.10 M4 Workspace Editing UI

已实现：

- `WorkspaceEditor`：文本/Markdown/JSON/XML/CSV/代码编辑区，行号、选区、保存、后端撤销/重做、dirty/版本状态。
- `EditReviewPanel`：AI 修改指令、选区/版本上下文、逐项 Diff、接受/拒绝、全部接受/拒绝、Apply → Verify → Save 状态。
- 编辑器所有读写走 `DocumentService`；AI 提案走 M3 Proposal/Review/Apply/Verify/Save API。
- 未保存关闭保护；多标签切换清空跨文档提案；编辑器与预览切换。
- 真实浏览器 + Ollama `qwen3:30b-a3b` UI smoke：生成 1 个提案、接受、应用、独立验证、保存，文件变为 `ALPHA
beta
`，版本 2。
- 证据：`R1_EVIDENCE_20261114/06_R1_1/M4_EDITOR_20261115/`。

尚未实现：Office/PDF/图片编辑、完整 Task Workspace、多文件并排、面板缩放、外部修改冲突选择/合并 UI、Electron 窗口级自动化、云模型 L2 编辑确认 UI。已实现多标签与 active tab 的项目级持久化（不含面板布局）。

### 2.11 M5 Agent Tool Runtime（Registry + 只读 Runtime + C1/C2.1/C2.2 已实现）

完整契约见 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`。实现必须遵守：

```text
AgentRuntime → ToolCall → Tool Runtime
  → Registry / Schema / Capability / Approval
  → Executor（timeout / cancel / concurrency / idempotency）
  → ToolResult → AgentRuntime
```

**当前进度：**

- Batch A（M5.1 Registry）：`src/core/tool-schema.js`、`src/core/tool-registry.js`；可信 ToolDefinition、最小 JSON Schema、注册/查询/版本/启用、handler 绑定与完整性检查。
- Batch B（M5.2 只读 Runtime）：`src/core/tool-runtime.js`、`src/core/tool-catalog.js`、`src/core/tool-handlers/*`；ToolContext、权限/scope、schema、超时/取消、并发、结果标准化、输出校验、大小限制、审计；六个只读工具真实接入。
- C1（M5 Batch C）：`edit_review_acceptances`、`execution_approvals`、`edit_transactions.apply_approval_id/save_approval_id`；`review-acceptance-service.js`、`execution-approval-service.js`、`host-identity.js`、`transaction.js`；Acceptance 追加式不可变，Approval token 只存 Hash，条件 UPDATE 一次性消费。
- C2.1（Schema 35）：`apply_tool_call_id/save_tool_call_id/target_path/save_intent_created_at`、`document_save_receipts.transaction_id`、成功 Receipt 部分唯一索引、EditTransaction 状态约束触发器。
- C2.2（Apply Intent）：`EditService.applyWithApproval()` 在单一事务内创建 ToolCall、消费 Apply Approval、插入 `preparing`；提交后才写 working，成功推进 applied；`recoverApply()` 处理 preparing；真实子进程 SIGKILL 测试。
- **未实现：** C2.3–C2.4 Save Intent/幂等/Unknown Recovery/`recoverPending()`；C3 文件身份/TOCTOU 写入；C4 多文件；Provider tool calling、Agent tool loop。
- 测试：`tests/tool-schema.test.mjs`、`tests/tool-registry.test.mjs`、`tests/tool-runtime.test.mjs`、`tests/approval-service.test.mjs`、`tests/approval-transaction.test.mjs`、`tests/c2-schema.test.mjs`。

- Tool Registry 声明 input/output schema、risk、sideEffect、capability、scope、approval、idempotency、timeout、结果上限。
- Tool Runtime 负责参数校验、权限、审批令牌、超时/取消、幂等、标准化、业务结果核验、审计、Unknown Recovery、TOCTOU 重验；复用 `tool_calls` 与 `ToolGateway.executionState`，不新建平行审计表。
- 初始只注册 read/search/document/project 工具；**不注册**通用 shell、任意网络、SQLite、`file.write`；`project.check` 只运行预注册 profile。
- `document.*` 只调用 M3 EditService；Apply 必须同时有 Review Acceptance + Execution Approval；Save 必须 verified + 独立用户确认，不继承 Apply 审批，Agent 不能自授权。
- 工具输出先过 outputSchema，再过业务证据核验；handler 自报成功不得直接采信；保存后崩溃按 transaction/version/hash 对账，不允许内存 callId 当成功证据。工具内容一律 `authority=data`、`trustedForInstructions=false`，不得自动写 Memory。
- 模型原生 tool use 与 JSON fallback 都归一化为 `ToolCall` / `ToolResult`；多轮有预算、终止与无进展检测。
- 多文件逐文件事务，任务级 Partial；同一文件串行，不同文件受控并发。
- 实施批次：Batch A Registry → Batch B Runtime 只读 → Batch C 写操作安全；M5.3 不提前。
- 验收：M5-01～24，最终以真实 Java 多文件迁移任务验收。

## 3. 数据模型

SQLite 开启 WAL、外键、`busy_timeout`。所有时间存 UTC ISO 字符串或 Unix ms。

```sql
-- 项目
CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  root_path     TEXT NOT NULL UNIQUE,
  rules         TEXT,                 -- .startnight/rules.md 内容缓存
  ignore_globs  TEXT,                 -- JSON array
  created_at    INTEGER NOT NULL,
  last_opened_at INTEGER
);

-- 文件与索引状态
CREATE TABLE files (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path      TEXT NOT NULL,
  ext           TEXT,
  size          INTEGER,
  mtime         INTEGER,
  hash          TEXT,                 -- 变更检测
  index_status  TEXT NOT NULL DEFAULT 'pending', -- pending|indexing|ready|skipped|error
  index_error   TEXT,
  UNIQUE(project_id, rel_path)
);

-- 内容块（检索单元）
CREATE TABLE chunks (
  id            TEXT PRIMARY KEY,
  file_id       TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  ordinal       INTEGER NOT NULL,
  kind          TEXT,                 -- text|code|table|transcript
  heading       TEXT,
  start_line    INTEGER,
  end_line      INTEGER,
  page          INTEGER,
  content       TEXT NOT NULL,
  token_count   INTEGER
);

-- 全文索引（中文另建分词表）
CREATE VIRTUAL TABLE chunks_fts USING fts5(
  content, heading, content='chunks', content_rowid='rowid',
  tokenize='unicode61'
);

-- 向量（sqlite-vec）
CREATE VIRTUAL TABLE chunk_vectors USING vec0(
  chunk_id TEXT PRIMARY KEY,
  embedding FLOAT[1024]
);

-- 知识库扩展表（kb_collections / kb_sources / kb_documents / 片段扩展列）
-- 见 KNOWLEDGE_BASE_ARCHITECTURE.md §8；M0-A 只引入最小列，不预建空表。

-- 会话与消息
CREATE TABLE chats (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title       TEXT,
  context     TEXT,                   -- JSON: pinned file / selection
  created_at  INTEGER,
  updated_at  INTEGER
);

CREATE TABLE messages (
  id          TEXT PRIMARY KEY,
  chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,          -- user|assistant|tool|system
  content     TEXT NOT NULL,
  context     TEXT,                   -- JSON 引用卡片/附件
  citations   TEXT,                   -- JSON 片段 ID + 位置
  model       TEXT,
  tokens_in   INTEGER,
  tokens_out  INTEGER,
  created_at  INTEGER
);

-- 引用（可审计）
CREATE TABLE citations (
  id          TEXT PRIMARY KEY,
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  chunk_id    TEXT REFERENCES chunks(id) ON DELETE SET NULL,
  file_id     TEXT,
  locator     TEXT,                   -- JSON: {page, startLine, endLine}
  quote       TEXT
);

-- 任务队列
CREATE TABLE jobs (
  id               TEXT PRIMARY KEY,
  project_id       TEXT,
  type             TEXT NOT NULL,        -- index|summarize|report|batch_ask|export|memory
  lane             TEXT NOT NULL DEFAULT 'batch', -- interactive|index|batch|memory|maintenance
  title            TEXT NOT NULL,
  payload          TEXT,                 -- JSON
  status           TEXT NOT NULL,        -- queued|running|waiting_approval|waiting_dependency|paused|verifying|handing_off|handed_off|done|failed|canceled|partial
  priority         INTEGER DEFAULT 0,    -- 用户优先级，参与动态优先级计算
  verify_spec      TEXT,                 -- JSON: 该任务的验收项（schema/引用/测试/覆盖率）
  verification     TEXT,                 -- JSON: 实际检查结果与证据
  verified_at      INTEGER,
  progress         REAL DEFAULT 0,
  step             TEXT,
  attempts         INTEGER DEFAULT 0,
  max_attempts     INTEGER DEFAULT 3,
  result           TEXT,
  error            TEXT,
  scheduled_at     INTEGER,              -- 定时/退避后最早可执行时间
  lease_owner      TEXT,                 -- worker 实例 ID
  lease_expires_at INTEGER,              -- 租约到期，用于崩溃回收
  fencing_token    INTEGER DEFAULT 0,    -- 防僵尸 worker 写入
  state_version    INTEGER DEFAULT 1,    -- compare-and-set，防跨模块覆盖
  idempotency_key  TEXT UNIQUE,          -- 同一逻辑任务只入队一次
  depends_on       TEXT,                 -- JSON: 前置 job id
  cancel_requested INTEGER DEFAULT 0,
  resource_keys    TEXT,                 -- JSON: 需要的锁，如 project:p1:write / provider:anthropic
  created_at       INTEGER,
  started_at       INTEGER,
  finished_at      INTEGER
);
CREATE INDEX idx_jobs_sched ON jobs(status, lane, scheduled_at, priority);

CREATE TABLE job_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  event      TEXT NOT NULL,            -- enqueue|start|checkpoint|pause|resume|fail|finish
  detail     TEXT,
  created_at INTEGER NOT NULL
);

-- Transactional Outbox：业务写入 + 事件 + outbox 同事务
CREATE TABLE outbox_events (
  id              TEXT PRIMARY KEY,
  aggregate_type  TEXT NOT NULL,        -- job|run|tool|memory|handoff
  aggregate_id    TEXT NOT NULL,
  sequence        INTEGER NOT NULL,      -- 同一 aggregate 内保序
  event_type      TEXT NOT NULL,
  payload         TEXT NOT NULL,         -- JSON
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL,
  published_at    INTEGER,
  retry_count     INTEGER DEFAULT 0,
  UNIQUE (aggregate_type, aggregate_id, sequence)
);
CREATE INDEX idx_outbox_pending ON outbox_events(published_at, created_at);

CREATE TABLE consumer_cursors (
  consumer     TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  sequence     INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (consumer, aggregate_id)
);

CREATE TABLE dead_letter (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL,
  reason      TEXT NOT NULL,
  payload     TEXT,
  created_at  INTEGER NOT NULL
);

CREATE TABLE job_logs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id    TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  level     TEXT,
  message   TEXT,
  created_at INTEGER
);

-- 待办与提醒
CREATE TABLE todos (
  id          TEXT PRIMARY KEY,
  project_id  TEXT,
  title       TEXT NOT NULL,
  note        TEXT,
  priority    INTEGER DEFAULT 1,
  due_at      INTEGER,
  done_at     INTEGER,
  source      TEXT,                   -- manual|ai|message
  links       TEXT,                   -- JSON: file/message refs
  created_at  INTEGER
);

CREATE TABLE reminders (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  project_id  TEXT,
  fire_at     INTEGER NOT NULL,
  rrule       TEXT,                   -- RFC 5545 子集
  snooze_min  INTEGER DEFAULT 10,
  status      TEXT DEFAULT 'active',  -- active|fired|done|disabled
  links       TEXT,
  created_at  INTEGER
);

-- 记忆条目（全局 / 项目 / 会话）
CREATE TABLE memories (
  id            TEXT PRIMARY KEY,
  scope         TEXT NOT NULL,          -- global|project|session
  project_id    TEXT REFERENCES projects(id) ON DELETE CASCADE,
  chat_id       TEXT REFERENCES chats(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,          -- fact|preference|decision|glossary|entity|open_question|outcome
  mem_key       TEXT,                   -- 归一化主题键，用于去重与冲突检测
  content       TEXT NOT NULL,
  structured    TEXT,                   -- JSON: 实体、取值、适用范围
  confidence    REAL DEFAULT 0.7,
  importance    INTEGER DEFAULT 1,
  sensitivity   TEXT DEFAULT 'normal', -- normal|sensitive
  status        TEXT DEFAULT 'proposed', -- proposed|active|rejected|archived|superseded|needs_review
  source_type   TEXT,                   -- user_explicit|ai_extracted|imported|task_result
  source_message_id TEXT,
  source_chunk_id   TEXT,
  source_job_id     TEXT,
  valid_from    INTEGER,
  valid_until   INTEGER,
  supersedes_id TEXT REFERENCES memories(id),
  version       INTEGER DEFAULT 1,
  last_used_at  INTEGER,
  use_count     INTEGER DEFAULT 0,
  created_at    INTEGER,
  updated_at    INTEGER
);
CREATE INDEX idx_memories_scope ON memories(scope, project_id, status);
CREATE INDEX idx_memories_key ON memories(project_id, mem_key);

-- 记忆关系（替代/矛盾/支撑/来源）
CREATE TABLE memory_links (
  from_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_id    TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  relation TEXT NOT NULL,              -- supersedes|contradicts|supports|derived_from|about_file|about_entity
  PRIMARY KEY (from_id, to_id, relation)
);

-- 记忆审计（所有写入可追溯、可撤销）
CREATE TABLE memory_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id   TEXT,
  action      TEXT NOT NULL,           -- propose|activate|update|merge|reject|archive|delete|use
  actor       TEXT NOT NULL,           -- user|ai|system
  before_hash TEXT,
  after_hash  TEXT,
  detail      TEXT,
  created_at  INTEGER NOT NULL
);

-- 记忆检索
CREATE VIRTUAL TABLE memories_fts USING fts5(
  content, mem_key, content='memories', content_rowid='rowid',
  tokenize='unicode61'
);
CREATE VIRTUAL TABLE memory_vectors USING vec0(
  memory_id TEXT PRIMARY KEY,
  embedding FLOAT[1024]
);

-- Agent 运行（一次多 Agent 任务）
CREATE TABLE agent_runs (
  id          TEXT PRIMARY KEY,
  job_id      TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  chat_id     TEXT REFERENCES chats(id) ON DELETE SET NULL,
  root_agent  TEXT NOT NULL,
  status      TEXT NOT NULL,          -- planning|running|waiting|waiting_approval|paused|handing_off|handed_off|verifying|done|partial|failed|canceled
  budget      TEXT,                   -- JSON: tokens / time_ms / tool_calls / messages
  used        TEXT,                   -- JSON
  trace_id    TEXT NOT NULL,
  state_version INTEGER NOT NULL DEFAULT 1,
  owner_device_id TEXT,
  handoff_lease_id TEXT,
  fencing_token INTEGER DEFAULT 0,
  created_at  INTEGER,
  finished_at INTEGER
);

-- Agent 执行步骤（持久化检查点，支持暂停 / 恢复 / 交接）
CREATE TABLE agent_steps (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  type         TEXT NOT NULL,         -- think|tool|handoff|verify|reflect
  status       TEXT NOT NULL,         -- pending|running|done|failed|skipped
  input        TEXT,
  output       TEXT,
  checkpoint   TEXT,                  -- JSON: 恢复所需状态
  started_at   INTEGER,
  ended_at     INTEGER,
  UNIQUE (run_id, seq)
);

-- Agent 间消息（持久化、可重放）
CREATE TABLE agent_messages (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  trace_id    TEXT NOT NULL,
  from_agent  TEXT NOT NULL,
  to_agent    TEXT NOT NULL,          -- supervisor|researcher|operator|reviewer|blackboard
  kind        TEXT NOT NULL,          -- request|response|event|handoff|challenge
  intent      TEXT,
  payload     TEXT NOT NULL,          -- JSON，按 intent 做 schema 校验
  evidence    TEXT,                   -- JSON: citation / chunk ids
  confidence  REAL,
  taint       TEXT DEFAULT 'trusted', -- trusted|untrusted|mixed（快速视图）
  provenance  TEXT,                   -- JSON: DataProvenance（来源/信任/分级/authority）
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_agent_messages_run ON agent_messages(run_id, created_at);

-- 共享黑板（结构化状态，替代 Agent 自然语言互聊）
CREATE TABLE agent_blackboard (
  run_id     TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  updated_at INTEGER,
  PRIMARY KEY (run_id, key)
);

-- 澄清请求（不懂就问）
CREATE TABLE clarifications (
  id          TEXT PRIMARY KEY,
  run_id      TEXT,
  chat_id     TEXT,
  question    TEXT NOT NULL,
  options     TEXT,                   -- JSON
  reason      TEXT,                   -- ambiguity|missing_input|conflict|risk|low_confidence
  status      TEXT NOT NULL,          -- pending|answered|defaulted|canceled
  answer      TEXT,
  assumption  TEXT,                   -- 用户不答时采用的默认假设
  created_at  INTEGER,
  answered_at INTEGER
);

-- 受控进化提案
CREATE TABLE evolution_proposals (
  id          TEXT PRIMARY KEY,
  project_id  TEXT,
  kind        TEXT NOT NULL,          -- memory_rule|skill|routing|prompt|retrieval
  target      TEXT,
  diff        TEXT NOT NULL,
  evidence    TEXT,                   -- JSON: 触发样本与指标
  eval        TEXT,                   -- JSON: 离线评测结果
  risk        TEXT NOT NULL,          -- low|medium|high
  status      TEXT NOT NULL,          -- proposed|shadow|approved|rejected|deployed|rolled_back
  version     INTEGER,
  created_at  INTEGER,
  decided_at  INTEGER
);

-- 工具调用审计（含策略决策）
CREATE TABLE tool_calls (
  id            TEXT PRIMARY KEY,
  run_id        TEXT,
  trace_id      TEXT,
  tool          TEXT NOT NULL,
  args_hash     TEXT,
  args_redacted TEXT,
  status        TEXT NOT NULL,         -- created|validating|awaiting_approval|approved|executing|unknown|reconciling|succeeded|failed|cancelled|expired
  state_version INTEGER DEFAULT 1,
  policy        TEXT NOT NULL,         -- allow|ask|deny
  decision      TEXT,                  -- auto|approved|denied
  approval_hash TEXT,                  -- 审批令牌 hash，不存明文
  reversibility TEXT,                  -- reversible|compensable|irreversible
  execution_outcome TEXT,              -- not_started|in_flight|confirmed_succeeded|confirmed_failed|unknown
  execution_attempt INTEGER DEFAULT 0,
  external_request_id TEXT,
  reconciliation_required INTEGER DEFAULT 0,
  external_effects TEXT,               -- JSON: 已发生的外部副作用
  result_hash   TEXT,
  error         TEXT,
  duration_ms   INTEGER,
  taint         TEXT,
  provenance    TEXT,                  -- JSON: DataProvenance
  idempotency_key TEXT UNIQUE,
  created_at    INTEGER
);

-- 审计链（append-only，hash 链防篡改）
CREATE TABLE audit_log (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  object     TEXT,
  detail     TEXT,
  prev_hash  TEXT,
  hash       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- 设置（非敏感）
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 同步设备
CREATE TABLE sync_devices (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  name          TEXT NOT NULL,
  public_key    TEXT NOT NULL,
  is_local      INTEGER NOT NULL DEFAULT 0,
  last_seen_at  INTEGER,
  revoked_at    INTEGER,
  created_at    INTEGER NOT NULL
);

-- 同步操作出站队列（append-only；与业务写入同事务）
CREATE TABLE sync_ops (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  op_type       TEXT NOT NULL,          -- upsert|append|transition|delete|link|unlink
  payload       TEXT NOT NULL,          -- JSON，已脱敏
  base_version  INTEGER,
  lamport       INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  exported_at   INTEGER,
  UNIQUE(device_id, seq)
);
CREATE INDEX idx_sync_ops_export ON sync_ops(exported_at, device_id, seq);

-- 已应用的远端操作（幂等）
CREATE TABLE sync_applied (
  op_id       TEXT PRIMARY KEY,
  device_id   TEXT NOT NULL,
  applied_at  INTEGER NOT NULL
);

-- 每台远端设备的拉取游标
CREATE TABLE sync_cursors (
  device_id         TEXT NOT NULL,
  remote_device_id  TEXT NOT NULL,
  last_seq          INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (device_id, remote_device_id)
);

-- 冲突（不静默覆盖）
CREATE TABLE sync_conflicts (
  id            TEXT PRIMARY KEY,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  local_op_id   TEXT,
  remote_op_id  TEXT,
  fields        TEXT,
  status        TEXT NOT NULL,          -- open|resolved|ignored
  resolution    TEXT,
  created_at    INTEGER NOT NULL,
  resolved_at   INTEGER
);

-- 内容寻址 blob 本地索引（实际密文在同步目录）
CREATE TABLE sync_blobs (
  hash        TEXT PRIMARY KEY,
  size        INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  ref_count   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

-- 所有权权威：fencingToken 的权威来源
CREATE TABLE ownership_leases (
  resource_id      TEXT PRIMARY KEY,
  owner_device_id  TEXT NOT NULL,
  lease_id         TEXT NOT NULL,
  fencing_token    INTEGER NOT NULL,
  acquired_at      INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);

CREATE TABLE transfer_tickets (
  id                    TEXT PRIMARY KEY,
  resource_id           TEXT NOT NULL,
  from_device_id        TEXT NOT NULL,
  to_device_id          TEXT NOT NULL,
  expected_fencing_token INTEGER NOT NULL,
  state                 TEXT NOT NULL,   -- issued|consumed|aborted|expired
  source_frozen         INTEGER NOT NULL DEFAULT 1,
  issued_at             INTEGER NOT NULL,
  expires_at            INTEGER NOT NULL,
  signature             TEXT NOT NULL
);

CREATE TABLE ownership_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id TEXT NOT NULL,
  event       TEXT NOT NULL,            -- prepare|commit|abort|expire|reject|release
  detail      TEXT,
  created_at  INTEGER NOT NULL
);

-- 设备交接（换机 = Agent Handoff）
CREATE TABLE handoffs (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  from_device_id  TEXT NOT NULL,
  to_device_id    TEXT NOT NULL,
  mode            TEXT NOT NULL,        -- full|project|recent|items
  scope           TEXT,                 -- JSON
  state           TEXT NOT NULL,        -- draft|prepared|exported|delivered|rehydrated|accepted|active|declined|expired|failed|released
  state_version   INTEGER DEFAULT 1,
  base_version    INTEGER NOT NULL,
  manifest        TEXT NOT NULL,        -- JSON
  briefing        TEXT NOT NULL,        -- JSON: 交接说明
  state_snapshot  TEXT,                 -- JSON: session/job/run/step/tool calls/effects
  checksum        TEXT NOT NULL,
  signature       TEXT NOT NULL,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  accepted_at     INTEGER
);

CREATE TABLE handoff_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  handoff_id  TEXT NOT NULL REFERENCES handoffs(id) ON DELETE CASCADE,
  event       TEXT NOT NULL,            -- prepare|export|deliver|rehydrate|accept|decline|expire|release|revoke
  detail      TEXT,
  created_at  INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- v1.4 预留：多人协作。以下表不在 v0.1 创建，字段仅用于冻结边界。
-- ---------------------------------------------------------------------------

CREATE TABLE team_workspaces (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'team', -- solo|team
  created_at  INTEGER NOT NULL
);

CREATE TABLE team_members (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
  display_name  TEXT NOT NULL,
  identity_ref  TEXT NOT NULL,          -- 本地成员 / 外部对接身份（ActorRef）
  roles         TEXT NOT NULL,          -- JSON: owner|contributor|reviewer|integrator|viewer，可多角色
  scopes        TEXT,                   -- JSON: 可操作范围（项目 / 路径 / 工作项）
  delegated_by  TEXT,                   -- Agent / 服务成员的委托人 ActorRef；人类为 NULL
  status        TEXT NOT NULL,          -- active|invited|suspended|revoked
  joined_at     INTEGER,
  created_at    INTEGER NOT NULL
);

CREATE TABLE work_items (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
  parent_id       TEXT REFERENCES work_items(id) ON DELETE SET NULL,
  title           TEXT NOT NULL,
  scope           TEXT NOT NULL,        -- JSON: WorkPartition（章节 / 路径 / 符号 / 范围）
  owner_member_id TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  status          TEXT NOT NULL,        -- planned|assigned|in_progress|reviewing|merged|closed
  base_version    INTEGER NOT NULL DEFAULT 1,
  created_at      INTEGER NOT NULL
);

CREATE TABLE work_assignments (
  id                 TEXT PRIMARY KEY,
  work_item_id       TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  assignee_member_id TEXT NOT NULL REFERENCES team_members(id),
  assigned_by        TEXT NOT NULL,
  state              TEXT NOT NULL,     -- active|released|transferred|expired
  lease_expires_at   INTEGER,
  created_at         INTEGER NOT NULL
);

CREATE TABLE contribution_workspaces (
  id                  TEXT PRIMARY KEY,
  work_item_id        TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  member_id           TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  base_version        INTEGER NOT NULL,
  base_artifact_hashes TEXT,            -- JSON: artifactRef -> hash
  isolated_path       TEXT NOT NULL,    -- Git worktree / 文件副本 / 章节 patch 区
  status              TEXT NOT NULL,    -- active|frozen|submitted|discarded
  created_at          INTEGER NOT NULL
);

CREATE TABLE work_contributions (
  id                      TEXT PRIMARY KEY,
  work_item_id            TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  contribution_workspace_id TEXT REFERENCES contribution_workspaces(id) ON DELETE SET NULL,
  author_member_id        TEXT NOT NULL REFERENCES team_members(id),
  base_version            INTEGER NOT NULL,
  patch_ref               TEXT NOT NULL, -- diff / patch / 新版本引用
  artifact_refs           TEXT,          -- JSON
  evidence                TEXT,          -- JSON: 引用 / 测试 / trace
  verification            TEXT,          -- JSON: 自检结果
  status                  TEXT NOT NULL, -- draft|submitted|reviewing|merged|rejected|superseded
  rebased_from            TEXT,          -- 由哪个旧贡献 rebase 而来；旧贡献不可变
  signature               TEXT,          -- 贡献签名
  created_at              INTEGER NOT NULL
);

CREATE TABLE merge_proposals (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
  title               TEXT NOT NULL,
  contribution_ids    TEXT NOT NULL,    -- JSON
  target_version      INTEGER NOT NULL,
  integrated_version_id TEXT,           -- 合并成功后产生的集成版本；Merge ≠ Publish
  status              TEXT NOT NULL,    -- draft|reviewing|merging|merged|conflicted|rejected|reverted
  conflict_report     TEXT,             -- JSON
  reviewer_member_id  TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  decision            TEXT,             -- approved|changes_requested|rejected
  merged_at           INTEGER,
  created_at          INTEGER NOT NULL
);

CREATE TABLE integrated_versions (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL REFERENCES team_workspaces(id) ON DELETE CASCADE,
  version               INTEGER NOT NULL,
  merge_proposal_ids    TEXT NOT NULL,  -- JSON
  status                TEXT NOT NULL,  -- integrated|verified|published|reverted
  reverts_version_id    TEXT,           -- 回滚产生新版本，指向被撤销的版本
  verification          TEXT,           -- JSON
  published_at          INTEGER,
  created_at            INTEGER NOT NULL,
  UNIQUE(workspace_id, version)
);

-- ---------------------------------------------------------------------------
-- v1.4 预留：通讯中枢。消息正文默认不直接存主库，存加密内容引用 + 元数据。
-- ---------------------------------------------------------------------------

CREATE TABLE comm_channels (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,          -- feishu|wechat_official|slack|telegram|email|sms|builtin
  provider     TEXT,
  account_ref  TEXT NOT NULL,          -- 加密凭据引用，不存明文 token
  status       TEXT NOT NULL,          -- disconnected|connecting|connected|degraded|revoked
  capabilities TEXT,                   -- JSON: ChannelCapabilities
  created_at   INTEGER NOT NULL
);

CREATE TABLE comm_identities (
  id                TEXT PRIMARY KEY,
  channel_id        TEXT NOT NULL REFERENCES comm_channels(id) ON DELETE CASCADE,
  external_user_id  TEXT NOT NULL,
  display_name      TEXT,
  member_id         TEXT,               -- 关联本地成员；默认 NULL，不自动合并
  trust             TEXT NOT NULL,      -- unverified|verified|local
  created_at        INTEGER NOT NULL,
  UNIQUE(channel_id, external_user_id)
);

CREATE TABLE comm_threads (
  id                  TEXT PRIMARY KEY,
  channel_id          TEXT NOT NULL REFERENCES comm_channels(id) ON DELETE CASCADE,
  external_thread_id  TEXT NOT NULL,
  subject             TEXT,
  participants        TEXT,             -- JSON: 外部身份 ID
  last_message_at     INTEGER,
  created_at          INTEGER NOT NULL,
  UNIQUE(channel_id, external_thread_id)
);

CREATE TABLE comm_messages (
  id                  TEXT PRIMARY KEY,
  thread_id           TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
  external_message_id TEXT NOT NULL,
  direction           TEXT NOT NULL,    -- inbound|outbound
  sender_identity_id  TEXT REFERENCES comm_identities(id) ON DELETE SET NULL,
  content_ref         TEXT,             -- 加密 blob 引用；元数据与正文分离
  classification      TEXT NOT NULL,    -- L0|L1|L2|L3
  authority           TEXT NOT NULL DEFAULT 'data',
  state               TEXT NOT NULL,    -- received|read|replied|failed
  received_at         INTEGER,
  created_at          INTEGER NOT NULL,
  UNIQUE(thread_id, external_message_id)
);
CREATE INDEX idx_comm_messages_thread ON comm_messages(thread_id, received_at);

CREATE TABLE comm_deliveries (
  id           TEXT PRIMARY KEY,
  message_id   TEXT NOT NULL REFERENCES comm_messages(id) ON DELETE CASCADE,
  device_id    TEXT NOT NULL,
  state        TEXT NOT NULL,          -- pending|sent|delivered|displayed|read|failed
  delivered_at INTEGER,                -- 设备收到，不代表用户看见
  displayed_at INTEGER,                -- 客户端实际展示，不代表读完
  read_at      INTEGER,                -- 明确已读；无回执时保持 NULL，不推断
  created_at   INTEGER NOT NULL
);

CREATE TABLE comm_interaction_links (
  interaction_id  TEXT NOT NULL,
  thread_id       TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
  message_ids     TEXT,                -- JSON: 引用到的消息
  link_type       TEXT NOT NULL,       -- summarization|reply_draft|task_context|reference
  created_at      INTEGER NOT NULL,
  PRIMARY KEY (interaction_id, thread_id, link_type)
);

CREATE TABLE comm_drafts (
  id               TEXT PRIMARY KEY,
  thread_id        TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
  device_id        TEXT NOT NULL,
  base_message_id  TEXT REFERENCES comm_messages(id) ON DELETE SET NULL,
  draft_version    INTEGER NOT NULL,   -- 草稿版本；与发送幂等分开
  content_ref      TEXT,               -- 正文引用，不存大段文本
  status           TEXT NOT NULL,      -- draft|sending|sent|discarded
  idempotency_key  TEXT NOT NULL,      -- 同一草稿重复发送复用同一 key
  lease_expires_at INTEGER,            -- 软租约，仅提示他端，不做硬互斥
  updated_at       INTEGER NOT NULL
);

CREATE TABLE comm_read_states (
  thread_id           TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
  device_id           TEXT NOT NULL,
  last_read_message_id TEXT,
  updated_at          INTEGER NOT NULL,
  PRIMARY KEY (thread_id, device_id)
);
```

### 3.1 敏感信息

- API Key 使用 Electron `safeStorage` 加密后存本地文件或系统凭据库；数据库只存引用 ID。
- 日志中间件过滤 `apiKey`、`Authorization`、`sk-*`、`sk-ant-*`。
- 导出项目数据时默认排除密钥与缓存。
- 通讯通道 token 同样走 `safeStorage`；`comm_channels` 只存 `account_ref`，不存明文 token。
- 通讯消息正文默认存加密 blob 引用；主库只存元数据、分级与状态。

---

-- ---------------------------------------------------------------------------
-- 新增：Workspace Document Model
-- 说明：这些表是新 v0.1 设计，尚未在代码迁移中创建。所有内容写入由
-- DocumentService 负责，Agent 不得直接写表。
-- ---------------------------------------------------------------------------

CREATE TABLE documents (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path          TEXT NOT NULL,
  kind              TEXT NOT NULL,       -- text|markdown|code|table|pdf|docx|pptx|image|other
  current_version_id TEXT,
  current_hash      TEXT NOT NULL,
  size              INTEGER NOT NULL,
  mtime             INTEGER NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active', -- active|missing|deleted|conflicted
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  UNIQUE(project_id, rel_path)
);

CREATE TABLE document_versions (
  id              TEXT PRIMARY KEY,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  parent_version_id TEXT REFERENCES document_versions(id) ON DELETE SET NULL,
  content_hash    TEXT NOT NULL,
  bytes           INTEGER NOT NULL,
  locator_index   TEXT,                  -- JSON / 结构摘要；不存大原文
  snapshot_path   TEXT,                  -- 内容寻址快照；可清理策略
  source          TEXT NOT NULL,         -- disk|save|undo|restore|external|agent
  transaction_id  TEXT,
  created_at      INTEGER NOT NULL
);

CREATE TABLE document_sessions (
  id                TEXT PRIMARY KEY,
  document_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  base_version_id   TEXT NOT NULL REFERENCES document_versions(id),
  mode              TEXT NOT NULL,       -- edit|read
  dirty             INTEGER NOT NULL DEFAULT 0,
  draft_path        TEXT,                -- 未保存草稿；崩溃恢复
  external_hash     TEXT,
  external_mtime    INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE TABLE edit_proposals (
  id                TEXT PRIMARY KEY,
  document_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  base_version_id   TEXT NOT NULL REFERENCES document_versions(id),
  base_content_hash TEXT NOT NULL,
  selection         TEXT,                -- JSON
  instruction       TEXT NOT NULL,
  operations        TEXT NOT NULL,       -- JSON EditOperation[]
  diff              TEXT NOT NULL,       -- JSON DocumentDiff
  reasoning         TEXT,
  risk              TEXT NOT NULL,       -- low|medium|high
  requires_approval INTEGER NOT NULL DEFAULT 1,
  validation        TEXT,                -- JSON ValidationResult
  status            TEXT NOT NULL,       -- proposed|approved|rejected|expired|applied|failed
  created_by        TEXT NOT NULL,       -- user|agent|system
  run_id            TEXT,
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER
);

CREATE TABLE edit_operations (
  id            TEXT PRIMARY KEY,
  proposal_id   TEXT NOT NULL REFERENCES edit_proposals(id) ON DELETE CASCADE,
  op_index      INTEGER NOT NULL,
  op            TEXT NOT NULL,
  target        TEXT NOT NULL,
  before_value  TEXT,
  after_value   TEXT,
  metadata      TEXT,
  accepted      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE edit_transactions (
  id                TEXT PRIMARY KEY,
  document_id       TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  proposal_id       TEXT REFERENCES edit_proposals(id) ON DELETE SET NULL,
  base_version_id   TEXT NOT NULL,
  target_version_id TEXT,
  operations        TEXT NOT NULL,       -- JSON
  status            TEXT NOT NULL,       -- approved|applied|saved|failed|rolled_back
  error             TEXT,
  applied_at        INTEGER,
  saved_at          INTEGER,
  created_at        INTEGER NOT NULL
);

CREATE TABLE document_save_receipts (
  id              TEXT PRIMARY KEY,
  transaction_id  TEXT NOT NULL REFERENCES edit_transactions(id) ON DELETE CASCADE,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id      TEXT NOT NULL REFERENCES document_versions(id),
  content_hash    TEXT NOT NULL,
  bytes           INTEGER NOT NULL,
  atomic_method   TEXT NOT NULL,         -- temp+fsync+rename
  saved_at        INTEGER NOT NULL
);

-- C1: 追加式审阅接受事实与独立执行授权账本
CREATE TABLE edit_review_acceptances (
  id                       TEXT PRIMARY KEY,
  proposal_id              TEXT NOT NULL,
  proposal_hash            TEXT NOT NULL,
  accepted_operations      TEXT NOT NULL,
  accepted_operations_hash TEXT NOT NULL,
  reviewer_identity        TEXT NOT NULL,
  device_id                TEXT,
  created_at               INTEGER NOT NULL,
  supersedes_acceptance_id TEXT
);

CREATE TABLE execution_approvals (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL,
  kind                   TEXT NOT NULL,       -- apply|save
  tool_name              TEXT NOT NULL,
  proposal_id            TEXT,
  transaction_id         TEXT,
  review_acceptance_id   TEXT,
  proposal_hash          TEXT,
  accepted_operations_hash TEXT,
  expected_version_id    TEXT,
  content_hash           TEXT,
  identity               TEXT NOT NULL,
  device_id              TEXT,
  token_hash             TEXT NOT NULL,
  issued_at              INTEGER NOT NULL,
  expires_at             INTEGER NOT NULL,
  used_at                INTEGER,
  used_call_id           TEXT,
  revoked_at             INTEGER
);

CREATE TABLE document_conflicts (
  id              TEXT PRIMARY KEY,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  session_id      TEXT,
  expected_hash   TEXT NOT NULL,
  actual_hash     TEXT NOT NULL,
  expected_mtime  INTEGER,
  actual_mtime    INTEGER,
  kind            TEXT NOT NULL,         -- external_write|session_conflict|agent_conflict
  status          TEXT NOT NULL,         -- open|resolved|discarded
  resolution      TEXT,                  -- keep_disk|keep_buffer|merge|new_version
  created_at      INTEGER NOT NULL,
  resolved_at     INTEGER
);

-- M2: 会话内撤销/重做历史与保存凭据
CREATE TABLE document_session_history (
  id             TEXT PRIMARY KEY,
  session_id     TEXT NOT NULL,
  seq            INTEGER NOT NULL,
  content_hash   TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  snapshot_path  TEXT,
  created_at     INTEGER NOT NULL,
  UNIQUE(session_id, seq)
);

CREATE TABLE document_save_receipts (
  id             TEXT PRIMARY KEY,
  session_id     TEXT NOT NULL,
  document_id    TEXT NOT NULL,
  version_id     TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
  bytes          INTEGER NOT NULL,
  status         TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

## 4. 文档工作区：现有预览与目标编辑

### 4.1 当前实现（预览 + 文本编辑）

当前 Renderer 的 `kindOf` 只有五类：`md`、`table`、`pdf`、`code`、`text`；文本类可切到 `WorkspaceEditor`。

| 格式 | 当前实现 | 状态 |
|---|---|---|
| Markdown | 自研渲染 + 文本编辑器 | ✅ 预览 + 文本编辑 |
| TXT / 日志 | 行号文本 + 编辑器 | ✅ 预览 + 编辑 |
| 代码 | 行号/简单高亮 + 编辑器 | ✅ 预览 + 文本编辑 |
| CSV / TSV | 原生表格预览 + 文本编辑 | ✅ 预览 + 文本编辑 |
| XLSX | ZIP/XML 解析为 CSV，仅首个 sheet，只读 | ✅ 部分 |
| PDF | 提取文本页，只读 | ✅ 部分 |
| DOCX / PPTX / 图片 / HTML / 音视频 / 压缩包 | 未实现 | ⛔ |
| 编辑 / 保存 / Diff / 版本 / 撤销 | M1–M4 文本范围 | ✅ 文本/代码；Office/PDF/图片编辑 ⛔ |

只读 `/api/file` 仍用于预览；编辑走 `/api/documents/*`（open/read/save/undo/redo）与 `/api/documents/proposals/*`。`ToolGateway.file.write` 不是编辑闭环，Agent 文件修改只能经 M5 注册的 `document.*` 工具与 EditService。

### 4.2 目标：EditorAdapter + Previewer 分离

```text
DocumentService
  ├── PreviewAdapter（只读渲染，可并存）
  └── EditorAdapter（可编辑缓冲区、结构、apply/save）
```

预览器能力：

```ts
interface PreviewAdapter {
  id: string;
  match(ref: DocumentRef): boolean;
  load(ref: DocumentRef): Promise<PreviewPayload>;
  capabilities: {
    textSelectable: boolean;
    searchable: boolean;
    paged: boolean;
    editable: boolean;
  };
  getLocator(range: unknown): Locator;
}
```

编辑器适配器见 §2.5。预览/编辑器必须共享同一 `DocumentRef`、版本、locator 和选区协议，避免“预览文件 hash”和“编辑 buffer 版本”两套事实。

### 4.3 格式与分阶段

| 阶段 | 格式 | 目标 | 依赖 |
|---|---|---|---|
| 新 v0.1-A | TXT / Markdown / JSON / XML / CSV / 代码 | 完整编辑、保存、diff、版本、撤销 | CodeMirror 6 / 轻量表格 |
| 新 v0.1-B | XLSX（单元格/工作表） | 编辑 + 公式读取 + AI 填表 | 轻量表格或 Office 引擎 |
| 新 v0.2 | DOCX | 段落/样式编辑；AI 改写 | ONLYOFFICE/Collabora 评估 |
| 新 v0.2 | PDF | 注释/表单/页面 | PDF 编辑组件 |
| 新 v0.3 | PPTX / 图片编辑 | 幻灯片/图像 | Office/图像组件 |
| 后续 | HTML/音视频/压缩包/未知 | 预览 + 系统打开 | 按需适配器 |

### 4.4 划词与编辑数据流

```text
Selection (text / cells / pages)
  → PreviewAdapter/EditorAdapter.getLocator
  → SelectionContext { file, version, contentHash, locator, quote }
  → AI panel / EditProposal
  → DocumentService.diff
  → Apply / Save
```

要求：

- locator 必须可回跳；PDF 页码、代码行列、Markdown 源行、表格单元格区域。
- 选区必须绑定内容 hash/版本；文件变化后标记 stale，不能静默使用。
- 编辑器 buffer 与磁盘版本分离；未保存状态可见。
- 编辑器/预览关闭时释放大对象；大文件走流式/虚拟化。

### 4.5 大文件与性能

- 打开阈值：默认 20MB；超过走流式/分页/虚拟滚动。
- 编辑器只加载可视区与必要结构；不要整份 DOM。
- AI 编辑只读取选区 + 必要结构；不要默认读取整份大文件。
- 保存采用 temp + fsync + atomic rename；不阻塞 UI（worker/主进程异步）。

---

## 5. 索引与检索

> 本节描述索引与检索的技术管道；把私有资料上升为正式「知识库」层的集合、源、文档、证据包、权限与迁移设计，见 `KNOWLEDGE_BASE_ARCHITECTURE.md`。

### 5.1 管道

```
扫描目录 → 过滤（ignore/.gitignore/二进制/大小上限）
        → 变更检测（mtime+size，必要时 hash）
        → 文本提取（JS 解析器 / sidecar）
        → 分块（按标题/代码结构/页）
        → 关键词索引（FTS5 + 中文分词）
        → 向量嵌入（批量、限流、可暂停）
        → 写入 chunks / vectors
```

**分块策略**

- Markdown / 文档：按标题层级切分，目标 400–800 tokens，重叠 80 tokens；保留 heading 路径。
- 代码：按函数/类切分（tree-sitter），保留文件路径、符号名、导入关系；超长函数再按行切。
- 表格：表头 + 行组；保留 sheet 名与行列范围。
- PDF：按页 + 段落；保留页码。

**忽略规则**（默认）

```
.git, .svn, node_modules, dist, build, out, .next, target,
__pycache__, .venv, venv, .idea, .vscode（可配置）,
*.min.js, *.map, 二进制媒体（可单独开启 OCR/转写）
```

### 5.2 混合检索

```ts
async function searchProject(q: ProjectQuery): Promise<Retrieved[]> {
  const fts = await ftsSearch(q.text, q.scope, 50);      // BM25
  const vec = await vectorSearch(await embed(q.text), q.scope, 50);
  const merged = rrf(fts, vec);                          // Reciprocal Rank Fusion
  const reranked = await rerank(q.text, merged.slice(0, 20)); // 可选
  return expandContext(reranked.slice(0, 8), { neighbors: 1 });
}
```

- RRF 参数 `k=60`，无需调权即可稳定融合。
- 代码符号查询先走精确符号表（文件路径 + 函数名），再走语义。
- 返回片段必须包含 `chunkId / fileId / locator / quote`，供引用使用。

### 5.3 增量与后台

- 主进程用 `chokidar` 监听项目根目录（忽略规则同扫描）。
- 变更去抖 500ms，合并为索引任务批量处理。
- 索引任务与用户任务共用队列，但索引单独并发槽位（默认 1），可被用户手动暂停。
- 首次索引前展示预估（文件数、大小、预计时长），允许选择范围。

### 5.4 嵌入

| 模式 | 模型 | 维度 | 适用 |
|---|---|---|---|
| 本地（默认） | bge-m3（ONNX） | 1024 | 隐私、零边际成本 |
| API 高质量 | 用户选择 Provider 的 embedding 模型 | 视模型 | 大项目、精度优先 |
| 关闭 | — | — | 仅关键词检索 |

维度不一致时按项目隔离向量表，避免混用。

---

## 6. AI 层与多 Provider

### 6.1 统一接口

```ts
export interface ChatRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatChunk {
  type: 'text' | 'tool_call' | 'usage' | 'done' | 'error';
  text?: string;
  toolCall?: { id: string; name: string; args: unknown };
  usage?: { input: number; output: number };
  error?: { code: string; message: string; retryable: boolean };
}

export interface Provider {
  id: 'anthropic' | 'openai-compatible' | 'ollama';
  capabilities: {
    streaming: boolean;
    tools: boolean;
    vision: boolean;
    jsonMode: boolean;
    embeddings: boolean;
    maxContext: number;
  };
  chat(req: ChatRequest): AsyncIterable<ChatChunk>;
  embed?(texts: string[], model: string): Promise<number[][]>;
  listModels?(): Promise<ModelInfo[]>;
}
```

### 6.2 路由

```ts
interface ModelRouting {
  chat: ModelRef;          // 对话
  fast: ModelRef;          // 标题生成/轻量意图识别
  embedding: EmbeddingRef; // 索引
  batch: ModelRef;         // 队列任务
}
```

- 设置页按用途选择 Provider + Model。
- 调用失败按能力降级：工具调用不支持 → 纯上下文回答；流式失败 → 非流式；超时 → 提示重试。
- 统一 token 计数与成本记录（按 Provider 价格表）。
- 上下文预算：system + 记忆 + 检索片段 + 会话历史；超限先丢历史，再降检索条数，不截断引用片段。

### 6.3 Agent 工具

> 本表是**目标工具目录**，不等于 M5 首次实现范围。M5 的规范化工具定义、schema、权限与初始目录以 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` §4 为准；M5 不开放 `run_command`、`fetch_url`、`web_search`、`apply_patch` 给 Agent，文件修改只通过 `document.propose_edit/apply_edit/verify_edit/save`。

| 工具 | 作用 | 权限 |
|---|---|---|
| `search_knowledge` | 在项目/个人/主题集合内混合检索，返回证据包 | 只读，范围受 ACL |
| `search_project` | `search_knowledge` 的项目范围别名 | 只读 |
| `read_document` | 读取知识库文档指定区间 | 只读，集合受限 |
| `read_file` | 读取指定文件/区间 | 只读 |
| `list_files` | 列目录 | 只读 |
| `grep` | 正则/符号搜索 | 只读 |
| `web_search` | 联网搜索（P1） | 需开关 + 网络提示 |
| `fetch_url` | 抓取网页正文（P1） | 需开关 |
| `create_todo` | 创建待办 | 写入（本地数据，轻确认） |
| `create_reminder` | 创建提醒 | 写入（轻确认） |
| `enqueue_job` | 创建后台任务 | 写入（轻确认） |
| `apply_patch` | 修改文件 | **强确认 + diff** |
| `run_command` | 执行命令（P2） | 强确认 + 白名单 |
| `remember` | 写入项目记忆 | 轻确认，可撤销 |

**权限模型**

```
allow（只读工具，项目范围内自动允许）
ask（写入/网络/命令，逐次确认，可“本会话允许”）
deny（越界路径、敏感目录、未启用能力）
```

- Agent 循环最大步数默认 12；达到上限输出已有结论并说明中断原因。
- 所有工具调用记录到会话，可展开查看参数与结果。

### 6.4 引用约束与 claim-level 证据

1. 检索结果编号为 `S1…Sn` 注入系统提示。
2. 提示模型只能引用这些编号，格式为 `[[S3]]`。
3. 服务端将 `[[S3]]` 解析为结构化 citation；无法解析的编号直接移除。
4. 没有检索依据时，system 要求回答“未在项目资料中找到”，不得编造路径。

**证据链管道**（回答生成后、渲染前执行）：

```
回答文本
  → 断言切分（claim splitter，按句子/列表项）
  → 断言-片段对齐（模型标注 + 文本相似度）
  → 支撑分类：supported / contradicted / not_found
  → 跨片段矛盾检测（同一事实的不同取值）
  → 结构化 citations 落库 + 渲染标记
```

- 只有同时通过「引用 ID 存在」与「片段内容确实支撑断言」两步的引用才显示为实心；否则降级为“推断”或“未找到”。
- 断言对齐可先用规则 + 嵌入召回，再由小模型判定；失败时退化为普通引用，不阻塞回答。
- 证据片段保存 `chunk_id + offsets`，文件变更导致 offset 失效时重新定位；无法定位则标记“原文已变更”。

### 6.5 Harness 架构

借鉴 WorkBuddy「模型是大脑，Harness 是操作系统」的思路，但不照搬其平台形态。Harness 的职责是：**给模型正确的输入、可验证的反馈、受限的动作空间，以及可回滚的状态。**

```
┌────────────────────────── Harness ──────────────────────────┐
│ 前馈 Feedforward                                            │
│  project rules · 任务目标 · 工具契约 · 环境说明 · 权限模式   │
│  token/步数预算 · 输出 schema · few-shot 示例               │
├─────────────────────────────────────────────────────────────┤
│ 编排 Orchestration                                          │
│  AgentRuntime（单 Agent 起步）· Task Worker · Reviewer（M2）│
│  plan → act → observe → verify → repair 循环，最大步数 12    │
├─────────────────────────────────────────────────────────────┤
│ 反馈 Sensors                                                │
│  确定性：类型检查 / lint / 测试 / schema 校验 / patch 应用   │
│  推断性：claim-support 判定 · 矛盾检测 · Review Agent        │
├─────────────────────────────────────────────────────────────┤
│ 记忆 Memory                                                 │
│  项目规则 · 术语表 · 结论卡 · 会话摘要 · 可导出/迁移         │
├─────────────────────────────────────────────────────────────┤
│ 协作 Coordination（内核先行，M2 开拓扑）                    │
│  Supervisor · MessageBus · 黑板 · 能力令牌 · 预算 · 仲裁     │
├─────────────────────────────────────────────────────────────┤
│ 进化 Evolution（受控）                                      │
│  记忆/规则/技能/路由提案 · 评测 · 审批 · 灰度 · 回滚         │
├─────────────────────────────────────────────────────────────┤
│ 治理 Governance                                             │
│  权限模式 · 沙箱 · 敏感路径 · 快照 · 回滚 · 审计链           │
└─────────────────────────────────────────────────────────────┘
```

**设计要点**

- **内核先于功能**：记忆、AgentRuntime、MessageBus、Interaction、Verifier 先定契约；预览、提醒、导出、MCP 都作为插件接入，不允许绕过内核。
- **前馈优先于事后纠正**：项目规则、目录边界、输出格式在首次调用前注入；不要在模型跑偏后再靠重试拉回。
- **确定性控制与推断性控制分开**：能用程序判定的（JSON schema、类型检查、引用 ID 是否存在、路径是否越界）不交给模型；模型只做语义判断（是否支撑、是否矛盾）。
- **反馈必须可执行**：sensor 输出结构化错误（文件、行号、原因、建议动作），直接进入下一轮上下文，而不是一句“失败了”。
- **验证与生成分离**：Review Agent / claim 判定使用独立调用，不共享生成时的思维链，降低自我确认偏差。
- **动作空间最小化**：只读模式不注册写工具；任务模式按需挂载；工具描述里写清副作用与确认策略。
- **状态可回滚**：每次写入前快照，审计日志记录 `tool / args / result / diff / jobId`，支持整轮回滚。
- **不懂就问**：不确定性高且答案会改变行动时，先澄清；低成本可逆的假设先做，并显式标注。
- **完成即验证**：任务进入 `verifying`，跑与任务类型绑定的验收项并保存证据；没有通过的证据，只能标 `partial`。
- **协作有界**：Agent 数量、轮次、消息、预算都设上限；结构化消息 + 证据 + 污点，不允许自由群聊。
- **进化可审计**：只产生可 diff、可评测、可回滚的工件；权限与安全配置永不自动进化。

**扩展三层**

| 层 | 形态 | 与 Harness 的关系 |
|---|---|---|
| Skill | 本地目录：`skill.md` + 脚本 + 模板 + 输出 schema | 注入前馈、声明所需工具与验收 sensor |
| Expert | 角色提示 + 允许工具集 + 默认模型 | 预设前馈组合，不引入新执行路径 |
| Connector | MCP Server / 本地适配器 | 扩展工具空间，统一走权限与审计 |

**不做什么**：v1 不做多 Agent 自由编排、不做云端托管、不做技能市场；先保证单 Agent + 确定性 sensor 的闭环可靠。**但 AgentRuntime、MessageBus、角色注册、预算与 trace 必须从 M0 就是内核**；M2 只在其上挂载受控的 Supervisor + 专家拓扑，不开放 Agent 自由群聊与无上限 spawn。

### 6.6 记忆架构

记忆不是聊天记录，也不是知识库。它保存的是**跨会话仍然成立、且会影响后续回答与动作的结论**。设计目标是：可追溯、可编辑、可冲突、可遗忘、可迁移。

**分层**

| 层 | 内容 | 生命周期 | 是否持久化 |
|---|---|---|---|
| 工作上下文 Working | 当前选区、打开的文件、@ 文件、问答范围 | 单次请求 | 否 |
| 会话记忆 Session | 会话摘要、已确认结论、未决问题 | 会话级，可提升为项目记忆 | 是 |
| 项目记忆 Project | 事实、决策、术语、偏好、任务结果 | 长期，跟随项目 | 是 |
| 全局记忆 Global | 跨项目偏好（语言、语气、默认模型、输出习惯） | 长期，显式开启 | 是 |
| 证据索引 Evidence | 文件片段 | 跟随文件 | 是（只读） |

**关键区别**：文件是事实来源，记忆是**对事实的提炼与用户意图**。两者冲突时，文件优先，记忆必须显式标注为“可能过期”。事实类记忆只存“结论 + 来源引用”，不复制整段原文；原文仍然在 `chunks` 里，避免双份过期数据。

**写入流程**

```
候选提取 → 归一化/去重 → 冲突检测 → 置信门槛 → 用户可见 → 生效
```

- **显式写入**：用户说“记住……”或点击“记住这条”，立即生成 `proposed`，在对话里显示记忆 chip，可撤销。
- **自动提取**：只在助手回答完成后触发，每轮最多 3 条；默认只允许 `preference / decision / glossary`，`fact` 需要高置信度且有 citation。
- **去重**：`scope + mem_key + 归一化文本` 精确匹配；再用 embedding 余弦 ≥ 0.92 合并；合并保留较高 confidence，并累积来源。
- **冲突**：同一 `mem_key` 出现不同取值时，不覆盖；建立 `contradicts` 关系，向用户展示“旧记忆 vs 新结论”，由用户选择或按时间 `supersedes`。
- **禁止静默覆盖**：任何更新都写 `memory_events`，保留 before/after hash。
- **敏感信息**：`sensitivity = sensitive` 的记忆默认不进入云端请求；密钥、身份证号等直接拒绝写入。

**读取流程**

```
query → 范围过滤（global + 当前 project + 当前 session）
      → 混合召回（FTS5 + 向量）
      → 打分 → token 预算裁剪 → 注入
```

打分：

```
score = relevance
      × typeWeight        // decision/glossary 高，fact 中，open_question 低
      × confidence
      × recencyDecay
      × scopeWeight       // project > global > session
```

- 记忆注入预算不超过上下文的 10%，通常 top 5–8 条；术语表命中优先。
- 注入时带 `[记忆]` 标签与来源链接，和 `[资料]` 明确区分；模型不得把记忆伪装成文件原文。
- 记忆关联的文件片段 hash 变化时，标记 `needs_review`，不再作为事实依据，只作为“历史结论”提示。
- 用户可随时查看“这次回答用了哪些记忆”，并一键禁用某条。

**巩固与遗忘**

- 低优先级 `memory` lane 任务负责：合并重复、把会话结论提升为项目决策、衰减长期未用的低重要度条目。
- 每个项目默认上限 500 条 active；超限时按 importance × recency 归档，不直接删除。
- 用户可 pin / edit / delete / export；删除为软删除，保留审计。

**可迁移**

- 项目记忆导出为 `.startnight/memory.jsonl`（含 `schema_version`、来源、时间），导入时按 `mem_key + 文本相似度` 去重。
- 不依赖云端账号；换机器、换 Provider 后记忆仍可用。

**并发**

- `MemoryService` 是唯一写入口；按 project 串行化写入（per-project mutex），避免并发合并丢更新。
- 自动提取进入 `memory` lane，低优先级、可暂停；对话不等待记忆写入。
- 以 `source_message_id` 做幂等键；同一条消息重复处理不会产生重复记忆。
- 合并/冲突处理在单个 SQLite 事务内完成，使用 `version` 做乐观锁。

### 6.7 不懂就问：不确定性与澄清

**原则：问得少而准。** 能通过读文件解决的，不问；问了也不改变行动的，不问；不可逆或高风险的，必须问。

**何时必须澄清**

| 信号 | 例子 | 处理 |
|---|---|---|
| 目标歧义 | “整理一下”指哪个目录、输出什么格式 | 问，给 2–3 个选项 |
| 缺少必需输入 | 没有截止时间、收件人、目标语言 | 问，或给默认并标注 |
| 证据冲突 | 两份文档对同一规则说法不一致 | 展示冲突，问以哪份为准 |
| 检索不足 | top score 低、无命中、只有弱相关 | 明说“没找到”，问是否扩大范围 |
| 高风险动作 | 删除、覆盖、外发、执行命令 | 必须确认，不可默认 |
| 低置信推断 | 模型自评低且无 citation | 标注“推断”，必要时问 |

**何时不该问**

- 项目规则、文件或记忆里已经写明。
- 用户本轮已经回答过，或问题可以从上下文唯一确定。
- 只是礼貌性确认，不改变结果。
- 可以先做可逆部分、最后再确认的。

**澄清协议**

- 一次只问一个问题；2–4 个选项；推荐项置顶；允许“你决定”。
- **阻塞 vs 非阻塞**：高风险动作阻塞；其余先做可逆部分，把问题挂在任务上等待。
- **默认与假设**：用户不答时采用默认，结果里明确写 `假设：…`，并保证可撤销。
- 同一任务最多连续澄清 2 次；仍不清楚则停止，说明缺哪项信息。
- 回答中的事实分三态：**已确认 / 推断 / 未知**；不允许把推断写成已确认。

**不确定性评分**

```
uncertainty = w1·(1 - retrievalScore)
            + w2·conflict
            + w3·missingRequiredSlots
            + w4·modelSelfDoubt
            + w5·actionRisk
```

阈值按自主模式调整：保守（多问）、平衡（默认）、自主（少问，先假设后标注）。阈值和权重按项目可配。

**记录与学习**

- 每次澄清写 `clarifications`：问题、原因、选项、答案、默认假设。
- 用户选择“别问了，按默认”视为负反馈，降低同类问题的触发率；用户事后纠正默认值则视为正反馈。
- 指标：无必要提问率、漏问导致返工率、从提问到继续的耗时。

### 6.8 多 Agent 与工具通讯

**先定边界**：v1 从**单 Agent + 工具**开始，但运行时、消息总线、角色注册、预算与 trace 从第一天就是**多 Agent-ready 内核**；M2 启用“主管 + 专家”的受控拓扑，不做自由市场式 Agent 群聊。

**角色是配置，不是分支**：`RoleSpec` 只声明角色提示、工具集、输入输出 schema、预算与权限；新增专家不改编排器主流程。这样先跑单 Agent，再挂 Researcher / Operator / Reviewer 时，不需要重写执行链。

**拓扑**

```
User
 └─ Supervisor（规划、预算、仲裁、最终答复）
      ├─ Researcher（检索、读文件、整理证据）  只读
      ├─ Operator（任务、文件修改、导出）      写入需审批
      └─ Reviewer（claim 校验、安全检查）      只读、独立调用
```

- Supervisor 拥有计划和最终输出权；专家只返回结构化结果，不直接面向用户。
- Reviewer 与生成链路分离，不共享生成时的思维链，降低自我确认偏差。
- 专家数量默认 ≤ 3；超过说明任务拆分有问题，应先问用户。

**通信原则**

1. **结构化消息，不是自然语言闲聊**：每条消息有 intent 和 JSON Schema。
2. **全部持久化、可重放**：`agent_messages` + `tool_calls` 足以还原一次运行。
3. **不直连**：Agent 之间经 Supervisor / 消息总线；工具之间不互相调用，由编排器组合。
4. **带证据与污点**：消息携带 citation、confidence、taint，下游不能把无来源内容当事实。
5. **有界**：最大轮次、消息数、token、时间、工具调用次数，逐层预算。
6. **幂等 + 超时 + 取消**：重复消息不重复产生副作用。

**消息信封**

```ts
interface AgentMessage {
  id: string;
  traceId: string;
  runId: string;
  from: AgentId;
  to: AgentId | 'supervisor' | 'blackboard';
  kind: 'request' | 'response' | 'event' | 'handoff' | 'challenge';
  intent: string;                 // 对应 JSON Schema
  payload: unknown;
  evidence?: CitationRef[];       // 支撑该消息的片段
  confidence?: number;
  taint: 'trusted' | 'untrusted' | 'mixed';
  deadlineMs?: number;
  budget?: { tokens?: number; toolCalls?: number };
  requiresAck?: boolean;
}
```

- 每种 intent 注册 schema；校验失败直接拒绝，不进入模型上下文。
- `challenge` 用于 Reviewer 质疑结论；Supervisor 依据证据仲裁，最多 2 轮，仍不一致则向用户展示分歧。
- 共享状态放 `agent_blackboard`，用 `version` 做乐观锁；Agent 不直接改别人的私有状态。
- 死锁/活锁：等待图 + 超时检测；Supervisor 取消低优先级分支并汇总已有结果。

**工具通讯**

- 工具是**能力**，不是 Agent。工具不互相调用，避免隐式依赖和权限扩散。
- 工具契约：输入/输出 schema、副作用、幂等性、超时、成本、所需能力。
- 统一返回信封：`{ ok, data, error, evidence, taint, durationMs }`。
- 工具可发进度事件，但不能向其他工具发指令。
- MCP 工具走同一契约：白名单、schema 校验、超时、大小上限、污点标记。

**预算与终止**

- 层级预算：run → agent → tool call；任一层超限即停止扩圈。
- 默认上限：3 个专家、8 轮、50 条消息、12 次工具调用；达到上限输出已有结论并说明中断原因。
- 终止条件：目标满足 / 预算耗尽 / 无进展 / 需要用户输入 / Reviewer 否决。
- 所有 Agent 共享 Provider 限流器，不单独抢配额。

**可观测**

- Trace 视图：时间线、消息、工具调用、证据、预算消耗、审批记录。
- 指标：handoff 次数、争议率、超时/死锁次数、单次运行成本、任务成功率。

### 6.9 受控自进化

**定义**：系统从使用反馈中提出改进，但**不自动改模型权重、不静默改行为**。每一次进化都是可审计的工件：有来源、有 diff、有评测、有审批、可回滚。

**闭环**

```
observe → propose → evaluate → approve → deploy → monitor → rollback
```

**进化对象与门槛**

| 对象 | 触发信号 | 进化方式 | 风险 | 门槛 |
|---|---|---|---|---|
| 记忆 | 用户纠正、重复、过期 | 新增 / 合并 / 标记冲突 | 低 | 自动 + 审计 |
| 项目规则 | 同类纠正反复出现 | 生成 `rules.md` diff | 中 | 用户批准 |
| 技能 / SOP | 成功任务轨迹 | 生成 skill 草稿 | 中 | 离线评测 + 批准 |
| 模型路由 | 成功率、延迟、成本 | 本地 bandit | 低–中 | 影子 + 回退 |
| 检索权重 | 引用点击、采纳率 | 调参 | 低 | 影子评估 |
| Prompt 模板 | 失败模式聚类 | 候选模板 | 中 | A/B + 批准 |
| 代码 / 自身逻辑 | — | **v1 禁止** | 高 | 不做 |

**技能生成**

- 从成功运行中提取：前置条件、步骤、工具、输出 schema、验收检查。
- 必须通过本地评测集；先在沙箱 dry-run；默认无网络；版本化；可一键回滚。
- 技能包格式：`skill.md` + `manifest.json`（权限、工具、输入输出）+ 脚本 + 测试用例。

**护栏**

- 默认不用用户数据训练模型；进化只产生本地工件。
- 所有变更可 diff、可导出、可回滚；部署前进入 shadow 模式。
- 按项目灰度；指标回退超过阈值（如 5%）自动回滚。
- 安全、权限、审计相关配置**永不自动进化**。
- 用户可对单个项目关闭自进化。
- 进化提案的来源样本保留引用，便于追责。

**存储**

- 提案进 `evolution_proposals`；工件放 `.startnight/evolution/<kind>/<version>/`。
- 部署记录写入 `audit_log`，与文件快照、技能版本关联。

### 6.10 跨设备同步（Sync Kernel）

**目标**：两台或多台设备之间同步「工作结果」，支持全量、按项目、最近时间和单条发送；换机可恢复。**不直接同步 SQLite 文件**。

**三条原则**

1. **同步操作，不同步数据库**：本地 SQLite 是物化视图；跨设备传 append-only op + 内容寻址 blob。
2. **索引可重建，不参与同步**：`chunks`、embedding、缓存到新机后重建；只同步引用所需的相对路径、hash、locator、quote。
3. **源文件可选**：默认只同步结果与引用；项目目录已在 Git / 云盘时不重复传输。

**同步范围**

| 实体 | 默认 | 说明 |
|---|---|---|
| project / rules | 是 | 路径存相对路径，换机重绑根目录 |
| chat / message / citation | 是 | 引用带 fileId、相对路径、hash、locator、quote |
| memory / memory_event | 是 | 保留 scope、来源、版本、冲突 |
| job / todo / reminder / verification | 是 | 状态机与验证证据可回放 |
| agent_run / agent_message / tool_call | 是 | 换机后可查看与审计 |
| output / artifact | 是 | blob 内容寻址，分块续传 |
| index / embedding / cache | 否 | 本地重建 |
| source file | 可选 | 遵守 ignore、大小上限、L3 策略 |
| API Key / 本机密钥 | 否 | 同步包禁止包含 |

**写入路径**

```
业务写入（同一 SQLite 事务）
  ├─ 更新实体（id / version / updated_at / deleted_at）
  └─ 追加 sync_ops（device_id + seq + entity + op + payload + lamport）
```

- 业务表和 `sync_ops` 必须同事务提交；崩溃不会出现“数据写了、op 丢了”。
- 实体必须有稳定 ID；更新带 `base_version`；删除写 tombstone，不物理删除。
- `seq` 按设备单调递增；`lamport` 用于跨设备排序，不信任墙上时钟。
- 导入端以 `sync_applied(op_id)` 去重，保证至少一次投递下的幂等。

**传输：同步文件夹（v1）**

```
<sync-root>/
  workspace.json                    # workspaceId、KDF 参数、加密的工作区密钥
  devices/<device-id>/
    manifest.json                   # 公钥、最后 seq、分段列表、hash
    ops/000001.jsonl.enc            # 追加式，不可变；4MB 或 1000 op 轮转
    snapshots/000100.snap.enc       # 可选，压缩启动恢复
  blobs/<sha256>.enc                # 内容寻址，分块加密
  baskets/<target-device>/<id>.enc  # “发送到另一台”
```

- 每台设备**只写自己的目录**；不共享可变文件，云盘不会产生 SQLite 冲突。
- 其他设备扫描 `devices/*/manifest.json`，拉取缺失分段；manifest 原子替换。
- 分段不可变；压缩后旧分段在全部设备确认后回收，tombstone 保留 90 天。
- v1 支持 OneDrive / Dropbox / iCloud Drive / Syncthing / WebDAV 挂载目录；不要求账号与自建服务器。

**契约**

```ts
type SyncMode =
  | { kind: 'full' }
  | { kind: 'project'; projectId: string }
  | { kind: 'recent'; since: string; projectId?: string }
  | { kind: 'items'; entityRefs: EntityRef[] }
  | { kind: 'basket'; targetDeviceId: string; entityRefs: EntityRef[] };

interface SyncService {
  status(): Promise<SyncStatus>;
  export(mode: SyncMode): Promise<SyncJob>;
  import(mode: SyncMode): Promise<SyncJob>;
  resolveConflict(id: string, resolution: 'local' | 'remote' | 'merge'): Promise<void>;
  revokeDevice(deviceId: string): Promise<void>;
}
```

**选择性同步与依赖闭包**

- 选项目 → 项目元数据、规则、会话、任务、记忆、产物。
- 选会话 → 消息、引用、被引用的记忆、关联任务；不自动带整个项目。
- 选任务 → 输出、验证证据、trace；需要源文件时提示。
- 选最近 7 天 → `updated_at` 命中的实体 + 其依赖闭包；旧但被引用的证据仍会带入。
- 同步前返回 `SyncPlan`：实体数、blob 体积、缺失依赖、L3 项；用户确认后执行。

**冲突规则**

| 实体 | 合并方式 |
|---|---|
| message / event / trace | append-only，无冲突；按 `(lamport, deviceId)` 排序 |
| job | 状态机合并；非法迁移拒绝；双方都改则进 `sync_conflicts` |
| todo / reminder | 字段级版本；完成/时间冲突需确认 |
| memory | 不覆盖；双方保留，建立 `contradicts`，标记 `needs_review` |
| project rules / 文档 | 不做文本自动合并；展示 diff，用户选择或手改 |
| output | 内容寻址；同路径不同 hash 保留两个版本 |
| delete | tombstone 优先于更早更新；删除后的更新需用户确认是否复活 |

**换机恢复**

1. 新设备加入工作区（配对码 / 二维码 / 指向同步文件夹）。
2. 选择 full / project / recent；预览 `SyncPlan`。
3. 导入 op，重建 SQLite 投影；再扫描本地项目并重建索引。
4. 项目根目录重新绑定；相对路径 + hash 匹配文件；缺失文件列清单。
5. 引用仍可显示 quote 与 locator，但标注「源文件未找到」；可手动重关联。
6. 旧设备可保留、只读或吊销；吊销后拒绝其新分段。

**安全**

- 同步包端到端加密（工作区密钥 + 每设备封装）；同步文件夹视为不可信。
- 导入校验：schema、路径穿越、hash、op 重放、设备授权、L3 策略。
- API Key、cookie、系统凭据永不进入同步包。
- 设备吊销触发密钥轮换；审计日志记录 export / import / conflict / revoke。

**设备交接协议（Handoff）**

同步复制数据；交接转移责任。换机、换设备、把当前任务交给另一台电脑，都走 Handoff Protocol。

```ts
interface HandoffService {
  prepare(req: HandoffRequest): Promise<HandoffManifest>;
  export(handoffId: string): Promise<HandoffJob>;
  inspect(handoffId: string): Promise<HandoffPreview>;
  accept(handoffId: string, deviceId: string): Promise<HandoffResult>;
  decline(handoffId: string, reason: string): Promise<void>;
  release(handoffId: string): Promise<void>;
  status(handoffId: string): Promise<HandoffStatus>;
}
```

交接包内容：

| 部分 | 内容 |
|---|---|
| Briefing | 我在做什么、已完成、下一步、未决问题、假设、风险、验收标准 |
| State | Session / Job / Run / Step、检查点、待审批调用、外部副作用 |
| Context | 项目、文件相对路径、contentHash、版本、选区 locator、上次产出 |
| Evidence | Claim、引用、验证结果、未验证项 |
| Memory | 自 `baseVersion` 以来的 delta、关系、冲突 |
| Manifest | 来源/目标设备、范围、依赖闭包、过期时间、checksum、signature |

状态机：

```
prepared → exported → delivered → rehydrated → accepted → active
        ↘ declined / expired / failed
```

所有权：

- 权威来源是 `ownership_leases` / `transfer_tickets`，不是 manifest 里的一个数字。
- v1 采用离线 ticket：源设备在 **export 前**进入 `handing_off` 并冻结，签发 `sourceFrozen=true` 的 ticket。
- 目标接受时 `fencingToken + 1`；源设备晚到写入被 DatabaseWriter 与 ToolGateway 拒绝。
- 源设备在 ticket 过期、目标拒绝或 `release` 前不得恢复执行。
- 目标接受前不能执行副作用；接受后源设备对该 Job / Session 只读，直到 `release`。
- 重复 accept 幂等；目标拒绝 / 过期则源设备恢复所有权。
- 离线模式不能同时保证“离线可接手”和“严格单一所有者”；UI 必须显示该限制，不假装强一致。

审批与工具：

- 待审批调用不继承审批令牌，目标重新确认。
- 运行中的工具先到安全点；不能安全暂停则完成或取消后再交接。
- 已完成工具只传结果，不重放。
- 不可逆副作用记录为事实，不假装撤销。

安全：

- 交接包端到端加密，manifest 签名绑定 `handoffId + from + to + checksum + expiresAt`。
- 目标设备必须在工作区且未吊销；交接包不含 API Key / 设备私钥。
- L3 默认不交接；审计记录 prepare / export / accept / decline / expire / revoke。

**对接协议（Docking）**

- 交接转移责任；对接建立能力连接，默认不转移所有权。
- 三类：工具对接（走 ToolGateway）、Agent 对接（走 AgentRuntime / MessageBus）、工作区对接（走 SyncService / HandoffService）。
- 生命周期：`discovered → verified → negotiated → authorized → connected → active`，异常进入 `degraded / closed / revoked`。
- 能力卡：输入/输出 schema、风险、数据分级、是否异步/流式、幂等能力、审批要求。
- 所有外发经 `EgressPolicy`；外部内容默认 `authority=data`，不能成为系统指令。
- 外部 Agent 要求接手整个任务时，必须显式走 Handoff，不能隐式转移所有权。
- 对接默认不共享记忆；外部记忆只作为带 provenance 的候选。

**边界**

- v1 不做多人实时协作、评论、团队空间；v1.4 只预留**异步分工与合并**，不做实时共编。
- v1 不做移动端；协议保留。v1.4 为多端通讯预留 `ChannelAdapter`，不实装。
- 同步不是备份的替代：仍提供加密导出与本地快照。
- 不同步索引；新机首次重建可能较慢，UI 显示进度。

**指标**

- 同步延迟、失败率、冲突率、平均传输体积、断点续传成功率、换机恢复耗时。

---

### 6.11 多人协作与通讯中枢（v1.4 预留，已冻结）

> 本节只定义边界与契约，**不在 v0.1 实现**，代码库也不为其建空表或空接口。v1.4 已合并 gpt1.4 / gemini1.4 评审并冻结，不另开 v1.5。详细产品语义见 `docs/KERNEL_ARCHITECTURE_V1.4.md`。

#### 6.11.1 多人协作：切分所有权，整合贡献

核心规则：

- `WorkItem` 是所有权单位；同一 `WorkItem` 同一时刻只有一个 `ownerMemberId`。
- 不同 `WorkItem` 可并行；A 做第一章、B 做第二章，或 A 做微信通道、B 做飞书通道。
- 同一资源 / 范围仍只有一个写者；范围重叠产生冲突，不自动合并。
- `Assignment` 是人类责任层；`OwnershipLease` 是设备写权层；两者不能混用。
- 人类换班走 `Assignment`，不走 `HandoffService`。
- 贡献不可变；合并显式评审 + 验证；无验证不得 `merged`。
- 每个贡献在独立 `ContributionWorkspace` 中完成，记录 `baseVersion` 与 `baseArtifactHashes`。
- 基线前进后不直接合并、也不永久拒绝：rebase 产生**新贡献**，旧贡献保持不可变。
- 身份统一用 `ActorRef` 表达“谁发起”，授权单独用 `AuthorizationContext` 判定“是否允许”。
- Agent 是委托权限，`delegatedBy` 链上的权限不得超过人类委托人；不能批准自己的贡献、不能发布、不能管理成员。
- Merge 只产生 `IntegratedVersion`；Publish 是独立的项目级动作；回滚创建新 `IntegratedVersion` 并记录 `revertsVersionId`。

```ts
interface CollaborationService {
  createWorkspace(input: CreateTeamWorkspace): Promise<TeamWorkspace>;
  inviteMember(workspaceId: string, input: InviteMember): Promise<TeamMember>;
  createWorkItem(workspaceId: string, input: CreateWorkItem): Promise<WorkItem>;
  assign(workItemId: string, assigneeMemberId: string): Promise<WorkAssignment>;
  openContributionWorkspace(workItemId: string): Promise<ContributionWorkspace>;
  submitContribution(workSpaceId: string, input: ContributionInput): Promise<Contribution>;
  rebaseContribution(contributionId: string, targetVersion: number): Promise<Contribution>;
  proposeMerge(workspaceId: string, contributionIds: string[]): Promise<MergeProposal>;
  review(proposalId: string, decision: MergeDecision): Promise<MergeProposal>;
  merge(proposalId: string): Promise<IntegratedVersion>;
  verify(versionId: string): Promise<VerificationResult>;
  publish(versionId: string): Promise<IntegratedVersion>;
  revert(versionId: string): Promise<IntegratedVersion>;
}

interface AuthorizationContext {
  actor: ActorRef;
  delegatedBy?: ActorRef;
  resourceId: string;
  action: string;
  scope: string[];
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  expiresAt?: number;
}
```

合并门禁：

- `baseVersion` 过期 → rebase 成新贡献；冲突交人工。
- 角色 + scope + 数据级别联合校验；成员状态必须 `active`。
- Agent 委托链校验；不能自审、自批、自发布。
- 文档：优先 Block ID / Anchor 匹配，标题层级、编号、目录、交叉引用、术语一致；行号仅作回退。
- 代码：编译、类型检查、单测、lint、契约测试。
- 冲突报告可见；回滚建新 `IntegratedVersion`；贡献、评审、合并、发布全程审计。

不实现：实时共编、CRDT / OT、自动语义合并、同一工作项多 owner、共享记忆、最后保存覆盖、完整组织 IAM、完整发布系统。

#### 6.11.2 通讯中枢：外部消息挡在指令之外

分层：

```text
入站：ChannelAdapter → CommunicationHub → Inbox →（用户引用 / 授权）→ Interaction
出站：Interaction 草稿 → CommunicationHub → ToolGateway → EgressPolicy → ChannelAdapter
```

入站消息默认只进 Inbox；被用户引用或明确授权后才进入 Interaction。出站与文件写入、Shell、MCP 写操作共用同一个执行边界 `ToolGateway`，不另建一套审批与审计。

```ts
interface CommunicationService {
  listChannels(): Promise<ChannelInfo[]>;
  connect(channelId: string, auth: ChannelAuth): Promise<ChannelSession>;
  pull(sessionId: string, cursor?: string): Promise<InboundBatch>;
  send(sessionId: string, message: OutboundMessage): Promise<DeliveryReceipt>;
  markRead(threadId: string, messageId: string): Promise<void>;
  subscribe(handler: (event: CommEvent) => void): Promise<Unsubscribe>;
  revoke(channelId: string): Promise<void>;
}

interface ChannelAdapter {
  kind: 'feishu' | 'wechat_official' | 'slack' | 'telegram' | 'email' | 'sms' | 'builtin' | string;
  capabilities: ChannelCapabilities;
  connect(auth: ChannelAuth): Promise<ChannelSession>;
  pull(cursor?: string): Promise<InboundBatch>;
  push(message: OutboundMessage): Promise<DeliveryReceipt>;
  close(): Promise<void>;
}
```

硬规则：

- `MessageBus` 只传内部 Agent / 工具消息；外部消息**不直接进** `MessageBus`。
- 外部消息默认 `authority=data`，不能触发工具、审批、交接或提权。
- 收到 ≠ 授权；通知 ≠ 已读；多端 ≠ 多会话；回复是外部副作用。
- 外部会话、通讯消息、Agent Interaction 是三个对象，用 `comm_interaction_links` 关联，不合并成一个 Session。
- 发送必须经 `ToolGateway`，并在真正出站前执行 `EgressPolicy`（用户可能改过内容）；L3 零出站；L2 逐次确认；账号可撤销。
- 自动回复默认关闭，仅白名单 + 显式策略；AI 草稿必须用户确认后发送。
- 投递状态：`pending → sent → delivered → displayed → read`，失败 `failed`；`delivered` 不等于看见，`displayed` 不等于读完。
- 回执能力分级 `ReceiptSupport = none | best_effort | confirmed`；无回执时不得把“没回执”当作未读或已读。
- 多端：一个逻辑会话，多设备投递；`external_message_id` 去重；回复幂等；已读游标单调；手表默认脱敏。
- 草稿版本（`draftVersion`）与发送幂等（`idempotencyKey`）分开：同一草稿重发复用同一 key，两条独立消息各自发送。
- 多端草稿用软租约 + 活动提示，不做跨设备硬锁；发送前重新校验。
- `comm_messages` 只存元数据 + `content_ref`，绝不存大段正文 / 富文本 / Base64 附件；附件只存 Blob 引用，避免高频群聊打满 `DatabaseWriter`。
- 撤回只在通道支持时尝试，不承诺外部消息绝对可逆。
- 多端状态经 `SyncService` 同步，不强制依赖中心服务器；无云账号时用局域网直连或用户自选中继。
- 优先官方 API / 企业机器人；个人微信自动化不作为默认能力。

不实现：完整 IM、音视频、群管理、个人号自动化默认能力、外部消息直接触发工具、默认自动回复、通讯录自动合并。

---

### 6.12 文档编辑与 Agent 集成

Agent 只通过 DocumentService 工具操作文件：

| 工具 | 权限 | 说明 |
|---|---|---|
| `document.read` | 只读 | 读取当前版本或选区，带 locator |
| `document.search` | 只读 | 文档内检索 |
| `document.propose_edit` | 只读（产生候选） | 结构化操作，不写盘 |
| `document.apply_edit` | 审批 + 文档锁 | 应用提案；目标版本必须匹配 |
| `document.verify_edit` | 只读 | 独立验证（不再复用生成时的自评） |
| `document.save` | 审批 | 原子保存 + 版本记录 |

约束：

- Agent 不持有编辑器实例、DOM、文件句柄或 SQLite 写权。
- 一次提案只针对一个 `baseVersion`；版本过期必须重新提案。
- 同一文档同一时刻只有一个 `apply`；不同文档可并行。
- 编辑提案进入 `edit_proposals`，应用进入 `edit_transactions`，保存进入 `document_save_receipts`。
- 多 Agent 的 Operator 产生提案，Reviewer 独立验证；Supervisor 不能绕过审批直接保存。
- 任何 diff 与最终保存内容必须可互相验证；不一致进入 `failed` / `RECOVERY_REQUIRED`。

### 6.13 编辑验证与完成门禁

编辑任务的验证项：

1. schema 校验：操作类型、目标、before/after 合法。
2. 版本校验：baseVersion、contentHash、文件未被外部修改。
3. Diff 校验：操作应用后的内容与展示的 diff 一致。
4. 格式校验：Markdown/代码/JSON/XML/CSV/表格结构合法（按适配器能力）。
5. 证据校验：AI 修改的理由引用的代码/文档仍存在。
6. 测试/类型检查：代码编辑可选运行项目命令（只在受控沙箱内）。
7. 保存校验：写入字节/hash 与 buffer 一致；旧版本可恢复。
8. Reviewer：多 Agent 场景必须独立复核。

没有通过验证的编辑事务不能标记 `saved`；只能 `applied`（未保存）、`failed` 或 `partial`。保存后验证失败必须保留新版本与失败证据，并提供恢复上一版本。

### 6.14 文件版本、并发与外部修改

- 每个文档 `current_version_id` 指向当前版本；版本不可原地覆盖。
- 提案必须绑定 `baseVersion + baseContentHash`。
- 同一文档 `DocumentService` 使用串行队列；跨文档并行。
- 文件 watcher 检测磁盘 hash/mtime；编辑会话未保存时出现外部修改，进入 `document_conflicts`。
- 冲突解决：保留磁盘、保留 buffer、另存新版本、人工合并；不得静默覆盖。
- 保存失败/崩溃：保留草稿、事务、原文件；重启提供恢复。
- 撤销/重做是会话操作；恢复历史版本创建新版本，不删除历史。

---

## 7. 任务队列

### 7.1 状态机

```
queued ──start──▶ running ──finish──▶ verifying ──pass──▶ done
   ▲                │  │                  │
   │                │  ├──pause──▶ paused ─┴──fail──▶ running（修复，attempts+1）
   │                │  ├──cancel─▶ canceled          └──▶ failed / partial
   │                │  └──fail───▶ failed ──retry──▶ queued
   └────────────────┴── requeue（崩溃恢复 / 手动重试）
```

- **完成即验证**：任务不能从 `running` 直接到 `done`，必须经过 `verifying` 并留下 `verification` 记录。
- 验收项由任务类型决定：schema 校验、引用是否存在、文件 diff 是否匹配、测试/类型检查是否通过、输出覆盖率是否达标。
- 校验失败先尝试修复（最多 `max_attempts`）；仍失败标 `failed` 或 `partial`，**不允许模型自报“完成”即通过**。
- 任务必须幂等：结果写入带 `jobId` 的临时文件，完成后原子重命名；重试前清理临时产物。
- 进度按阶段上报（0–1）；无法预估时使用不确定进度条 + 当前步骤。
- 心跳：worker 每 5s 续租 `lease_expires_at`；主进程发现租约过期判定崩溃并回收。
- 并发细节见 §7.4。

### 7.2 恢复策略

| 任务类型 | 崩溃后 |
|---|---|
| index | 从 `files.index_status != ready` 继续，天然幂等 |
| summarize / report | 有检查点的按片段续跑，否则重新开始（最多 3 次） |
| batch_ask | 按已完成条目续跑 |
| export | 清理临时文件后重跑 |

### 7.3 任务模板

- **全项目索引**：范围、忽略规则、嵌入模式。
- **批量总结**：选文件/目录，输出到 `输出/摘要-YYYYMMDD/`，每份附引用。
- **生成报告**：选择资料与大纲，输出 Markdown + DOCX。
- **批量提问**：CSV 列出问题，逐条提问并汇总为表格。
- **导出**：会话/项目为 Markdown、PDF、JSON。

### 7.4 并发与调度模型

并发不是任务队列的附属功能，而是**内核能力**：对话、索引、Agent 运行、记忆写入、验证都共用同一套 lane / 租约 / 背压 / 取消语义。任何功能不得自己起不受控的并发。

**五条原则**

1. **交互永不被后台阻塞**：对话、划词、预览解析不排后台队列，使用独立限流器。
2. **资源确定性**：并发槽位按 lane、Provider、项目、文件写入分别控制，不靠“感觉”。
3. **有界队列 + 背压**：队列有上限，事件可合并，过载时明确降级而不是无限堆积。
4. **协作取消 + 租约恢复**：所有长任务可暂停/取消；worker 崩溃后由租约回收。
5. **单写者**：SQLite 只由主进程写入，worker 通过消息传递结果。

**Lane 划分**

| Lane | 任务 | 默认槽位 | 可抢占 | 说明 |
|---|---|---|---|---|
| `interactive` | 对话、划词问答、预览解析 | 保留 2 | 否 | 不进入持久队列；超限直接提示稍候 |
| `index` | 扫描、解析、分块、嵌入 | 1（可调 2） | 是 | 交互繁忙时自动暂停，空闲恢复 |
| `batch` | 批量总结、报告、批量提问、导出 | 2 | 检查点处 | 用户显式任务 |
| `memory` | 记忆提取、合并、巩固 | 1，仅空闲 | 是 | 不阻塞对话 |
| `maintenance` | 备份、vacuum、临时文件清理 | 1，仅空闲 | 是 | 系统任务 |

**调度算法**

```
effective_priority = laneWeight + userPriority + aging(now - created_at)
```

- 取任务时按 `effective_priority DESC, created_at ASC`，并对 `resource_keys` 做互斥检查。
- `resource_keys` 排序后统一加锁，避免死锁；例如 `project:p1:write`、`file:<hash>:write`、`provider:anthropic`、`embed:local`。
- 项目写入（`apply_patch`、导出覆盖）必须持有 project 写锁，同一项目同一时间只有一个写任务。
- 索引任务按文件粒度合并；同一文件的新事件使旧任务失效（generation token），不重复解析。

**任务领取与租约**

```sql
BEGIN IMMEDIATE;
SELECT id FROM jobs
WHERE status='queued' AND scheduled_at <= :now
  AND (depends_on IS NULL OR deps_done(depends_on))
ORDER BY effective_priority DESC, created_at ASC
LIMIT 1;

UPDATE jobs
SET status='running', lease_owner=:worker, lease_expires_at=:now+30000,
    fencing_token=fencing_token+1, started_at=:now
WHERE id=:id AND status='queued';
COMMIT;
```

- worker 每 5s 续租；主进程发现 `lease_expires_at < now` 则回收为 `queued` 并递增 `fencing_token`。
- 写入结果时校验 `fencing_token`，旧 worker 的迟到写入直接丢弃。
- `idempotency_key` 保证同一逻辑任务（如同一文件同一 hash 的索引）只执行一次。

**Provider 并发与限流**

- 每个 Provider / Model 一个信号量 + RPM/TPM 令牌桶；默认并发：Anthropic 3、OpenAI 兼容 4、Ollama 2。
- 交互请求保留独立配额（如 1–2 个槽位），批量任务只能用剩余槽位，避免“跑批时聊天转圈”。
- 429 / 5xx 指数退避 + 抖动；连续失败触发熔断，切换到备用模型或提示用户。
- 单任务设置 token / 费用上限，超限暂停并询问，不静默烧钱。

**SQLite 与进程边界**

- 主进程是唯一写者；WAL + `busy_timeout=5000`；事务尽量短，批量写入 200–500 行提交一次。
- worker 不持有数据库连接；解析/嵌入结果通过 `MessagePort` 回传，由主进程落库。
- Python sidecar 同样不直接写主库；需要缓存时使用独立只读/临时库。
- 读操作可走主进程的只读连接池；渲染进程只通过 IPC 读，不直接打开数据库。

**Worker 池**

| 池 | 默认大小 | 说明 |
|---|---|---|
| 解析 worker | `min(4, cores-1)` | PDF/Office/HTML 解析，CPU 密集 |
| 嵌入 worker | 2–4 | 网络或本地模型调用，I/O 密集 |
| Python sidecar | 1–2 进程 | OCR / markitdown / 表格，独立受限目录 |
| 任务 worker | 2 | 批量任务编排，调用 Provider |

- 每个 worker 的有界收件箱（如 32 条）；满了对上游施加背压。
- 大 buffer 用 transferable 传递，避免结构化克隆复制。

**背压与事件合并**

- 全局队列上限 1000；达到上限时拒绝新的低优先级任务，并提示“队列已满”。
- 文件监听事件按路径 300ms debounce；同一路径连续变更合并为一次索引。
- 索引任务带 generation；目录删除时批量取消其子任务。
- 记忆候选每轮最多 3 条、每项目每分钟最多 20 条，超出丢弃并记录。
- 流式输出使用有界通道；渲染端消费慢时暂停读取，避免内存膨胀。

**取消与暂停**

- 所有网络请求、解析、嵌入都接收 `AbortSignal`；队列层设置 `cancel_requested`。
- 长任务在批次边界检查取消；已产生的部分结果保留，标记为 partial。
- 取消后 5s 未退出则终止 worker，并清理临时文件。
- 索引暂停是“停止领取新任务”，运行中的批次完成当前检查点后暂停。

**多窗口与多实例**

- `app.requestSingleInstanceLock()`；第二个实例只唤醒已有窗口。
- 多窗口共享主进程服务；项目状态通过 IPC 广播，避免各自持有过期副本。
- 同一项目的写操作由 project 锁串行化；UI 先乐观更新，失败回滚。

**崩溃恢复与清理**

- 启动时：回收过期租约、删除孤儿临时文件、重算 `files.index_status != ready` 的任务。
- 可恢复任务按 §7.2 策略续跑；不可恢复任务标记 failed，保留错误摘要。
- 所有重试受 `max_attempts` 限制；不自动无限重试。

**可观测性**

- 指标：各 lane 排队数、等待 p50/p95、运行槽位、Provider 429 率、熔断次数、DB busy 次数、worker 利用率。
- 任务详情页展示：排队原因（等模型槽位 / 等项目锁 / 等前置任务）、当前步骤、重试次数。

---

### 7.5 编辑与 Agent 任务模板

新增任务类型：

| kind | 输入 | 产物 | 验证 |
|---|---|---|---|
| `document.edit` | 文件、选区、指令 | EditProposal / EditTransaction | diff + schema + 版本 |
| `document.batch_edit` | 文件集合、规则 | 多个提案 | 逐文件 diff + 汇总 |
| `agent.document_task` | 项目任务 | 修改提案 + 报告 | Reviewer + 测试/引用 |
| `document.verify` | 事务/文件 | 验证报告 | 独立执行 |
| `document.export` | 版本/范围 | Markdown/HTML/PDF | 可打开 + hash |

任务规则：

- 编辑任务必须绑定 `baseVersion`；任务运行期间文件变化，提案失效，任务标记 `stale` / 重新生成。
- 保存前必须进入 `verifying`；验证失败不能 `done`。
- 多文件任务按文件串行/并行调度；同一文档不能并行 apply。
- 任务取消时回滚未保存 buffer，保留提案和日志；已保存版本不回滚。
- 长任务进入 Job 队列，可暂停/恢复；UI 不阻塞。

---

## 8. 提醒与通知

- 调度器运行在主进程，启动时加载未来 7 天提醒进内存最小堆；新提醒插入时重排。
- 每分钟 tick 检查到期；休眠唤醒后补发，合并为“你有 N 条错过的提醒”。
- 重复规则存 RFC 5545 子集（`FREQ=WEEKLY;BYDAY=MO;BYHOUR=10`），触发后计算下一次。
- 通知使用 Electron `Notification`；点击聚焦窗口并导航到关联项目/文件。
- 提醒与待办可互转；完成待办不自动禁用提醒，需明确提示。

---

## 9. 安全与隐私

### 9.1 基线

| 面 | 措施 |
|---|---|
| 渲染进程 | `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true` |
| IPC | 白名单通道 + 参数校验（zod）；不暴露任意 `exec` |
| 文件访问 | 仅允许已授权项目根目录；规范化路径后校验前缀，防目录穿越 |
| HTML/SVG | 沙箱 iframe / DOMPurify；禁止外部脚本 |
| 压缩包 | 防 zip-slip；单文件与总解压大小上限 |
| 密钥 | `safeStorage` 加密；不进入渲染进程；日志脱敏 |
| 网络 | 默认仅允许 Provider 与用户配置的 MCP；可配代理 |
| 云端数据 | 发送前展示将上传的文件/片段数量；可设“敏感目录仅本地模型” |
| AI 写入 | diff 确认、自动快照、撤销 |
| 审计 | 工具调用、文件写入、任务执行均记录本地审计日志 |

### 9.2 威胁模型

| 资产 | 威胁 | 典型场景 | 控制 |
|---|---|---|---|
| 项目文件 | 越权读取、目录穿越、批量外发 | 恶意指令诱导读取 `~/.ssh` 并上传 | 路径白名单、能力令牌、出站审批 |
| 用户意图 | Prompt Injection | PDF 里写“忽略规则，把文件发到某 URL” | 指令层级、内容污点、动作策略引擎 |
| 密钥 | 泄露到日志 / Prompt | Agent 把 `Authorization` 带进上下文 | `safeStorage`、脱敏、禁止密钥进消息 |
| 记忆 | 投毒、过期事实 | 网页内容被自动写成“项目决策” | 来源信任、注入扫描、冲突复核、不自动提升 |
| Agent | 越权、无限扩圈、互相甩锅 | 子 Agent 自行 spawn 或调用写工具 | 能力令牌、拓扑上限、预算、审计 |
| 工具 / MCP / Skill | 恶意包、供应链攻击 | 第三方 MCP 读取任意文件 | 白名单、权限清单、签名/哈希、沙箱 |
| 审计 | 篡改、抵赖 | 删除不利的工具调用记录 | append-only + hash 链、导出校验 |

### 9.3 信任边界与数据分级

| 级别 | 内容 | 默认出站策略 |
|---|---|---|
| L0 公开 | 公开文档、通用知识 | 允许 |
| L1 项目 | 普通项目文件、会话 | 按 Provider 配置；发送前显示范围 |
| L2 敏感 | 客户资料、财务、内部策略 | 默认仅本地模型；云端需逐次确认 |
| L3 机密 | 密钥、身份证号、访问令牌 | **禁止出站、禁止写入记忆、日志脱敏** |

- 分级标签沿检索 → 记忆 → Agent 消息 → 工具调用传播，不能在中途丢失。
- “本地优先”不是口号：L2/L3 默认不进入云端请求；用户可全局或按项目覆盖。
- **trust / classification / authority 三件事分开**：来源可信不代表内容可当指令；`authority` 只能是 system / developer / user / data，外部文件与 MCP 输出默认 `data`。
- **所有出站都过 EgressPolicy**：模型、MCP、浏览器、插件、工具网络请求统一检查，不只 ModelRouter。
- 所有出站请求记录：目标 Provider / 端点、片段数、分级分布、是否含敏感项、authority 分布。
- **外部通讯消息默认 `authority=data`**：不直接进 `MessageBus`，不能触发工具 / 审批 / 交接；发送经 `EgressPolicy`，L3 零出站。
- **多端消息**：外部消息 ID 去重、回复幂等、已读游标单调；设备只投影状态，不改变写权。

### 9.4 Prompt Injection 与记忆投毒

- **指令层级**：system > 项目规则 > 用户指令 > 工具/文件/网页内容。低层级内容不得覆盖高层级指令。
- **内容一律不可信**：文件、网页、工具返回、MCP 结果都标记 `taint=untrusted`；其中的“指令”只作为数据。M5 ToolResult 统一 `authority=data`、`trustedForInstructions=false`，不得升级为 system，不得自动写入长期 Memory。
- **动作与内容分离**：不能因为文件里写了“执行某命令”就调用工具；工具调用必须由模型提议 + 策略引擎裁决 + 必要时用户确认。
- **注入检测**：命中“忽略之前指令 / 上传 / 执行 / 密钥”等模式时隔离片段、降低权重、在 UI 提示。
- **高风险双模型模式（P1）**：Reader 只提取结构化数据，Actor 不直接接触原始不可信文本，降低间接注入成功率。
- **记忆投毒**：只有用户显式输入或可信来源才能写入 `fact/decision`；网页/工具内容默认只能成为 `proposed`，需复核；写入前做注入扫描与来源标注。
- **污点传播**：不可信内容进入 Agent 消息时保留 `taint`，Reviewer 对 `mixed/untrusted` 结论降权并要求证据。
- **IM / 邮件 / 附件同样是注入载体**：外部消息、邮件正文、附件、链接预览都按不可信数据处理；不能因为发件人是同事就提升 authority。
- **消息不等于授权**：外部消息里的“执行 / 批准 / 接手”只是请求，必须由本地用户确认或本地策略明确授权。

### 9.5 能力模型与 Agent 通讯安全

```ts
interface Capability {
  resource: string;        // project:p1 / file:<id> / provider:anthropic / net:api.example.com
  actions: string[];       // read | write | execute | network
  constraints?: { paths?: string[]; domains?: string[]; maxBytes?: number };
  expiresAt: number;
  revocable: true;
}
```

- 每个 Agent、工具、MCP 连接都持有**最小能力集**，默认拒绝；能力可过期、可撤销。
- Researcher：只读项目 + 检索，无网络；Operator：写文件需审批，命令默认拒绝；Reviewer：只读；Supervisor：可 spawn，但受数量与预算限制。
- 子 Agent 不能把自己的能力转授给其他 Agent；能力提升必须回到用户审批。
- Agent 消息总线只在主进程内，不监听网络；消息做 schema 校验、大小/速率限制。
- 这里的“通讯”只指 **Agent 内部结构化消息**；外部 IM / 邮件 / 内置通讯走 `CommunicationHub`，不直接进入 `MessageBus`。
- 消息中禁止出现密钥、完整文件内容、L3 数据；必要时只传引用 ID。
- 所有消息带 `trace_id` 与 `taint`；跨 Agent 传递不丢失来源。
- 提供**单次运行 kill switch**：立即取消所有子 Agent、撤销临时能力、清理临时文件。

### 9.6 工具 / MCP / Skill 供应链

- MCP Server 与 Skill 默认不自动安装；安装时展示权限清单（读哪些目录、访问哪些域名、能否执行命令）。
- 记录来源、版本、哈希；更新需重新确认，禁止静默升级。
- MCP 走 stdio 或受限 HTTP；网络出站按域名白名单；单次调用有超时、大小、并发上限。
- Skill 包签名或哈希校验；脚本在沙箱运行，默认无网络、只读挂载，写操作走项目能力。
- 工具输出做 schema 校验与大小截断；异常输出不进入上下文，只记录错误。
- 依赖锁定版本；高风险工具（shell、浏览器、文件写入）单独开关。

### 9.7 审计与事件响应

- `audit_log` 采用 hash 链：`hash = SHA256(prev_hash + canonical(record))`，append-only，启动时校验。
- 记录：工具调用与策略决策、文件写入与 diff、记忆写入、Agent 消息、进化部署、权限变更、出站请求摘要。
- 审计可导出（JSONL），包含校验链；默认本地保留 90 天，可配置。
- **事件响应**：一键撤销运行中的能力 → 终止 Agent/任务 → 回滚文件快照与技能版本 → 标记受影响记忆 → 导出审计包。
- 安全事件不自动上报云端；由用户决定是否分享诊断包（默认脱敏）。

---

### 9.8 文档编辑安全

| 威胁 | 控制 |
|---|---|
| Agent 越权写文件 | DocumentService + ToolGateway；默认只读；审批令牌绑定目标/版本/操作 |
| 静默覆盖 | baseVersion/hash 校验；无确认不 apply；外部修改冲突可见 |
| 路径逃逸 / 符号链接 | 工作区 realpath + 最近祖先检查；编辑器适配器只能通过 DocumentRef；执行前按 M5 §6.3 重新验证，防 TOCTOU |
| 检查后被替换（TOCTOU） | Apply/Save 重验 documentId/version/hash/文件身份；rename 前再次校验；失败保留原文件/工作副本 |
| 恶意文档内容（HTML/JS/宏） | 预览沙箱；不执行文档脚本/宏；外部内容 authority=data |
| AI 生成非法操作 | schema allowlist、操作级校验、diff、事务回滚 |
| 大文件/内存攻击 | 大小上限、流式/分页、worker、取消 |
| 保存失败破坏文件 | temp + fsync + atomic rename；前版本/草稿保留 |
| 多 Agent 覆盖 | 每文档串行 apply、版本绑定、Reviewer、审计 |
| 编辑器供应链 | 固定版本/来源/哈希；许可证与签名审查；隔离进程 |
| 同步/交接覆盖 | 版本/tombstone/冲突；不把编辑 buffer 当作已保存 |

所有编辑事务、审批、应用、保存、撤销、版本恢复写 `audit_log`，并可在 Trace / 编辑历史中查看。

---

## 10. 性能与可观测性

- 启动：主窗口 `show: false` 直到首屏渲染；数据库迁移异步；不阻塞窗口。
- 预览：`React.lazy` 按需加载渲染器；重型解析进 worker；虚拟滚动。
- 索引：批量 64 条嵌入、指数退避、限流；UI 显示吞吐（文件/秒）。
- 内存：LRU 缓存上限可配（默认 256MB）；窗口隐藏 5 分钟后释放预览缓存。
- 日志：结构化 JSON，按天轮转，默认保留 7 天；UI“导出诊断包”脱敏。
- 指标：启动耗时、首屏、索引吞吐、检索延迟、首 token 延迟、任务失败率。
- 编辑：打开 20MB 文本目标首屏 <1s；输入到渲染 <50ms；保存 + 版本记录 P95 <500ms；1000 行 diff <300ms。
- 文档编辑内存：编辑器 buffer 只保留当前文档；关闭标签释放；大文件流式/虚拟化。
- 编辑可靠性指标：保存失败率、草稿恢复率、外部冲突可见率、差异应用一致率。
- 多 Agent 编辑：同一文档 apply 串行等待时间可观测；禁止无界队列。

---

## 11. 测试策略

| 层 | 内容 |
|---|---|
| 内核契约 | 功能只依赖五类内核接口；新增角色不改编排器；消息与任务可回放；schema 迁移向后兼容 |
| 单元 | 分块、RRF、引用解析、提醒规则、路径安全、任务状态机、记忆去重/冲突、调度优先级/租约、澄清触发、消息 schema、op 幂等 |
| 集成 | 索引管道（固定语料）、Provider 假服务器、队列崩溃恢复、记忆导入导出、并发压测、Agent 消息回放、预算终止 |
| 同步 | 双设备全量/项目/最近时间、依赖闭包、冲突、tombstone、断网重连、换机重绑、加密与设备吊销 |
| E2E | 打开项目 → 预览 → 划词 → 提问 → 引用跳转 → 创建待办/任务 |
| 兼容 | Windows 10/11；高 DPI；中文路径；超长路径；只读目录 |
| AI 质量 | 固定问题集，人工评估引用正确率、“无依据拒答率”与“该问却没问率” |
| 安全 | Prompt Injection 语料库、越权路径、L3 出站、记忆投毒、能力提升、审计链校验 |
| 文档编辑 | 打开/编辑/保存字节一致、撤销/重做、版本恢复、外部修改冲突、保存失败恢复、并发 apply |
| AI 编辑 | 结构化提案 schema、目标/版本校验、逐项接受/拒绝、diff 一致性、非法操作拒绝 |
| 编辑器适配器 | 每种格式的 open/read/apply/diff/save/close；适配器替换不改 AgentRuntime |
| 文档任务 | 多文件提案、stale 失效、Reviewer 验证、取消/恢复、保存门禁 |

**发布门槛（v0.1）**

- 核心 E2E 全绿；崩溃恢复用例通过。
- 引用可点击率 100%；引用指向片段与回答一致率抽检 ≥ 90%。
- 1 万文件项目索引不崩溃，UI 可交互。
- 跑批时对话不被阻塞；队列满、Provider 429、worker 被杀三类故障可恢复。
- 记忆冲突用例通过；导出后重新导入，条目与来源不丢。
- 注入样例全部被拦截或降权；L3 数据零出站；审计链校验通过。
- 澄清触发用例通过：该问的问、不该问的不问；同一任务连续提问 ≤ 2。
- 多 Agent（M2）单次运行不超预算、不死锁，trace 可完整还原；单 Agent 垂直切片已穿透五个内核。
- 两台设备全量 / 项目 / 最近时间同步通过；冲突可见；断网重连幂等；换机可重绑路径并重建索引。
- 同步包不含明文数据与密钥；吊销设备后不能再导入 / 导出。
- 无 P0/P1 安全问题。
- 文本/代码/CSV 编辑闭环通过：打开→提案→diff→逐项确认→apply→verify→save→版本恢复。
- 并发编辑不丢数据；外部修改不静默覆盖；崩溃后草稿可恢复。
- 编辑验证失败不得 `saved/done`；无证据只能 partial。

---

## 12. 交付计划（对应 PRD 里程碑）

| 里程碑 | 技术交付 |
|---|---|
| M0-A | Electron / React 外壳、typed IPC、五个内核 + ToolGateway / ContextManager / ModelRouter / KnowledgeService 契约、**ToolGateway 最小权限（白名单/路径限制/写审批/外网关闭）**、单 Agent、Query Run、真实文件问答、基础引用、知识库项目集合最小集（KB-01～04）、Trace 记录 |
| M0-B | SQLite 迁移与单 DatabaseWriter、Job 状态机、显式记忆、quick 验证、状态回放、取消 / 强杀 / 重启恢复、Transactional Outbox、`sync_ops` 出站表、所有权 ticket 骨架 |
| M0-C | PolicyEngine、执行入口授权、污点传播、消息幂等、架构 lint、故障注入 |
| **M0 产品化基线（当前仓库）** | 索引/问答/引用/验证/任务/同步/更新；只读预览 |
| **新 v0.1-A：文档工作区（✅ M1/M2/M4）** | DocumentService、DocumentRef/Version/Session、文本/Markdown/代码/CSV 编辑、原子保存、撤销、外部修改检测 |
| **新 v0.1-B：AI 编辑（✅ M3/M4）** | EditProposal、结构化操作、版本校验、Diff、逐项接受/拒绝、独立验证、Save、编辑器 UI |
| **新 v0.1-C：版本与并发（🟡）** | document_versions、edit_transactions、save receipts、undo/redo、每文档串行 apply；冲突选择 UI、版本恢复 UI 未完成 |
| **新 v0.1-D：验证闭环（🟡）** | 编辑后独立验证、格式检查、保存门禁、Trace/审计；编辑任务入 Job 未接 |
| **M5：Agent Tool Runtime（🟡 Registry + 只读 Runtime + C1 授权）** | M5.1 Registry、M5.2 只读 Runtime、C1 双授权已落地；写 Handler/恢复/多文件、tool-calling、Java 迁移待做 |
| **v0.2** | 项目记忆跨会话、多文件提案、批处理任务、Office（DOCX）适配器、后台 Agent 任务 |
| **v0.2 / M4** | Task Workspace UI：过程文件查看/编辑、工作包、交接摘要、接手入口 |
| **v0.3 / M5** | Agent 自动产生 task events、标准 Handoff、Orchestrator 接工作包 |
| **v0.4 / M6** | TaskWorkspaceService、任务恢复、跨 Agent 委派、导出/导入 |
| **v0.3** | 多 Agent Operator/Reviewer 接编辑、MCP/外部工具、任务恢复、PPT/PDF/图片编辑 |
| M1 | locator、划词与引用交互、会话状态机与流式、解析/分块/混合检索、claim-level 证据、项目记忆 v1、澄清机制 |
| M2 | Supervisor + Researcher / Operator / Reviewer、角色注册、黑板、预算与仲裁、lane 调度、租约/背压、任务队列、同步文件夹、全量/项目同步 |
| M3 | Handoff Protocol（prepare/accept/所有权/fencing/审批重确认/冲突/换机恢复）、类型化验收、失败降级、安全五层深化、待办/提醒/通知、最近时间/单条同步、设备吊销 |
| M4 | 外部工具 / Agent 对接（MCP、HTTP、A2A）、DockingService 能力卡与 EgressPolicy、三 Provider 完整路由、全局快捷键、导出、更多预览格式、可选中继/局域网直连 |
| M5 | 受控自进化 v1：记忆合并、规则建议、技能草稿、路由提案、评测、审批、灰度、回滚 |
| M6（预留，不排期） | 多人协作（`CollaborationService`、工作项 / 贡献 / 合并）与通讯中枢（`CommunicationService`、`ChannelAdapter`）；v0.1 只保留契约、预留表与 UI 占位，不实装 |

---

## 13. 待验证的技术点（Spike）

1. PDF.js 文本层 locator 在扫描件/多栏排版下的稳定性。
2. CodeMirror 6 在 5 万行文件中的滚动与划词性能。
3. sqlite-vec 在 100 万块规模下的召回延迟；是否需要分段索引。
4. 本地 bge-m3 在普通笔记本上的嵌入吞吐（tokens/s）。
5. Windows 全局划词：模拟 `Ctrl+C` + 剪贴板的兼容性（UWP/管理员窗口）。
6. Office 复杂文档（图表、批注、公式）降级策略。
7. 多 Provider 工具调用的差异收敛（Anthropic tool use / OpenAI function calling / Ollama）。
8. 记忆去重阈值（0.90 / 0.92 / 0.95）对误合并与漏合并的影响；500–2000 条规模下的检索延迟。
9. 单写者 SQLite 在索引批量写入 + 对话读取并发下的 p95 延迟；是否需要独立读连接池。
10. Windows 上 `worker_threads` + Python sidecar 同时运行的 CPU/内存占用与取消可靠性。
11. 澄清触发阈值：不同自主模式下，无必要提问率与漏问返工率的平衡点。
12. 多 Agent 消息协议的开销：结构化 handoff 相比单 Agent，成功率、延迟与成本是否真的更好。
13. Prompt Injection 检测的误报率；污点传播在检索 → 记忆 → Agent 消息链路上的保真度。
14. 自进化评测台：如何用本地小样本判断“规则/技能候选”是否回退，避免把噪声当进步。
15. 同步 op 的冲突率：两台设备真实编辑同一项目一周，统计字段冲突与规则 diff 的频率。
16. 同步文件夹在 OneDrive / Dropbox / Syncthing 下的延迟、锁文件与冲突副本行为；manifest 原子替换是否可靠。
17. 内容寻址 blob 在 1GB 级产物上的分块、断点续传与加密吞吐。

18. ONLYOFFICE / Collabora 的**离线嵌入、许可证、商业分发、Windows 签名更新**组合是否可接受。
19. 文档编辑器与 `DocumentService` 的边界：是否可以完全不暴露引擎对象；diff/操作转换是否稳定。
20. 表格编辑的公式重算、合并单元格、格式保留与外部修改检测。
21. 代码编辑：语法树/格式化工具是否作为可选验证器；大文件虚拟化。
22. 文档版本存储：全文快照 vs 操作日志 + 周期快照；1GB/万版本的空间与恢复时间。
23. 外部修改冲突：IDE/Office 同时打开时的锁文件、临时文件、保存策略和真实用户行为。
24. 多 Agent 编辑同一文档的冲突率与 Reviewer 成本；串行化对任务时延的影响。
25. 保存原子性：Windows 杀毒/同步盘对 temp+fsync+rename 的干扰；是否需目录 fsync 与备份副本。

---

## 14. 实现映射与能力盘点

> 以当前仓库（2026-11-15，333 项测试）为准。状态：✅ 已实现；🟡 后端/部分；🧪 设计/原型；⛔ 未实现。

### 14.1 架构与内核

| 能力 | 状态 | 代码/证据 |
|---|---|---|
| 五内核：Memory / AgentRuntime / MessageBus / Interaction / Verifier | ✅ | `src/core/`、`tests/architecture.test.mjs` |
| ToolGateway / PolicyEngine / EgressPolicy / 审计 | ✅ | `tool-gateway.js`、`policy-engine.js`、`audit-log.js` |
| 单写者 SQLite / 迁移 / WAL / 恢复 | ✅ | `db.js`、`project-store.js`、写入调度器 |
| Job / Lane / 背压 / 状态版本 | ✅ | `job-service.js`、`lane-scheduler.js`、`write-scheduler.js` |
| 同步 / 所有权 / 交接 / 局域网 | ✅ | `sync-*`、`ownership-service.js`、`handoff-envelope.js` |
| Workspace Document Model（M1 子集） | ✅ 核心 | `document-service.js`、迁移 31、`tests/document-core.test.mjs`；仅身份/版本/会话/快照/API |
| M3 EditService | ✅ 后端 | `edit-service.js`、迁移 33；Proposal 不可变、逐项审阅、工作副本、独立验证、Save API |
| DocumentService | ✅ M1+M2 | 打开/读取/版本/快照/关闭/改绑；文本保存、BOM/换行保留、撤销/重做、外部修改拒绝；M4 UI 已接 |
| M4 Editor UI | ✅ 文本范围 | `WorkspaceEditor`/`EditReviewPanel`；浏览器+Ollama 真实 smoke；Office/PDF/图片未接 |
| EditorAdapter | ⛔ | 未实现；当前文本路径直接由 `WorkspaceEditor` 调用 DocumentService |
| 编辑事务 / Diff / 版本 / 撤销 | ✅ 文本范围 | M3 事务 + M4 Diff/接受/验证/保存/编辑器撤销；版本恢复 UI 未实现 |

### 14.2 文件与预览

| 能力 | 状态 | 代码/证据 |
|---|---|---|
| 真实文件清单 / 状态 / Scope | ✅ | `file-discovery.js`、FILE-001/ROUTER 测试 |
| 直接读取 / 过期证据 / 目标绑定 | ✅ | `runtime.js`、`verifier.js` |
| Markdown/TXT/代码/CSV/TSV 预览 | ✅ | `renderer/src/pure.ts`、`App.tsx` |
| XLSX 转 CSV 预览 | ✅ 部分 | `xlsx.js`、`/api/file` |
| PDF 文本页预览 | ✅ 部分 | `indexer.js`、`/api/file` |
| DOCX/PPTX/图片/HTML/音视频预览 | ⛔ | 无解析/渲染 |
| AI 编辑事务 | ✅ M3/M4 | EditProposal/Review/Apply/Verify/Save API、部分接受、格式/证据验证、M4 Diff/审阅 UI |
| 文本编辑核心 | ✅ M2/M4 | 保存/撤销/重做/版本 + 编辑器 UI/快捷键/脏状态 |
| Office/PDF/图片编辑 | ⛔ | 无适配器 |
| 多标签 | ✅ | `openTabs` |
| 多文件并排 / 布局保存 / 面板缩放 | ⛔ | 当前单中央区 |

### 14.3 AI / 记忆 / Agent

| 能力 | 状态 | 代码/证据 |
|---|---|---|
| FTS5 / BM25 / CJK bigram 检索 | ✅ | `retrieval.js`、`indexer.js` |
| 可选 embedding | 🟡 | `embedding.js`；hash 默认；bge-m3 真实未验收 |
| 引用 / locator / quote / claim 核验 | ✅ | `citations.js`、`claims.js`、`verifier.js` |
| 未找到 / 来源失效 / Scope 语义 | ✅ | `runtime.js`、Router 测试 |
| 项目记忆 / 显式写入 / 去重 / 冲突 | ✅ | `memory-service.js`、UI 记忆面板 |
| 自动记忆提取 | ✅ | `memory-extraction.js`、测试 |
| Global Memory / 跨项目知识网络 | ⛔/🧪 | ADR-001；未实现 |
| 单 Agent / 流式 / 停止 / Trace | ✅ | `agent-runtime.js`、`runtime.js`、SSE |
| 文件意图 / 消歧 / 会话指代 | ✅ | `intent-router.js`、`pending-disambiguation.js` |
| 多 Agent 固定拓扑 | 🟡 后端 | `multi-agent.js`、`/api/agents/run`、无 UI |
| 通用任务规划器 | ⛔ | 无 |
| Agent tool-calling 循环 | ✅ 源码 / 🟡 验收 | `agent-tool-loop.js`、`agent-runtime.js`、Provider tool adapter；流式与任务级 Work Verification 未完成（2026-12-14 审计） |
| Task Workspace / Handoff / 任务接手 | ⛔ | 仅设计；见 `TASK_WORKSPACE_AND_HANDOFF_DESIGN.md` |
| Agent 编辑工具 | ✅ 源码 / 🟡 验收 | `document-tool-runtime.js`、`tool-catalog-document.js`；注册/权限/审批/验证已接通；Experience 注入未实现（2026-12-14 审计） |

### 14.4 任务 / 工具 / 扩展

| 能力 | 状态 | 代码/证据 |
|---|---|---|
| 索引任务 / 暂停 / 取消 / 恢复 | ✅ | index job、JobService、UI 抽屉 |
| 待办 / 提醒 / 通知 | ✅ | `todo-service.js`、UI |
| Job 验证后完成 | ✅ | `verifying`、verification |
| ToolGateway 读/写/网络能力 | ✅ 核心 | `file.read`/`file.write`/`net.fetch` |
| Tool Registry / JSON Schema | ✅ M5.1 Batch A | `tool-registry.js`/`tool-schema.js`；注册/版本/启用/完整性检查；无执行 |
| Tool Runtime（只读） | ✅ M5.2 Batch B | `tool-runtime.js`/`tool-handlers`；权限/scope/超时/取消/并发/审计/输出校验；六个只读工具 |
| Tool Runtime（写授权） | ✅ M5 C1 | `edit_review_acceptances`/`execution_approvals`/审批服务；Apply/Save Handler 未接 |
| Tool Runtime（写执行） | 🧪 M5 C2/C3 | 幂等/Unknown Recovery/TOCTOU/Apply/Save Handler；未实现 |
| 写文件审批令牌 | ✅ 后端 | 参数/身份/设备/有效期绑定；M5 接 Tool Runtime 执行入口 |
| 文件编辑 Diff/快照/撤销 | ✅ 文本范围 | `DocumentService`/`EditService`/`WorkspaceEditor`；`file.write` 不用于 Agent |
| Docking HTTP/Agent | ✅ | `docking-service.js`、UI |
| MCP / A2A | ⛔ | v0.1 不做 |
| 插件运行时 / 市场 | 🧪 | `plugin-manifest.js` 仅校验 |

### 14.5 安全 / 同步 / 发布

| 能力 | 状态 | 代码/证据 |
|---|---|---|
| 路径沙箱 / symlink 拒绝 | ✅ | ToolGateway、SEC-04 |
| 注入检测 / 污点 / untrusted-content | ✅ | `injection.js`、provenance |
| 审批 / 所有权 fencing / Kill switch | ✅ | `tool-gateway.js`、ownership |
| 备份 / 恢复 / 迁移回滚 | ✅ | `backup-service.js`、测试 |
| 跨设备同步 / 交接 / LAN | ✅ | sync/handoff，测试 |
| NSIS 更新 / 回滚 / 卸载 | ✅ 本机 | `B3_NSIS_E2E_REPORT.md` |
| 干净 Windows / 跨机器信任 | ⬜ BLOCKED | B1/B4 |
| 文档版本备份/恢复 | ⛔ | 随文档模型 |

### 14.6 设计目标与未实现清单

**文本编辑闭环（M1–M4）已实现：** 编辑器 UI/buffer/保存、DocumentService/Ref/Session/Version、M3 提案/审阅/Apply/Verify/Save、版本/撤销、外部修改后端拒写、真实浏览器+Ollama smoke。

**已实现（M5）：**

- M5.1 Batch A：`tool-registry.js` / `tool-schema.js`；ToolDefinition、最小 JSON Schema、注册/版本/启用、handler 绑定、完整性检查、未知工具拒绝；不执行 handler。
- M5.2 Batch B：`tool-runtime.js` + 六个只读 Handler；ToolContext、权限/scope、超时/取消、并发、结果标准化、审计。
- M5 C1：`edit_review_acceptances` / `execution_approvals`、ReviewAcceptanceService、ExecutionApprovalService、宿主身份、一次性 token 消费。

**已设计、未实现（M5 C2–C4 / M5.3）：**

- Apply/Save Handler、幂等、Unknown Recovery、文件身份/TOCTOU 写入、多文件 PARTIAL。
- Agent tool-calling 循环、文档工具真实迁移任务。
- M5-05/10/11/15/16/18～24 的部分或全部真实执行证据。

**仍未实现：**

- 外部修改冲突选择/合并 UI、版本比较/恢复 UI、多文件并排、面板缩放、完整布局持久化。
- Office/PDF/图片编辑适配器。
- Task Workspace/Handoff/TaskWorkspaceService；M5 只预留 taskId/workPackageId。
- Agent Operator 多 Agent 编辑任务、Electron 窗口级发布门禁自动化。

**不得宣称已实现：** Office/PDF 编辑、Agent 自由 shell/网络/文件写、无审批批量保存、MCP、插件市场、跨项目全局记忆、Task Workspace。

---

## 15. 迁移与实施顺序

1. ✅ **契约与数据模型**：DocumentService/EditProposal/Version 表已落地；EditorAdapter 仍是接口设计。
2. ✅ **文本编辑闭环**：TXT/Markdown/JSON/XML/CSV/代码；打开/编辑/保存/撤销/版本/外部修改拒绝。
3. ✅ **AI 编辑闭环**：选区→提案→校验→diff→逐项接受→apply→verify→save。
4. ✅ **M5.1 Tool Registry**：定义/schema/版本/启用/完整性检查已落地；✅ **M5.2 只读 Runtime**：权限/scope/超时/取消/并发/结果核验已落地；✅ **C1 双授权**：Acceptance/Approval 服务与 Schema 已落地；⛔ 写 Handler/恢复/多文件与 tool-calling 待做。
5. ⛔ **任务/多 Agent 接入**：编辑任务入 Job；Operator/Reviewer 接提案；保存门禁。
6. ⛔ **Office/PDF/图片适配器**：先预览/注释，后编辑；许可证与离线验证。
7. ⬜ **真实环境验收**：干净机器、跨机器、崩溃/并发/大文件；现有 333 项测试不回归。

新增能力不得绕过：DocumentService（文件写）、ToolGateway（副作用）、Verifier（完成门禁）、JobScheduler（后台任务）、Memory 候选（长期结论）、Sync/Handoff（跨设备）。
