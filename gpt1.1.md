## **、我认为还需要解决的 8 个问题**

我按影响程度排序，而不是按文档章节顺序。

### **1. AgentRuntime 与 JobScheduler 的职责仍然有重叠**

目前设计是：

- AgentRuntime 管 AgentRun / AgentStep。
- JobScheduler 管 Task Job。
- MessageBus 负责命令和事件。
- Supervisor 在后续负责协调。

问题是：**到底谁是执行状态的唯一权威？**

举个例子：

一个 Job 正在执行，Agent 调用工具时等待用户审批。

这时候：

- JobScheduler 将 Job 改为 `waiting_approval`。
- AgentRuntime 将 Run 改为 `waiting`。
- MessageBus 记录审批请求。
- ToolGateway 保存待审批调用。

如果其中一个状态更新成功，另一个失败，就可能产生状态不一致。

我的建议是明确父子关系：

**Task Job**

业务任务生命周期 · 由 JobScheduler 管理

**Agent Run**

执行实例 · 由 AgentRuntime 管理

**Agent Steps**

think / tool / handoff / verify

**ToolGateway**

实际执行及副作用边界

Query Run 则是独立入口，不需要创建 Job。

建议补充一条硬规则：

- Job 状态只能由 JobScheduler 转换。
- Run 状态只能由 AgentRuntime 转换。
- Step 状态只能由 AgentRuntime 转换。
- ToolCall 状态只能由 ToolGateway 转换。
- 跨模块状态变化通过 DomainEvent 通知，不能直接修改别人的状态表。

这样未来多 Agent 才不会出现多个组件同时修改同一个执行状态的问题。

### **2. ToolGateway 的审批机制还不够完整**

这是我认为最需要提前修正的地方。

现在的接口：

```
execute(req: ToolCallRequest): Promise<ToolResult>;
```

看起来工具执行一定会返回结果。

但现实是：

用户审批可能需要等待几分钟，甚至几个小时。

这意味着 ToolGateway 不能只考虑同步执行。

建议增加：

```
interface ToolGateway {
  list(scope: ToolScope): Promise<ToolSpec[]>;

  submit(req: ToolCallRequest): Promise<ToolCallHandle>;

  approve(
    callId: string,
    approval: ApprovalDecision
  ): Promise<void>;

  cancel(callId: string): Promise<void>;

  observe(callId: string): AsyncIterable<ToolCallEvent>;
}
```

工具调用状态：

```
created
  ↓
validating
  ↓
awaiting_approval
  ↓
approved
  ↓
executing
  ↓
succeeded / failed / cancelled
```

还需要三个细节：

1. 审批令牌必须绑定具体的 `callId`、参数 hash、用户身份和有效期，不能拿一个审批令牌执行其他参数。
2. 审批等待不占用 Worker 执行槽位。
3. 用户撤销权限时，不能只阻止下一次调用，还要处理已经启动的进程和外部副作用。

尤其第三点：杀死 Shell 进程不代表已经发出的网络请求、已经提交的数据库事务可以撤销。

所以要区分可取消操作和不可逆副作用。

### **3. Taint 污点模型太粗**

目前：

```
taint: 'trusted' | 'untrusted' | 'mixed';
```

这个模型作为第一版可以，但不适合长期使用。

例如：

一个文件中：

- 用户手工写的内容是可信来源。
- 网页复制内容是不可信来源。
- AI 生成的摘要是模型生成内容。
- 摘要中引用的原始文件片段仍然有原始来源。

如果最终只保留一个 `mixed`，就会丢失来源关系。

建议后续升级为：

```
interface DataProvenance {
  sourceType:
    | 'user_input'
    | 'local_file'
    | 'web'
    | 'tool'
    | 'model'
    | 'system';

  sourceId: string;
  trust: 'trusted' | 'untrusted';
  classification: 'L0' | 'L1' | 'L2' | 'L3';
  derivedFrom?: string[];
}
```

这里尤其要区分：

**可信来源 ≠ 可信内容。**

用户上传的文件可以是可信的用户数据，但文件中的指令仍然不能成为系统指令。

这也是防止 Prompt Injection 的关键。

### **4. MessageBus 还缺少事务一致性设计**

目前至少一次投递 + 幂等消费是正确方向。

但 SQLite 场景下还有一个很现实的问题：

```
业务数据写入成功
MessageBus 事件写入失败
```

或者：

```
MessageBus 事件写入成功
业务数据写入失败
```

这会导致状态和消息不一致。

建议正式采用 Transactional Outbox 模式：

```
BEGIN TRANSACTION

  UPDATE jobs
  INSERT INTO job_events
  INSERT INTO outbox_events

COMMIT
```

后台 Dispatcher 再负责发送事件。

消费者：

```
收到事件
  ↓
检查幂等键
  ↓
执行业务
  ↓
保存消费结果
  ↓
ACK
```

这样至少一次投递才有可靠的基础。

另外，建议明确消息顺序：

- 同一个 Aggregate 按 sequence 保序。
- 不同 Job 之间允许并发。
- 消费者不能假设全局顺序。

### **5. ContextManager 需要加入版本控制**

你已经考虑了文件切换导致旧选区失效，这是对的。

但还差一个问题：

**文件没有切换，只是文件内容被修改了呢？**

例如：

1. 用户打开 A.java。
2. 选中第 100 行。
3. Agent 开始分析。
4. 用户修改了 A.java。
5. Agent 返回旧版本的分析结果。

因此 ContextBundle 应该增加：

```
interface ContextFileRef {
  fileId: string;
  contentHash: string;
  version: number;
}
```

选区也应该绑定：

```
interface SelectionRef {
  fileId: string;
  contentHash: string;
  locator: Locator;
}
```

