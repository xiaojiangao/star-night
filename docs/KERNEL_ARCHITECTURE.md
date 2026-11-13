# StartNight 架构内核设计（Kernel First）

> **最新版本 v1.4**：[`KERNEL_ARCHITECTURE_V1.4.md`](./KERNEL_ARCHITECTURE_V1.4.md)。
> v1.1 / v1.2 / v1.3 见 [`KERNEL_ARCHITECTURE_V1.1.md`](./KERNEL_ARCHITECTURE_V1.1.md) /
> [`KERNEL_ARCHITECTURE_V1.2.md`](./KERNEL_ARCHITECTURE_V1.2.md) /
> [`KERNEL_ARCHITECTURE_V1.3.md`](./KERNEL_ARCHITECTURE_V1.3.md)。
> v1.3 补所有权权威、执行对账、ExecutionView、指令权限、M0-A 最小安全边界，并将「对接」正式定义为 Docking Protocol；
> v1.4 只预留多人协作与通讯中枢，不改变实现基线。**实现前以 v1.3 为准**；本文保留为 v1.0 历史版本。
>
> 目的：把「架子先行」从一句方向，落成可评审、可实现、可验收的契约。
>
> 状态：**设计文档，尚未实现**。当前仓库只有文档与静态原型。
>
> 关联：`PRD.md` §1.4 / §6 / §8，`TECH_DESIGN.md` §2.2 / §6 / §7，`ACCEPTANCE_TESTS.md` §2.0。

---

## 1. 结论

1. **功能可以后加，内核不能后补。**
2. 架子不是五个功能模块，而是**五组稳定契约 + 两条横切骨架 + 一条穿透它们的垂直切片**。
3. 五个内核：**记忆、Agent 运行时、消息总线、交互、验证**；**调度**与**同步**是两条横切骨架。
4. **多 Agent 要早设计，但不要早开放**：M0 做多 Agent-ready 的运行时，M2 才挂 Supervisor + 专家拓扑。
5. **同步要从 M0 的写入路径埋点**：所有可同步写入同事务产生 op；M2 才开放同步文件夹传输。
6. 预览、待办、提醒、导出、MCP、自进化都是**插件**，只能通过内核契约接入。

**M0 的唯一目标**：

```
打开文件 → 提问 → 组装上下文 → 单 Agent 执行
        → 带引用回答 → 独立验证 → done / partial
        → 全程 trace 可回放
```

这条路径跑不通，其他功能都不算开始。

---

## 2. 架构总览

```
┌─────────────────────────────────────────────────────────────┐
│ Renderer（sandbox）                                          │
│  预览 · 对话 · 任务/待办 · 设置 · Trace 视图                 │
│  只通过 typed IPC 调用主进程                                 │
└──────────────────────────┬──────────────────────────────────┘
                           │ contextBridge / typed IPC
┌──────────────────────────┴──────────────────────────────────┐
│ Main Process                                                 │
│                                                              │
│  ┌────────────────────── Kernel ──────────────────────────┐  │
│  │ Interaction   AgentRuntime   MessageBus                │  │
│  │ MemoryService              Verifier                    │  │
│  │ JobScheduler · SyncService · ConcurrencyLimiter（横切）│  │
│  └────────────────────────────────────────────────────────┘  │
│                                                              │
│  Services: Project · File · Index · Provider · Reminder      │
│  SQLite（单写者） · Worker Pool · Python Sidecar             │
└─────────────────────────────────────────────────────────────┘
                           │
                           ▼
          Provider APIs（Claude / OpenAI 兼容 / Ollama）
```

**依赖方向只有一个**：

```
UI / 功能插件
    ↓ 只能调用
内核契约
    ↓
横切骨架（JobScheduler / SyncService）
    ↓
基础服务（SQLite / Provider / 文件系统 / Worker）
```

功能代码不得：

- 直接写 SQLite；
- 直接调用 Provider；
- 自己拼 Agent 消息；
- 自己起不受控的并发；
- 绕过 `Verifier` 宣布任务完成。

---

## 3. 五个内核

### 3.1 记忆内核（Memory）

#### 职责

记忆不是聊天记录，也不是知识库。它保存的是**跨会话仍然成立、且会影响后续回答与动作的结论**。

