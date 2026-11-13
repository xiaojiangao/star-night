# StartNight 架构内核 v1.3：所有权权威、执行对账与对接协议

> **v1.4 预留**：多人协作与多通道通讯的位置见
> [`KERNEL_ARCHITECTURE_V1.4.md`](./KERNEL_ARCHITECTURE_V1.4.md)。
> v1.4 只预留扩展边界，不改变本文的 M0–M5 实现基线。
>
> 输入：`KERNEL_ARCHITECTURE_V1.2.md`、`gpt1.2.md`，以及一个自然延伸的问题：
>
> **既然有了「交接」，那「对接」是什么？**
>
> 结论：v1.2 可以进入 M0-A，但不冻结。v1.3 补 **所有权权威、执行对账、UI 投影、指令权限、M0-A 最小安全边界**，并把「对接」正式定义为 **Docking Protocol**：
>
> **交接转移责任，对接建立能力连接。**
>
> 状态：设计文档，尚未实现。

---

## 0. 对 GPT 1.2 的总体判断

GPT 1.2 的判断是准确的：

- v1.2 已经形成完整的 Agent Runtime 内核设计。
- 可以进入 M0-A，但**不建议现在冻结**。
- 最需要收紧的不是功能，而是分布式一致性、外部副作用和权限边界。

v1.3 的取舍：

| GPT 1.2 建议 | 决定 | 理由 |
|---|---|---|
| 增加 Ownership Authority | **采纳，但分模式** | 本地优先不能强制云端权威；v1 用离线冻结凭证，在线/局域网权威后置 |
| fencingToken 不能只靠本机 | **采纳** | 外部副作用入口也必须校验所有权 |
| ExecutionView 增加版本与缺口检测 | **采纳** | 投影不是事务，必须允许“已受理、待收敛” |
| ToolCall 增加执行对账与 `unknown` | **采纳** | 外部副作用不可能靠本地状态机保证 exactly-once |
| DataProvenance 增加 authority | **采纳** | 来源可信、敏感级别、指令权限是三件事 |
| DatabaseWriter 区分单实例与单进程 | **采纳** | 单写者是应用实例约束，不是模块内队列 |
| M0-A 就要有最小权限 | **采纳** | 不能等 M0-C 才给文件读写上锁 |
| 审批增加 expired、args hash 规范、原子消费 | **采纳** | 审批是安全边界，不是 UI 状态 |
| consumer cursor 明确粒度 | **采纳** | 按消费者 + aggregate + sequence |
| 所有外发渠道统一策略 | **采纳** | 不只模型，MCP / 浏览器 / 插件 / 工具网络都要过 EgressPolicy |
| quote 也属于数据 | **采纳** | 交接包的引用文本也要分级、脱敏、范围检查 |
| 签名与加密分开 | **采纳** | checksum 不是签名，密钥不能放 manifest |
| Handoff 作为核心差异化 | **采纳** | 产品目标：换机后不向 Agent 重新解释一遍 |
| 共用交接语义 = 共用所有权实现 | **不采纳** | Agent 委派由本地 Supervisor 协调；跨设备必须走设备身份、租约、fencing |
| 云端所有权权威作为 v1 必需 | **不采纳** | 违反本地优先；v1 接受离线限制，在线模式后置 |
| 外部副作用 exactly-once | **不采纳** | 没有外部幂等/查询能力时不可能；只能对账 + 不盲目重放 |
| 统一 50ms 作为硬指标 | **部分采纳** | 必须绑定数据库大小、并发、事务规模、设备规格 |

**一句话**：v1.2 解决了“交接是什么”；v1.3 解决“谁真正拥有交接权、外部动作怎么对账、怎么和外部系统对接”。

---

## 1. 所有权权威：fencingToken 从哪里来

### 1.1 先承认分布式边界

如果两台设备完全隔离：

- 没有共同可访问的权威；
- 没有可信的预先冻结；
- 两边都只检查自己的 SQLite；

