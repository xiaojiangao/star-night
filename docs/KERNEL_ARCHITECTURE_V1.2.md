# StartNight 架构内核 v1.2：状态权威、异步工具与设备交接

> **最新版本 v1.4**：[`KERNEL_ARCHITECTURE_V1.4.md`](./KERNEL_ARCHITECTURE_V1.4.md)。
> v1.3 见 [`KERNEL_ARCHITECTURE_V1.3.md`](./KERNEL_ARCHITECTURE_V1.3.md)。
> v1.3 补所有权权威、执行对账、ExecutionView、指令权限、M0-A 最小安全边界，
> 并把「对接」正式定义为 Docking Protocol；v1.4 只预留多人协作与通讯中枢，不改变实现基线。
> **实现前以 v1.3 为准**。
>
> 输入：`KERNEL_ARCHITECTURE_V1.1.md`、`gpt1.1.md`、`gemini1.1.md`，以及一个关键产品判断：
>
> **从这台电脑迁移到另一台，不只是同步数据，而是一次 Agent 交接。**
>
> 结论：v1.1 的分层保留；v1.2 补上 **状态所有权、异步审批、事务 Outbox、上下文版本、统一模型入口、单 DatabaseWriter、Claim 类型、认知循环**，并把「换机」正式建模为 **Handoff Protocol**。
>
> 状态：设计文档，尚未实现。

---

## 0. 评审合并结论

| 来源 | 核心判断 | 对 v1.2 的影响 |
|---|---|---|
| GPT 1.1 | v1.1 方向对，但运行时状态权威、审批异步性、污点粒度、消息事务性、上下文版本、模型入口、SQLite 写入权、Claim 类型还不完整 | 8 个问题全部纳入，作为硬约束 |
| GPT 1.1 | 缺少 Agent 认知循环 | 新增 Agent Cognitive Loop，但允许动态跳转 |
| GPT 1.1 | M0-A 说 Run/Step 持久化，M0-B 才做 SQLite，存在矛盾 | M0-A 补最小 SQLite 持久化与 Trace 落库 |
| Gemini 1.1 | v1.1 已具备落地条件；重点在 IPC 排队、Context 纯函数、Taint 字段占位 | 转化为实现约束与 M0-A 验收 |
| 用户 | 换机 = Agent 交接 | 新增 Handoff Protocol，独立于普通同步 |

**一句话**：v1.1 定义了“有哪些对象”；v1.2 定义“谁拥有状态、状态怎么一致、交接怎么发生”。

---

## 1. 采纳矩阵

| 建议 | 决定 | 说明 |
|---|---|---|
| Job / Run / Step / ToolCall 状态各有唯一权威 | **采纳** | 禁止跨模块直接改状态表 |
| ToolGateway 支持异步审批 | **采纳** | `submit / approve / cancel / observe`，审批等待不占槽位 |
| 审批令牌绑定调用 | **采纳** | callId + 参数 hash + 身份 + 设备 + 有效期 + 单次使用 |
| 区分可取消操作与不可逆副作用 | **采纳** | 工具声明 reversibility，记录 external effects |
| 污点升级为来源模型 | **采纳，M0 最小实现** | `DataProvenance` 先落字段，派生图 M1 完整 |
| MessageBus 使用 Transactional Outbox | **采纳** | 业务表 + 事件 + outbox 同事务 |
| 同 Aggregate 保序，不假设全局顺序 | **采纳** | `(aggregateId, sequence)` |
| Context 绑定内容版本 | **采纳** | contentHash / version / gitCommit |
| 所有模型调用走统一入口 | **采纳** | 禁止 Agent / Verifier / Memory 自行初始化 Provider |
| 全系统只有一个 DatabaseWriter | **采纳** | 不是每个模块各自排队 |
| 验收看排队延迟与尾延迟 | **采纳** | 不只看 `SQLITE_BUSY` |
| Claim 区分事实 / 推断 / 建议 / 预测 | **采纳** | 事实必须有证据，推断必须标注 |
| Agent Cognitive Loop | **采纳** | 统一循环，但 Query 可走短路 |
| M0-A 补最小持久化 | **采纳** | 否则 Run/Step 无法落库 |
| 换机建模为 Agent 交接 | **采纳，并升格为核心协议** | 见 §11 |
| 交接时自动继承审批 | **不采纳** | 审批绑定设备与身份，目标设备必须重新确认 |
| 交接时重新执行已完成的工具 | **不采纳** | 已完成副作用只传结果，不重放 |
| 交接时静默覆盖冲突 | **不采纳** | 冲突必须可见 |
| 交接包携带 API Key / 设备密钥 | **不采纳** | 永不进入交接包 |

---