| 层 | 内容 | 生命周期 | 持久化 |
|---|---|---|---|
| Working | 当前选区、打开文件、@ 文件、问答范围 | 单次请求 | 否 |
| Session | 会话摘要、已确认结论、未决问题 | 会话级，可提升 | 是 |
| Project | 事实、决策、术语、偏好、任务结果 | 跟随项目 | 是 |
| Global | 跨项目偏好（语言、语气、默认模型） | 长期，显式开启 | 是 |
| Evidence | 文件片段 | 跟随文件 | 是（只读） |

**关键区别**：文件是事实来源，记忆是对事实的提炼与用户意图。两者冲突时文件优先，记忆必须标记“可能过期”。

#### 契约

```ts
type MemoryScope = 'session' | 'project' | 'global';
type MemoryType = 'fact' | 'decision' | 'preference' | 'glossary' | 'task_result';
type MemoryStatus = 'candidate' | 'active' | 'disabled' | 'needs_review' | 'superseded';

interface RememberInput {
  scope: MemoryScope;
  projectId?: string;
  chatId?: string;
  type: MemoryType;
  key: string;
  content: string;
  structured?: unknown;
  confidence: number;
  sensitivity: 'L0' | 'L1' | 'L2' | 'L3';
  source: {
    type: 'user_explicit' | 'message' | 'chunk' | 'job';
    id: string;
    citation?: CitationRef;
  };
}

interface RecallQuery {
  scope: MemoryScope[];
  projectId?: string;
  text: string;
  types?: MemoryType[];
  maxItems: number;
  tokenBudget: number;
}

interface MemoryService {
  remember(input: RememberInput): Promise<Memory>;
  recall(query: RecallQuery): Promise<MemoryHit[]>;
  update(id: string, patch: Partial<Memory>): Promise<Memory>;
  forget(id: string, reason: string): Promise<void>;
  export(scope: MemoryScope, projectId?: string): AsyncIterable<MemoryRecord>;
  import(stream: AsyncIterable<MemoryRecord>): Promise<ImportReport>;
}
```

#### 写入流水线

```
候选提取（显式 / 自动）
  → 敏感级别判定
  → 去重（scope + key + 相似度）
  → 冲突检测（同主题不同值）
  → 置信度门禁
  → active / candidate / needs_review
  → 写 memory_events（可追溯）
```

- 显式“记住”立即 active，可撤销。
- 自动提取每轮 ≤ 3 条；默认只收 preference / decision / glossary。
- 事实类记忆必须带 citation；无来源不得自动升级为 fact。
- 关联文件 hash 变化后，标记 `needs_review`，不再作为事实依据。

#### 读取评分

```
score = relevance × typeWeight × confidence × recencyDecay × scopeWeight
```

- 注入上下文不超过预算的 10%。
- 被使用的记忆在回答里可展开查看来源，不能伪装成原文。

#### 边界

- 不存文件原文（在 `chunks`）。
- 不存完整聊天记录（在 `messages`）。
- 不直接对外提供 SQL；所有读写经 `MemoryService`。
- M0 只需显式记忆 + 去重 + 基础检索；冲突、过期、导入导出在 M1 完整。

---

### 3.2 Agent 运行时（AgentRuntime）

#### 职责

AgentRuntime 负责“把一次任务跑完”，不负责 UI、不负责具体业务 Prompt。它是单 Agent 与多 Agent 共用的执行内核。

#### 契约

```ts
interface RoleSpec {
  id: string;
  title: string;
  systemPrompt: string;
  tools: string[];
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  permissions: Capability[];
  budget: {
    maxRounds: number;
    maxMessages: number;
    maxToolCalls: number;
    maxTokens: number;
    deadlineMs: number;
  };
}

interface AgentTask {
  id: string;
  projectId: string;
  goal: string;
  context: ContextBundle;
  roles: RoleSpec[];
  verifySpec: VerifySpec;
}

interface AgentRuntime {
  run(task: AgentTask): Promise<AgentRun>;
  resume(runId: string): Promise<AgentRun>;
  cancel(runId: string, reason: string): Promise<void>;
}
```

#### 单 Agent 与多 Agent 的关系

```
M0–M1：roles = [Generalist]           → 单 Agent 执行
M2：   roles = [Supervisor, Researcher, Operator, Reviewer]
```

- 执行路径完全相同，差别只在角色配置与调度策略。
- 新增专家只注册 `RoleSpec`，不改编排器主流程。
- 每个角色有独立工具集、权限与预算；子 Agent 不能转授权限。

#### 预算与终止