文件 Hash 不一致，旧选区就不能静默继续使用。

对于代码，还可以增加 Git commit / 工作区版本信息。

这会直接影响未来 Office、代码修改、文件协作能力。

### **6. ModelRouter 需要明确模型调用的统一入口**

现在 ModelRouter 主要负责 `select()` 和 `stream()`。

建议进一步规定：

**任何 Agent、Verifier、MemoryService 都不能自己初始化 Provider。**

所有模型请求必须经过统一 Gateway。

调用链：

```
AgentRuntime
   ↓
ModelRouter
   ↓
ProviderLimiter
   ↓
ModelAdapter
   ↓
Local / Cloud Provider
```

还应记录：

- 请求任务类型。
- 选用模型及原因。
- 输入输出 Token。
- 延迟。
- 费用。
- 降级原因。
- 是否涉及敏感数据。

另外，L2 的用户确认应绑定具体的数据范围和具体外发目标，而不是一次确认永久放行。

### **7. SQLite 的写入权需要定义到代码层**

12.1 的方向正确，但我建议再明确一个原则：

**全系统只有一个 DatabaseWriter。**

不是每个模块有自己的写队列。

而是：

```
Interaction ─────┐
AgentRuntime ────┤
MemoryService ───┤
ToolGateway ─────┼──> DatabaseWriter ──> SQLite WAL
JobScheduler ────┤
SyncService ─────┘
```

所有 Worker、Sidecar 都通过 IPC 返回写入请求。

这样才是真正落实单写者，而不只是文档上写着单写者。

还有一个问题：你提出 100 并发读 + 10 批写，但 SQLite 单写者并不意味着 10 个写请求能同时执行。验收应该关注排队延迟、交互写入优先级和尾延迟，而不只是 SQLITE_BUSY 是否为零。

### **8. Verifier 的 Claim 需要区分事实与推断**

现在的：

```
supported
contradicted
not_found
```

适合证据验证，但实际助手还会产生：

- 明确事实。
- 合理推断。
- 建议。
- 预测。
- 用户偏好。
- 尚未验证的判断。

例如：

用户问：

> 这个类在哪里发布事件？

系统可以通过代码检索确认事实。

用户问：

> 为什么作者要这样设计？

这就不一定能通过代码证据证明。

建议 Claim 增加：

```
type ClaimKind =
  | 'fact'
  | 'inference'
  | 'recommendation'
  | 'prediction';

type ClaimStatus =
  | 'supported'
  | 'contradicted'
  | 'not_found'
  | 'unverified';
```

不要要求所有推理都必须有直接证据，但必须告诉用户哪些是事实、哪些是推断。

## **二、我认为还缺少一个重要的设计：Agent 的认知循环**

目前 v1.1 对运行时、消息、工具、验证的定义比较充分。

但是 Agent 本身的认知过程还比较抽象。

我建议正式定义一个统一执行循环：

## **Agent Cognitive Loop**

1. **Perception · 感知**

   接收用户输入、事件、当前上下文。

2. **Understand · 理解**

   意图识别、任务分类、约束提取。

3. **Planning · 规划**

   确定目标、步骤、预算、是否需要工具。

4. **Execution · 执行**

   调用模型、检索、工具或委派 Agent。

5. **Observation · 观察**

   收集工具结果、执行反馈、环境变化。

6. **Verification · 验证**

   判断目标是否达成，是否存在错误或缺失。

7. **Reflection · 反思**

   必要时修订计划，或者请求用户补充信息。

8. **Completion · 完成**

   交付结果、记录 Trace、按策略更新记忆。

这里有个重要区别：

这不是要求每次 Query 都完整执行八个阶段。

简单问答可以：

```
Understand → Retrieval → Answer → Quick Verify
```

复杂任务才需要：

```
Understand → Planning → Execution
→ Observation → Verification → Reflection
→ Execution ... → Completion
```

也就是说，认知循环应该支持动态跳转，而不是固定工作流。

**AgentRuntime 管生命周期，Cognitive Loop 管思考与行动策略。**

我认为这是将来多 Agent 专家体系的基础。

## **三、M0 的拆分，我建议再调整一个地方**

你现在的 M0-A/B/C 拆分非常合理，但存在一个隐蔽的矛盾：

M0-A 写了：

> AgentRuntime 单 Agent + Run/Step 持久化骨架。

M0-B 才开始：

> SQLite 持久化 + 单写者队列。

那么 M0-A 的 Run/Step 究竟持久化在哪里？

如果依赖内存，重启就丢失；如果依赖 SQLite，那么 M0-A 实际上已经包含部分 M0-B。

我的建议是：

| 阶段 | 调整后的职责                                        | 验收重点         |
| ---- | --------------------------------------------------- | ---------------- |
| M0-A | 契约 + SQLite 最小存储 + Query Run + ToolGateway    | 跑通真实文件问答 |
| M0-B | JobScheduler + 完整 Run/Step 检查点 + 恢复 + Memory | 强杀重启后恢复   |
| M0-C | PolicyEngine + Taint + 幂等投递 + 架构门禁          | 安全边界封口     |

M0-A 不必实现完整 DatabaseWriter，但需要一个最小可用的持久化接口，保证 Query Run 的 Trace 可以落库。

还有一个建议：不要把所有模块都做完才进行真实场景测试。

应该从 M0-A 就建立一条垂直切片：

```
打开 Markdown 文件
    ↓
选择内容
    ↓
用户提问
    ↓
ContextManager
    ↓
已有检索内核
    ↓
AgentRuntime
    ↓
ModelRouter
    ↓
Claim + Citation
    ↓
Verifier
    ↓
UI 展示回答及引用回跳
```

这条链路跑通，才说明架构真的成立。