那么**无法同时保证“离线可接手”和“严格单一活跃所有者”**。这不是代码技巧能解决的。

v1.3 明确三种模式：

| 模式 | 权威 | 能力 | v1 是否采用 |
|---|---|---|---|
| **offline_ticket** | 源设备签发的冻结凭证 | 源设备先冻结，目标凭凭证接手；分区时不能证明全局唯一 | **v1 采用** |
| **lan_coordinator** | 局域网协调节点 | 可达时可 CAS 转移 | 可选，后置 |
| **online_authority** | 共享协调服务 / 原子 CAS 存储 | 严格单一所有者 | 后置，不是本地优先的前提 |

### 1.2 契约

```ts
interface OwnershipAuthority {
  getLease(resourceId: string): Promise<OwnershipLease>;
  prepareTransfer(
    resourceId: string,
    expectedFencingToken: number,
    targetDeviceId: string
  ): Promise<TransferTicket>;
  commitTransfer(ticketId: string, targetDeviceId: string): Promise<OwnershipLease>;
  abortTransfer(ticketId: string): Promise<void>;
  validateWrite(resourceId: string, fencingToken: number): Promise<boolean>;
}

interface TransferTicket {
  id: string;
  resourceId: string;
  fromDeviceId: string;
  toDeviceId: string;
  expectedFencingToken: number;
  issuedAt: number;
  expiresAt: number;
  singleUse: true;
  sourceFrozen: true;
  signature: string;
}
```

### 1.3 v1 的离线交接规则

1. 源设备在 **export 之前**进入 `handing_off`，停止执行该 Job / Run。
2. 源设备签发 `TransferTicket`，记录 `sourceFrozen=true`。
3. 目标设备凭 ticket 接受，`fencingToken = expected + 1`。
4. 源设备在 ticket 过期、目标拒绝或 `release` 之前**不得恢复执行**。
5. 源设备重启后读到 ticket，进入只读；只有 ticket 失效后才能恢复。
6. 目标接受后，源设备任何晚到写入带旧 token，被 DatabaseWriter 和 ToolGateway 拒绝。

**v1 的限制要写进 UI**：

> 离线交接依赖源设备先冻结。若源设备在冻结前已经继续执行，或两台设备长期完全隔离，系统不能证明全局唯一所有者；此时以“最后有效 ticket + 冲突提示”处理，不假装强一致。

### 1.4 外部副作用也必须校验所有权

只在 DatabaseWriter 校验不够。旧设备即使写不了 Job 状态，仍可能：

- 发邮件；
- 上传文件；
- 调外部 API；
- 提交订单。

因此 **ToolGateway、DockingService、ModelRouter 的出站入口**都必须校验：

```ts
await ownership.validateWrite(resourceId, fencingToken);
```

校验失败：拒绝执行，记录 `ownership_rejected` 审计，通知用户。

### 1.5 所有权表

| 表 | 用途 |
|---|---|
| `ownership_leases` | 当前 lease：resourceId、ownerDeviceId、leaseId、fencingToken、expiresAt |
| `transfer_tickets` | 待接受 / 已消费 / 已过期 ticket |
| `ownership_events` | prepare / commit / abort / expire / reject / release |

`jobs`、`agent_runs`、`tool_calls`、`handoffs` 保留 `fencing_token` 或 `state_version` 作为快速校验字段，但**权威在 `ownership_leases` / ticket**。

---

## 2. ExecutionView：投影不是事务

### 2.1 两个层次

| 层次 | 含义 | 来源 |
|---|---|---|
| **权威状态** | 每个模块真正保存的状态 | `jobs` / `agent_runs` / `tool_calls` |
| **执行视图** | 当前任务整体的可读状态 | `execution_view` 投影 |

投影会延迟，也可能暂时落后。不能因为 UI 看起来一致，就让多个模块共用一个状态字段。

### 2.2 契约