- 层级预算：run → agent → tool call。
- 默认上限：3 个专家、8 轮、50 条消息、12 次工具调用。
- 终止条件：目标满足 / 预算耗尽 / 无进展 / 需要用户输入 / Reviewer 否决。
- 所有 Agent 共享 Provider 限流器，不单独抢配额。
- 死锁/活锁：等待图 + 超时检测，Supervisor 取消低优先级分支并汇总已有结果。

#### 边界

- 不直接写库；状态经 `MessageBus` / `JobScheduler` 持久化。
- 不直接面向用户；输出经交互内核渲染。
- 不拥有额外权限；写入、外发、执行命令仍走审批。

---

### 3.3 消息总线（MessageBus）

#### 职责

所有跨模块的信息传递都走同一条总线：Agent ↔ Agent、Agent ↔ 工具、任务 ↔ 验证、内核 ↔ UI。它不是“聊天记录”，而是**可校验、可回放的事实流**。

#### 消息信封

```ts
interface MessageEnvelope<T = unknown> {
  id: string;
  traceId: string;
  runId?: string;
  jobId?: string;
  from: ParticipantId;
  to: ParticipantId | 'broadcast' | 'blackboard';
  kind: 'request' | 'response' | 'event' | 'handoff' | 'challenge';
  intent: string;                 // 对应 schema registry
  payload: T;
  evidence?: CitationRef[];
  confidence?: number;
  taint: 'trusted' | 'untrusted' | 'mixed';
  createdAt: string;
  deadlineMs?: number;
  budget?: { tokens?: number; toolCalls?: number };
  requiresAck?: boolean;
}
```

#### 规则

1. 每种 `intent` 注册 JSON Schema；校验失败直接拒绝，不进入模型上下文。
2. 消息全部持久化到 `agent_messages`，事件写入 `job_events`，工具调用写入 `tool_calls`。
3. `traceId` 贯穿一次运行；仅凭持久化记录即可回放。
4. 消息携带证据、置信度、污点；下游不能把无来源内容当事实。
5. 工具之间不直接调用，由编排器组合；工具结果统一返回 `{ ok, data, error, evidence, taint, durationMs }`。
6. 消息中不得出现密钥、完整文件内容或 L3 数据。

#### 通道

| 通道 | 用途 | 是否持久化 |
|---|---|---|
| `agent` | Agent 间 request / response / handoff / challenge | 是 |
| `tool` | 工具调用与结果 | 是 |
| `job` | 任务状态、进度、验证事件 | 是 |
| `ui` | 流式 token、进度、澄清卡片 | 否（可从持久化事件重建） |

#### 边界

- 不负责业务决策。
- 不负责模型调用。
- 不保证“送达即成功”；业务成功由 `Verifier` 判定。

---

### 3.4 交互内核（Interaction）

#### 职责

交互不是页面拼装，而是**会话状态机 + 上下文装配 + 事件协议**。UI 只是订阅者，不是事实来源。

#### 会话状态机

```
idle
  → preparing        （解析选区 / 文件 / 项目范围）
  → retrieving       （检索 + 记忆召回）
  → generating       （流式生成）
  → waiting_clarify  （需要用户确认，可并行做可逆部分）
  → verifying        （任务型请求）
  → done / partial / failed
```

- 状态持久化；刷新或重启后能恢复未完成轮次。
- 等待澄清不阻塞可逆工作；高风险动作必须阻塞。
- 取消在批次边界生效，已产出内容标记 partial。

#### 上下文装配

```ts
interface ContextBundle {
  projectId: string;
  sessionId: string;
  scope: 'auto' | 'file' | 'project' | 'global';
  selection?: { fileId: string; range: Locator; text: string };
  files: FileRef[];
  chunks: ChunkRef[];
  memories: MemoryHit[];
  tokenBudget: number;
}
```

- 上下文必须可见：项目、文件、选区、范围、使用的记忆。
- 检索片段与记忆分开标注，记忆不能伪装成原文。
- 超出 token 预算时按优先级裁剪，并告知用户。

#### 引用协议

```ts
interface CitationRef {
  id: string;
  fileId: string;
  chunkId: string;
  locator: Locator;        // 页码 / 行号 / 单元格
  quote: string;
  status: 'supported' | 'contradicted' | 'not_found';
}
```

- 引用只能来自检索片段 ID，不能由模型自由生成。
- 前端拒绝悬空引用；点击必须能回跳并高亮。
- 每条关键结论对应至少一个 `CitationRef`；没有则标“未找到”。

