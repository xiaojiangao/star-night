# **StartNight v1.2 架构评审**

先说结论：**v1.2 已经形成一套比较完整的 Agent Runtime 内核设计，方向正确，可以进入实现准备阶段，但我不建议现在直接冻结为最终架构。**

这版最重要的进步，不是增加了多少模块，而是把三个此前容易混淆的问题分开了：

1. **状态权威**：谁有权改变状态，其他模块只能请求或订阅。
2. **执行责任**：工具调用、审批、外部副作用都有独立生命周期。
3. **设备交接**：同步解决数据一致性，Handoff 解决任务责任转移。

尤其是你提出的“换机 = Agent 交接”，我认为是一个很有价值的产品判断。它让 StartNight 不再只是一个本地知识库加 Agent 的组合，而是开始具备跨设备延续工作的系统语义。

不过，v1.2 有几个地方需要再收紧。它们不是推翻设计，而是避免将来实现时出现隐蔽的分布式一致性问题。



总体判断：可以进入 M0-A

建议先补 6 个设计约束



## **一、我认为最重要的 6 个问题**

### **1. Handoff 的 fencing：目前有协议描述，但还缺少真正的权威来源**

这是整份 v1.2 中最值得优先修改的地方。

文档规定：

- 源设备持有 `fencingToken = N`。
- 目标设备接受后，取得 `fencingToken = N + 1`。
- 源设备晚到的写入因为 token 过期而被拒绝。

逻辑没有问题，但有一个实现层面的关键问题：

**谁负责保证 N 到 N+1 只能成功一次？**

假设：

1. A 电脑生成交接包。
2. A 电脑断网。
3. B 电脑接受交接。
4. A 电脑不知道 B 已经接受，重新启动任务。

如果 A、B 都只检查自己的 SQLite，那么两边都可能认为自己拥有最新的 Token。

因此，`fencingToken` 不能只是交接包里的一个数字，也不能只由本机 DatabaseWriter 校验。

我建议增加一个概念：**Ownership Authority（所有权权威）**。

可以有三种实现模式：

| 模式       | 所有权权威                   | 能力与限制                                     |
| ---------- | ---------------------------- | ---------------------------------------------- |
| 在线模式   | 共享协调服务 / 原子 CAS 存储 | 能严格保证单一所有者                           |
| 局域网模式 | 可访问的协调节点             | 网络可达时可以完成转移                         |
| 离线模式   | 源设备签发的交接凭证         | 必须先冻结源设备，不能仅凭离线副本宣称全局唯一 |

这里要明确一个分布式系统的边界：

**如果两台设备完全隔离，没有共同可访问的权威，也没有可信的预先冻结机制，就无法同时保证离线可接手和严格的单一活跃所有者。**

这不是代码技巧能够解决的问题。

建议增加：

```
interface OwnershipAuthority {
  getLease(resourceId: string): Promise<OwnershipLease>;

  prepareTransfer(
    resourceId: string,
    expectedFencingToken: number,
    targetDeviceId: string
  ): Promise<TransferTicket>;

  commitTransfer(
    ticketId: string,
    targetDeviceId: string
  ): Promise<OwnershipLease>;

  abortTransfer(ticketId: string): Promise<void>;

  validateWrite(
    resourceId: string,
    fencingToken: number
  ): Promise<boolean>;
}
```

其中 `TransferTicket` 必须具备有效期、单次消费和幂等性。

更重要的是，所有可能产生外部副作用的执行入口也必须校验所有权，不能只保护数据库写入。否则旧设备虽然不能更新 Job 状态，却仍可能继续发邮件、上传文件或调用 API。

### **2. Job、Run、ToolCall 最终一致，不等于 UI 一定不会出现状态矛盾**

你在 §2.3 中提出：

> 各模块拥有自己的状态，通过 DomainEvent 最终一致。

这是合理的，但后面又提出：

> UI 用 execution_view，避免看到 Job 已 running，但 Run 还在 waiting 的中间态。

这里存在一个概念问题：

**读模型只是投影，不是分布式事务。**

事件驱动的投影本身也会延迟，也可能暂时落后。

例如：

- ToolGateway 已经 `approved`。
- AgentRuntime 已经从 `waiting` 进入 `running`。
- JobScheduler 还没消费 `tool.approved`。

此时 `execution_view` 仍然可能显示旧状态。

建议把 UI 状态分成两个层次：

