# Task Workspace & Handoff System 设计

> 版本：v0.1 设计稿 · 2026-11-15  
> 状态：**⛔ 设计，未实现**。本轮只补技术设计，不进入 Task Workspace 编码。  
> 归属：六大系统中「任务中心」与「多 Agent 协作」之间的基础设施。  
> 关联：`docs/PRODUCT_VISION.md`、`docs/PRD.md`、`docs/TECH_DESIGN.md`、`docs/KERNEL_ARCHITECTURE_V1.4.md`、`docs/ACCEPTANCE_TESTS.md`

---

## 1. 结论

**Task Workspace（任务工作空间）不是 Agent 的私有上下文，也不是单纯日志目录，而是任务的公共事实来源。**

它让复杂任务具备：

- 可持久化：关闭应用、重启、隔天继续；
- 可查看：用户能看见计划、问题、决策、进度、证据和结果；
- 可编辑：用户可以直接修正计划、回答问题、添加决策；
- 可移交：Agent 之间交接的是工作包、证据、未解决问题和版本，而不是聊天记录；
- 可验证：结论必须能追溯到证据和源文件版本。

一句话：

> **Agent 交接的是工作，不是对话。**

本设计与现有 Kernel First 的分工：

| 组件 | 负责 |
|---|---|
| Agent Runtime | 执行工作包、调用工具、产生结论 |
| Task Orchestrator | 调度任务、分配工作包、处理依赖与恢复 |
| **Task Workspace** | 持久化任务上下文、过程文档、工作成果和版本 |
| Handoff Protocol | 定义 Agent 之间/人机之间的工作交接包 |
| Verifier | 独立验证结论、文件修改与交付物 |
| DocumentService | 文档打开、版本、保存、撤销（M1/M2 已实现核心，编辑器 UI 未实现） |

**不要把 Task Workspace 和 Agent Runtime 合并。**  
Runtime 可以替换，Task Workspace 是任务事实的持久层。

---

## 2. 非目标

- 不是通用项目文件同步；任务工作空间只保存当前任务的过程与成果。
- 不是 Agent 聊天记录仓库；MessageBus/run messages 仍由执行层保存。
- 不是 Memory：长期结论仍走 Memory 候选与批准流程。
- 不是最终交付目录：最终文件仍保存在用户项目路径；任务工作空间保存引用、摘要、版本和产物。
- v0.1 不实现实时多人共编。
- 不把 Markdown 作为唯一状态源；数据库负责状态正确性。

---

## 3. 核心关系

```text
Task
  ├── TaskWorkspace（持久化任务事实）
  │     ├── PLAN.md
  │     ├── QUESTIONS.md
  │     ├── DECISIONS.md
  │     ├── PROGRESS.md
  │     ├── EVIDENCE.md
  │     ├── RESULT.md
  │     ├── handoffs/
  │     ├── artifacts/
  │     └── attachments/
  ├── WorkPackage[]
  │     ├── 负责人 / Agent
  │     ├── 依赖 / 输入 / 输出
  │     └── 状态
  ├── Handoff[]
  └── TaskEvent[]
```

### 3.1 三层状态

不要把 Task、WorkPackage、Agent 状态混成一张表：

| 层 | 状态 |
|---|---|
| Task | `draft` / `clarifying` / `planned` / `running` / `blocked` / `completed` / `failed` / `cancelled` |
| WorkPackage | `pending` / `assigned` / `running` / `review` / `completed` / `failed` / `blocked` / `cancelled` |
| Agent | `idle` / `working` / `waiting` / `handoff` / `error` |
| Job（执行层，已有） | `pending` / `running` / `paused` / `done` / `failed` / `cancelled` / `interrupted` |

映射原则：

- Task 是用户可理解的工作单元；Job 是具体执行单元；一个 Task 可包含多个 Job。
- WorkPackage 是 Task 内可独立委派的工作片段；一个 WorkPackage 可关联一个或多个 Job。
- Agent 状态是运行时状态，不是持久事实；重启后由 Task/WorkPackage 状态重建。
- Task 可以 `running`，同时某个 WorkPackage `blocked`，另一个 Agent 仍继续工作。

