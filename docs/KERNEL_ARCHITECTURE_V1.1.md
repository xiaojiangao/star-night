# StartNight 架构内核 v1.1：评审合并与设计优化

> **最新版本 v1.4**：[`KERNEL_ARCHITECTURE_V1.4.md`](./KERNEL_ARCHITECTURE_V1.4.md)。
> v1.2 / v1.3 见 [`KERNEL_ARCHITECTURE_V1.2.md`](./KERNEL_ARCHITECTURE_V1.2.md) /
> [`KERNEL_ARCHITECTURE_V1.3.md`](./KERNEL_ARCHITECTURE_V1.3.md)。
> v1.3 补所有权权威、执行对账、ExecutionView、指令权限、M0-A 最小安全边界，
> 并把「对接」正式定义为 Docking Protocol；v1.4 只预留多人协作与通讯中枢，不改变实现基线。
> **实现前以 v1.3 为准**。
>
> 输入：`KERNEL_ARCHITECTURE.md`（v1.0）、`gpt.md`、`gemini.md`。
>
> 结论：**方向保留，补三个正式契约，拆开 M0，明确运行时对象与消息语义。**
>
> 状态：设计文档，尚未实现。v1.1 作为下一版架构基线；v1.0 保留为历史版本。

---

## 0. 两份点评的合并结论

两份点评没有根本冲突，关注点不同：

| 维度 | GPT 点评 | Gemini 点评 | 合并判断 |
|---|---|---|---|
| 总体方向 | 8.5/10，Agent OS 内核方向正确 | 架构意识强，5+1 划分清晰 | 方向保留 |
| 最大优点 | 为未来运行方式设计，而非堆功能 | 多 Agent-ready、Verifier、Trace | 继续坚持 |
| 最大风险 | 运行时契约不完整，M0 过于乐观 | SQLite 单写者、上下文装配、验证耗时 | 三者都成立 |
| 关键补充 | Tool Gateway、ContextManager、ModelRouter、Query/Job 区分、Run/Step 生命周期、消息投递语义、安全五层 | 交互 Lane 独立连接、上下文计算下沉 Worker、验证分级 | 全部纳入，但分层处理 |
| M0 | 拆成 M0-A/B/C，两周只够 M0-A | 先契约、再单写者 + MessageBus、再垂直切片 | 采纳拆分 |
| 多 Agent | 不要为了多 Agent 而设计，M2 再开 | 认同早设计晚开放 | 保持 M2 |
| 自进化 | 放到 M5 | 未展开 | 后置到 M5 |

**一句话**：v1.0 的架子是对的；v1.1 要把「运行时到底怎么跑、工具到底怎么执行、上下文到底怎么续、消息到底怎么算送达、M0 到底做多少」写死。

---

## 1. 采纳矩阵

| 建议 | 决定 | 落点 |
|---|---|---|
| Tool Gateway 升格为正式契约 | **采纳** | 五内核之外的第六个核心契约 |
| ContextManager 管理工作上下文 | **采纳** | 放在 Interaction 内部，不另立内核 |
| ModelRouter 正式契约 | **采纳，但不升格为内核** | AgentRuntime 下的基础设施契约 |
| Query Run 与 Task Job 分离 | **采纳** | 普通问答不强制走完整 Job 生命周期 |
| Run / Step / Job 三层对象 | **采纳** | 持久化执行状态，恢复不依赖 Promise |
| MessageBus 区分 Command / DomainEvent / StreamEvent | **采纳** | 持久化命令与事实，流式事件有界 |
| 投递语义、幂等、确认、重试 | **采纳** | 至少一次 + 幂等消费；不承诺 exactly-once |
| Claim-level 验证 | **采纳** | Verifier 以 Claim 为单位，不以整段回答为单位 |
| 记忆关系、使用反馈、删除语义 | **采纳，M1 完整** | 关系表 + memory_events + 保留策略 |
| 安全五层：身份 / 授权 / 隔离 / 数据保护 / 审计 | **采纳** | Policy Engine + Tool Gateway + Audit |
| Trace 回放与重新执行分离 | **采纳** | M0 只做状态回放；重新执行后置 |
| M0 拆成 A/B/C | **采纳** | 两周只承诺 M0-A |
| 复用已有检索内核 | **有条件采纳** | 不重写 FTS / 向量 / 符号索引；先做适配层 |
| 多 Agent M2 | **采纳** | 先单 Agent + 工具，再挂专家 |
| 自进化 M5 | **采纳** | 不进入 M0–M4 主路径 |
| Tool Gateway 必须独立进程 | **不采纳** | 先做进程内强契约；沙箱按工具类型决定 |
| ModelRouter 作为第七内核 | **不采纳** | 它是路由契约，不是生命周期内核 |
| M0 做自动记忆巩固 | **不采纳** | M0 只做显式记忆 + 去重 + 基础召回 |
| M0 做重新执行 | **不采纳** | M0 只做状态回放 |
| M0 做 Office / 浏览器 / MCP | **不采纳** | 这些是 M4 产品能力 |