## 2. 状态权威：一个状态只有一个所有者

### 2.1 所有权表

| 状态 | 唯一权威 | 谁可以请求变更 | 持久化 |
|---|---|---|---|
| **Task Job** | JobScheduler | AgentRuntime、ToolGateway、Verifier 通过 Command / DomainEvent 请求 | `jobs`、`job_events` |
| **Agent Run** | AgentRuntime | JobScheduler、Supervisor、用户通过 Command 请求 | `agent_runs` |
| **Agent Step** | AgentRuntime | 执行器、ToolGateway 返回结果 | `agent_steps` |
| **ToolCall** | ToolGateway | AgentRuntime 提交、用户审批、策略撤销 | `tool_calls` |
| **Session / Context** | Interaction | 用户、AgentRuntime、HandoffService | `sessions`、`context_snapshots` |
| **Handoff** | HandoffService | 用户、SyncService、目标设备 | `handoffs`、`handoff_events` |

### 2.2 硬规则

1. **Job 状态只能由 JobScheduler 转换。**
2. **Run / Step 状态只能由 AgentRuntime 转换。**
3. **ToolCall 状态只能由 ToolGateway 转换。**
4. **Session 状态只能由 Interaction 转换。**
5. **Handoff 状态只能由 HandoffService 转换。**
6. 跨模块状态变化只能发 **DomainEvent**，不能直接 `UPDATE` 别人的状态表。
7. 每条状态更新带 `state_version`，使用 compare-and-set；版本冲突拒绝写入，由所有者重读后决策。
8. UI 不直接拼多个状态表；读 `execution_view` 投影，投影由事件驱动。

### 2.3 等待审批时如何保持一致

一个 Job 中的 Agent 调用高风险工具，用户尚未审批：

```
ToolGateway:  created → validating → awaiting_approval
   │ DomainEvent: tool.approval_requested
   ├─→ JobScheduler: Job running → waiting_approval
   ├─→ AgentRuntime: Run running → waiting
   └─→ MessageBus: 持久化审批请求
```

用户批准后：

```
ToolGateway: awaiting_approval → approved → executing
   │ DomainEvent: tool.approved
   ├─→ JobScheduler: waiting_approval → running
   ├─→ AgentRuntime: waiting → running
   └─→ UI: 读投影，显示执行中
```

- 这些状态不是分布式事务，而是**各自拥有、事件驱动、最终一致**。
- 如果某个消费者暂时失败，Outbox 重试；状态最终收敛。
- UI 用 `execution_view` 读模型，避免看到“Job 已 running，但 Run 还在 waiting”的中间态。
- 任何一个模块都不能越权把另一个模块的状态“顺手改掉”。

---

## 3. ToolGateway：异步审批与副作用边界

### 3.1 契约

工具执行不一定同步返回。审批可能等待几分钟甚至几小时，因此 `execute()` 不能是唯一入口。

```ts
interface ToolGateway {
  list(scope: ToolScope): Promise<ToolSpec[]>;
  submit(req: ToolCallRequest): Promise<ToolCallHandle>;
  approve(callId: string, decision: ApprovalDecision): Promise<void>;
  cancel(callId: string, reason: string): Promise<void>;
  observe(callId: string): AsyncIterable<ToolCallEvent>;
}

interface ToolCallHandle {
  callId: string;
  status: ToolCallStatus;
  approvalRequired: boolean;
  expiresAt?: number;
}

type ToolCallStatus =
  | 'created'
  | 'validating'
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'cancelled';
```

### 3.2 审批令牌

```ts
interface ApprovalToken {
  callId: string;
  argsHash: string;
  actorId: string;
  deviceId: string;
  scope: string;
  issuedAt: number;
  expiresAt: number;
  singleUse: true;
}
```

- 令牌只对**这一次调用、这一组参数、这个身份、这台设备**有效。
- 参数变更、目标文件变更、调用方变更，令牌立即失效。
- 审批等待不占用 Worker 执行槽位；Job 进入 `waiting_approval`，不占 `interactive` lane。
- 审批过期自动取消；高风险工具不允许“永久批准”。

### 3.3 可逆性分级

| 级别 | 含义 | 示例 | 取消策略 |
|---|---|---|---|
| `reversible` | 可完全撤销 | 读文件、搜索、生成草稿 | 立即取消 |
| `compensable` | 可用补偿动作抵消 | 写入新文件、创建分支 | 执行补偿或保留待处理 |
| `irreversible` | 无法撤销 | 发邮件、上传外网、提交外部事务 | 执行前强确认；执行后记录不可逆事实 |