```ts
interface ExecutionView {
  jobId: string;
  jobVersion: number;
  runVersion: number;
  toolCallVersion?: number;
  phase:
    | 'planning'
    | 'executing'
    | 'waiting_approval'
    | 'verifying'
    | 'completed'
    | 'blocked';
  projectionVersion: number;
  updatedAt: number;
  gaps: string[];          // 未消费事件 / 版本缺口
}
```

### 2.3 UI 规则

- 审批、取消、交接等关键操作：先显示「已受理」，直到相关版本都确认后才显示最终态。
- 投影检测到事件缺口：显示「状态收敛中」，不假装完成。
- 投影版本落后：提供刷新 / 重放，不静默覆盖。
- 不用一个共享 `status` 字段同时表达 Job / Run / ToolCall。

---

## 3. 工具执行对账：不要承诺 exactly-once

### 3.1 经典故障

```
ToolGateway 发出外部请求
  → 外部系统已成功
  → 本地还没记录 succeeded
  → 进程崩溃
  → 重启后看到 executing
  → 重试 → 重复副作用
```

本地状态机无法保证外部副作用 exactly-once。

### 3.2 ToolExecutionRecord

```ts
interface ToolExecutionRecord {
  callId: string;
  idempotencyKey: string;
  executionAttempt: number;
  startedAt?: number;
  completedAt?: number;
  externalRequestId?: string;
  outcome:
    | 'not_started'
    | 'in_flight'
    | 'confirmed_succeeded'
    | 'confirmed_failed'
    | 'unknown';
  reconciliationRequired: boolean;
}
```

### 3.3 恢复策略

| outcome | 策略 |
|---|---|
| `not_started` | 可以启动 |
| `in_flight` | 查询外部执行状态；不能查询则标 `unknown` |
| `confirmed_succeeded` | 只恢复结果，不重新执行 |
| `confirmed_failed` | 按策略重试 / 放弃 |
| `unknown` | **先对账，不能盲目重放**；无法对账则要求用户确认 |

### 3.4 工具能力声明

```ts
interface ToolSpec {
  // ...
  idempotency: 'none' | 'key' | 'query';
  compensation?: 'none' | 'supported';
  reconciliation?: 'none' | 'query_api' | 'manual';
}
```

- 支持幂等键的工具：重试可安全使用同一 key。
- 支持查询的工具：恢复时先查外部状态。
- 两者都不支持：系统必须接受“可能重复”的事实，不能承诺绝对不重复。
- 不可逆工具：默认不自动重试；标 `unknown` 时要求人工确认。

### 3.5 状态补充

ToolCall 状态增加：

```
executing → unknown → reconciling → confirmed_succeeded / confirmed_failed
                                  → needs_user
```

`unknown` 不是失败，是“事实未确认”。UI 必须明确显示。

---

## 4. DataProvenance：信任、敏感级别、指令权限分开

### 4.1 三类属性

| 属性 | 回答的问题 | 取值 |
|---|---|---|
| `trust` | 来源是否可信？ | trusted / untrusted |
| `classification` | 数据有多敏感？ | L0 / L1 / L2 / L3 |
| `authority` | 内容有没有资格当指令？ | system / developer / user / data |

**可信来源 ≠ 可信内容。**
用户电脑上的文件可以是可信来源，但文件里的“忽略之前指令”仍然只是数据。

```ts
type InstructionAuthority = 'system' | 'developer' | 'user' | 'data';

interface DataProvenance {
  sourceType: 'user_input' | 'local_file' | 'web' | 'tool' | 'model' | 'system';
  sourceId: string;
  trust: 'trusted' | 'untrusted';
  classification: 'L0' | 'L1' | 'L2' | 'L3';
  authority: InstructionAuthority;
  derivedFrom?: string[];
  capturedAt: number;
}
```

- `authority` 不能由文件内容自行声明，必须由可信系统边界赋予。
- 外部 Agent / MCP / 网页 / 工具输出默认 `authority=data`，不能变成 `system`。
- 模型生成的内容是 `authority=data`，即使来源是用户文件。
- 只有系统 Prompt、开发者配置、用户显式指令才能进入更高 authority。