---

## 2. v1.1 架构总览

### 2.1 分层

```
┌──────────────────────────────────────────────────────────────┐
│ Presentation                                                 │
│  预览 · 对话 · 任务 · 记忆 · Trace · 同步中心                │
└──────────────────────────┬───────────────────────────────────┘
                           │ typed IPC
┌──────────────────────────┴───────────────────────────────────┐
│ Interaction Kernel                                           │
│  Session · ContextManager · Clarification · Streaming        │
├──────────────────────────────────────────────────────────────┤
│ Runtime Contracts                                            │
│  AgentRuntime · MessageBus · Memory · Verifier · ToolGateway │
│  ModelRouter（基础设施契约）                                  │
├──────────────────────────────────────────────────────────────┤
│ Cross-cutting                                                │
│  JobScheduler · ConcurrencyLimiter · SyncService             │
│  PolicyEngine · Audit                                        │
├──────────────────────────────────────────────────────────────┤
│ Base Services                                                │
│  SQLite · File/Index · Provider Adapters · Worker · Sidecar  │
└──────────────────────────────────────────────────────────────┘
```

### 2.2 口径统一：5 + 1 + 2 + 1

- **5 个生命周期内核**：Memory、AgentRuntime、MessageBus、Interaction、Verifier。
- **1 个执行边界契约**：ToolGateway。所有副作用必须经过它。
- **2 条横切骨架**：JobScheduler、SyncService。
- **1 个路由契约**：ModelRouter。不是内核，但必须有正式接口。

**为什么 ToolGateway 要单列**：Agent 可以“提出行动”，但不能直接“行动”。工具执行涉及权限、审批、沙箱、污点、审计，不能只是 AgentRuntime 里的一个数组。

**为什么 ModelRouter 不单列为内核**：它没有自己的生命周期对象，服务于 AgentRuntime；但模型选择、隐私、预算、降级必须统一，不能散落在业务代码里。

---

## 3. 运行时对象模型

### 3.1 Query Run 与 Task Job

v1.0 把普通问答也写成 `running → verifying → done`，会导致每次提问都启动完整任务生命周期。v1.1 明确分开：

| 对象 | 用途 | 是否进 Job 队列 | 是否有 verify_spec | 典型场景 |
|---|---|---|---|---|
| **Query Run** | 回答一个问题 | 否，走 `interactive` lane | 轻量检查 | “这个类在哪发布事件？” |
| **Task Job** | 有副作用或长耗时的工作 | 是 | 是 | 批量总结、改代码、导出、索引 |
| **Agent Run** | 一次 Agent 执行实例 | 否，挂在 Query 或 Job 下 | 继承父对象 | 单 Agent 或多 Agent 运行 |
| **Agent Step** | 一次 think / tool / handoff / verify | 否 | 否 | 运行中的最小步骤 |

```
Query Run
  ├─ Context
  ├─ Retrieval
  ├─ AgentRuntime
  ├─ Claim Validation（轻量）
  └─ Stream / Done

Task Job
  ├─ queued → running
  ├─ AgentRuntime
  ├─ ToolGateway
  ├─ verifying
  └─ done / partial / failed
```

**共同点**：都用 AgentRuntime、MessageBus、Memory、ToolGateway、ModelRouter。
**不同点**：Query Run 不写 `jobs` 表、不触发完成通知、不要求完整 `VerifySpec`；Task Job 必须。

### 3.2 Run / Step 生命周期

`run()` 不应返回一个代表“全部完成”的 Promise。长任务可能等待模型、工具、审批、其他 Agent，甚至跨重启。