#### 澄清协议

```ts
interface Clarification {
  id: string;
  jobId?: string;
  question: string;
  reason: 'ambiguity' | 'missing_slot' | 'conflict' | 'low_retrieval' | 'high_risk';
  options: Array<{ id: string; label: string; recommended?: boolean }>;
  defaultOptionId?: string;
  blocking: boolean;
  answer?: string;
}
```

- 一次只问一个问题，2–4 个选项，推荐项置顶。
- 同一任务连续澄清 ≤ 2 次；仍不清则停止并说明缺什么。
- 用户不答时采用默认，结果标注 `假设：…`。

#### 边界

- 不直接调用 Provider；经 AgentRuntime。
- 不直接写记忆；经 MemoryService。
- 不直接判定完成；经 Verifier。

---

### 3.5 验证内核（Verifier）

#### 职责

验证是独立步骤，不是生成的一部分。**模型自评只能作为信号，不能作为证据。**

#### 契约

```ts
type VerifyCheckType =
  | 'citation_support'
  | 'citation_resolvable'
  | 'schema'
  | 'diff_match'
  | 'typecheck'
  | 'lint'
  | 'test'
  | 'file_openable'
  | 'index_coverage'
  | 'budget'
  | 'trace_complete';

interface VerifyCheck {
  id: string;
  type: VerifyCheckType;
  required: boolean;
  timeoutMs: number;
  params?: Record<string, unknown>;
}

interface VerifySpec {
  taskType: 'qa' | 'summary' | 'code_change' | 'index' | 'export' | 'multi_agent';
  checks: VerifyCheck[];
}

interface VerificationResult {
  ok: boolean;
  checks: Array<{
    id: string;
    ok: boolean;
    detail: string;
    evidence?: string;
  }>;
  durationMs: number;
  verifiedAt: string;
}

interface Verifier {
  verify(job: Job, spec: VerifySpec): Promise<VerificationResult>;
}
```

#### 任务状态机

```
queued → running → verifying → done
                     ├─ fail → running（修复，最多 N 次）
                     └─ fail → partial / failed
```

- 没有 `verification` 记录不得进入 `done`。
- 验收失败先修复；超过重试次数标 `partial` / `failed`，并指出未过项。
- 失败任务不能进入“已完成”筛选，也不能触发完成通知。

#### 类型化最低验收

| 任务类型 | 最低验收项 |
|---|---|
| 问答 | 每条关键结论有支撑片段；无依据处标“未找到”；引用可回跳 |
| 总结 / 报告 | 覆盖指定范围；引用齐全；输出符合 schema；无空章节 |
| 代码修改 | diff 与目标一致；类型检查 / lint / 测试通过；可回滚 |
| 索引 | 文件数与忽略规则一致；抽样检索命中；无重复 chunk |
| 导出 | 文件可被对应阅读器打开；内容完整；引用保留 |
| 多 Agent | 预算未超；trace 完整；Reviewer 无未处理否决 |

#### 边界

- 不生成回答，不修复内容。
- 不信任模型自报。
- 能用程序判定的优先用程序；模型只做语义判断（是否支撑、是否矛盾）。

---

## 4. 横切骨架：调度与同步

### 4.1 调度与并发

并发不是任务队列的附属功能，而是内核能力。对话、索引、Agent 运行、记忆写入、验证共用同一套语义。

| Lane | 任务 | 默认槽位 | 可抢占 |
|---|---|---|---|
| `interactive` | 对话、划词、预览解析 | 2 | 否 |
| `index` | 扫描、解析、分块、嵌入 | 1（可调 2） | 是 |
| `batch` | 批量总结、报告、导出 | 2 | 检查点处 |
| `memory` | 记忆提取、合并、巩固 | 1，仅空闲 | 是 |
| `maintenance` | 备份、vacuum、清理 | 1，仅空闲 | 是 |

核心规则：

- 交互请求永不被后台任务阻塞。
- Provider 按模型分别限流（并发 + RPM/TPM）；批量只用剩余配额。
- 所有长任务可暂停 / 取消；取消在批次边界生效。
- 租约 + fencing token：worker 崩溃后回收；迟到写入被丢弃。
- SQLite 单写者；worker 通过消息传递结果，不直接写库。
- 队列上限 1000；过载时拒绝低优先级并明确提示。

