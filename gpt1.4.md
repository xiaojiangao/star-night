# **StartNight v1.4 架构评审**

我的总体判断：**v1.4 的克制是正确的，而且这次比单纯增加两个功能更有架构价值。**

你没有把多人协作和通讯中枢直接塞进 AgentRuntime，而是把它们放在现有内核之上的扩展层。这是正确的方向。

尤其是两个原则：

- 多人协作：分工是切分所有权，合并是整合贡献。
- 通讯中枢：通讯是边缘适配，消息是数据，不是指令。

我赞同。

但我会提出一个更深层的判断：v1.4 实际上暴露出了 StartNight 未来需要管理的三种不同主体：

1. **Agent**：负责理解、规划和执行。
2. **Human**：负责授权、分工、评审和决策。
3. **Device / Channel**：负责运行环境、连接和消息传输。

这三种主体不能共用一套身份和权限模型。v1.4 已经开始区分它们，但还需要把这个边界写得更明确。



结论：预留方向通过

建议补充 7 项设计约束



## **一、多人协作：方向正确，但还缺一个核心概念——贡献的隔离环境**

你提出：

> 一个 WorkItem 同一时刻只有一个负责人，不同 WorkItem 可以并行。

这很好。但 `WorkItem` 只解决了责任归属，没有完全解决实际工作时的写入隔离。

举个例子：

- A 负责第一章。
- B 负责第二章。
- 两个人都从文档 v3 开始工作。
- A 提交第一章，整合者合并成 v4。
- B 还在基于 v3 修改第二章。

这时 B 的贡献未必有冲突，但它的基线已经过期。

所以不能简单规定 `baseVersion != targetVersion` 就拒绝合并，也不能允许它直接合并。

建议加入一个概念：**Contribution Workspace（贡献工作区）**。

```
interface ContributionWorkspace {
  id: string;
  workItemId: string;

  baseVersion: number;
  baseArtifactHashes: Record<string, string>;

  isolatedPath: string;
  createdAt: number;

  status:
    | 'active'
    | 'frozen'
    | 'submitted'
    | 'discarded';
}
```

流程变成：

```
主版本 v3
   ├── A 的隔离工作区
   │      └── Contribution A
   │
   └── B 的隔离工作区
          └── Contribution B

A 合并 → 主版本 v4

B 提交
   ↓
检查 B 修改范围与 v4 的变化
   ├── 不冲突 → Rebase / 验证
   └── 有冲突 → 人工处理
```

这里有一个关键细节：

**贡献的原始内容必须不可变，Rebase 产生新贡献，不能修改旧贡献。**

这与你的 `Contribution` 不可变原则完全一致。

另外，代码工作区可以采用 Git Worktree；文档工作区可以采用文件副本、章节 Patch 或内容寻址版本。不要为了统一接口，强迫所有文件类型使用 Git。

## **二、多人协作需要增加权限主体，而不是只增加 ownerMemberId**

目前：

```
ownerMemberId: string;
```

不足以描述多人工作区的权限。

至少有四种角色：

| 角色        | 权限                   |
| ----------- | ---------------------- |
| Owner       | 管理工作区、成员和规则 |
| Contributor | 负责被分配的工作项     |
| Reviewer    | 评审贡献、提出修改     |
| Integrator  | 决定合并、发布和回滚   |

这四种角色不一定是四个人。同一个人可以承担多个角色。

建议增加：

```
interface WorkspaceMembership {
  workspaceId: string;
  memberId: string;

  roles: (
    | 'owner'
    | 'contributor'
    | 'reviewer'
    | 'integrator'
  )[];

  scopes: string[];
  status: 'active' | 'suspended' | 'revoked';
}
```

权限校验不能只检查角色，还要检查工作项范围、数据分级和成员状态。

特别是 Agent 不能继承人类成员的全部权限。

例如 A 授权 Agent 修改第一章，不代表 Agent 可以：

- 修改第二章；
- 批准自己的贡献；
- 将内容发送到外部通道；
- 管理其他成员。

**Agent 的授权应当是委托权限，而且不能超过委托人的权限。**

这是未来多人协作安全模型的基础。

## **三、合并流程需要明确区分 Merge 与 Publish**

你现在的 `MergeProposal` 最后是 `merged`，但合并到工作区主版本，不代表已经正式交付或发布。

例如：

- B 写完第二章。
- A 写完第一章。
- 两章合并成功。
- 整份文档还没有通过最终审核。

建议把生命周期区分成：

```
Contribution
    ↓
MergeProposal
    ↓
Merge
    ↓
IntegratedVersion
    ↓
Final Verification
    ↓
Publish / Release
```

这样就不会把“代码合并成功”和“产品可以发布”混在一起。

建议 `MergeProposal` 只负责整合贡献，最终发布交给项目级的发布流程。

还有一个问题：`reverted` 不应该意味着历史合并记录消失。回滚应当创建一个新的版本，记录它撤销了哪个合并。

这能保证审计链始终完整。

## **四、通讯中枢：最重要的是区分 Message、Conversation 和 Interaction**