```ts
interface AgentRuntime {
  start(task: AgentTask): Promise<AgentRunHandle>;
  pause(runId: string): Promise<void>;
  resume(runId: string): Promise<void>;   // 从持久化检查点恢复
  cancel(runId: string, reason: string): Promise<void>;
  observe(runId: string): AsyncIterable<RunEvent>;
}

interface AgentRun {
  id: string;
  traceId: string;
  kind: 'query' | 'job';
  status: 'queued' | 'running' | 'waiting' | 'paused' | 'verifying' | 'done' | 'partial' | 'failed' | 'cancelled';
  currentStepId?: string;
  budget: RunBudget;
  checkpointId?: string;
}

interface AgentStep {
  id: string;
  runId: string;
  type: 'think' | 'tool' | 'handoff' | 'verify';
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  input: unknown;
  output?: unknown;
  startedAt: number;
  endedAt?: number;
}
```

- 运行状态必须落 `agent_runs` / `agent_steps`；恢复读检查点，不依赖内存对象。
- `resume()` 只能从已持久化的 step 边界继续；未完成的 tool call 必须按幂等键处理。
- 暂停只在安全点生效：模型调用结束、工具返回、提交审批前。
- 终止条件：目标满足 / 预算耗尽 / 无进展 / 需要用户输入 / Reviewer 否决 / 用户取消。

### 3.3 Job 状态机补充

在原有 `queued / running / verifying / done / failed / partial` 之外补：

```
queued → running → waiting_approval → running
                 → waiting_dependency → running
                 → paused → running
                 → blocked → running / failed
                 → cancelled
```

- `waiting_approval`：高风险工具等待用户确认，不占用执行槽位。
- `waiting_dependency`：等待其他 Job / Agent / 外部事件。
- `paused`：用户暂停，保留检查点。
- `blocked`：依赖失败或权限撤销，需人工处理。

---

## 4. Tool Gateway：执行边界

### 4.1 为什么必须独立

工具是系统“替用户行动”的地方。以下问题不能由 AgentRuntime 自己判断：

- 这个 Agent 有没有权限读这个项目？
- 这个文件内容是否允许发给云端模型？
- 这个 Shell 命令是否在白名单？
- 这个 MCP 工具是否在安装时声明了网络权限？
- 这个工具输出是否带有不可信污点？
- 用户撤销授权后，正在运行的工具调用怎么办？

**原则**：任何 Agent 都可以提出行动，但只有经过权限检查的执行器才能真正行动。

### 4.2 执行流水线

```
AgentRuntime
  → ToolGateway.request
      → Schema 校验
      → Identity（用户 / Agent / 插件 / MCP）
      → Authorization（项目、资源、动作、数据级别）
      → Risk assessment
      → Approval（自动 / 询问 / 拒绝）
      → Sandbox execution
      → Result envelope + taint
      → Audit + MessageBus
```

### 4.3 契约

```ts
interface ToolSpec {
  id: string;
  version: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  capabilities: Capability[];
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  execution: {
    timeoutMs: number;
    maxMemoryMb?: number;
    sandbox: 'none' | 'worker' | 'process' | 'os';
  };
  approval: {
    required: boolean;
    policy: string;
  };
}

interface ToolCallRequest {
  actor: ActorRef;
  runId: string;
  projectId: string;
  toolId: string;
  args: unknown;
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  approvalToken?: string;
  idempotencyKey: string;
}

interface ToolGateway {
  list(scope: ToolScope): Promise<ToolSpec[]>;
  execute(req: ToolCallRequest): Promise<ToolResult>;
}

interface ToolResult {
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
  evidence?: CitationRef[];
  taint: 'trusted' | 'untrusted' | 'mixed';
  durationMs: number;
}
```

### 4.4 风险与默认策略

| 工具 | 风险 | 默认策略 |
|---|---|---|
| 搜索文件 / 读取文件 | 低 | 自动，项目边界内 |
| 生成报告 / 摘要 | 中 | 沙箱内执行，输出到 `输出/` |
| 修改原文件 | 高 | diff + 用户审批 |
| 执行 Shell | 高 | 命令白名单 + 审批 |
| 删除文件 | 高 | 明确审批 + 快照 |
| 外发文件 / 上传 | 严格 | 逐次授权 + 数据分级 |
| MCP 工具 | 按声明 | 安装时授权 + 运行时复核 |

### 4.5 污点规则

- 不可信文件内容不能变成系统指令。
- 网页 / MCP / 工具输出不能直接触发工具执行。
- 混合可信内容不能自动继承 `trusted`，必须标 `mixed`。
- 工具输出不能自行扩大调用权限。
- 污点跨 Agent 消息、记忆、同步包传播时保持原标记。
- 高风险工具拒绝接受 `untrusted` 参数，除非用户明确确认。