---

## 4. Task Workspace 目录

每个任务一个独立目录，默认位于项目 `.startnight/tasks/<taskId>/`：

```text
.startnight/
└── tasks/
    └── task-001/
        ├── task.json
        ├── PLAN.md
        ├── QUESTIONS.md
        ├── DECISIONS.md
        ├── PROGRESS.md
        ├── EVIDENCE.md
        ├── RESULT.md
        ├── handoffs/
        │   ├── handoff-001.md
        │   └── handoff-002.md
        ├── artifacts/
        │   ├── architecture-analysis.md
        │   └── improvement-proposal.md
        └── attachments/
```

### 4.1 task.json

机器可读清单；数据库为主，task.json 是可携带/可导出的快照：

```json
{
  "schemaVersion": 1,
  "taskId": "task-001",
  "projectId": "…",
  "title": "StartNight 架构分析",
  "goal": "找出架构问题并提出改进方案",
  "status": "running",
  "createdBy": "user",
  "owner": "user",
  "createdAt": 0,
  "updatedAt": 0,
  "workspaceVersion": 4,
  "documents": {
    "PLAN.md": { "version": 3, "hash": "…" },
    "QUESTIONS.md": { "version": 2, "hash": "…" }
  }
}
```

### 4.2 过程文件职责

| 文件 | 性质 | 谁维护 | 是否可直接编辑 |
|---|---|---|---|
| `PLAN.md` | 目标、约束、计划、工作包 | Supervisor / 用户 | 是；编辑产生新版本 |
| `QUESTIONS.md` | 待澄清/已解决/已拒绝的问题 | Agent / 用户 | 是；编辑产生新版本 |
| `DECISIONS.md` | 决策记录、理由、替代方案 | Agent / 用户 | 是；高影响决策需确认 |
| `PROGRESS.md` | 执行进度、阻塞、重试 | 系统自动维护，用户可批注 | 批注需保留系统段 |
| `EVIDENCE.md` | 结论到证据/文件版本的索引 | 执行 Agent / Reviewer | 是；证据引用必须可解析 |
| `RESULT.md` | 最终交付摘要、验证结论 | Supervisor | 是；最终发布前需验证 |
| `artifacts/` | 实际工作成果（报告、补丁、提案） | 对应 Agent / 用户 | 是 |
| `handoffs/` | 标准交接投影（只读） | Handoff Protocol | **不直接编辑**；退回/新交接生成新文件 |
| `attachments/` | 任务附件 | 用户 / Agent | 是，受大小/类型限制 |

### 4.3 Markdown 约定

每个过程文件使用 YAML front matter：

```markdown
---
schemaVersion: 1
taskId: task-001
docKind: plan
version: 3
updatedAt: 2026-11-15T10:00:00Z
updatedBy: user
contentHash: ...
---

# 计划

## 目标
...

## 约束
...

## 工作包
| ID | 工作包 | 负责人 | 依赖 | 状态 |
...
```

要求：

- 文件头字段由 TaskWorkspaceService 维护；用户编辑正文后，服务重新计算版本和 hash。
- 结构化区块（工作包表、问题表）使用稳定 ID；解析失败时保留文件但标记 `INVALID_STRUCTURE`，不静默丢内容。
- PROGRESS 的系统自动段用 `<!-- system:start -->` / `<!-- system:end -->` 标记；用户批注放在系统段外。
- 不允许把密钥、Provider Key、个人敏感数据写入工作空间；写入前脱敏/拒绝。
- 文件必须位于任务目录内；拒绝 symlink/路径逃逸。

---

## 5. 数据库与 Markdown 的分工

**数据库负责保证状态正确，过程文件负责让人和 Agent 理解工作。**