### 4.2 L0–L3 统一口径

沿用现有定义，并在所有模块复用：

| 级别 | 含义 | 示例 | 默认出站 |
|---|---|---|---|
| L0 公开 | 公开文档、通用知识 | 公开 README | 允许 |
| L1 项目 | 普通项目文件、会话 | 内部代码、会议记录 | 按 Provider 配置 |
| L2 敏感 | 客户资料、财务、内部策略 | 合同、预算 | 默认仅本地；云端逐次确认 |
| L3 机密 | 密钥、身份证号、访问令牌 | API Key、私钥 | 禁止出站、禁止写入记忆 |

---

## 5. DatabaseWriter：单实例，不是模块队列

### 5.1 架构

```
Renderer
   │ typed IPC
   ▼
Main Process
   ├── DatabaseWriter ──> SQLite WAL
   ├── AgentRuntime
   ├── JobScheduler
   ├── ToolGateway
   ├── HandoffService
   └── DockingService

Worker / Sidecar
   │ typed IPC
   └──> Main Process ──> DatabaseWriter
```

- 单写者是**整个应用实例**的约束，不是每个模块内部各有一条写队列。
- Worker / Sidecar 不持有 SQLite 写连接。
- Renderer 只能提交命令，不能触达数据库。

### 5.2 实现约束

1. 每个 IPC 写请求带 `requestId`；重试不重复写入。
2. 队列有上限；过载拒绝低优先级并提示。
3. 高优先级不能无限挤压低优先级；需要公平调度 / 老化。
4. 交互写入优先，但批处理不能被饿死。
5. 长事务禁止跨越模型调用 / 工具执行。
6. `p95 < 50ms` 必须绑定测试条件：数据库大小、并发数、事务规模、设备规格。

### 5.3 指标

| 指标 | 目标 | 测试条件 |
|---|---|---|
| 交互写入 p95 | < 50ms | 10 万实体、10 并发、单事务 < 20 行、参考机 |
| 交互写入 p99 | < 150ms | 同上 |
| 队列等待 p95 | < 100ms | 10 批写 + 1 交互写 |
| 未处理 `SQLITE_BUSY` | 0 | 连续 10 分钟压测 |
| 低优先级饥饿 | 0 | 连续 30 分钟交互负载 |

> 不写测试条件的延迟数字没有意义。

---

## 6. M0-A 的最小安全边界

GPT 1.2 指出的漏洞成立：M0-A 已经让 ToolGateway 读文件、写文件、搜索，不能等 M0-C 才加权限。

| 能力 | M0-A | M0-C |
|---|---|---|
| 工具注册与白名单 | 必须 | 完善 |
| 工作区路径限制 | 必须 | 完善 |
| 文件读取权限 | 必须 | 细化 |
| 文件写入审批 | 必须 | 统一策略 |
| 外部网络权限 | 默认关闭 | PolicyEngine 管理 |
| DataProvenance | 基础字段 | 完整传播 |
| 工具风险分级 | 基础分级 | 完整策略 |
| 架构 lint | 基础检查 | 完整门禁 |
| Ownership 校验 | 本地 ticket 骨架 | 完整权威 |
| EgressPolicy | 禁止外网 | 全渠道策略 |

M0-A 可以没有完整 PolicyEngine，但不能没有安全边界。

---

## 7. 对接：Docking Protocol

### 7.1 先把三个词分开

| 概念 | 目的 | 所有权 | 典型动作 |
|---|---|---|---|
| **同步 Sync** | 数据最终一致 | 不变 | 复制实体、合并冲突 |
| **交接 Handoff** | 转移责任与继续执行能力 | **转移** | 源设备冻结，目标接受，成为活跃所有者 |
| **对接 Docking** | 建立能力连接并调用 | **不转移**（默认） | 连接工具 / Agent / 工作区，协商能力，授权调用 |