### 4.6 M0 范围

只实现：文件搜索、文件读取、引用回跳、基础审批。Shell / Office / 浏览器 / MCP 全部后置。

---

## 5. ContextManager：当前知道什么

### 5.1 职责

Memory 负责长期记住，Context 负责当前知道。两者不能混。

ContextManager 管理：

- 当前项目、当前文件、当前选区。
- 当前意图、对话范围。
- 正在运行的 Query / Job。
- 上一次任务的产出。
- 哪些上下文仍然有效、哪些已失效。
- 文件切换后，旧选区是否还适用。

### 5.2 契约

```ts
interface ContextManager {
  get(sessionId: string): Promise<ContextBundle>;
  update(sessionId: string, patch: ContextPatch, source: ContextSource): Promise<ContextBundle>;
  snapshot(sessionId: string): Promise<ContextSnapshot>;
  restore(snapshotId: string): Promise<ContextBundle>;
  invalidate(sessionId: string, reason: string): Promise<void>;
}

interface ContextBundle {
  sessionId: string;
  projectId: string;
  activeFileId?: string;
  selection?: { fileId: string; locator: Locator; text: string };
  scope: 'auto' | 'file' | 'project' | 'global';
  openFiles: FileRef[];
  chunks: ChunkRef[];
  memories: MemoryHit[];
  runningRunId?: string;
  lastOutputRef?: string;
  tokenBudget: number;
  assembledAt: number;
}
```

### 5.3 生命周期

```
打开项目 → 打开文件 → 选区 → 提问
  → 组装 ContextBundle
  → 运行 Query / Job
  → 产出引用 / 产物
  → 切换文件 / 项目
  → 旧上下文标记 stale，不静默沿用
```

- 用户切换文件后，旧选区默认失效；需要显式“固定上下文”。
- 任务产出可被下一次提问引用，但必须标注来源。
- ContextSnapshot 只用于会话恢复，不进入同步包。

### 5.4 性能

- 上下文组装在 Worker / Sidecar 中完成，不阻塞 Node 主线程。
- 按文件 hash + 选区缓存检索结果；文件变更后失效。
- Token 预算超限时按优先级裁剪：选区 > 当前文件 > 引用片段 > 项目记忆 > 全局记忆。
- 检索与记忆召回并行；先返回可用上下文，再补全低优先级内容。

---

## 6. ModelRouter：模型选择与降级

### 6.1 为什么需要

不同任务不该用同一个模型：

| 任务 | 推荐 |
|---|---|
| 意图分类 / 文件路由 | 规则或本地小模型 |
| 记忆提取 / 摘要 | 本地小模型 |
| 简单文件问答 | 本地模型 |
| 复杂分析 | 云端大模型按需升级 |
| 代码修改 | 强代码模型 |
| 引用检查 | 程序优先，必要时语义模型 |
| Reviewer | 独立策略，不共享生成思维链 |

### 6.2 契约

```ts
interface ModelRouter {
  select(input: {
    taskType: string;
    complexity: number;
    privacyLevel: 'L0' | 'L1' | 'L2' | 'L3';
    tokenEstimate: number;
    latencyBudgetMs: number;
    costBudget: number;
    requiredCapabilities: string[];
  }): Promise<ModelSelection>;

  stream(selection: ModelSelection, request: ModelRequest): AsyncIterable<ModelEvent>;
}

interface ModelSelection {
  provider: 'anthropic' | 'openai-compatible' | 'ollama' | 'local';
  model: string;
  reason: string;
  fallback?: ModelSelection;
}
```

### 6.3 规则

- 隐私优先：L3 只允许本地模型；L2 需确认；L1 按策略。
- 能力优先：工具调用、长上下文、代码能力不满足时不选。
- 预算优先：run 级 token / 费用预算，超限降级或停止。
- **Agent 数量不等于模型调用数量**：三个专家可以共用一个小模型做分类，也可以只让一个专家调用大模型。
- 所有 Agent 共享 Provider 限流器；不允许每个 Agent 单独抢配额。
- 失败降级：超时 / 429 / 5xx → 重试 → 备用模型 → 局部失败 → 汇总。

### 6.4 边界