- 杀死 Shell 进程 ≠ 撤销已经发出的网络请求或已经提交的外部事务。
- 每个工具结果记录 `externalEffects[]`：目标、幂等键、状态、是否可补偿。
- 用户撤销权限时，ToolGateway 先 fence 新调用，再处理已启动调用：
  - `reversible`：取消；
  - `compensable`：执行补偿；
  - `irreversible`：不假装撤销，标记 `completed_irreversible`，通知用户。

### 3.4 工具调用状态与 Job 状态分离

- ToolGateway 只拥有 `ToolCall` 状态。
- JobScheduler 根据 `tool.approval_requested / tool.approved / tool.failed` 事件转换 Job 状态。
- AgentRuntime 根据同一事件转换 Run 状态。
- 禁止 ToolGateway 直接改 `jobs.status`。

---

## 4. 数据来源与污点：可信来源 ≠ 可信内容

### 4.1 DataProvenance

```ts
interface DataProvenance {
  sourceType: 'user_input' | 'local_file' | 'web' | 'tool' | 'model' | 'system';
  sourceId: string;
  trust: 'trusted' | 'untrusted';
  classification: 'L0' | 'L1' | 'L2' | 'L3';
  derivedFrom?: string[];
  capturedAt: number;
}
```

- 一个文件可以“来源可信”，但内容中的指令仍然不可信。
- 网页、MCP、工具输出默认 `untrusted`。
- 模型生成内容标记 `sourceType=model`，不自动继承原始证据的 `trusted`。
- 摘要/改写保留 `derivedFrom`，不把多个来源压成一个 `mixed` 后丢失来源。
- 污点沿消息、记忆、同步包、交接包传播。

### 4.2 M0 最小实现

- `MessageEnvelope`、`ToolResult`、`CitationRef`、`Memory` 都带 `provenance` 字段。
- M0 只填 `sourceType / sourceId / trust / classification`；`derivedFrom` 可为空。
- M1 补派生图与污点传播测试。
- 旧 `taint: trusted | untrusted | mixed` 保留为快速视图，但不再是唯一事实。

---

## 5. MessageBus：Transactional Outbox

### 5.1 问题

SQLite 下最常见的不一致不是“消息丢了”，而是：

```
业务写入成功，事件写入失败 → 状态变了，没人知道
事件写入成功，业务写入失败 → 有人知道，但状态没变
```

### 5.2 方案

同一事务写业务表、领域事件、Outbox：

```sql
BEGIN;

UPDATE jobs
SET status = 'waiting_approval', state_version = state_version + 1
WHERE id = ? AND state_version = ?;

INSERT INTO job_events (...);
INSERT INTO outbox_events (
  id, aggregate_type, aggregate_id, sequence, event_type,
  payload, idempotency_key, created_at, published_at
) VALUES (...);

COMMIT;
```

后台 Dispatcher：

```
读取未发布 outbox
  → 按 aggregate sequence 排序
  → 投递到消费者 / UI
  → 标记 published_at
  → 失败重试，超过上限进 dead_letter
```

消费者：

```
收到事件
  → 检查 idempotency_key / consumer_cursor
  → 执行业务
  → 保存消费结果
  → ACK
```

### 5.3 顺序

- 同一个 aggregate 内按 `sequence` 保序。
- 不同 Job / Run 之间允许并发。
- 消费者不能假设全局顺序。
- 投影和读模型允许短暂滞后；UI 显示“处理中”，不假装已完成。

### 5.4 新增表

| 表 | 用途 |
|---|---|
| `outbox_events` | 待投递领域事件，和业务同事务写入 |
| `consumer_cursors` | 每个消费者处理到哪个 aggregate / sequence |
| `dead_letter` | 超过重试上限的事件，人工处理 |

`sync_ops` 仍然是同步出站；`outbox_events` 是进程内/本地事件投递，两者职责不同。

---

## 6. ContextManager：内容版本与失效

### 6.1 只绑 locator 不够

文件没切换，但内容可能已经变了。用户选中第 100 行，Agent 分析期间用户修改了文件，旧结论不能静默继续用。

```ts
interface ContextFileRef {
  fileId: string;
  relativePath: string;
  contentHash: string;
  version: number;
  gitCommit?: string;
  dirty?: boolean;
}

interface SelectionRef {
  fileId: string;
  contentHash: string;
  locator: Locator;
  quote: string;
}
```

### 6.2 失效规则

- `contentHash` 不一致：选区标 `stale`，不得静默用于新回答。
- 文件被重命名：路径失效，按 fileId + hash 尝试重关联。
- Git 工作区变脏：引用标 `workspace_dirty`，提示可能已变化。
- 文件被删除：引用保留 quote，标 `source_missing`。
- ContextSnapshot 记录所有文件版本；恢复时逐项校验。

### 6.3 交接时的上下文