**契约**：

```ts
interface JobScheduler {
  enqueue(job: JobInput): Promise<Job>;
  claim(lane: Lane, workerId: string): Promise<Job | null>;
  heartbeat(jobId: string, fencingToken: number): Promise<void>;
  complete(jobId: string, result: JobResult, fencingToken: number): Promise<void>;
  cancel(jobId: string): Promise<void>;
}
```

### 4.2 跨设备同步（SyncService）

**目标**：两台或多台设备之间同步工作结果。支持全量、按项目、最近时间、单条发送；换机可恢复。

**不做什么**：不直接同步 SQLite 文件；不同步索引；不默认同步源项目文件；不做团队实时协作。

#### 同步模型

```
业务写入（同一事务）
  ├─ 实体：id / version / updated_at / deleted_at
  └─ sync_ops：device_id + seq + entity + op + payload + lamport
        ↓
本机导出不可变分段 → 同步文件夹
        ↓
另一台扫描 manifest → 拉取 → 校验 → 幂等应用 → 更新游标
```

- 本地 SQLite 是物化视图，不是同步单位。
- 索引（chunks / embedding / cache）到新机重建，不传输。
- 删除写 tombstone；实体不物理删除，避免旧设备复活。
- 导入用 `sync_applied(op_id)` 去重，保证断网重连幂等。

#### 同步范围

| 实体 | 默认 | 说明 |
|---|---|---|
| 项目 / 规则 | 是 | 相对路径，换机重绑根目录 |
| 会话 / 消息 / 引用 | 是 | 引用带相对路径、hash、locator、quote |
| 记忆 / 记忆事件 | 是 | 保留 scope、来源、版本、冲突 |
| 任务 / 待办 / 提醒 / 验证 | 是 | 状态机与证据可回放 |
| Agent 运行 / 消息 / 工具调用 | 是 | 换机后可查看与审计 |
| 输出 / 产物 | 是 | 内容寻址 blob，分块续传 |
| 索引 / embedding / 缓存 | 否 | 本地重建 |
| 源项目文件 | 可选 | 遵守 ignore、大小上限、L3 策略 |
| API Key / 本机密钥 | 否 | 同步包禁止包含 |

#### 契约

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

#### 选择性同步与依赖闭包

- 选项目：项目元数据、规则、会话、任务、记忆、产物。
- 选会话：消息、引用、被引用的记忆、关联任务；不自动带整个项目。
- 选任务：输出、验证证据、trace。
- 选最近 7 天：`updated_at` 命中的实体 + 依赖闭包；旧但被引用的证据仍会带入。
- 同步前返回 `SyncPlan`：实体数、体积、缺失依赖、L3 项；确认后执行。

#### 传输：每台设备写自己的目录

```
<sync-root>/
  workspace.json
  devices/<device-id>/
    manifest.json
    ops/000001.jsonl.enc
    snapshots/000100.snap.enc
  blobs/<sha256>.enc
  baskets/<target-device>/<id>.enc
```

- 只写自己的目录，不共享可变文件，云盘不会产生 SQLite 冲突。
- 分段不可变；4MB 或 1000 op 轮转；manifest 原子替换。
- v1 支持 OneDrive / Dropbox / iCloud Drive / Syncthing / WebDAV 挂载目录。
- 端到端加密；同步服务只看到密文与体积。

#### 冲突规则

| 实体 | 规则 |
|---|---|
| 消息 / 事件 / trace | append-only，不冲突；按 Lamport + deviceId 排序 |
| 任务 | 状态机合并；非法迁移拒绝；双方都改则进 `sync_conflicts` |
| 待办 / 提醒 | 字段级版本；完成/时间冲突需确认 |
| 记忆 | 不覆盖；保留双方，建立 `contradicts`，标记待复核 |
| 项目规则 / 文档 | 不做文本自动合并；展示 diff，由用户选择或手改 |
| 输出 | 内容寻址；同路径不同 hash 保留两个版本 |
| 删除 | tombstone 优先；删除后的更新需确认是否复活 |

#### 换机恢复

1. 新设备加入工作区（配对码 / 二维码 / 指向同步文件夹）。
2. 选择 full / project / recent；预览 `SyncPlan`。
3. 导入 op，重建 SQLite 投影；扫描本地项目并重建索引。
4. 项目根目录重新绑定；相对路径 + hash 匹配文件；缺失文件列清单。
5. 引用显示 quote 与 locator，但标注「源文件未找到」，可手动重关联。
6. 旧设备可保留、只读或吊销；吊销后拒绝其新分段。