- 不负责 Prompt 组装。
- 不负责工具调用。
- 不拥有独立生命周期；由 AgentRuntime 调用。

---

## 7. MessageBus：消息、事件、流

### 7.1 三类数据

| 类型 | 用途 | 持久化 | 示例 |
|---|---|---|---|
| **Command** | 要求某个参与者执行动作 | 是 | `tool.execute`、`agent.handoff` |
| **DomainEvent** | 记录已经发生的事实 | 是 | `job.verified`、`memory.created` |
| **StreamEvent** | token、进度、临时状态 | 有界 / 可选 | `llm.token`、`job.progress` |

v1.0 说“所有消息持久化”，又说“UI 通道不持久化，但能从事件重建”，这是矛盾的。v1.1 明确：

- Command 与 DomainEvent 持久化。
- StreamEvent 只保留有界窗口（如最近 1000 条 / 5 分钟），不作为事实来源。
- UI 状态由 DomainEvent + 快照重建；StreamEvent 只是实时优化。

### 7.2 投递语义

```ts
interface DeliveryMetadata {
  idempotencyKey: string;
  sequence: number;
  correlationId: string;
  ackStatus: 'pending' | 'acked' | 'failed';
  retryCount: number;
  deadlineMs?: number;
}
```

- **至少一次投递**，消费者必须幂等；不承诺 exactly-once。
- 每条 Command 有 `idempotencyKey`；重复投递返回已有结果。
- 超时消息进入 `failed`，由 Supervisor / JobScheduler 决定重试或降级。
- 消费者崩溃后从 `sync_cursors` / `consumer_cursors` 继续。
- **投递成功 ≠ 业务成功**；业务成功由 Verifier 判定。

### 7.3 存储映射

| 数据 | 表 |
|---|---|
| Agent 命令 / 响应 / handoff | `agent_messages` |
| Job 状态 / 验证事件 | `job_events` |
| 工具调用 | `tool_calls` |
| 流式 token | 内存 ring buffer + 可选 `stream_events` |
| UI 重建 | DomainEvent + `sessions` / `messages` 快照 |

### 7.4 回放

- **状态回放（Replay）**：从持久化事件重建当时发生了什么；不重新调用模型、不重新执行工具。M0 必须支持。
- **重新执行（Re-execution）**：从检查点重新跑；必须记录模型版本、Prompt 版本、文件 hash、工具版本、幂等键。M0 不做。

---

## 8. Verifier：以 Claim 为单位

### 8.1 Claim 模型

```ts
interface Claim {
  id: string;
  text: string;
  citationIds: string[];
  status: 'supported' | 'contradicted' | 'not_found';
  confidence?: number;
}

interface ClaimResult {
  claimId: string;
  status: 'supported' | 'contradicted' | 'not_found';
  evidence: CitationRef[];
  reason: string;
  checkedBy: 'program' | 'semantic';
}
```

- 以 Claim 为单位，不以整段回答为单位。
- 一条回答可以同时有：有证据的结论、部分证据的结论、未找到证据的结论。
- 前端按 Claim 渲染引用状态，不伪造“整段通过”。

### 8.2 验证分级

| 级别 | 检查 | 用在哪 |
|---|---|---|
| `quick` | 引用 ID 可解析、quote 存在、schema 正确、文件可打开 | Query Run、所有任务 |
| `standard` | Claim 是否有支撑、是否矛盾、是否遗漏关键要求 | 重要问答、报告 |
| `full` | 测试、类型检查、lint、diff、索引覆盖率、导出可打开 | 代码修改、索引、导出 |

- Query Run 只跑 `quick` + 关键 Claim 的 `standard`，不跑 `full`。
- 代码 / 导出 / 索引类 Task Job 必须跑 `full`。
- 语义验证可用独立模型，但不强制另一个 Agent；独立调用即可。
- 验证超时或预算不足：低风险任务标 `partial`，高风险任务标 `failed`，不能标 `done`。

### 8.3 成本控制

- 验证预算独立于生成预算。
- 先跑确定性检查，失败即停，不进入语义验证。
- 只对关键 Claim 做语义验证；非关键句可标“未验证”。
- 代码任务先跑类型检查 / lint，再跑测试；避免一上来跑全量测试。

---

## 9. Memory：关系、反馈、删除语义

### 9.1 记忆关系

```ts
type MemoryRelation =
  | 'supersedes'     // 新决策替代旧决策
  | 'contradicts'    // 冲突，需复核
  | 'derived_from'   // 从某条记忆/证据推导
  | 'supports';      // 支持某条记忆
```