| 事实 | 权威来源 |
|---|---|
| Task / WorkPackage 状态 | DB |
| 任务事件、状态迁移、时间 | DB |
| Handoff 包、接受/退回 | DB |
| 文件版本、hash、父子关系 | DB |
| 过程文档正文 | 文件 + 版本快照（DB 存 hash/版本元数据） |
| 用户可编辑的计划/问题/决策 | 文件为内容源，DB 保存版本与结构索引 |
| Agent 运行日志、消息 | 现有 Run/MessageBus，不复制到 Task Workspace |

### 5.1 同步规则

1. 系统写 Markdown：先写版本快照与 DB 记录，再原子写文件；失败不改变 DB 状态。
2. 用户/外部编辑 Markdown：watcher 检测 hash 变化 → 创建新文件版本 → 解析结构 → 写 `task_events` → 标记受影响工作包 `stale/blocked`。
3. 解析失败：文件保留新版本，任务进入 `blocked` 或 `INVALID_STRUCTURE`；不静默覆盖用户编辑。
4. 同一文件并发编辑：乐观版本校验 + 单任务写锁；冲突显示 diff，不最后保存覆盖。
5. 导出/导入：`task.json` + Markdown + artifacts + handoff 投影；导入时重建 DB 记录并校验 hash/版本。

---

## 6. 数据模型

以下表为设计，尚未创建。表名/字段需在 M6 前置迁移中评审。

```sql
CREATE TABLE tasks (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL,
  title             TEXT NOT NULL,
  goal              TEXT NOT NULL,
  status            TEXT NOT NULL,        -- draft|clarifying|planned|running|blocked|completed|failed|cancelled
  owner             TEXT,                 -- user / agent id
  created_by        TEXT NOT NULL,
  workspace_version INTEGER NOT NULL DEFAULT 1,
  plan_version      INTEGER NOT NULL DEFAULT 0,
  priority          INTEGER NOT NULL DEFAULT 1,
  due_at            INTEGER,
  parent_task_id    TEXT,
  task_dir          TEXT NOT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  completed_at      INTEGER
);

CREATE TABLE task_work_packages (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  description     TEXT,
  status          TEXT NOT NULL,          -- pending|assigned|running|review|completed|failed|blocked|cancelled
  assignee        TEXT,
  deps            TEXT,                   -- JSON: work package ids
  input_refs      TEXT,                   -- JSON
  artifact_refs   TEXT,                   -- JSON
  evidence_refs   TEXT,                   -- JSON
  stale           INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  completed_at    INTEGER
);

CREATE TABLE task_workspace_documents (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,          -- plan|questions|decisions|progress|evidence|result|artifact|handoff
  rel_path        TEXT NOT NULL,
  current_version INTEGER NOT NULL DEFAULT 0,
  current_hash    TEXT,
  updated_by      TEXT,
  updated_at      INTEGER NOT NULL,
  UNIQUE(task_id, rel_path)
);

CREATE TABLE task_workspace_versions (
  id              TEXT PRIMARY KEY,
  document_id     TEXT NOT NULL REFERENCES task_workspace_documents(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  content_hash    TEXT NOT NULL,
  snapshot_path   TEXT NOT NULL,
  source          TEXT NOT NULL,          -- system|user|agent|external
  actor           TEXT,
  created_at      INTEGER NOT NULL,
  UNIQUE(document_id, version)
);

CREATE TABLE task_questions (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  question        TEXT NOT NULL,
  status          TEXT NOT NULL,          -- open|resolved|rejected|deferred
  asked_by        TEXT NOT NULL,
  resolved_by     TEXT,
  answer          TEXT,
  refs            TEXT,                   -- JSON
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE task_decisions (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  decision        TEXT NOT NULL,
  rationale       TEXT,
  status          TEXT NOT NULL,          -- proposed|accepted|superseded|rejected
  decided_by      TEXT,
  refs            TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE task_events (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  work_package_id TEXT,
  seq             INTEGER NOT NULL,
  type            TEXT NOT NULL,          -- created|planned|assigned|started|progress|question|decision|handoff|blocked|verified|completed|failed|user_edit
  actor           TEXT,
  payload         TEXT NOT NULL,          -- JSON
  created_at      INTEGER NOT NULL,
  UNIQUE(task_id, seq)
);

CREATE TABLE task_handoffs (
  id                TEXT PRIMARY KEY,
  task_id           TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  work_package_id   TEXT REFERENCES task_work_packages(id),
  from_agent        TEXT NOT NULL,
  to_agent          TEXT NOT NULL,
  status            TEXT NOT NULL,        -- proposed|delivered|accepted|rejected|returned|superseded|expired
  summary           TEXT NOT NULL,
  conclusions       TEXT NOT NULL,        -- JSON
  evidence_refs     TEXT NOT NULL,        -- JSON
  artifact_refs     TEXT NOT NULL,        -- JSON
  unresolved_questions TEXT NOT NULL,     -- JSON
  risks             TEXT,
  next_actions      TEXT NOT NULL,        -- JSON
  constraints       TEXT,
  source_versions   TEXT NOT NULL,        -- JSON
  package_hash      TEXT NOT NULL,
  rejection_reason  TEXT,
  created_at        INTEGER NOT NULL,
  delivered_at      INTEGER,
  accepted_at       INTEGER
);

CREATE TABLE task_handoff_events (
  id          TEXT PRIMARY KEY,
  handoff_id  TEXT NOT NULL REFERENCES task_handoffs(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  type        TEXT NOT NULL,              -- created|delivered|accepted|rejected|returned|superseded|expired
  actor       TEXT,
  payload     TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE(handoff_id, seq)
);

CREATE TABLE task_agent_sessions (
  id              TEXT PRIMARY KEY,
  task_id         TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  work_package_id TEXT,
  agent_id        TEXT NOT NULL,
  role            TEXT,
  state           TEXT NOT NULL,          -- idle|working|waiting|handoff|error
  started_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  ended_at        INTEGER
);
```