#### M0 必须埋的点

- 所有可同步实体有稳定 ID、`version`、`updated_at`、`deleted_at`。
- 业务写入与 `sync_ops` 同事务。
- `sync_devices` / `sync_cursors` / `sync_conflicts` 表就位。
- 传输与 UI 可以到 M2；但写入路径不能等到 M2 才改。

---

## 5. 垂直切片（M0）

### 5.1 用户路径

1. 打开项目，选择文件。
2. 选中一段文字，提问。
3. 交互内核组装 `ContextBundle`。
4. 记忆内核召回相关记忆（可为空）。
5. AgentRuntime 以单 Agent 执行。
6. 消息总线记录 request / tool / response。
7. 流式返回回答，携带 `CitationRef`。
8. 若用户把回答转为任务，Job 创建时写入 `verify_spec`。
9. Verifier 独立执行检查。
10. `done` 或 `partial`；全程 trace 可回放。

### 5.2 时序

```
User        Interaction     Memory      AgentRuntime    MessageBus     Verifier
 │               │             │              │              │             │
 │ 选中 + 提问   │             │              │              │             │
 ├──────────────▶│             │              │              │             │
 │               │ recall      │              │              │             │
 │               ├────────────▶│              │              │             │
 │               │◀────────────┤              │              │             │
 │               │ run(task)   │              │              │             │
 │               ├───────────────────────────▶│              │             │
 │               │             │              │ publish      │             │
 │               │             │              ├─────────────▶│             │
 │               │             │              │ tool call    │             │
 │               │             │              ├─────────────▶│             │
 │               │ stream      │              │              │             │
 │               │◀───────────────────────────┤              │             │
 │◀──────────────┤             │              │              │             │
 │               │             │              │              │ verify(spec)│
 │               ├───────────────────────────────────────────▶│             │
 │               │             │              │              │◀────────────┤
 │               │ done/partial│              │              │             │
 │◀──────────────┤             │              │              │             │
```

### 5.3 M0 退出标准

- [ ] 打开真实文件并完成一次带引用问答。
- [ ] 引用可点击回跳并高亮原文。
- [ ] 任务从 `running` 经 `verifying` 到 `done` / `partial`。
- [ ] 重启后 trace 可回放。
- [ ] 功能代码没有直接访问 SQLite / Provider。
- [ ] 单 Agent 与未来多 Agent 共用同一执行路径。
- [ ] 所有可同步写入同事务产生 `sync_ops`；稳定 ID、版本、tombstone 就位。
- [ ] 索引与源文件默认不进入同步范围。

---

## 6. 多 Agent：早设计，晚开放

### 6.1 拓扑（M2）

```
User
 └─ Supervisor（规划、预算、仲裁、最终答复）
      ├─ Researcher（检索、读文件、整理证据）  只读
      ├─ Operator（任务、文件修改、导出）      写入需审批
      └─ Reviewer（claim 校验、安全检查）      只读、独立调用
```

- Supervisor 拥有计划和最终输出权。
- 专家只返回结构化结果，不直接面向用户。
- Reviewer 与生成链路分离，不共享生成时思维链。
- 专家数量默认 ≤ 3；超过说明任务拆分有问题，应先问用户。

### 6.2 M0 必须有的“多 Agent-ready”能力

| 能力 | M0 要求 | M2 扩展 |
|---|---|---|
| 角色 | `RoleSpec` + 单 Generalist | Supervisor / Researcher / Operator / Reviewer |
| 消息 | 信封、schema、持久化、traceId | handoff / challenge / 仲裁 |
| 预算 | run / step / tool 三层 | 按角色分配 |
| 黑板 | 表与乐观锁 | 多 Agent 共享状态 |
| 工具 | 工具网关 + 统一返回信封 | 按角色挂载工具集 |
| 回放 | 单 Agent trace | 多 Agent 全链路回放 |

### 6.3 不做什么

- 不做自由市场式 Agent 群聊。
- 不允许 Agent 无上限 spawn。
- 不允许子 Agent 转授权限。
- 不允许工具直接调用工具。
- 不允许模型自报完成。

---

## 7. 插件边界