- 例：PostgreSQL → SQLite → SQLite 单写者，是 `supersedes` 链，不是三条孤立记忆。
- 冲突不覆盖，双方保留，建立 `contradicts`，标记 `needs_review`。
- 关系写入 `memory_links`，事件写入 `memory_events`。

### 9.2 使用反馈

```ts
interface MemoryFeedback {
  memoryId: string;
  runId: string;
  usage: 'used' | 'ignored' | 'rejected' | 'corrected';
  reason?: string;
}
```

- 用于调整召回排序，而不是只靠 relevance × recency。
- 用户纠正记忆时，写入 `corrected`，并生成新版本。
- 指标：召回命中率、采用率、纠正率、过期率。

### 9.3 忘记与删除

| 操作 | 语义 | 数据 |
|---|---|---|
| 停用 | 不再参与召回 | `status=disabled`，保留审计 |
| 撤销 | 纠正错误记忆 | 新版本 + `supersedes`，旧版标 `superseded` |
| 删除 | 清除内容与衍生副本 | tombstone + 内容 purge，保留 hash / 审计 |
| 过期 | 需重新确认 | `needs_review`，不作为事实依据 |

- 敏感记忆删除必须物理清除内容，不能以“审计需要”为由永久保留原文。
- 审计只保留操作、时间、hash，不保留敏感正文。

### 9.4 作用域约束

- `scope=session` 必须带 `chatId`。
- `scope=project` 必须带 `projectId`。
- `scope=global` 不允许带项目私有内容。
- 证据索引不属于记忆；文件原文不复制进记忆。

### 9.5 M0 范围

只做：显式“记住”、基础召回、版本号、撤销、去重。自动提取、巩固、关系推理放到 M1。

---

## 10. 安全：五层边界

| 层 | 问题 | 机制 |
|---|---|---|
| **Identity** | 谁在发起？用户 / Agent / 工具 / 插件？ | `ActorRef`、设备 ID、插件 ID |
| **Authorization** | 有没有权限做这个动作？ | `AuthorizationRequest` + PolicyEngine |
| **Isolation** | 在哪个环境执行？ | Worker / Process / OS 沙箱 |
| **Data Protection** | 什么数据能读、写、外发？ | L0–L3 + 出站策略 + 加密 |
| **Audit** | 谁在何时做了什么？ | hash 链审计 + tool_calls |

### 10.1 授权请求

```ts
interface AuthorizationRequest {
  actorId: string;
  actorType: 'user' | 'agent' | 'tool' | 'plugin' | 'mcp';
  projectId: string;
  resource: string;
  action: string;
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  runId: string;
  taint: 'trusted' | 'untrusted' | 'mixed';
}
```

权限检查必须在 **ToolGateway 执行入口**再做一次，不能只信 `RoleSpec.permissions`。

### 10.2 必须回答的问题

- Agent 能不能访问其他项目的文件？**默认不能。**
- 插件能不能读全局记忆？**默认不能，需显式 capability。**
- 工具能不能访问任意网络地址？**默认不能，域名白名单。**
- 文件内容能不能进云端 Provider？**按 L0–L3 策略。**
- 用户撤销权限后，正在运行的任务怎么办？**取消受影响 step，fence 后续调用，输出 partial。**
- Agent 能不能通过连续工具调用绕过单次权限？**不能；每次调用独立授权，累计风险预算。**

### 10.3 数据保留

- 每类数据定义 retention：会话、Trace、工具输出、审计、缓存。
- 支持 redaction：日志、诊断包、同步包默认脱敏。
- 删除请求必须级联到衍生副本（缓存、向量、导出临时文件）。
- 审计保留 hash 与操作，不保留敏感正文。

---

## 11. 同步受到的影响

v1.1 新增对象后，同步范围要明确：

| 对象 | 是否同步 | 说明 |
|---|---|---|
| Query Run / AgentRun / Step | 是（随会话） | 用于换机后查看历史与 Trace |
| Claim / Citation / Verification | 是 | 证据链必须完整 |
| ToolCall / Approval | 是 | 审计与回放需要 |
| Job / JobEvent | 是 | 任务状态可恢复 |
| Memory / MemoryRelation / Feedback | 是 | 记忆演进链保留 |
| ContextSnapshot | 否 | 当前工作状态，本机重建 |
| ModelRouter 选择结果 | 否 | 每台设备模型配置不同 |
| API Key / 设备密钥 | 否 | 永不同步 |
| 索引 / embedding / 缓存 | 否 | 新机重建 |