索引：

- `tasks(project_id, status, updated_at)`
- `task_work_packages(task_id, status)`
- `task_events(task_id, seq)`
- `task_handoffs(task_id, status, created_at)`
- `task_workspace_documents(task_id, rel_path)`

### 6.1 与现有表的关系

- 不复制 `jobs`：Task/WorkPackage 可关联 `jobs.id`；任务取消/暂停通过 Orchestrator 调 JobScheduler。
- 不复制 `agent_runs`：Task 事件可引用 `run_id`，但不把全部消息搬进工作空间。
- 不复制 DocumentService：`source_versions` 引用 `document_versions`，任务工作空间只保存引用。
- 不复制 Memory：任务中的长期结论仍走 Memory 候选。

---

## 7. 服务边界

```text
TaskOrchestrator
  → TaskWorkspaceService（事实/文件/版本/事件）
  → HandoffService（交接包/接受/退回）
  → JobScheduler（执行）
  → AgentRuntime（工作包执行）
  → Verifier（验证）
```

### 7.1 TaskWorkspaceService

职责：

- `createTask` / `loadTask` / `listTasks` / `archiveTask`
- 创建任务目录、默认过程文件、task.json
- 读取/写入 Markdown 文档，版本化、hash、快照
- 解析 PLAN/QUESTIONS/DECISIONS/EVIDENCE/RESULT 的结构化区块
- 接收用户编辑：新版本、事件、stale 标记
- 生成任务摘要（给 UI/接手 Agent）
- 导出/导入任务工作空间

不负责：

- 调度 Agent、执行工作包、调用模型/工具。
- 直接修改用户项目文件（必须经 DocumentService）。
- 判断结论真实性（Verifier）。

### 7.2 TaskOrchestrator

职责：

- 任务生命周期与状态机；
- 工作包拆分/依赖/分配；
- 调用 AgentRuntime 执行；处理超时/失败/重试/取消；
- 维护 Task/WorkPackage 状态，不直接改 Markdown 正文；
- 在用户修改 PLAN 后重新评估依赖、标记 stale、重新调度。

### 7.3 HandoffService

职责：