| 层次     | 含义                   | 数据来源            |
| -------- | ---------------------- | ------------------- |
| 权威状态 | 每个模块真正保存的状态 | 各自状态表          |
| 执行视图 | 当前任务整体的可读状态 | execution_view 投影 |

并给执行视图增加：

```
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
}
```

还需要增加两个规则：

- 投影必须能识别事件缺口，不能把尚未消费的事件误认为最终状态。
- 对于审批、取消、交接等关键操作，UI 显示操作已受理、状态待收敛，直到必要的状态版本都已确认。

不要为了 UI 看起来一致而强行让几个模块共用一个状态字段。你现在的状态所有权设计是正确的，应当坚持。

### **3. ToolGateway 还需要解决“执行一次”的问题**

现在 ToolCall 状态机：

```
created → validating → awaiting_approval → approved → executing → succeeded
```

看起来完整，但实际存在一个经典故障：

1. ToolGateway 向外部系统发出请求。
2. 外部系统已经成功执行。
3. 本地还没来得及记录 `succeeded`。
4. 进程崩溃。
5. 重启后发现 ToolCall 还是 `executing`。

此时重新执行可能产生重复副作用。

例如重复发邮件、重复提交订单、重复创建资源。

这意味着：

**本地状态机无法保证外部副作用 exactly-once。**

建议加入：

```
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

特别注意 `unknown`。

它代表外部操作可能已经发生，但本地无法确认。

恢复策略：

| 状态                  | 恢复策略               |
| --------------------- | ---------------------- |
| `not_started`         | 可以启动               |
| `in_flight`           | 查询外部执行状态       |
| `confirmed_succeeded` | 只恢复结果，不重新执行 |
| `confirmed_failed`    | 根据策略决定是否重试   |
| `unknown`             | 先对账，不能盲目重放   |

工具本身应声明是否支持外部幂等键、查询执行结果和补偿动作。

对于不支持幂等的外部工具，系统必须接受存在不确定结果的可能，而不是承诺绝对不重复。

### **4. DataProvenance 的 trust 与 classification 需要彻底分开**

你已经写出：

> 可信来源 ≠ 可信内容。

这个原则非常重要。

但目前字段：

```
trust: 'trusted' | 'untrusted';
classification: 'L0' | 'L1' | 'L2' | 'L3';
```

还容易被后续实现者混淆。

我建议明确：

- `trust`：来源是否可信。
- `classification`：数据敏感程度。
- `authority`：内容是否有权作为系统指令、用户指令或普通数据。
- `provenance`：内容来自哪里、由什么派生。

也就是说，不能因为某个文件来自用户电脑，就认为文件里的所有指令都有用户授权。

建议至少预留：

```
type InstructionAuthority =
  | 'system'
  | 'developer'
  | 'user'
  | 'data';

interface DataProvenance {
  sourceType: string;
  sourceId: string;

  trust: 'trusted' | 'untrusted';
  classification: 'L0' | 'L1' | 'L2' | 'L3';

  authority: InstructionAuthority;

  derivedFrom?: string[];
  capturedAt: number;
}
```

其中 `authority` 不应该由文件内容自行声明，而应由可信的系统边界赋予。

还需要在文档中给 L0–L3 定义明确的分类标准。否则不同模块可能对同一个等级有不同理解。

### **5. DatabaseWriter 的单写者模型要区分“单实例”与“单进程”**

你提出全系统只有一个 DatabaseWriter，我赞同。

但需要进一步明确：

**单写者是整个应用实例的架构约束，而不是某个模块内部的一条队列。**

建议定义：

```
Renderer
   │ Typed IPC
   ▼
Main Process
   │
   ├── DatabaseWriter
   │      └── SQLite WAL
   │
   ├── AgentRuntime
   ├── JobScheduler
   ├── ToolGateway
   └── HandoffService

Worker / Sidecar
   │
   └── Typed IPC → Main Process → DatabaseWriter