这是 v1.4 第二个值得深入的地方。

你现在的分层：

```
ChannelAdapter
    ↓
CommunicationHub
    ↓
Interaction
    ↓
Notification / Inbox
```

总体正确，但有一个潜在问题：

**外部通讯会话不一定等于 Agent 会话。**

例如：

- 飞书里同事给你发了一条消息。
- 你在电脑上看到通知。
- 你让 StartNight 总结这条消息。
- Agent 生成了一份分析。
- 你又把分析作为回复草稿发回飞书。

这里实际上存在三个不同对象：

| 对象                  | 作用                         |
| --------------------- | ---------------------------- |
| External Conversation | 飞书、微信等外部平台上的会话 |
| Communication Message | 外部平台实际收发的消息       |
| Agent Interaction     | 用户与 StartNight 的 AI 交互 |

三者需要关联，但不能合并成同一个 Session。

建议补充：

```
interface CommunicationThread {
  id: string;
  channelId: string;
  externalThreadId?: string;

  participants: ExternalIdentity[];

  lastMessageAt?: number;
  status: 'active' | 'archived' | 'muted';
}

interface CommunicationMessage {
  id: string;
  threadId: string;

  externalMessageId: string;
  sender: ExternalIdentity;

  direction: 'inbound' | 'outbound';
  contentRef: string;

  provenance: DataProvenance;
  receivedAt: number;
}

interface InteractionLink {
  interactionId: string;
  threadId: string;
  messageIds: string[];

  linkType:
    | 'summarization'
    | 'reply_draft'
    | 'task_context'
    | 'reference';
}
```

这样一条外部消息可以被多个 Agent Interaction 引用，而不需要复制成多份消息。

同时，用户可以把同一条消息关联到不同项目，且不会让不同项目的上下文互相污染。

### **另一个重要问题：CommunicationHub 不应该拥有 AI 上下文**

你已经规定 CommunicationHub 不拥有 AI 上下文，我完全赞同。

再补一条：

- 入站消息默认进入 Inbox。
- 用户主动引用、提问或明确授权后，才进入对应 Interaction。
- Agent 生成的回复草稿属于 Interaction 产物。
- 真正发送时重新通过 EgressPolicy 和 ToolGateway。

这样就形成了完整闭环：

```
外部消息
   ↓
验签 / 去重 / 身份识别
   ↓
Inbox
   ↓
用户选择处理
   ↓
Interaction
   ↓
Agent 分析 / 起草
   ↓
用户确认
   ↓
EgressPolicy
   ↓
ToolGateway
   ↓
外部通道发送
```

外部消息永远是输入数据，不会因为它进入了 Agent 上下文就自动升级成指令。

## **五、通讯多端：需要区分投递、接收、展示、已读**

你已经区分了通知成功、设备收到、用户已读，这是很好的。

但建议把消息投递状态机写清楚。

例如：

```
interface MessageDelivery {
  messageId: string;
  deviceId: string;

  status:
    | 'pending'
    | 'sent'
    | 'delivered'
    | 'displayed'
    | 'read'
    | 'failed';

  updatedAt: number;
}
```

这里有三个细节：

1. `delivered`：设备收到，不代表用户看见。
2. `displayed`：客户端实际展示，不代表用户读完。
3. `read`：用户明确读取或符合客户端定义的已读条件。

此外，不同通道的能力不同。有的平台没有已读回执，不能把没有回执当作未读。

所以 `ChannelCapabilities` 最好描述的不只是是否支持，还要描述能力的可靠程度：

```
type ReceiptSupport =
  | 'none'
  | 'best_effort'
  | 'confirmed';
```

还有一个需要调整的细节：

你写了多个设备同时回复，两个回复都是真实消息。

这个判断正确，但要防止双重发送：

- 两个设备同时编辑同一草稿，可以产生两个草稿版本。
- 两个设备同时点击发送，如果是同一个 OutboundMessage，应使用同一个 `idempotencyKey`。
- 如果是两条独立消息，则允许发送两条，并明确提示。

**草稿版本控制和发送幂等性是两个不同问题。**

## **六、通讯与工具层：不要让发送消息绕过 ToolGateway**

你写：

> 发送消息作为外部副作用。

这点很重要。

我建议把所有外部出站操作统一纳入执行边界：

| 操作              | 执行入口    |
| ----------------- | ----------- |
| 本地文件写入      | ToolGateway |
| Shell / 脚本      | ToolGateway |
| 邮件发送          | ToolGateway |
| 飞书发送          | ToolGateway |
| 微信官方 API 发送 | ToolGateway |
| MCP 外部写操作    | ToolGateway |
| 外部文件上传      | ToolGateway |

CommunicationHub 负责通讯语义，ToolGateway 负责执行与副作用。

也就是说：

```
CommunicationHub
      ↓
OutboundMessage
      ↓
ToolGateway
      ↓
EgressPolicy
      ↓
ChannelAdapter
      ↓
DeliveryReceipt
```

这样可以避免将来出现两个权限体系：