- 创建标准化交接包；
- 校验 evidence/artifact/version 引用可解析；
- 交付给目标 Agent 的 Context Packet；
- 接受/退回/拒绝/过期/替代；
- 写 DB + `handoffs/*.md` 只读投影；
- 重复 accept 幂等；交接不继承审批令牌。

### 7.4 AgentRuntime

只接收 `TaskContextPacket`，不接收完整聊天历史：

- 任务目标/约束；
- 自己负责的工作包；
- 依赖工作包的 handoff 摘要、结论、证据、未解决问题；
- 相关 DocumentRef/版本/选区；
- 决策/问题/约束；
- 可用工具与能力令牌；
- 验收标准。

执行完成后只能：

- 产生结论/证据/artifact；
- 产生 handoff 包；
- 请求澄清；
- 提交修改提案给 DocumentService；
- 交给 Verifier。

不能直接写 Task Workspace DB、Markdown 状态或用户文件。

### 7.5 Verifier

- 独立验证结论/证据/文件修改；
- 验证 handoff 的 source_versions 是否仍当前；
- 验证 artifact 可打开/hash 一致；
- 验证完成门禁；没有证据不能 `completed`。

---

## 8. Handoff Protocol

### 8.1 交接包

```json
{
  "handoffId": "handoff-001",
  "taskId": "task-001",
  "workPackageId": "wp-runtime-analysis",
  "fromAgent": "researcher-a",
  "toAgent": "reviewer",
  "status": "delivered",
  "summary": "完成 Runtime 架构分析",
  "conclusions": [
    { "id": "c1", "text": "…", "confidence": "high", "evidenceRefs": ["ev-1"] }
  ],
  "evidenceRefs": ["ev-1", "ev-2"],
  "artifactRefs": ["artifacts/runtime-analysis.md"],
  "unresolvedQuestions": ["q-3"],
  "risks": ["…"],
  "nextActions": ["验证结论 c1 与代码一致"],
  "constraints": ["不得修改 src/core", "只读分析"],
  "sourceVersions": [
    { "path": "src/core/runtime.js", "documentId": "doc_…", "versionId": "v_…", "contentHash": "…" }
  ],
  "createdAt": 0
}
```

关键字段：

- **evidenceRefs**：结论必须有证据；引用必须可解析。
- **unresolvedQuestions**：不能把不确定性包装成确定性。
- **sourceVersions**：分析基于哪些文件版本；文件变化后交接标记 stale。
- **constraints**：不得把权限/边界丢失在传递中。
- **handoffId/taskId/workPackageId**：责任边界与幂等键。

### 8.2 状态机

```text
proposed → delivered → accepted
                    ├→ returned → superseded（新交接）
                    ├→ rejected
                    └→ expired
```

规则：

- `proposed`：发送方创建，尚未交付。
- `delivered`：接收方可见；仍未开始工作。
- `accepted`：接收方确认责任，WorkPackage 变 `running/assigned`。
- `returned/rejected`：必须带原因；WorkPackage 回到 `pending/blocked`。
- `expired`：sourceVersions 过期或超时。
- 重复 `accept` 幂等；重复 `deliver` 不重复通知。
- 交接不继承审批令牌/能力；接收方必须重新获得自己的能力。
- 发送方不能单方面把 `delivered` 改成 `accepted`。

### 8.3 接受前校验

1. task/work package 是否匹配。
2. sourceVersions 是否与当前 DocumentService 版本一致。
3. evidenceRefs 是否可解析。
4. artifactRefs 是否存在且 hash 匹配。
5. unresolvedQuestions 是否属于本任务且状态合理。
6. 接收方是否有该工作包能力。
7. 是否已有 accepted handoff 占用同一 work package。

失败不得静默接受；返回明确错误/退回原因。

---

## 9. Agent Context Packet

```ts
interface TaskContextPacket {
  task: { id; title; goal; status; constraints };
  plan: { version; workPackages };
  workPackage: { id; name; inputs; outputs; acceptance };
  priorHandoffs: HandoffSummary[];
  evidence: EvidenceRef[];
  unresolvedQuestions: Question[];
  decisions: Decision[];
  artifacts: ArtifactRef[];
  sourceDocuments: Array<{ documentId; path; versionId; contentHash; selection? }>;
  capabilities: CapabilityToken[];
  instructions: { canDelegate; canWrite; canAsk; deadline };
}
```