```

再补三个实现约束：

1. IPC 写入请求必须带 `requestId`，防止重试导致重复写入。
2. DatabaseWriter 必须有队列上限和背压，不能无限积压。
3. 高优先级队列不能无限挤压低优先级任务，需要公平调度机制。

另外，`p95 < 50ms` 可以作为目标，但要说明测试条件，例如数据库大小、并发请求量、事务规模和设备规格。否则这个指标没有可比较性。

### **6. M0-A 的工具权限不能等到 M0-C 才开始**

这是路线图里一个实际的安全漏洞。

M0-A 已经包含：

- ToolGateway 文件读取。
- 文件写入。
- 搜索。
- ModelRouter。
- 用户文件选区问答。

而 M0-C 才加入 PolicyEngine。

如果 M0-A 的 ToolGateway 没有最小权限控制，就可能在基础功能阶段形成一个拥有过大文件权限的执行入口。

建议区分：

| 能力             | M0-A     | M0-C              |
| ---------------- | -------- | ----------------- |
| 工具注册和白名单 | 必须     | 完善              |
| 工作区路径限制   | 必须     | 完善              |
| 文件读取权限     | 必须     | 细化              |
| 文件写入审批     | 必须     | 统一策略          |
| 外部网络权限     | 默认关闭 | PolicyEngine 管理 |
| DataProvenance   | 基础字段 | 完整传播          |
| 工具风险分级     | 基础分级 | 完整策略          |
| 架构 lint        | 基础检查 | 完整门禁          |

M0-A 可以没有完整 PolicyEngine，但不能没有安全边界。

## **二、另外 5 个值得补充的细节**

这几个问题不需要阻止 M0-A，但建议在设计文档中明确，避免实现时产生不同理解。

| 模块        | 当前遗漏                                                     | 建议                                                         |
| ----------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| 审批        | 只有 `expiresAt`，没有明确过期状态                           | 增加 `expired`，过期事件由 ToolGateway 发出                  |
| 审批        | 参数 Hash 的计算规则没有定义                                 | 规定规范化序列化、参数版本和目标资源版本                     |
| MessageBus  | `consumer_cursors` 的粒度不够明确                            | 明确按消费者、Aggregate 保存消费位置，支持重复消费与缺口检测 |
| ModelRouter | 只约束模型调用，没有覆盖所有外发渠道                         | MCP、浏览器、插件和工具网络请求也必须经过数据出站策略        |
| Handoff     | `ContextSnapshot` 说只传引用，但 `SelectionRef` 包含 `quote` | Quote 也属于数据，必须经过分级、脱敏和交接范围检查           |

还有两个具体建议：

**审批令牌的单次使用必须是原子操作。**

不能先检查令牌有效，再异步执行，而是要在同一事务或等价的原子机制中完成令牌消费与 ToolCall 状态转换。否则两个重复请求可能同时通过审批。

**交接包的签名和加密要分开设计。**

- 签名：验证来源、完整性、目标设备和有效期。
- 加密：保护包内的上下文、记忆、证据和文件元数据。
- 设备身份：由设备注册与密钥管理体系管理。
- 密钥轮换：要考虑设备吊销、恢复和历史交接包的处理。

不要让 `checksum` 代替签名，也不要把加密密钥直接放在 Manifest 中。

## **三、Handoff 应该成为 StartNight 的核心差异化能力**

我想单独谈一下这个设计，因为它不仅是架构问题，也是产品方向问题。

普通的同步系统关心：

- 文件有没有复制过去？
- 数据有没有冲突？
- 两台设备是不是一样？

而 StartNight 的 Handoff 应该关心：

- Agent 现在正在做什么？
- 它为什么这么做？
- 已经完成了哪些步骤？
- 哪些步骤已经产生外部副作用？
- 哪些工作还没有完成？
- 接手设备应该从哪里继续？
- 哪些事情必须重新征求用户确认？

这其实是把 Agent 的工作过程变成一种可以迁移、恢复、审计的资产。

**普通文件同步**

**设备 A**

文件、数据库

**设备 B**

文件、数据库

**StartNight Agent Handoff**

**设备 A**

任务、状态、上下文、证据

安全点暂停

交接协议

**设备 B**

重建上下文、校验、接手

成为活跃所有者

交接的是工作责任和继续执行的能力，不是简单复制一份数据库。

我建议将 Handoff 的产品目标进一步定义成：

**用户不应该因为更换设备，而重新向 Agent 解释一遍正在做的工作。**

这也能自然扩展到 Agent-to-Agent：研究 Agent 把调查结果、证据、未决问题和下一步责任交给执行 Agent。两者共用 Envelope 是正确的。

但这里有一个重要边界：**共用交接语义，不代表共用所有权实现。** 同进程 Agent 委派可以由本地 Supervisor 协调；跨设备交接必须经过设备身份、租约和 fencing 机制。