| 插件 | 接入点 | 禁止 |
|---|---|---|
| 预览器 | `PreviewRegistry` 注册格式 | 直接读库、直接调模型 |
| 提醒 | `ReminderService` + 通知 | 绕过 JobScheduler 起定时器 |
| 导出 | `Exporter` + Verifier 检查 | 绕过审批写文件 |
| MCP | 工具网关 | 直接访问文件系统 / 网络 |
| 自进化 | `EvolutionService` 提案 | 修改权限、审计、沙箱、自身代码 |

插件禁用后，内核仍能运行；插件不能提权。

---

## 8. 数据模型（最小集）

| 表 | 作用 | 关键字段 |
|---|---|---|
| `jobs` | 任务事实 | `status`、`lane`、`verify_spec`、`verification`、`lease_*`、`fencing_token` |
| `job_events` | 任务事件流 | `job_id`、`type`、`payload`、`created_at` |
| `memories` | 记忆条目 | `scope`、`type`、`mem_key`、`confidence`、`status`、`version` |
| `memory_events` | 记忆变更审计 | `memory_id`、`action`、`before`、`after` |
| `agent_runs` | 一次 Agent 运行 | `trace_id`、`status`、`budget`、`started_at` |
| `agent_messages` | 结构化消息 | `trace_id`、`run_id`、`from`、`to`、`kind`、`intent`、`taint` |
| `agent_blackboard` | 共享状态 | `run_id`、`key`、`value`、`version` |
| `clarifications` | 澄清记录 | `question`、`reason`、`options`、`answer` |
| `tool_calls` | 工具调用 | `trace_id`、`tool`、`args`、`result`、`taint` |
| `audit_log` | 安全审计 | `prev_hash`、`hash`、`actor`、`action` |

完整 DDL 见 `TECH_DESIGN.md` §3。所有表由主进程单写者维护。

---

## 9. 路线图

| 阶段 | 目标 | 退出标准 |
|---|---|---|
| **M0 内核骨架** | 五内核契约 + 单 Agent 垂直切片 + 同步就绪写入 | 读文件 → 提问 → 引用 → 验证 → done；trace 可回放；可同步写入同事务产生 op |
| **M1 记忆与交互** | 混合检索、claim-level 证据、记忆 v1、澄清 | 1000 文件项目问答；引用准确率 ≥ 90%；记忆冲突可见 |
| **M2 多 Agent、并发与同步 v1** | 受控拓扑、黑板、预算、仲裁、lane 调度、同步文件夹、全量/项目同步 | trace 可还原；预算不超；工具不直连；两台设备全量/项目同步一致 |
| **M3 验证、安全与换机** | 类型化验收、安全基线、最近时间/单条同步、冲突、换机恢复、设备吊销 | 无 verification 不得 done；最近 7 天只带依赖闭包；换机可重绑并重建索引 |
| **M4 功能与生态** | MCP、自进化 v1、多 Provider、全局划词、导出、可选中继/局域网 | 三 Provider；提案可审批/回滚；导出可打开；无云账号也能同步 |

> M0 约 2 周，不追功能广度；只追契约稳定与垂直切片跑通。

---

## 10. 验收映射

| ID | 验收点 | 里程碑 |
|---|---|---|
| ARCH-01 | 功能只依赖内核接口，无直接 SQLite / Provider | M0 |
| ARCH-02 | 垂直切片全链路通过，每步有 trace | M0 |
| ARCH-03 | 消息 schema / taint / traceId / 回放 | M0 |
| ARCH-04 | 新增角色只改配置，不改编排器 | M0 |
| ARCH-05 | 任务图依赖、取消、超时、幂等 | M0 |
| ARCH-06 | 记忆写入经 MemoryService，scope/来源必填 | M0 |
| ARCH-07 | 会话/流式/澄清/引用状态可恢复 | M1 |
| ARCH-08 | 每个 Job 带 verify_spec，Verifier 独立执行 | M0 |
| ARCH-09 | 仅凭 trace 还原运行 | M0 |
| ARCH-10 | 插件禁用后内核仍可运行，插件不能提权 | M1 |

同步相关验收：