默认不包含：

- 其他 Agent 的完整聊天；
- 与工作包无关的文件；
- 历史 Agent 的思维链；
- 未授权项目的记忆/证据；
- 任何审批令牌。

这样新 Agent 接手时能继续工作，而不必重读整个聊天。

---

## 10. 用户直接介入

### 10.1 编辑 PLAN.md

1. 用户打开 PLAN.md 修改工作包/顺序。
2. watcher 检测 hash/mtime 变化 → TaskWorkspaceService 创建新版本。
3. 解析结构化区块；生成 `task_events: user_edit`。
4. 比较新旧工作包：新增/删除/修改依赖 → 标记受影响 WorkPackage `stale`。
5. 通知 Orchestrator/相关 Agent；重新评估计划；必要时重新委派。
6. UI 显示计划新版本、受影响工作包和需要确认的变更。

### 10.2 编辑 QUESTIONS/DECISIONS

- 用户回答问题 → question `resolved`，写事件；等待该问题的 WorkPackage 可继续。
- 用户修改决策 → 新版本；受影响工作包 `stale`；依赖该决策的结论需要复核。
- 高风险决策（权限、数据删除、外部支付）不能由 Agent 自行改；必须用户确认。

### 10.3 Reviewer 退回

Reviewer 可在 WORKSPACE 中新增问题/退回原因：

- 产生 `task_handoffs` returned 包；
- 原 WorkPackage 回到 `pending/blocked`；
- 不删除原结论/证据，保留历史；
- Researcher 重新接手时收到 returned handoff + unresolved questions。

### 10.4 编辑边界

- `PROGRESS.md` 系统段自动维护；用户批注写入用户段。
- `handoffs/*.md` 只读投影；用户不能直接改交接包，只能通过 accept/return/reject 或创建新 handoff。
- `task.json` 由系统写；用户手动编辑需通过导入/修复流程，不能静默覆盖 DB。
- 任务目录只允许项目内路径；不进入索引/同步/导出默认范围，需显式导出。

---

## 11. 任务恢复与重新接手

**任务可以被重新接手**：用户可以继续原 Agent、换 Agent 或自己接手；新接手者读取 Task Workspace 与最新 handoff 继续工作。

### 11.1 摘要

任务卡片显示：

- 标题、目标、状态、进度；
- 已完成/进行中/阻塞/未开始的工作包；
- 当前交接包和接收方；
- 未解决问题数量；
- 证据/artifacts 数量；
- 最近更新时间和接手人；
- 计划版本、源文件版本。

### 11.2 接手流程

1. 用户/新 Agent 打开任务，读取 `TaskContextPacket`。
2. 校验当前版本/证据/未完成工作包。
3. 选择：
   - 继续原 Agent；
   - 换 Agent：创建新 handoff（from old → new）；
   - 用户自己接手：owner=user，Agent 停止。
4. 任务所有权/租约：复用 OwnershipService 的 lease/fencing；旧 Agent 不能继续写。
5. 接手者确认计划/问题/交接包后才进入 `running`。
6. 旧 Agent 的运行状态、未完成 Job、审批令牌按规则取消/失效；不可逆副作用记录为事实。

### 11.3 恢复规则

- 崩溃/重启：Task/WorkPackage/Handoff 从 DB 恢复；Agent 状态标 `idle`/`error`；未完成 Job 按现有 Job 恢复策略。
- 源文件变化：相关 handoff `stale`；接手者必须重新验证或生成新证据。
- 任务目录/文件缺失：进入 `RECOVERY_REQUIRED`，保留 DB/日志，不伪造完成。

---

## 12. 权限与安全