- 交接包带 `ContextSnapshot` 的引用与 hash，不传大段原文。
- 目标设备重建上下文时，hash 匹配则复用；不匹配则标 stale，要求重新解析或让用户确认。
- 不在目标设备上“猜”用户当时看到了什么。

### 6.4 实现约束

- 文件 hash、选区失效、上下文裁剪写成纯函数，便于单测。
- 上下文组装、分块、向量检索在 Worker / Sidecar；Node 主线程只做编排。
- 缓存键使用 `(fileId, contentHash, locator, scope)`。

---

## 7. ModelRouter：唯一模型入口

### 7.1 硬规则

**任何 Agent、Verifier、MemoryService、插件都不能自己初始化 Provider。**

```
AgentRuntime / Verifier / MemoryService
        ↓
ModelRouter
        ↓
ProviderLimiter
        ↓
ModelAdapter
        ↓
Local / Cloud Provider
```

### 7.2 请求记录

每次模型调用记录：

- 任务类型、runId、agentId。
- 选用模型与选择原因。
- 输入 / 输出 token、延迟、费用。
- 降级原因、重试次数。
- 数据分级、是否出站、外发目标。
- Prompt 版本、上下文 hash。

### 7.3 隐私确认

- L2 用户确认必须绑定：**数据范围 + 外发目标 + 用途 + 有效期**。
- 不允许“一次确认，永久放行”。
- L3 默认只允许本地模型；确需出站必须逐次确认。
- 模型路由配置可以每台设备不同；**交接包不携带 API Key 与本机路由密钥**。

---

## 8. DatabaseWriter：全系统一个写入口

### 8.1 结构

```
Interaction ─────┐
AgentRuntime ────┤
MemoryService ───┤
ToolGateway ─────┼──> DatabaseWriter ──> SQLite WAL
JobScheduler ────┤
SyncService ─────┤
HandoffService ──┘
```

- 不是“每个模块有自己的写队列”，而是**全系统一个 DatabaseWriter**。
- Worker / Sidecar 不直接持有 SQLite 写连接；通过 IPC 提交写请求。
- Renderer 只能通过 typed IPC 提交命令，不能触达数据库。
- IPC 接入层就做排队与背压，不能让多个渲染端或 Worker 同时碰连接。

### 8.2 队列策略

| Lane | 优先级 | 说明 |
|---|---|---|
| `interactive` | 最高 | 用户输入、会话、审批结果 |
| `job` | 高 | 任务状态、步骤检查点 |
| `memory` | 中 | 记忆写入、反馈 |
| `sync` | 中低 | `sync_ops`、交接包索引 |
| `batch` | 低 | 索引、摘要、批量导入 |
| `maintenance` | 最低 | 清理、压缩、重建 |

- 单写者不等于 10 个写请求能并发执行；验收看**排队延迟、交互写入优先级、尾延迟**。
- 交互写入 p95 目标 < 50ms；队列深度有上限；过载拒绝低优先级。
- 长事务禁止跨越模型调用 / 工具执行；只包裹实际 SQL。

### 8.3 M0 最小实现

- M0-A 只需要一个 `DatabaseWriter` 接口 + 单连接实现，保证 Query Run 的 Trace 能落库。
- M0-B 再做优先级队列、批处理、恢复与背压。
- 不允许 M0-A 用“内存数组”假装持久化。

---

## 9. Verifier：事实、推断、建议、预测

### 9.1 Claim 类型

```ts
type ClaimKind = 'fact' | 'inference' | 'recommendation' | 'prediction';

type ClaimStatus =
  | 'supported'
  | 'contradicted'
  | 'not_found'
  | 'unverified';

interface Claim {
  id: string;
  text: string;
  kind: ClaimKind;
  citationIds: string[];
  status: ClaimStatus;
  confidence?: number;
}
```

### 9.2 验证策略

| 类型 | 要求 | 失败时 |
|---|---|---|
| `fact` | 必须有可解析证据；关键事实需 `standard` 验证 | `contradicted` / `not_found` 不得标完成 |
| `inference` | 不强制直接证据，但必须列出依据与假设 | 可标 `unverified`，UI 明示“推断” |
| `recommendation` | 需说明约束、取舍与依据 | 可标 `unverified`，不得伪装成事实 |
| `prediction` | 需标注不确定性 | 永远不标 `supported` 为事实 |

- **不要要求所有推理都有直接证据，但必须告诉用户哪些是事实、哪些是推断。**
- Query Run 只对关键事实跑 `standard`；推断/建议默认标注，不强行验证。
- 代码、导出、索引任务仍按 `full` 验证。

---

## 10. Agent Cognitive Loop