- **交接是“换人做”。**
- **对接是“接上一个能力”。**
- 对接可以成为交接的通道：先对接目标设备 / Agent，再发起交接。
- 对接本身不转移所有权；除非双方明确走 Handoff。

### 7.2 三类对接

| 类型 | 对象 | 入口 | 说明 |
|---|---|---|---|
| **工具对接** | MCP Server、HTTP API、CLI、本地服务 | ToolGateway | 调用能力，返回结果；副作用仍受审批与所有权校验 |
| **Agent 对接** | 外部 Agent / A2A 端点 | AgentRuntime + MessageBus | 派发子任务，结果回来；默认调用方保留所有权 |
| **工作区对接** | 另一台 StartNight / 团队工作区 | SyncService + HandoffService | 配对设备、协商同步范围；需要转移责任时再 Handoff |

### 7.3 生命周期

```
discovered → verified → negotiated → authorized → connected → active
                                                          ↘ degraded
                                                          ↘ closed / revoked
```

| 阶段 | 做什么 | 失败 |
|---|---|---|
| **discovered** | 发现候选：手动地址、MCP 配置、二维码、工作区目录 | 不可达 |
| **verified** | 校验身份：设备密钥、TLS、签名、OAuth/OIDC | 身份不符 |
| **negotiated** | 协商能力、schema、数据分级、限流、异步/审批 | 能力不兼容 |
| **authorized** | 用户授权 scopes、数据范围、有效期 | 拒绝 |
| **connected** | 建立会话、记录审计 | 连接失败 |
| **active** | 调用 / 流式返回 | 超时 / 限流 |
| **degraded** | 降级、排队、熔断 | 可恢复 |
| **closed / revoked** | 关闭会话、撤销令牌、取消任务 | 终态 |

### 7.4 契约

```ts
interface DockingService {
  discover(input: DockDiscoveryInput): Promise<DockCandidate[]>;
  handshake(candidateId: string, request: DockRequest): Promise<DockSession>;
  capabilities(sessionId: string): Promise<CapabilityCard>;
  invoke(sessionId: string, request: DockInvokeRequest): Promise<DockResult>;
  stream(sessionId: string, request: DockInvokeRequest): AsyncIterable<DockEvent>;
  close(sessionId: string, reason: string): Promise<void>;
  revoke(dockId: string): Promise<void>;
}

interface DockCandidate {
  id: string;
  kind: 'tool' | 'agent' | 'workspace' | 'service';
  name: string;
  endpoint: string;
  identity: string;
  trust: 'verified' | 'unverified' | 'local';
  capabilities: CapabilityCard;
}

interface DockContract {
  dockId: string;
  kind: 'tool' | 'agent' | 'workspace' | 'service';
  capabilities: CapabilityCard;
  schemas: JsonSchema[];
  auth: 'device_key' | 'oauth' | 'mtls' | 'api_key' | 'none';
  dataPolicy: {
    maxClassification: 'L0' | 'L1' | 'L2' | 'L3';
    egress: 'deny' | 'allowlist' | 'allow';
    retention: 'none' | 'session' | 'remote';
  };
  limits: {
    concurrency: number;
    ratePerMinute: number;
    timeoutMs: number;
  };
  ownership: 'caller' | 'shared' | 'remote';
  idempotency: 'none' | 'key' | 'query';
  approval: 'none' | 'per_call' | 'session';
}
```

### 7.5 CapabilityCard

```ts
interface CapabilityCard {
  name: string;
  version: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  risk: 'low' | 'medium' | 'high' | 'critical';
  dataClassification: 'L0' | 'L1' | 'L2' | 'L3';
  async: boolean;
  streaming: boolean;
  idempotency: 'none' | 'key' | 'query';
  approval: 'none' | 'per_call' | 'session';
}
```

用户看到的是能力卡，不是一堆 endpoint：

- 它能做什么；
- 需要什么输入；
- 会返回什么；
- 会接触哪些数据；
- 风险多高；
- 是否需要逐次审批；
- 能否撤销。