| 风险 | 控制 |
|---|---|
| Agent 越权写过程文件 | TaskWorkspaceService 唯一写入口；能力令牌 + 审批 |
| 交接包伪造 | 包 hash、签名/来源、DB 事件；接收方校验 |
| 旧 Agent 继续写 | ownership lease + fencing；接手后旧 token 失效 |
| 证据/版本过期 | sourceVersions 校验；stale 标记；禁止静默接受 |
| 任务目录路径逃逸 | realpath + symlink 拒绝 + 只允许 `.startnight/tasks/<id>` |
| 敏感信息进入工作空间 | 脱敏/拒绝；L3 零出站；导出前检查 |
| Markdown 注入 | 作为数据渲染/解析；不执行 HTML/脚本；不把内容当指令 |
| 用户误覆盖 | 版本化、diff、冲突提示、备份 |
| Agent 日志泄露 | 任务工作空间不复制完整聊天；只保存摘要/引用 |

Task Workspace 默认不参与项目索引；导出/同步必须显式选择。任务工作空间中的外部内容 authority=data。

---

## 13. UI 设计

任务工作空间作为独立视图：

```text
┌─────────────────────────────────────────────────────────────┐
│ Task: StartNight 架构分析        status: running  60%       │
├──────────────┬───────────────────────────┬──────────────────┤
│ 文件/工作包   │ PLAN / QUESTIONS / DECISIONS│ 任务详情         │
│ 过程文件树    │ PROGRESS / EVIDENCE / RESULT│ 接手/暂停/取消   │
│              │ handoffs / artifacts        │ 当前交接         │
├──────────────┴───────────────────────────┴──────────────────┤
│ 事件时间线 · Agent 状态 · 验证结果 · 未解决问题               │
└─────────────────────────────────────────────────────────────┘
```

M4 最小 UI：

- 任务卡片/列表/接手；
- 过程文件只读 + Markdown 编辑；
- 工作包状态、依赖、负责人；
- 当前 handoff、未解决问题；
- 证据/artifacts 打开；
- 用户编辑 PLAN/QUESTIONS/DECISIONS；
- 不要求拖拽编排、完整甘特图、实时协作。

---

## 14. 分阶段实施（不改变 M3 主线）