同步仍走 v1.0 的 `sync_ops` + 内容寻址 blob + 每设备独立目录；不直接同步 SQLite。`sync_ops` 从 M0 的写入路径开始埋点。

---

## 12. SQLite 与性能：把 Gemini 的担心写进设计

### 12.1 单写者不等于单连接

- SQLite 仍单写者，但读连接池独立；WAL 模式；`busy_timeout` 5000ms。
- `interactive` lane 使用专用写队列；`batch` / `maintenance` 写入合并、让路。
- 长事务禁止跨越模型调用或工具执行；只包裹实际 SQL。
- Worker 不直接写库；结果通过 MessageBus / 主进程写回。
- 写队列有上限；过载时拒绝低优先级，而不是无限堆积。

### 12.2 上下文与检索下沉

- 上下文组装、分块、embedding、向量检索在 Worker / Python Sidecar 执行，不阻塞 Node 主线程。
- 检索结果按文件 hash + 选区缓存；文件变更后失效。
- 先返回高优先级上下文（选区、当前文件），低优先级记忆/项目片段异步补全。

### 12.3 验证分级

- Query Run 不走 `full` 验证；只做引用可解析 + 关键 Claim 支撑。
- 代码 / 导出 / 索引任务才跑重型检查。
- 验证与生成预算分离；验证超时按风险等级降级。

### 12.4 目标指标

| 指标 | 目标 |
|---|---|
| 交互等待 p95 | < 200ms（不含模型首 token） |
| SQLITE_BUSY 未处理率 | 0 |
| 上下文组装 p95 | < 150ms（缓存命中） |
| 查询验证额外延迟 | < 300ms（quick） |
| 同步 op 写入开销 | < 5ms/事务 |

---

## 13. M0 重新划分

v1.0 的 M0 同时做五内核、调度、租约、消息、记忆、验证、Trace、架构 lint，两周不现实。v1.1 拆成三个门：

### M0-A：最小运行时（2 周）

目标：证明契约能跑通，不追求完整。

- TypeScript 契约：Memory / AgentRuntime / MessageBus / Interaction / Verifier / ToolGateway / ModelRouter。
- AgentRuntime 单 Agent + Run/Step 持久化骨架。
- ContextManager 基础版。
- MessageBus 最小 Command + DomainEvent。
- ToolGateway：文件搜索 / 读取 / 引用。
- ModelRouter 基础适配（一个 Provider + 一个本地模型可选）。
- Query Run 生命周期。
- 真实 Markdown / 代码文件问答 + 引用回跳。
- Trace 只记录，不做完整回放。

**退出标准**：Query Run 能完成“打开文件 → 提问 → 带引用回答”；不要求 Task Job、不要求同步传输。

### M0-B：可靠性基础（2 周）

- SQLite 持久化 + 单写者队列 + 读连接池。
- JobScheduler 基础状态机（含 paused / waiting_approval / cancelled）。
- MemoryService 显式记忆 + 去重 + 撤销。
- Verifier `quick` + 关键 Claim `standard`。
- Trace 状态回放。
- 取消、强杀、重启恢复。
- `sync_ops` 同事务出站表。

**退出标准**：Task Job 从 `running` 经 `verifying` 到 `done`；强杀后能恢复；无丢失 op。

### M0-C：安全与架构封口（1–2 周）

- PolicyEngine + AuthorizationRequest。
- ToolGateway 执行入口复核权限。
- 污点传播规则。
- 消息幂等 + 重复投递处理。
- 架构 lint：禁止功能层直连 DB / Provider / 工具。
- 故障注入测试（429、超时、worker 崩溃、权限撤销）。

**退出标准**：ARCH / SEC 基础用例通过；无直接越权路径；审计可查。

> **总周期约 5–6 周，而不是 2 周。** 两周只承诺 M0-A。

---

## 14. 路线图（v1.1）