- 文件工具有审批；
- 飞书发送却自己实现了一套审批；
- 邮件发送又有另一套授权。

权限、幂等、审计和副作用记录都应该有统一的执行边界。

另外，`EgressPolicy` 应在真正出站前执行，并校验目标收件人、通道账号、数据分级和内容范围。不能只在 AI 生成草稿时检查一次，因为用户可能在发送前修改内容。

## **七、我建议增加一个统一的 Identity & Authority 概念**

这是我认为 v1.4 最值得预留的一个横向能力。

目前设计里出现了：

- `memberId`
- `deviceId`
- `actorId`
- `externalUserId`
- `agentId`
- `ownerMemberId`

这些标识各自合理，但未来容易出现权限判断混乱。

建议增加一个统一身份引用：

```
interface ActorRef {
  id: string;

  kind:
    | 'human'
    | 'agent'
    | 'device'
    | 'external_user'
    | 'service';

  workspaceId?: string;
}
```

但要注意：这不是说所有主体共用一个权限。

身份统一只是为了回答：

**是谁发起了这个动作？**

真正授权仍然要通过独立的授权模型判断：

```
interface AuthorizationContext {
  actor: ActorRef;
  delegatedBy?: ActorRef;

  resourceId: string;
  action: string;

  scope: string[];
  dataClassification: string;

  expiresAt?: number;
}
```

例如：

- 人类 A 授权 Agent 修改第一章。
- Agent 使用设备 B 执行文件写入。
- 文件写入经过 ToolGateway。
- DatabaseWriter 校验当前设备写权。
- AuditLog 记录发起者、委托人、执行设备和结果。

这样多人协作、通讯、工具调用、设备交接就能共用身份审计语义，而不是每个模块重新发明一套。

这项能力可以先作为接口预留，不必在 v0.1 实现完整组织身份系统。

## **八、我建议 v1.4 再补一张总体架构关系图**

目前两个扩展域各自有边界，但还缺一张能说明它们如何接入现有内核的总图。

我建议未来结构是：

**产品入口层**

桌面 / 手机 / 手表 / Web / 外部通讯

**Interaction**

用户会话、上下文

**CommunicationHub**

外部消息、通道适配

**CollaborationService**

工作项、贡献、合并

**HandoffService**

设备与 Agent 责任转移

**Agent Runtime 内核**

AgentRuntime · JobScheduler · Memory · ContextManager · Verifier · ModelRouter

**ToolGateway**

统一执行与副作用

**Policy / Egress**

权限与数据出站

**基础设施层**

DatabaseWriter · SQLite · MessageBus / Outbox · SyncService · OwnershipAuthority · AuditLog

这里有个原则：CollaborationService 和 CommunicationHub 都不能成为新的 Agent 内核。它们负责把外部世界接入系统，最终仍然经过现有的身份、权限、执行和审计体系。

## **九、v1.4 的最终修改建议**

| 优先级 | 修改内容                                        | 处理方式          |
| ------ | ----------------------------------------------- | ----------------- |
| P0     | ContributionWorkspace 隔离工作区                | 补充概念和契约    |
| P0     | Human / Agent / Device 身份与授权分离           | 预留统一 ActorRef |
| P0     | Merge 与 Publish 分离                           | 修订生命周期      |
| P1     | External Conversation 与 Agent Interaction 分离 | 补充消息关联模型  |
| P1     | 消息投递状态机与草稿幂等                        | 补充契约          |
| P1     | 所有外部出站操作统一经过 ToolGateway            | 修订通讯架构图    |
| P1     | 撤回能力不是绝对可逆                            | 增加通道能力约束  |

还有一个小修正：文档中的“回复是外部副作用，必须可审计、可撤销”，建议改成：

**回复是外部副作用，必须可审计；只有通道支持撤回时才能尝试撤回，不能承诺外部消息绝对可逆。**

## **十、最终评价**

**StartNight v1.4**

# **9.3 / 10**

架构设计评价，不代表实现完成度。

| 维度               | 判断               |
| ------------------ | ------------------ |
| 多人协作边界       | 很好               |
| 贡献与合并模型     | 很好，需隔离工作区 |
| 通讯中枢分层       | 很好               |
| 外部消息安全       | 很好               |
| 多端状态           | 还需细化           |
| 身份与授权         | 需要统一预留       |
| 对现有内核的侵入性 | 很低               |

我特别赞成你在最后强调的：**M0–M5 不变，M6 只是预留，不是承诺。**

因为现在最危险的不是架构设计不够丰富，而是架构设计越来越完整，真正可运行的软件却迟迟没有出来。

我建议把版本关系固定下来：

| 版本 | 定位                         |
| ---- | ---------------------------- |
| v1.1 | 核心模块与分层               |
| v1.2 | 状态权威、异步执行、设备交接 |
| v1.3 | 实现基线与可靠性修订         |
| v1.4 | 多人协作、通讯中枢扩展边界   |
| v0.1 | 实际交付版本，按 M0–M5 推进  |

**我的最终建议：v1.4 补完上述边界后就冻结，不再扩充未来功能。**