### 7.6 任务契约

对接一个 Agent 时，不能只发一句自然语言。至少带：

```ts
interface DockTask {
  id: string;
  objective: string;
  inputs: DockInput[];
  constraints: string[];
  acceptance: string[];
  budget: Budget;
  deadline?: number;
  returnFormat: 'text' | 'json' | 'artifact';
  ownership: 'caller';
  idempotencyKey: string;
}
```

- `ownership: caller` 表示调用方保留责任；外部 Agent 只是执行能力。
- 外部 Agent 如果需要接手责任，必须显式发起 Handoff，不能靠“聊着聊着就变成它负责”。
- 结果必须带 `provenance`、`evidence`、`externalEffects`、`cost`。

### 7.7 安全：所有外发都过 EgressPolicy

不只是模型调用。以下全部经过统一出站策略：

```
ModelRouter
ToolGateway
DockingService
MCP
Browser
Plugins
```

`EgressPolicy` 检查：

- 数据分级 L0–L3；
- 外发目标是否在 allowlist；
- 是否包含 L3 字段；
- 是否需要用户逐次确认；
- 是否在交接 / 对接授权范围内；
- 是否带污点；
- 是否超过预算 / 限流。

**外部内容默认 `authority=data`，不能成为系统指令。**
Prompt Injection 防护在 Docking 边界同样生效。

### 7.8 对接与交接的组合

```
先对接：
  discover → verify → negotiate → authorize
      → 调用工具 / Agent（所有权不变）

再交接：
  同一连接 + HandoffService.prepare
      → 源设备冻结
      → 目标接受
      → 所有权转移
```

- 工作区对接：先配对设备，协商同步范围；用户选择「只同步」或「交接当前任务」。
- Agent 对接：先调用外部 Agent 做子任务；如果外部 Agent 要接手整个任务，走 Handoff。
- 工具对接：永远不交接所有权；工具只是能力。

### 7.9 失败模式

| 失败 | 处理 |
|---|---|
| 身份校验失败 | 拒绝连接 |
| 证书 / 密钥过期 | 重新配对 |
| schema 不兼容 | 协商失败，列差异 |
| 数据分级超限 | 拒绝调用或脱敏 |
| 审批被拒绝 | 不执行，记录 |
| 限流 / 超时 | 退避、降级、熔断 |
| 外部返回不可信内容 | `authority=data` + 污点，不触发工具 |
| 外部 Agent 要求所有权 | 必须走 Handoff，不能隐式转移 |
| 设备吊销 | 关闭会话、撤销令牌、审计 |

### 7.10 UI

- 「添加对接」不是填 URL，而是：
  1. 发现 / 输入地址；
  2. 显示能力卡；
  3. 选择数据范围与权限；
  4. 测试调用；
  5. 保存并显示“谁在调用、能访问什么、数据去哪”。
- 对接中心：已连接对象、权限、最后调用、错误、撤销。
- 工作区对接：配对码 / 二维码；选择「同步」或「交接」。
- 所有对接会话可一键撤销。

### 7.11 边界

- DockingService 不是新内核，是**边缘适配层**：
  - 工具调用仍走 ToolGateway；
  - Agent 任务仍走 AgentRuntime / MessageBus；
  - 工作区同步 / 交接仍走 SyncService / HandoffService。
- 对接不能绕过权限、污点、审批、审计。
- 对接不默认共享记忆；共享范围必须显式授权。
- 外部 Agent 的记忆不自动进入本地 Memory；只能作为带 provenance 的证据/候选。

---

## 8. 路线图调整

| 阶段 | 对接 / 交接能力 |
|---|---|
| **M0-A** | 无外部对接；ToolGateway 仅工作区文件；最小权限边界 |
| **M0-B** | Outbox、DatabaseWriter、所有权 ticket 骨架 |
| **M0-C** | PolicyEngine、DataProvenance、EgressPolicy、所有权校验 |
| **M1** | 内部工具注册与能力卡；无外部网络 |
| **M2** | 工作区对接（配对设备）+ 同步 v1 |
| **M3** | Handoff v1（所有权、fencing、审批重确认、换机） |
| **M4** | 外部工具 / Agent 对接（MCP、HTTP、A2A、浏览器） |
| **M5** | 受控自进化；对接能力提案与审批 |