| ID | 验收点 | 里程碑 |
|---|---|---|
| SYNC-01 | 可同步写入同事务产生 op，崩溃不丢 | M0 |
| SYNC-02 | 两台设备全量同步一致 | M2 |
| SYNC-03 | 按项目同步只带该项目与依赖 | M2 |
| SYNC-04 | 最近时间同步只带依赖闭包 | M3 |
| SYNC-05 | 单条发送到指定设备 | M3 |
| SYNC-06 | 不同步 SQLite / 索引 / 缓存 | M2 |
| SYNC-07 | 冲突可见，不静默覆盖 | M3 |
| SYNC-08 | 删除 tombstone 不复活 | M3 |
| SYNC-09 | 断网重连幂等，不重复应用 | M2 |
| SYNC-10 | 换机恢复、路径重绑、缺失文件清单 | M3 |
| SYNC-11 | 同步包端到端加密，无明文/密钥 | M3 |
| SYNC-12 | 设备吊销后不能继续同步 | M3 |
| SYNC-13 | 大文件分块、断点续传、hash 校验 | M3 |
| SYNC-14 | 源文件可选同步，遵守 ignore/L3 | M3 |
| SYNC-15 | 同步审计与冲突导出 | M3 |

完整用例与测试数据见 `ACCEPTANCE_TESTS.md`。

---

## 11. 关键决策

| # | 决策 | 理由 | 代价 |
|---|---|---|---|
| D1 | 内核是进程内模块 + typed interface，不做微服务 | 本地优先、低延迟、单人可维护 | 未来拆分需保持契约 |
| D2 | SQLite 单写者 | 避免并发写冲突与数据损坏 | 写吞吐受限，需合并提交 |
| D3 | 消息全部持久化 | 可回放、可审计、可恢复 | 存储与清理成本 |
| D4 | 先单 Agent，但运行时多 Agent-ready | 避免过早协作开销，又不推倒重来 | 初期抽象成本 |
| D5 | Verifier 独立于生成链路 | 降低自我确认偏差 | 额外调用与延迟 |
| D6 | 功能一律插件化 | 防止业务代码绕过内核 | 需要注册表与边界测试 |
| D7 | 同步 op + blob，不同步 SQLite | 避免云盘冲突损坏数据库；索引可重建 | 需要从 M0 埋 outbox |

## 12. 风险与应对

| 风险 | 应对 |
|---|---|
| 内核抽象过度 | 每个内核只定最小契约；用垂直切片验证，不为假设功能预留抽象 |
| 功能绕过内核 | 架构 lint + 代码审查 + ARCH-01 用例 |
| 多 Agent 成本失控 | 默认 3 专家 / 8 轮 / 50 消息 / 12 工具调用；超限停止汇总 |
| 记忆噪声 | 自动提取门槛、置信度门禁、冲突可见、可撤销 |
| 验证形式化 | 类型化最低验收 + 独立 Verifier + 失败降级 |
| 证据成本高 | 高风险/高价值回答做 full check；普通回答退化为基础引用校验 |
| 同步冲突损坏数据 | 只同步 op + 内容寻址 blob；不共享可变文件；冲突进 `sync_conflicts` |
| 同步范围失控 | 默认不同步索引/源文件；同步前 `SyncPlan` 预览；L3 二次确认 |
| 换机路径失效 | 相对路径 + hash；重绑根目录；缺文件清单 |

## 13. M0 开工清单

- [ ] SQLite 迁移：`jobs`、`job_events`、`memories`、`memory_events`、`agent_runs`、`agent_messages`、`agent_blackboard`、`tool_calls`、`sync_ops`、`sync_devices`、`sync_cursors`、`sync_conflicts`
- [ ] `MessageBus`：信封类型、intent schema registry、持久化、回放
- [ ] `MemoryService`：显式写入、去重、基础召回
- [ ] `AgentRuntime`：`RoleSpec`、单 Agent 执行、预算、取消
- [ ] `Interaction`：会话状态机、`ContextBundle`、流式事件、`CitationRef`
- [ ] `Verifier`：`VerifySpec`、基础检查、`verification` 落库
- [ ] `JobScheduler`：状态机、lane、租约、取消
- [ ] `SyncService` 就绪层：稳定 ID、`version`、`deleted_at`、`sync_ops` 同事务写入、设备游标表
- [ ] 垂直切片：打开文件 → 提问 → 引用 → 验证 → done
- [ ] Trace 视图：按 `traceId` 回放
- [ ] 架构 lint：禁止功能层直接访问 DB / Provider；可同步实体必须写 op

---

## 14. 一句话

**先把「记忆怎么记、Agent 怎么跑、消息怎么传、交互怎么续、完成怎么验、结果怎么跨设备带走」做成契约；功能只是这些契约上的插件。**