| 阶段 | 核心目标 | 关键交付 |
|---|---|---|
| **M0** | 运行时骨架 | Query Run、ContextManager、ToolGateway、MessageBus、单 Agent、基础引用 |
| **M1** | 可靠性与记忆 | Task Job、SQLite 单写者、Memory 显式记忆、Verifier quick、Trace 回放、取消恢复 |
| **M2** | 多 Agent 与同步 v1 | Supervisor + 专家、黑板、预算、仲裁、同步文件夹、全量/项目同步 |
| **M3** | 安全与验证深化 | PolicyEngine、污点传播、Claim 验证、最近/单条同步、冲突、换机、设备吊销 |
| **M4** | 产品能力 | Office、浏览器、MCP、提醒、导出、全局划词、更多预览 |
| **M5** | 受控自进化 | 提案、评测、审批、灰度、回滚 |

**顺序理由**：没有可靠上下文、工具边界、恢复和验证，多 Agent 只会放大混乱。多 Agent 的前提是单 Agent 已经稳定。

---

## 15. 需要并入验收计划的新用例

| ID | 验收点 |
|---|---|
| RUN-01 | Query Run 不创建 Job、不触发完成通知，但有引用与 Trace |
| RUN-02 | Task Job 必须经 `verifying` 才能 `done` |
| RUN-03 | Run / Step 持久化；重启后从检查点恢复，不依赖内存 Promise |
| RUN-04 | 暂停只在安全点生效；等待审批不占执行槽位 |
| TOOL-01 | 工具权限在 Gateway 执行入口复核，RoleSpec 被篡改也不能越权 |
| TOOL-02 | 不可信文件 / 网页 / MCP 输出不能直接触发工具或提权 |
| TOOL-03 | 高风险工具必须审批；撤销后正在运行的调用被 fence |
| CTX-01 | 切换文件后旧选区失效；快照恢复不串上下文 |
| CTX-02 | 上下文组装不阻塞主线程；缓存命中 p95 达标 |
| ROUTE-01 | L3 数据只选本地模型；预算超限降级；Agent 数量不放大模型调用 |
| MSG-01 | Command / DomainEvent 持久化；StreamEvent 有界；重复投递幂等 |
| MSG-02 | 消费者崩溃后从游标恢复；投递成功不等于业务成功 |
| CLAIM-01 | 回答按 Claim 展示 supported / contradicted / not_found |
| CLAIM-02 | Query Run 只跑 quick + 关键 standard，不跑 full |
| MEM-09 | supersedes / contradicts / derived_from / supports 关系可追溯 |
| MEM-10 | used / ignored / rejected / corrected 反馈影响召回 |
| MEM-11 | 停用 / 撤销 / 删除 / 过期语义区分；敏感内容物理清除 |
| SEC-13 | 跨项目访问默认拒绝；插件读全局记忆需 capability |
| SEC-14 | 连续工具调用不能累计越权；每次独立授权 |
| SEC-15 | 用户撤销权限后，运行中任务取消受影响 step 并输出 partial |
| PERF-01 | 100 并发读 + 10 批写，无未处理 `SQLITE_BUSY`；交互 p95 < 200ms |
| REPLAY-01 | 状态回放不重新调用模型 / 工具；与重新执行明确区分 |

> 这些用例应在实现前并入 `ACCEPTANCE_TESTS.md`，并按 M0-A/B/C 分配门禁。

---

## 16. 仍不做的事

- 不做多 Agent 自由群聊。
- 不做 Agent 无上限 spawn / 转授权限。
- 不做工具直接调用工具。
- 不做模型自报完成。
- 不做自身代码 / 权重自动改写。
- M0 不做 Office / 浏览器 / MCP / 自动记忆巩固 / 重新执行。
- 不直接同步 SQLite 文件或索引。

---

## 17. 最终原则

1. **可靠性优先于智能性**：一个 Agent 稳定完成，胜过十个 Agent 互相讨论。
2. **确定性优先于模型自由发挥**：能用程序判定的，不交给模型猜。
3. **用户控制权优先于自动化**：可逆操作可以自动，重要数据和外部副作用必须授权。
4. **执行与验证分离**：Agent 提出行动，ToolGateway 执行；Agent 提出结论，Verifier 通过才算完成。
5. **上下文与记忆分离**：Memory 负责长期记住，Context 负责当前知道。

> 任何 Agent 都可以提出行动，但只有经过权限检查的执行器才能真正行动；
> 任何 Agent 都可以提出结论，但只有通过验证的结果才能被标记为完成。

---

## 18. 一句话

**v1.0 解决了“有哪些内核”；v1.1 解决“内核之间怎么跑、工具怎么受控、上下文怎么续、消息怎么算数、M0 到底做多少”。**