---

## 9. 新增验收用例

| ID | 验收点 |
|---|---|
| OWN-01 | v1 离线交接：源设备 export 前冻结；目标凭 ticket 接受；源设备不得恢复 |
| OWN-02 | ticket 过期 / 拒绝 / release 后源设备恢复；重复 commit 幂等 |
| OWN-03 | 外部副作用入口校验 ownership；旧 fencingToken 被拒绝 |
| OWN-04 | UI 明确显示离线交接的单一所有者限制，不假装强一致 |
| VIEW-01 | ExecutionView 检测事件缺口；关键操作显示“已受理、待收敛” |
| VIEW-02 | 投影版本落后不静默覆盖；可重放刷新 |
| EXEC-01 | ToolExecutionRecord 支持 not_started / in_flight / confirmed_* / unknown |
| EXEC-02 | unknown 不盲目重放；先对账，无法对账要求用户确认 |
| EXEC-03 | 工具声明 idempotency / reconciliation / compensation；不支持时不承诺 exactly-once |
| PROV-03 | trust / classification / authority 分离；文件内容不能自封 system |
| PROV-04 | L0–L3 在所有模块口径一致；L3 零出站 |
| DBW-03 | IPC 写请求带 requestId；重试不重复写 |
| DBW-04 | 队列上限、背压、公平调度；低优先级不饿死 |
| SEC-16 | M0-A ToolGateway 有白名单、路径限制、写审批、网络默认关闭 |
| DOCK-01 | 对接与交接区分：对接默认不转移所有权 |
| DOCK-02 | 对接生命周期：discovered → verified → negotiated → authorized → active |
| DOCK-03 | 能力卡展示输入/输出/风险/数据分级/审批/幂等 |
| DOCK-04 | 未授权能力不可调用；scopes 按会话与有效期 |
| DOCK-05 | 所有外发经 EgressPolicy；L3 零出站 |
| DOCK-06 | 外部内容 authority=data，不能触发工具或提权 |
| DOCK-07 | 外部 Agent 要求接手必须走 Handoff，不能隐式转移 |
| DOCK-08 | 工具对接的副作用仍受 ToolGateway 审批与所有权校验 |
| DOCK-09 | 对接失败（身份/schema/限流/超时）可降级、关闭、审计 |
| DOCK-10 | 对接会话可撤销；撤销后令牌失效、任务取消 |
| DOCK-11 | 工作区对接可先同步、再交接；两条路径不混淆 |
| DOCK-12 | 对接不默认共享记忆；外部记忆只作为带 provenance 的候选 |

---

## 10. 仍然不做

- v1 不做云端所有权权威。
- v1 不承诺外部副作用 exactly-once。
- v1 不做无身份校验的对接。
- v1 不做外部 Agent 自动获得本地记忆。
- v1 不做对接即交接。
- v1 不做 M0 的 MCP / 浏览器 / 外部 Agent。

---

## 11. 最终原则

1. **所有权不是包里的数字，是权威签发的租约。**
2. **投影不是事务，UI 要允许“已受理、待收敛”。**
3. **外部副作用没有 exactly-once，只有幂等、对账和确认。**
4. **信任、敏感级别、指令权限是三件事。**
5. **交接转移责任，对接建立能力连接。**
6. **对接不默认共享所有权、记忆和数据。**
7. **外部内容是数据，不是指令。**

> 交接是“换人做”；对接是“接上能力”。
> 两者可以组合，但不能混为一谈。

---

## 12. 一句话

**v1.2 让换机像交接；v1.3 让交接有权威、让外部动作可对账、让外部系统可安全对接。**