AgentRuntime 管生命周期；Cognitive Loop 管思考与行动策略。两者不能混。

### 10.1 八个阶段

```
Perception → Understand → Planning → Execution
     ↑                        ↓
     └──── Reflection ← Observation
                              ↓
                         Verification
                              ↓
                         Completion
```

| 阶段 | 做什么 | 产物 |
|---|---|---|
| **Perception** | 接收用户输入、事件、当前上下文 | `PerceptionFrame` |
| **Understand** | 意图、任务分类、约束、数据分级 | `TaskFrame` |
| **Planning** | 目标、步骤、预算、工具需求 | `Plan` |
| **Execution** | 模型、检索、工具、委派 | `Step` / `ToolCall` |
| **Observation** | 工具结果、环境变化、错误 | `Observation` |
| **Verification** | 目标是否达成、证据是否足够 | `VerifyResult` |
| **Reflection** | 修订计划、请求澄清、放弃 | `PlanRevision` / `Clarification` |
| **Completion** | 交付、Trace、记忆更新 | `Result` + `Trace` |

### 10.2 不是固定工作流

- 简单问答：`Understand → Retrieval → Answer → Quick Verify`。
- 复杂任务：完整循环，可多次 `Reflection → Planning → Execution`。
- 循环支持动态跳转，但每次跳转必须留下 `loop_events`，可回放。
- 预算耗尽、无进展、重复失败 → 退出循环，标 `partial` / `blocked`。

### 10.3 交接是循环中的合法转移

- 设备交接不是“任务失败”，而是 **Handoff transition**：
  - 源设备在安全点完成 `Reflection`，生成交接说明；
  - 目标设备从 `Perception` 或 `Planning` 继续，不重放已完成的步骤。
- Agent-to-Agent handoff 也走同一套 `HandoffEnvelope`，只是传输层不同。

---

## 11. 设备交接：把“换机”建模为 Agent Handoff

### 11.1 交接不是同步

| 维度 | 同步 Sync | 交接 Handoff |
|---|---|---|
| 目的 | 让数据在设备间一致 | 把责任、上下文、意图和下一步交给另一台设备 |
| 结果 | 两边都有数据 | 一台成为**活跃所有者**，另一台停止推进 |
| 状态 | 最终一致 | 明确的所有权转移 + fencing |
| 内容 | 实体、事件、产物 | 实体 + 交接说明 + 未完成事项 + 审批 + 证据 |
| 失败 | 重试、冲突 | 拒绝、过期、回滚、源设备继续持有 |
| 用户动作 | 打开同步 | 确认“接手” |

**同步可以没有交接；交接一定包含必要的同步。**

### 11.2 统一 HandoffEnvelope

Agent 与 Agent、设备与设备，共用同一套语义：

```ts
interface HandoffEnvelope {
  id: string;
  kind: 'agent' | 'device';
  from: ActorRef;
  to: ActorRef;
  objective: string;
  statusSummary: string;
  done: string[];
  remaining: string[];
  nextStep: string;
  openQuestions: string[];
  assumptions: string[];
  risks: string[];
  constraints: string[];
  acceptance: string[];
  contextRefs: ContextRef[];
  memoryRefs: string[];
  evidenceRefs: string[];
  artifactRefs: string[];
  pendingApprovals: PendingApproval[];
  ownership: OwnershipLease;
  budget: Budget;
  deadline?: number;
  note: string;
  createdAt: number;
}
```

- Agent handoff：同进程 / 同工作区，`contextRefs` 可直接引用。
- Device handoff：序列化、加密、传输，引用变成文件 hash + 相对路径 + locator。
- 两者都必须**被接收方明确接受**，不能静默交接。

### 11.3 交接包

```ts
interface HandoffPackage {
  manifest: HandoffManifest;
  envelope: HandoffEnvelope;
  state: HandoffStateSnapshot;
  context: HandoffContext;
  evidence: EvidenceBundle;
  files: FileHandoffRef[];
}

interface HandoffManifest {
  id: string;
  workspaceId: string;
  fromDeviceId: string;
  toDeviceId: string;
  mode: 'full' | 'project' | 'recent' | 'items';
  scope: HandoffScope;
  baseVersion: number;
  dependencyClosure: EntityRef[];
  createdAt: number;
  expiresAt: number;
  checksum: string;
  signature: string;
  state: HandoffState;
}

interface HandoffStateSnapshot {
  sessionId?: string;
  jobId?: string;
  runId?: string;
  stepId?: string;
  jobStatus?: JobStatus;
  runStatus?: RunStatus;
  checkpointId?: string;
  pendingToolCalls: ToolCallRef[];
  externalEffects: ExternalEffectRef[];
  budget: Budget;
  ownership: OwnershipLease;
}
```