> **编号澄清：** 下表的 M3/M4/M5/M6 是 Task Workspace 自身分期，不是“新 v0.1 文档 M1–M4”，也不是 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` 的 M5 Tool Runtime。实际推进顺序：M1–M4 文本编辑已冻结 → M5 Tool Runtime（设计，下一步）→ Task Workspace 重新基线；不得把本表 M5 当作已排期或已实现。

| 阶段 | 内容 | 与当前路线关系 |
|---|---|---|
| **M3 当前** | EditProposal/Review/Apply/Verify/Save 后端已实现，`taskId`/`workPackageId` 已预留；不实现完整 Task Workspace | AI 编辑事务后端完成 |
| **M4** | Task Workspace UI：过程文件查看/编辑、工作包、交接摘要、接手入口 | 与编辑器 UI 同期 |
| **M5** | Agent 工具自动产生 task events、标准 Handoff 包；Orchestrator 接入工作包 | Agent 执行闭环 |
| **M6** | TaskWorkspaceService、恢复、跨 Agent 委派、任务导出/导入、完整 Orchestrator | 任务系统完整化 |

明确：

- M3 后端已完成（`edit-service.js`），EditProposal 已预留 `taskId`/`workPackageId`；Task Workspace 本身仍未实现。
- 不在 M3 建完整 Task Workspace 表/服务，除非数据结构已验证。
- M4 先做只读+基础编辑；M5/M6 再做自动事件和完整编排。

---

## 15. 验收用例

| ID | 用例 | 验收标准 | 阶段 |
|---|---|---|---|
| TW-01 | 创建任务 | 生成 task.json/PLAN/PROGRESS 等；DB 与目录一致；路径在 `.startnight/tasks` | M6 |
| TW-02 | 计划版本 | 用户/Agent 修改 PLAN 生成新版本、hash、事件；旧版本可恢复 | M4/M6 |
| TW-03 | 工作包状态 | 三层状态分离；Task running + WorkPackage blocked 可共存 | M6 |
| TW-04 | 交接包完整 | 缺 evidenceRefs/unresolvedQuestions/sourceVersions 拒绝 | M5 |
| TW-05 | 交接接受 | delivered→accepted 幂等；重复 accept 不重复执行 | M5 |
| TW-06 | 交接退回 | 缺证据/版本过期可退回，带原因；工作包回 pending/blocked | M5 |
| TW-07 | 版本过期 | sourceVersions 与当前 DocumentService 不一致 → stale/拒绝 | M5 |
| TW-08 | 上下文包 | 新 Agent 只收到任务/工作包/证据/问题/决策，不含完整聊天 | M5 |
| TW-09 | 用户改计划 | 计划新版本 + 事件 + 受影响工作包 stale + 重新调度 | M4/M6 |
| TW-10 | 用户回答问题 | QUESTION resolved；等待工作包恢复 | M4/M6 |
| TW-11 | Reviewer 退回 | 退回包 + 问题保留；不删除原结论/证据 | M5 |
| TW-12 | 任务接手 | 新 Agent/用户接手；旧 Agent lease 失效；从工作空间继续 | M6 |
| TW-13 | 崩溃恢复 | 重启后 Task/WorkPackage/Handoff 恢复；无伪造完成 | M6 |
| TW-14 | 源文件变化 | 交接 stale；接手者重新验证；旧结论不冒充最新 | M5 |
| TW-15 | 过程文件安全 | 路径逃逸/symlink 拒绝；敏感信息不写入；Markdown 不执行脚本 | M4 |
| TW-16 | 导出/导入 | task.json + MD + artifacts 导出；导入校验 hash/版本 | M6 |
| TW-17 | handoff 投影一致 | `handoffs/*.md` 与 DB 包一致；直接编辑被拒或产生新包 | M5 |
| TW-18 | 任务隔离 | 不同项目/任务证据/记忆不串用；L3 零出站 | M6 |
| TW-19 | 暂停/取消 | 暂停/取消工作包不影响其他并行包；不可逆副作用记录 | M6 |
| TW-20 | 证据/artifact 验证 | 引用可解析；hash 一致；缺失/漂移明确失败 | M5 |

---

## 16. 风险与开放问题

1. Markdown 结构化解析与用户自由编辑的冲突：需要稳定的 ID/区块约定，解析失败不覆盖。
2. 任务工作空间与 git/用户目录的关系：`.startnight/tasks` 是否纳入备份/同步？默认只导出，不默认同步。
3. Handoff 包是否签名？跨设备/多人协作时需要；单机可先用 DB 事件 + hash。
4. 旧 Agent 的未完成 Job/审批令牌如何处理：取消、失效、记录副作用，不假装无发生。
5. 任务工作空间大小：artifacts/attachments 上限、清理与归档策略。
6. 用户直接编辑 `PROGRESS.md` 与系统自动段的冲突。
7. 任务与现有 `jobs`/`agent_runs` 的恢复顺序和状态权威。
8. 任务工作空间是否应作为 DocumentService 的一部分（当前决定：独立服务，引用 DocumentService 版本）。
9. 任务接管的所有权与 fencing 细节：复用 OwnershipService，还是任务专用 lease。
10. 多任务共享同一文件时的版本冲突：Task Workspace 必须引用 DocumentVersion，不能复制结论为最新。

---

## 17. 当前状态

- 本文件：**设计，未实现**。
- 当前 M1 Document Core / M2 文本保存核心已实现，可作为任务 artifacts/sourceVersions 的文档版本基础。
- M3 已实现 EditProposal/Review/Apply/Verify/Save 后端；Task Workspace/Handoff/接手仍未实现。
- Task Workspace 服务、表、UI、Handoff 均未创建；不得在发布说明中宣称可用。
- 下一步：M4 编辑器 UI；M5/M6 再接 Task Workspace 与 Handoff。

---

## 18. 一句话

> **任务工作空间保存的是工作的公共事实：计划、问题、决策、进度、证据、交接和成果；Agent 交接的是工作，不是聊天记录。**