### 11.4 交接状态机

```
draft
  → prepared
  → exported
  → delivered
  → rehydrated
  → accepted
  → active
```

异常分支：

```
任何阶段 → declined
任何阶段 → expired
任何阶段 → failed
accepted → released（目标主动交回）
```

- `prepared`：源设备生成 manifest / envelope，尚未暂停。
- `exported`：包已写入同步目录或发送队列。
- `delivered`：目标设备已发现并校验签名。
- `rehydrated`：目标重建上下文、校验文件、导入记忆与证据。
- `accepted`：用户确认接手，目标取得所有权。
- `active`：目标继续执行；源设备对该 Job / Session 变为只读。
- `expired`：超过有效期，目标不能再接受；源设备恢复所有权。
- `failed`：校验失败、文件缺失、权限撤销、冲突无法解决。

### 11.5 所有权与 fencing

```ts
interface OwnershipLease {
  ownerDeviceId: string;
  leaseId: string;
  fencingToken: number;
  acquiredAt: number;
  expiresAt: number;
}
```

- 同一时刻只有一个活跃所有者。
- 源设备在安全点暂停，取得 `handoffLease`；目标接受时 `fencingToken + 1`。
- 源设备晚到的写入带旧 token，DatabaseWriter 拒绝。
- 源设备在交接完成前仍持有所有权；目标只能预演，不能执行副作用。
- 目标拒绝 / 过期：源设备恢复执行，不需要回滚数据。
- 目标接受后源设备崩溃：目标凭 token 继续；源设备重启后进入只读，直到 `released`。

### 11.6 工具调用与审批如何交接

| 工具状态 | 交接策略 |
|---|---|
| `created` / `validating` | 作为 pending 交给目标，目标重新校验 |
| `awaiting_approval` | **审批令牌不转移**；目标重新向用户申请 |
| `approved` / `executing` | 源设备先等安全点；不能安全暂停则完成或取消后再交接 |
| `succeeded` | 只传结果与证据，**不重放** |
| `failed` | 传失败原因与重试建议，不自动重试 |
| `cancelled` | 传取消事实，不复活 |

**不可逆副作用**：

- 记录 `externalEffects[]`，包含目标、幂等键、状态、时间。
- 目标看到“已发生”的事实，不能假装没发生。
- 绝不因为交接而重放已完成的发送、上传、提交。

### 11.7 文件、上下文与证据

- 文件引用：相对路径 + `contentHash` + `version` + `gitCommit` + `dirty`。
- 目标路径不同：按相对路径 + hash 重绑；找不到则列缺失清单。
- 缺失文件不阻塞会话查看，但依赖它的 Claim 标 `source_missing` / `unverified`。
- ContextSnapshot 只传引用与 hash，不传大段原文。
- Claim / Citation / Verification 一起走；未验证 Claim 在目标端保持 `unverified`。
- 记忆 delta 走 `baseVersion`，冲突保留双方，不静默覆盖。

### 11.8 冲突

| 对象 | 交接冲突策略 |
|---|---|
| 消息 / 事件 / Trace | append-only，按 `(lamport, deviceId)` 排序 |
| Job / Run 状态 | 状态机 + `state_version`；非法迁移拒绝 |
| 待办 / 提醒 | 字段级版本；完成 / 时间冲突需确认 |
| 记忆 | 双方保留，建立 `contradicts`，标 `needs_review` |
| 项目规则 / 文档 | 展示 diff，不自动合并 |
| 输出 | 内容寻址；同路径不同 hash 保留两个版本 |
| 删除 | tombstone 优先；复活需确认 |

### 11.9 安全

- 交接包端到端加密；同步文件夹视为不可信。
- manifest 签名绑定 `handoffId + fromDevice + toDevice + checksum + expiresAt`。
- 目标设备必须在工作区设备列表中且未被吊销。
- 交接包不包含 API Key、cookie、系统凭据、设备私钥。
- L3 数据默认不进入交接；需要逐次确认。
- 交接事件写审计：prepare / export / accept / decline / expire / revoke。
- 设备吊销后：未接受的交接包失效；已接受的进入只读并触发密钥轮换。

### 11.10 用户界面

**源设备**：

- 「交接给另一台」按钮，不是“同步”按钮。
- 选择范围：整个工作区 / 当前项目 / 最近 7 天 / 当前会话 / 当前任务。
- 自动生成交接说明，可编辑：
  - 我在做什么；
  - 已完成什么；
  - 下一步是什么；
  - 有哪些未决问题；
  - 哪些审批还没批；
  - 哪些副作用已经发生。
- 预览：实体数、体积、缺失文件、待审批、不可逆副作用、冲突。
- 确认后源设备进入 `handing_off`，安全点暂停。

**目标设备**：

- 显示「来自 <设备> 的交接」。
- 展示交接说明、当前状态、待办、风险、缺失文件、待审批。
- 用户点「接手」后，目标执行 rehydrate + verify，成为活跃所有者。
- 交接完成后显示「继续做什么」，不是只显示“同步完成”。

### 11.11 契约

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

interface HandoffRequest {
  toDeviceId: string;
  scope: HandoffScope;
  mode: 'full' | 'project' | 'recent' | 'items';
  includeSourceFiles: boolean;
  pauseSource: boolean;
  expiresInMs: number;
  note?: string;
}

interface HandoffPreview {
  manifest: HandoffManifest;
  entityCount: number;
  blobBytes: number;
  missingDependencies: EntityRef[];
  pendingApprovals: PendingApproval[];
  irreversibleEffects: ExternalEffectRef[];
  conflicts: ConflictPreview[];
  riskLevel: 'low' | 'medium' | 'high';
}

interface HandoffResult {
  accepted: boolean;
  rehydrated: boolean;
  missingFiles: FileRef[];
  staleContexts: ContextRef[];
  unresolvedClaims: ClaimRef[];
  conflicts: ConflictRef[];
  resumePlan: string;
}
```

### 11.12 失败模式

| 失败 | 处理 |
|---|---|
| 源设备导出前崩溃 | 交接未开始；源设备仍是所有者 |
| 导出后源设备崩溃 | 目标可接受；源设备重启后只读，直到释放 |
| 目标 rehydrate 失败 | 不接受；源设备恢复所有权 |
| 重复 accept | 幂等；返回第一次结果 |
| 交接包过期 | 拒绝；源设备恢复 |
| 文件缺失 | 可接受，但依赖 Claim 标 `source_missing` |
| 上下文 hash 不一致 | 标 stale；要求重新解析或用户确认 |
| 审批过期 | 目标重新申请，不继承旧令牌 |
| 不可逆副作用已发生 | 记录事实；不重放，提示用户 |
| 设备被吊销 | 拒绝；已接受则只读 + 轮换密钥 |

### 11.13 与多 Agent handoff 的关系

- Supervisor 把子任务交给 Researcher / Operator：同一 `HandoffEnvelope`，`kind='agent'`。
- 设备交接：同一 envelope，`kind='device'`，增加 manifest、加密、路径重绑。
- 两者共同要求：
  - 明确目标与验收；
  - 交接上下文与证据；
  - 接收方确认；
  - 所有权 / 预算 / deadline；
  - 交接后留下 trace。
- **交接的是责任，不只是数据。**

---

## 12. M0 再调整

GPT 1.1 指出的矛盾成立：M0-A 要持久化 Run/Step，就不能等到 M0-B 才做 SQLite。调整如下：

| 阶段 | 范围 | 验收 |
|---|---|---|
| **M0-A 最小运行时** | 契约 + **最小 SQLite 存储** + Query Run + ToolGateway 文件读写/搜索 + ContextManager + ModelRouter + Trace 落库 | 打开 Markdown → 选区 → 提问 → 引用回跳；Run/Step/Trace 重启后仍在 |
| **M0-B 可靠性** | DatabaseWriter 优先级队列 + JobScheduler + 完整检查点 + 恢复 + Memory + Outbox + `sync_ops` | 强杀重启后恢复；审批等待不占槽；Outbox 不丢事件 |
| **M0-C 安全封口** | PolicyEngine + DataProvenance + 幂等投递 + 架构 lint + 故障注入 | 执行入口授权；污点不越权；无直接 DB / Provider |

- M0-A 的“最小 SQLite”不是完整 DatabaseWriter 队列，但必须有真实持久化接口。
- M0-A 起就建立垂直切片，不要等所有模块做完再联调。
- Handoff 协议在 M0 只定义契约，不实现传输；M2 做同步 v1，M3 做交接 v1。

---

## 13. 路线图

| 阶段 | 核心目标 | 关键交付 |
|---|---|---|
| **M0-A** | 最小运行时 | 契约、最小 SQLite、Query Run、ToolGateway、ContextManager、ModelRouter、引用 |
| **M0-B** | 可靠性 | DatabaseWriter、JobScheduler、检查点、恢复、Memory、Outbox |
| **M0-C** | 安全封口 | Policy、Provenance、幂等、架构门禁 |
| **M1** | 记忆与交互 | 混合检索、Claim、记忆关系/反馈/删除、澄清、流式引用 |
| **M2** | 多 Agent 与同步 v1 | Supervisor + 专家、黑板、预算、仲裁、全量/项目同步 |
| **M3** | 交接与验证 | **Handoff v1**：prepare/accept、所有权、审批重确认、冲突、换机恢复；Claim 验证深化 |
| **M4** | 产品与生态 | MCP、Office、浏览器、提醒、导出、全局划词、可选直连/中继 |
| **M5** | 受控自进化 | 记忆合并、规则建议、技能草稿、路由提案、评测、审批、灰度、回滚 |

---

## 14. 新增验收用例

| ID | 验收点 |
|---|---|
| STATE-01 | Job / Run / Step / ToolCall 只能由各自权威转换；跨模块直接改状态被拒绝 |
| STATE-02 | 审批等待时 Job、Run、ToolCall 状态最终一致；UI 投影不显示矛盾状态 |
| STATE-03 | `state_version` 冲突拒绝写入，不静默覆盖 |
| TOOL-04 | `submit` 后等待审批不占 Worker 槽位；`approve` 后继续执行 |
| TOOL-05 | 审批令牌绑定 callId + argsHash + 身份 + 设备 + 有效期；换参数失效 |
| TOOL-06 | 不可逆副作用不被假装撤销；交接后不重放 |
| PROV-01 | 可信来源中的不可信指令不能提权；`derivedFrom` 保留来源 |
| PROV-02 | 污点沿消息、记忆、同步包、交接包传播 |
| OUTBOX-01 | 业务表 + 事件 + outbox 同事务；崩溃后事件可补发 |
| OUTBOX-02 | 同 aggregate 保序；重复消费幂等；不假设全局顺序 |
| CTX-03 | 文件内容变化导致旧选区 stale，不能静默使用 |
| CTX-04 | 交接后目标按 contentHash 校验上下文；不一致标 stale |
| ROUTE-02 | Agent / Verifier / Memory 不能自行初始化 Provider；L2 确认绑定范围与目标 |
| DBW-01 | 全系统只有一个 DatabaseWriter；Worker / Sidecar 通过 IPC 写 |
| DBW-02 | 交互写入优先；验收看排队延迟与尾延迟，不只看 SQLITE_BUSY |
| CLAIM-03 | Claim 区分 fact / inference / recommendation / prediction |
| CLAIM-04 | 推断可 unverified 但必须标注；事实不得用 unverified 冒充 supported |
| LOOP-01 | Query 走短路循环；复杂任务可 Reflection → Planning 多次 |
| LOOP-02 | 循环每次跳转有 loop_event，可回放；预算耗尽退出 |
| HO-01 | 交接不是同步：目标接受后成为唯一活跃所有者 |
| HO-02 | 交接包包含 briefing、状态、上下文引用、证据、待审批、副作用 |
| HO-03 | 源设备安全点暂停；目标接受前不能执行副作用 |
| HO-04 | `fencingToken` 阻止源设备晚到写入 |
| HO-05 | 待审批调用不继承审批令牌，目标重新确认 |
| HO-06 | 已完成的工具只传结果，不重放 |
| HO-07 | 运行中的工具不能安全暂停时，完成或取消后才交接 |
| HO-08 | 不可逆副作用记录为事实，不因交接重放 |
| HO-09 | 文件路径不同可按 hash 重绑；缺失文件列清单 |
| HO-10 | 上下文 hash 不一致标 stale；依赖 Claim 标 source_missing |
| HO-11 | 交接冲突可见；不静默覆盖记忆、规则、输出 |
| HO-12 | 交接包加密、签名、过期、设备吊销生效；不含 API Key |
| HO-13 | 重复 accept 幂等；目标拒绝 / 过期后源设备恢复所有权 |
| HO-14 | Agent-to-Agent 与 Device-to-Device 共用 HandoffEnvelope |

---

## 15. 仍然不做

- 不做交接时自动继承审批。
- 不做交接时自动重放已完成的工具。
- 不做交接时静默合并冲突。
- 不做跨设备同时执行同一个 Job。
- 不做无签名的交接包。
- 不做把 API Key / 设备私钥放进交接包。
- 不做 M0 的完整 Handoff 传输；M0 只定契约。

---

## 16. 最终原则

1. **一个状态，一个所有者。**
2. **同步复制数据，交接转移责任。**
3. **交接必须被接受，不能静默发生。**
4. **审批不随设备走，副作用不随交接重放。**
5. **证据跟着 Claim 走，上下文跟着版本走。**
6. **不可逆的事实要记录，不要假装能撤销。**

> 交接不是“把这台电脑的文件夹复制过去”，
> 而是“告诉另一台电脑：我做到哪了、为什么、接下来做什么、哪些事不能重做”。

---

## 17. 一句话

**v1.1 让系统能跑；v1.2 让状态不打架，让工具能等待，让换机像一次可靠的 Agent 交接。**
