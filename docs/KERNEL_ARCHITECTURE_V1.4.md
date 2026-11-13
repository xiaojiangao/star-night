# StartNight 架构内核 v1.4：多人协作与通讯中枢（预留，评审合并版）

> **评审合并（2026-11-13）**：已吸收 `gpt1.4.md` / `gemini1.4.md` 的边界修订。
> 本文补完即**冻结**为 M6 预留基线：不再新增功能、不另开 v1.5、不在代码库建空表或空接口。
> 核心增量：贡献隔离工作区、主体 / 角色 / 委托权限分离、Merge 与 Publish 分离、
> 外部会话与 Agent Interaction 分离、投递状态机、统一 ToolGateway 出站、文档块锚点、消息存储约束。
>
> 输入：`KERNEL_ARCHITECTURE_V1.3.md`，以及两项新的产品判断：
>
> 1. **对接会变成多人协作**：A 做 A，B 做 B，最后要合在一起；或者一个人写第一章，另一个人写第二章。
> 2. **通讯会变成多通道入口**：飞书、微信、手表、电脑、手机同时在线；能收消息、能通知、能直接回复；未来也可能内置通讯。
>
> 本轮结论：
>
> **这两项都不在 v0.1 实现，只预留位置。**
>
> - 多人协作：**分工是切分所有权，合并是整合贡献。**
> - 通讯中枢：**通讯是边缘适配，不是内核；消息是数据，不是指令。**
>
> 状态：设计文档，尚未实现。v1.3 仍是实现基线；v1.4 只定义未来扩展边界，不改变 M0–M5 的承诺。

---

## 0. 为什么现在要留位置

这两项能力如果以后硬塞，会破坏三个已经定好的边界：

| 如果现在不想清楚 | 以后会发生什么 |
|---|---|
| 把多人协作做成“共享一个工作区、谁都能写” | 所有权、同步冲突、合并审计全部失控 |
| 把通讯消息直接塞进 `MessageBus` | 外部消息变成 Agent 指令，注入面扩大；内部事件总线被 IM 语义污染 |
| 把“收到消息”当成“获得授权” | 同事发一句“帮我执行”，系统就真的执行 |
| 把“多端在线”做成多份独立会话 | 已读、回复、通知重复；同一会话在不同设备上分叉 |
| 把多人协作和换机交接混为一谈 | 交接是单活跃所有者；协作是多主体按工作项并行 |

所以 v1.4 只做四件事：

1. 定义多人协作的最小概念与合并边界。
2. 定义通讯中枢的最小契约与安全边界。
3. 在数据模型、UI、路线图里留出位置。
4. 明确**不实现、不排期、不进入 v0.1 门禁**。

### 0.1 两份评审的采纳决定

| 评审建议 | 决定 | 理由 / 落点 |
|---|---|---|
| `ContributionWorkspace` 隔离工作区 | **采纳** | 解决“A 已合并到 v4，B 还在基于 v3 提交”的基线漂移；§1.4 / §1.5 |
| Human / Agent / Device 身份与授权分离 | **采纳，但只预留** | 统一 `ActorRef` 回答“谁发起”，授权仍由 `AuthorizationContext` 判断；不建完整组织 IAM |
| Merge 与 Publish 分离 | **采纳** | 合并成功不等于可发布；引入 `IntegratedVersion`，发布另行验证；§1.4 / §1.5 |
| External Conversation 与 Agent Interaction 分离 | **采纳** | 外部会话、通讯消息、AI 交互是三个对象；用 `InteractionLink` 关联，不合并 Session |
| 投递状态机与草稿幂等 | **采纳，拆分两个问题** | 草稿版本 ≠ 发送幂等；引入 `displayed` 与回执能力 `none / best_effort / confirmed` |
| 所有外部发送统一经 ToolGateway | **采纳** | 发送是外部副作用，不能另起一套审批 / 幂等 / 审计 |
| 撤回不是绝对可逆 | **采纳** | 只在通道支持撤回时尝试，不承诺外部消息绝对可逆 |
| 文档切分优先 Block ID / Anchor | **采纳** | 行号 / 标题名太脆弱；行号只作回退 |
| 多端草稿互斥 / 防重复回复 | **部分采纳** | 用软租约 + 活动提示 + 发送幂等；不做跨设备硬互斥 |
| `comm_messages` 不存大段正文 / Base64 | **采纳** | 只存元数据 + `content_ref`；避免打满 `DatabaseWriter` |
| v1.4 补完即冻结 | **采纳** | 不再开 v1.5，不再扩充未来功能；下一步回到 M0-A |
| 完整组织 IAM / 组织目录 | **不采纳（后置）** | 只预留 `ActorRef` / `AuthorizationContext`，不做企业身份系统 |
| 完整发布 / Release 系统 | **不采纳（M6 不做）** | 只区分 Merge / IntegratedVersion / Publish 边界，不实现发布流水线 |
| 跨设备硬锁 / 分布式互斥 | **不采纳** | 与本地优先冲突；软租约 + 幂等 + UI 提示足够 |
| 为 M6 在代码里建空表 / 空接口 | **不采纳** | 文档预留 ≠ 代码占位；代码库保持零死代码 |

**结论**：GPT 1.4 的 P0/P1 边界基本采纳；Gemini 1.4 的三个风险全部采纳。两者都支持“冻结、不实现、聚焦 M0-A”，这一点照做。

---

## 1. 多人协作：分工与合并

### 1.1 它不是什么

| 概念 | 目的 | 所有权 | 本轮结论 |
|---|---|---|---|
| **同步 Sync** | 多台设备数据最终一致 | 不变 | 已有，M2 |
| **交接 Handoff** | 把责任与继续执行能力交给另一台设备 | **转移，单活跃所有者** | 已有，M3 |
| **多人协作 Collaboration** | 多个成员按工作项并行，最后合并 | **按工作项切分，多活跃所有者** | **预留，不实现** |

多人协作**不是**：

- 不是多人实时共编同一份文档；
- 不是共享一个可写 SQLite；
- 不是把同一个任务同时交给两个人；
- 不是用 CRDT 自动解决所有语义冲突；
- 不是“谁最后保存谁覆盖”。

### 1.2 核心原则

> **分工不是共享写入，而是切分所有权；合并不是覆盖，而是贡献 + 评审 + 验证。**

具体规则：

1. **工作项是所有权单位**：一个 `WorkItem` 同一时刻只有一个负责人。
2. **不同工作项可以并行**：A 负责第一章，B 负责第二章；A 负责工具对接，B 负责 Agent 对接。
3. **同一资源仍只有一个写者**：如果两个人必须改同一个文件，先切分范围（章节 / 行段 / 符号 / 模块）；范围重叠就产生冲突，不静默合并。
4. **贡献不可变**：提交后的 `Contribution` 是只读快照，修正通过新贡献或新版本，不就地篡改。
5. **合并必须显式**：`MergeProposal` 经过评审与验证才落地；不自动把远端改动写进主版本。
6. **合并不等于交接**：合并整合的是产物；交接转移的是执行责任。
7. **身份统一，授权分开**：`ActorRef` 只回答“谁发起动作”；能不能做，由 `AuthorizationContext` 判断。

#### 1.2.1 三类主体

| 主体 | 负责 | 不能做什么 |
|---|---|---|
| **Human** | 授权、分工、评审、发布决策 | 不能绕过设备写权直接改库 |
| **Agent** | 理解、规划、执行被委托的工作 | 不能超过委托人权限；不能批准自己的贡献；不能发布 |
| **Device / Channel** | 运行环境、连接、消息传输 | 不能替人做授权决定；不能因为能收发消息就获得执行权 |

外部用户、外部 Agent、服务号都按 `external_user` / `service` 处理，不因为是“同事”就获得本地权限。

```ts
interface ActorRef {
  id: string;
  kind: 'human' | 'agent' | 'device' | 'external_user' | 'service';
  workspaceId?: string;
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

#### 1.2.2 角色与委托

```ts
interface WorkspaceMembership {
  workspaceId: string;
  memberId: string;
  roles: ('owner' | 'contributor' | 'reviewer' | 'integrator' | 'viewer')[];
  scopes: string[];          // 工作项 / 文件 / 章节范围
  status: 'active' | 'suspended' | 'revoked';
}
```

权限校验必须同时看：

- 角色；
- 工作项 / 文件 / 章节范围；
- 数据分级；
- 成员状态；
- 是否由人类委托（Agent）。

**Agent 的授权是委托权限，不能超过委托人。** 人类 A 授权 Agent 修改第一章，不代表 Agent 可以修改第二章、批准自己的贡献、对外发送或管理成员。

### 1.3 所有权分层：人、工作项、设备

这是最容易混淆的地方，必须分开：

| 层次 | 对象 | 回答的问题 | 归属 |
|---|---|---|---|
| **成员所有权** | `WorkItem.ownerMemberId` | 这件事谁负责？ | 人 |
| **分配租约** | `WorkAssignment` | 当前这段时间谁在做？ | 人 / 角色 |
| **设备写权** | `OwnershipLease` | 哪台设备有权写这个资源？ | 设备 |
| **文件 / 章节范围** | `WorkPartition` | 具体改哪一段？ | 工作项 |

- 人负责一个工作项，不代表他的所有设备都能无限写；设备写权仍由 `OwnershipAuthority` 管。
- 一台设备可以替多个成员同步数据，但不能替多个成员自动做决定。
- 人类负责人变更走 `Assignment`，**不走 `HandoffService`**；`HandoffService` 只负责设备 / Agent 执行责任的转移。
- 同一工作项要换人，先结束或转交 `Assignment`，再产生新的 `Contribution`；不能两个 owner 同时 active。

### 1.4 生命周期：隔离、合并、发布

```text
计划
  → 切分 WorkItem / WorkPartition
  → 分配 Assignment
  → 为每个贡献建立 ContributionWorkspace（记录 baseVersion + baseArtifactHashes）
  → 在隔离环境工作
  → 提交 Contribution（带 base version + 证据 + 验证）
  → 发起 MergeProposal
  → 评审 + 冲突检查 + 验证
  → Merge → IntegratedVersion
  → 最终验证
  → 可选 Publish / Release
  → 关闭工作项
```

失败分支：

```text
Contribution: draft → submitted → reviewing → merged / rejected / superseded
MergeProposal: draft → reviewing → merging → merged / conflicted / rejected / reverted
IntegratedVersion: integrated → verified → published / reverted
```

**基线漂移**：

- A、B 都从 v3 开始；A 合并成 v4；B 仍基于 v3。
- B 的贡献不能直接合并，也不能因为 `baseVersion != targetVersion` 就永久拒绝。
- 先检查 B 的修改范围与 v3→v4 的变化；不冲突则 rebase 成**新 Contribution**，冲突则人工处理。
- 旧 Contribution 不可变；rebase 不修改旧记录，只产生 `rebasedFrom` 指向旧贡献的新记录。

**Merge 与 Publish 分开**：

- `MergeProposal.merged` 只表示“已整合进工作区主版本”，不表示可发布。
- `IntegratedVersion` 记录本次合并了哪些贡献、基于哪个目标版本。
- 最终验证与 `Publish / Release` 是项目级动作，不属于 `MergeProposal`。
- 回滚不删除历史：创建新的 `IntegratedVersion`，记录 `revertsVersionId`。

### 1.5 贡献与合并的对象

```ts
interface WorkItem {
  id: string;
  workspaceId: string;
  parentId?: string;
  title: string;
  scope: WorkPartition;        // 文档章节 / 代码路径 / 模块 / 交付物
  ownerMemberId: string;
  status: 'planned' | 'assigned' | 'in_progress' | 'reviewing' | 'merged' | 'closed';
  baseVersion: number;
}

interface WorkPartition {
  artifactRefs: string[];      // 文件 / 文档 / 产物
  range?: {
    kind: 'block' | 'section' | 'line' | 'symbol' | 'module' | 'whole_file';
    blockId?: string;          // 文档优先：显式 Block ID
    anchor?: string;           // 章节稳定锚点
    start?: string;
    end?: string;
  };
  acceptance: string[];        // 该范围的验收项
}

interface ContributionWorkspace {
  id: string;
  workItemId: string;
  baseVersion: number;
  baseArtifactHashes: Record<string, string>;
  isolatedPath: string;        // Git worktree / 文件副本 / 内容寻址工作区
  status: 'active' | 'frozen' | 'submitted' | 'discarded';
  createdAt: number;
}

interface Contribution {
  id: string;
  workItemId: string;
  contributionWorkspaceId: string;
  authorMemberId: string;
  baseVersion: number;         // 基于哪个版本做的
  baseArtifactHashes: Record<string, string>;
  patchRef: string;            // diff / patch / 新版本引用
  artifactRefs: string[];
  evidence: string[];          // 引用、测试、截图、trace
  verification?: string;       // 自检结果
  rebasedFrom?: string;        // rebase 后新贡献指向旧贡献；旧贡献不可变
  status: 'draft' | 'submitted' | 'reviewing' | 'merged' | 'rejected' | 'superseded';
  createdAt: number;
}

interface MergeProposal {
  id: string;
  workspaceId: string;
  title: string;
  contributionIds: string[];
  targetVersion: number;
  status: 'draft' | 'reviewing' | 'merging' | 'merged' | 'conflicted' | 'rejected' | 'reverted';
  conflictReport?: ConflictReport;
  reviewerMemberId?: string;
  decision?: 'approved' | 'changes_requested' | 'rejected';
  integratedVersionId?: string;
  createdAt: number;
  mergedAt?: number;
}

interface IntegratedVersion {
  id: string;
  workspaceId: string;
  version: number;
  mergeProposalIds: string[];
  status: 'integrated' | 'verified' | 'published' | 'reverted';
  revertsVersionId?: string;   // 回滚建新版本，不删除历史
  verification?: string;
  publishedAt?: number;
  createdAt: number;
}
```

### 1.6 文档合并与代码合并

| 类型 | 切分方式 | 合并检查 | 失败处理 |
|---|---|---|---|
| **文档** | 优先 Block ID / 稳定 Anchor；其次章节 / 段落；行号仅回退 | 标题层级、编号、交叉引用、术语表、重复段落、锚点漂移 | 冲突可见；作者或整合者决定保留哪版 |
| **代码** | 分支 / worktree / 文件 / 模块 / 符号 | 编译、类型检查、单测、lint、冲突标记 | 测试失败阻止合并；可回滚 |
| **表格 / 数据** | 行范围 / 主键范围 / sheet | schema、主键冲突、字段类型、行数校验 | 不自动合并同主键不同值 |
| **二进制 / 设计稿** | 整个文件或版本 | 内容 hash、版本说明 | 不能文本合并；要求选择版本或重新导出 |

**文档例子**：

- A 写第一章，B 写第二章：两个 `WorkItem`，范围分别是 `chapter-1` / `chapter-2`。
- 合并时检查：章节编号是否连续、目录是否更新、交叉引用是否指向存在的章节、术语是否一致。
- 如果两人都改了“1.2 节”，这不是自动合并，而是范围冲突，必须由整合者决定。
- 文档切分优先用显式 Block ID / 稳定 Anchor；标题改名或前面插几行不能让范围漂移。没有 Block ID 时才退回章节 / 行号。

**代码例子**：

- A 做微信通道，B 做飞书通道：两个 `WorkItem`，范围分别是 `channels/wechat` / `channels/feishu`。
- 合并时跑类型检查、单测、接口契约测试；共享的 `ChannelAdapter` 接口变更必须单独评审。
- 测试失败不能合并；合并后可回滚到上一个 `targetVersion`。

### 1.7 冲突分类

| 冲突 | 例子 | 处理 |
|---|---|---|
| **基线过期** | 贡献基于 v3，主版本已到 v5 | 检查范围后 rebase 成新贡献；冲突则人工处理；不直接合、不永久拒绝 |
| **范围重叠** | 两人改同一章节 / 同一函数 | 人工选择、拆分或重做 |
| **语义冲突** | 同一术语两种定义；接口签名不兼容 | 评审 + 契约测试，不自动解决 |
| **验证失败** | 文档交叉引用断裂；代码测试失败 | 阻止合并 |
| **权限冲突** | 贡献者无权改该范围 / 数据级别超限 | 拒绝并审计 |
| **身份冲突** | 签名无效、成员被移除 | 拒绝并审计 |

### 1.8 合并门禁

合并必须经过 `Verifier`，至少检查：

- `baseVersion` 是否仍是最新或可 rebase；
- 范围是否重叠；
- 文档：标题 / 编号 / 交叉引用 / 术语；
- 代码：编译、类型、单测、lint、契约测试；
- 贡献是否带证据与验证记录；
- 数据级别是否允许进入目标工作区；
- 提交者是否为 active 成员，且角色 / scope 允许该范围；
- Agent 是否在委托权限内，是否试图批准自己的贡献；
- 合并结果是否可回滚。

没有通过验证的合并只能标 `conflicted` / `rejected`，不能标 `merged`。

合并通过后生成 `IntegratedVersion`；最终验证与 `Publish / Release` 另行执行。回滚创建一个新的 `IntegratedVersion`，记录 `revertsVersionId`，不删除旧记录。

### 1.9 与现有内核的关系

`CollaborationService` **不是新内核**，是未来的边缘适配层：

| 依赖 | 用途 |
|---|---|
| `SyncService` | 同步工作项、贡献、合并状态 |
| `OwnershipAuthority` | 保证设备写权；防止旧设备写入 |
| `Verifier` | 合并门禁与合并后验证 |
| `Interaction` | 工作项、评审、冲突的 UI 会话 |
| `HandoffService` | 只用于设备 / Agent 执行责任转移，不用于人类换班 |
| `ActorRef` / `AuthorizationContext` | 统一“谁发起”与“是否允许”；不统一授权 |
| `AuditLog` | 贡献、评审、合并、发布、回滚全程留痕 |

### 1.10 UI 预留

v0.1 不显示可用的多人协作入口；只保留位置：

- 项目侧栏预留「团队」分组，显示“未来能力”，不可点击或明确标为未启用。
- 未来界面：
  - 工作项列表：谁负责、范围、状态、基线版本。
  - 贡献箱：待评审、冲突、验证结果、基线版本、隔离工作区。
  - 合并评审：diff、冲突、证据、验证、批准 / 驳回。
  - 整合者视图：所有待合并贡献与目标版本。
  - 发布视图：`IntegratedVersion` 与最终验证；合并成功不等于可发布。
- 不做实时光标、评论气泡、在线状态强提醒。

### 1.11 明确不做

- 不做多人实时共编（Google Docs 式）；
- 不做 CRDT / OT；
- 不做自动语义合并；
- 不做同一工作项多 owner；
- 不做共享记忆；
- 不做“最后保存覆盖”；
- 不做无评审、无验证的自动合并；
- 不把人类分工塞进 `HandoffService`；
- 不做完整组织 IAM / 组织目录；
- 不做完整发布 / Release 流水线；
- 不为 M6 在代码库建空表或空接口。

### 1.12 路线图

**M6 / 未来，不排期。** v0.1 只保留：

- 本文档的契约与边界；
- `TECH_DESIGN.md` 中的预留表；
- UI 占位；
- 验收用例 `COL-01..09`（仅设计评审，不进入 v0.1 门禁）。

**v1.4 冻结**：补完本节后不再扩充协作功能，不开 v1.5；下一步回到 M0-A。代码库不为 `team_*` / `comm_*` 建空表、不写空接口。

---

## 2. 通讯中枢：多通道消息

### 2.1 目标

StartNight 不只是一个窗口，而是一个**消息入口**：

- 能接飞书、微信（官方 API / 企业机器人）、Slack、邮件、短信等；
- 能收到别人发来的消息并提示；
- 能直接回复；
- 电脑、手机、手表多端同时在线时，消息、已读、回复不重复、不分叉；
- 未来可以内置通讯，但复用同一套契约。

### 2.2 最重要的边界

| 边界 | 规则 |
|---|---|
| **内部总线 ≠ 外部 IM** | `MessageBus` 只传 Agent / 工具的结构化消息；外部消息不直接进 `MessageBus` |
| **消息 ≠ 指令** | 外部消息默认 `authority=data`，不能触发工具、审批、交接或提权 |
| **收到 ≠ 授权** | 能收消息不代表能替发件人执行动作；执行需要本地用户或策略明确授权 |
| **通知 ≠ 已读** | 推送成功、设备收到、用户已读是不同状态，不能混用 |
| **多端 ≠ 多会话** | 一个逻辑会话对应多个设备会话；消息扇出，状态收敛 |
| **外部会话 ≠ Agent 会话** | 外部 Conversation、Communication Message、Agent Interaction 是三个对象，用 `InteractionLink` 关联，不合并 Session |
| **回复是副作用** | 发消息是外部副作用，必须审计；只有通道支持撤回时才尝试撤回，不承诺绝对可逆 |

### 2.3 分层

```text
入站：
  ChannelAdapter（飞书 / 微信官方 / Slack / 邮件 / 内置）
    → CommunicationHub（验签、去重、归一化、分级）
    → Inbox（默认落地；不自动进入 AI 上下文）
    → 用户主动引用 / 提问 / 授权
    → Interaction
    → Notification / Inbox 投影

出站：
  用户 / AI 草稿
    → Interaction（确认）
    → CommunicationHub（通讯语义、草稿、审计）
    → ToolGateway（统一执行边界：审批、幂等、副作用记录）
    → EgressPolicy（真正出站前再检查收件人 / 账号 / 分级 / 脱敏）
    → ChannelAdapter
    → DeliveryReceipt
```

- `ChannelAdapter` 只负责协议差异，不拥有会话状态。
- `CommunicationHub` 不拥有 AI 上下文；它把消息放进 Inbox，由用户决定是否交给 `Interaction`。
- `Interaction` 拥有 `Session` / `Context`；决定“这条消息是否进入 AI 上下文”。
- `Notification` 是投影，不是事实来源。
- 连接、身份、授权可以复用 `DockingService`；发送必须经 `ToolGateway`，不能由 `CommunicationHub` 直接调用通道。
- `EgressPolicy` 在真正网络发送前执行；用户可能在生成草稿后修改内容，不能只在起草时检查一次。

### 2.4 通道与身份

```ts
interface ChannelAdapter {
  kind: 'feishu' | 'wechat_official' | 'slack' | 'telegram' | 'email' | 'sms' | 'builtin' | string;
  capabilities: ChannelCapabilities;
  connect(auth: ChannelAuth): Promise<ChannelSession>;
  pull(cursor?: string): Promise<InboundBatch>;
  push(message: OutboundMessage): Promise<DeliveryReceipt>;
  ack?(receipt: DeliveryReceipt): Promise<void>;
  close(): Promise<void>;
}

type ReceiptSupport = 'none' | 'best_effort' | 'confirmed';

interface ChannelCapabilities {
  directMessage: boolean;
  group: boolean;
  threads: boolean;
  attachments: boolean;
  reactions: boolean;
  readReceipt: ReceiptSupport;
  edit: boolean;
  recall: boolean;
  maxMessageBytes: number;
}
```

身份规则：

- `ExternalIdentity` 必须带 `channelId + externalUserId`，不能只靠显示名。
- 同一个人在不同通道的账号默认**不自动合并**；需要用户确认后才建立 `Person` 关联。
- 外部联系人默认 `trust=unverified`；只有通过组织目录 / 签名 / 用户确认后才升级。
- 群成员、机器人、服务号都按外部身份处理，不因为是“同事”就获得本地权限。
- 外部身份映射到 `ActorRef(kind='external_user')`，只用于审计与展示；不能直接变成 `ActorRef(kind='human')`。

### 2.5 多端在线

“手表、电脑、手机同时在线”拆成四件事：

| 能力 | 设计 |
|---|---|
| **逻辑账号** | 一个 `comm_channel_account` 对应一个外部账号；多设备共享 |
| **设备会话** | 每台设备有 `DevicePresence`：`online / away / offline`、最后活跃、通知模式 |
| **消息扇出** | 入站消息写一次，向所有活跃设备投影；用 `external_message_id` 去重 |
| **投递状态** | `pending → sent → delivered → displayed → read`，失败为 `failed`；`delivered` 不代表看见 |
| **已读同步** | `comm_read_states` 按设备记录 `last_read_message_id`；同步时取单调最大 |
| **回执能力** | 通道声明 `none / best_effort / confirmed`；没有回执不能推断已读 |
| **草稿版本** | 每台设备可有自己的草稿版本；草稿不是已发送消息 |
| **发送幂等** | 同一草稿多端发送复用同一 `idempotencyKey`；不同草稿是两条独立消息 |
| **软租约** | 可选的活动提示 / TTL 软租约，提示“另一台设备正在处理”；不做硬互斥 |
| **手表降级** | 只推摘要 / 发件人 / 会话标题；默认脱敏，不显示 L2/L3 正文与附件 |

多设备不要求强一致：

- 已读状态可以短暂落后；UI 显示“已读同步中”。
- 两个设备发送**同一草稿**：复用同一 `idempotencyKey`，只产生一条外部消息。
- 两个设备发送**不同草稿**：两条都是真实消息；UI 提示可能重复，由用户决定是否撤回 / 更正。
- 两个设备同时编辑同一草稿：产生两个草稿版本，不自动合并；发送前显示差异或提示。
- 断网设备恢复后拉取增量；不重放已确认的出站消息。
- 多端状态经 `SyncService` 同步，不强制依赖中心服务器；无云账号时可用局域网直连或用户自选中继。

### 2.6 通知

统一收件箱，至少包含：

- 私聊 / 群聊 / @我；
- 任务完成 / 失败 / 等待审批；
- 交接请求 / 对接请求；
- 提醒 / 待办；
- 系统安全事件（登录、吊销、权限变更）。

规则：

- 按通道、联系人、项目、优先级过滤。
- 免打扰时段、按会话静音、仅 @我。
- 通知点击深链到具体会话 / 任务 / 审批，不只打开首页。
- 锁屏 / 手表默认不显示 L2/L3 正文；可配置“显示摘要”。
- 通知是投影；删除通知不删除消息。

### 2.7 回复

三种模式，默认最保守：

| 模式 | 行为 | 默认 |
|---|---|---|
| **手动回复** | 用户输入，确认后发送 | ✅ 默认 |
| **AI 起草** | AI 生成草稿，用户确认后发送 | ✅ 可用 |
| **自动回复** | 白名单联系人 / 低风险场景自动发送 | ❌ 默认关闭，需显式开启 |

约束：

- 发送前显示：发给谁、通过哪个通道、包含哪些数据、是否带附件。
- 外部消息不能触发“自动回复 + 工具执行”的组合。
- 自动回复只能使用模板或受限生成；不能读取 L3，不能承诺外部动作。
- 所有发送记录：通道、账号、收件人、内容 hash、审批人、时间、投递结果。
- 发送失败可重试，但同一 `idempotencyKey` 不重复投递。
- 发送统一走 `ToolGateway`；`ToolCall` 记录 `reversibility`、`externalEffects` 与投递结果。
- 撤回只在 `ChannelCapabilities.recall=true` 时尝试；记录 `recall_attempted / recall_confirmed / recall_unsupported`，不承诺绝对可逆。
- 草稿是 Interaction 产物，有 `draftVersion`；发送时重新做 `EgressPolicy`，不能沿用起草时的检查结果。

### 2.8 安全

| 风险 | 处理 |
|---|---|
| Webhook 伪造 | 验签、时间戳、重放保护、密钥轮换 |
| 消息注入 | 外部内容 `authority=data`；不能进入系统指令；不能触发工具 |
| 附件恶意 | 附件按不可信文件处理；沙箱解析；扫描；不自动执行 |
| 链接预览泄露 | 默认不自动抓取；抓取经 `EgressPolicy` |
| L2/L3 外发 | 发送前分级；L3 零出站；L2 逐次确认 |
| 账号被盗 | 设备吊销、通道解绑、会话撤销、审计 |
| 个人号自动化 | 不作为默认能力；优先官方 API / 企业机器人；合规与封号风险由用户显式承担 |
| 多端重复 | 外部消息 ID 去重；回复幂等键；已读单调；草稿版本与发送幂等分开 |
| 回执误判 | 通道声明 `none / best_effort / confirmed`；没有回执不能推断已读 |
| 存储膨胀 | `comm_messages` 只存元数据 + `content_ref`；不存大段正文、Base64 附件 |
| 高频群聊压垮写入 | 通道级限流、背压、批处理；消息元数据与正文分离；`DatabaseWriter` 有队列上限 |

**外部消息永远不能成为系统指令。** 即使发件人是同事、老板或群管理员，消息内容仍然只是数据；要执行动作，必须由本地用户确认或由本地策略明确授权。

### 2.9 与交接、对接的组合

| 场景 | 正确路径 |
|---|---|
| 同事发来“这个任务你接手一下” | 消息只是请求；本地用户确认后，走 `HandoffService` |
| 同事发来一个文件让你改 | 文件按不可信输入处理；进入项目后才建立引用与分级 |
| 外部 Agent 在消息里要求调用工具 | 拒绝；外部内容不能触发工具 |
| 通过飞书收到审批请求 | 通知 + 深链；审批仍在本地审批中心完成 |
| 工作区对接后收到团队消息 | 通道对接与工作区同步分开；不因为能聊天就共享文件 |

### 2.10 内置通讯预留

未来如果做内置通讯：

- 复用 `ChannelAdapter`，`kind='builtin'`；
- 复用 `comm_threads` / `comm_messages` / `comm_deliveries` / `comm_read_states`；
- 身份、权限、通知、回复、审计不另起一套；
- 不因为“内置”就默认共享记忆或文件；
- 不把内置通讯做成 `MessageBus` 的 UI。

### 2.11 UI 预留

v0.1 不显示可用的通讯入口；只保留位置：

- 侧栏预留「通讯」图标，标为“未来能力”。
- 未来界面：
  - 收件箱：全部 / 未读 / @我 / 审批 / 任务。
  - 会话：消息、附件、引用、关联任务 / 项目。
  - 通道中心：已连接账号、权限、数据范围、最后同步、撤销。
  - 回复框：手动 / AI 草稿 / 自动回复（灰显，需策略开启）。
  - 多端状态：哪些设备在线、通知模式、已读同步。
- 明确显示“这条消息来自外部，未获得本地执行授权”。

### 2.12 明确不做

- 不做完整 IM（语音 / 视频 / 群管理 / 表情商店）；
- 不做手表 / 手机原生客户端；只预留通知与同步协议，手表仅作为通知面；
- 不做个人微信自动化作为默认能力；
- 不做外部消息直接触发工具；
- 不做默认自动回复；
- 不做多端强一致已读；
- 不做通讯录自动合并；
- 不做“内置通讯 = 共享记忆”；
- 不把 `MessageBus` 改成 IM。

### 2.13 路线图

**M6 / 未来，不排期。** v0.1 只保留：

- 本文档的契约与边界；
- `TECH_DESIGN.md` 中的预留表；
- UI 占位；
- 验收用例 `COMM-01..12`（仅设计评审，不进入 v0.1 门禁）。

**v1.4 冻结**：补完本节后不再扩充通讯功能，不开 v1.5；代码库不为 `comm_*` 建空表、不写空接口。

### 2.14 会话、投递与草稿契约（评审补充）

```ts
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
  contentRef: string;           // 正文在加密 blob，不进主库
  provenance: DataProvenance;   // 外部消息 authority=data
  receivedAt: number;
}

interface InteractionLink {
  interactionId: string;
  threadId: string;
  messageIds: string[];
  linkType: 'summarization' | 'reply_draft' | 'task_context' | 'reference';
}

type DeliveryStatus = 'pending' | 'sent' | 'delivered' | 'displayed' | 'read' | 'failed';

interface MessageDelivery {
  messageId: string;
  deviceId: string;
  status: DeliveryStatus;
  updatedAt: number;
}

interface Draft {
  id: string;
  threadId: string;
  deviceId: string;
  baseMessageId?: string;
  draftVersion: number;
  contentRef: string;
  status: 'draft' | 'sending' | 'sent' | 'discarded';
  idempotencyKey: string;
  leaseExpiresAt?: number;      // 软租约，仅提示，不做硬互斥
  updatedAt: number;
}
```

规则：

- `CommunicationThread` 不等于 `Interaction`；一条外部消息可被多个 `InteractionLink` 引用。
- 入站默认只进 Inbox；用户主动引用 / 提问 / 授权后才建立 `InteractionLink`。
- 草稿版本与发送幂等分开：`Draft.draftVersion` 管内容版本，`idempotencyKey` 管同一条消息不重复发送。
- 软租约只用于 UI 提示和冲突提醒；不做跨设备硬锁。
- `MessageDelivery` 的 `delivered` / `displayed` / `read` 不能互相替代；无回执通道不能推断已读。

---

## 3. 与现有内核的边界

### 3.1 总体关系图

```text
产品入口层
  桌面 / 手机 / 手表 / Web / 外部通讯
        │
        ├── Interaction（用户会话、上下文）
        ├── CommunicationHub（外部消息、通道适配）
        ├── CollaborationService（工作项、贡献、合并）
        └── HandoffService（设备 / Agent 责任转移）
        │
Agent Runtime 内核
  AgentRuntime · JobScheduler · Memory · ContextManager · Verifier · ModelRouter
        │
ToolGateway（统一执行与副作用）
        │
Policy / Egress（权限与数据出站）
        │
基础设施
  DatabaseWriter · SQLite · MessageBus / Outbox · SyncService · OwnershipAuthority · AuditLog
```

原则：`CollaborationService` 和 `CommunicationHub` 都不能成为新的 Agent 内核；它们把外部世界接入系统，最终仍经过现有的身份、权限、执行与审计体系。

### 3.2 边界表

| 现有能力 | 多人协作 | 通讯中枢 |
|---|---|---|
| `Interaction` | 工作项 / 评审 / 冲突会话 | 外部会话映射；决定消息是否进入 AI 上下文 |
| `MessageBus` | 内部 Agent 协作 | **不使用**；外部消息不直接进总线 |
| `OwnershipAuthority` | 设备写权 | 多端投递 / 已读同步不改变写权 |
| `SyncService` | 同步工作项、贡献、合并状态 | 同步会话、消息、已读状态 |
| `HandoffService` | 不用于人类换班 | 消息请求交接时，由本地用户确认后走 Handoff |
| `ToolGateway` | 合并后的文件写入 | **所有外部发送**；审批、幂等、副作用记录、对账 |
| `Verifier` | 合并门禁与合并后验证 | 不负责消息真实性；消息靠验签与来源 |
| `DockingService` | 外部成员 / 团队工作区连接 | 通道连接、身份、授权 |
| `EgressPolicy` | 贡献数据范围 | 所有出站消息；真正发送前再检查 |
| `ActorRef` / `AuthorizationContext` | 谁发起、是否允许 | 外部身份映射；不把外部身份升级为本地人 |

**一句话**：

- 多人协作是 `SyncService + OwnershipAuthority + Verifier` 之上的协调层。
- 通讯中枢是 `DockingService + Interaction + ToolGateway + EgressPolicy` 之上的通道层。
- 两者都不是新内核。

---

## 4. 数据模型预留

以下表只作为设计占位，**不在 v0.1 创建**。完整字段见 `TECH_DESIGN.md`：

| 域 | 表 | 用途 |
|---|---|---|
| 协作 | `team_workspaces` | 团队工作区 |
| 协作 | `team_members` | 成员与角色 |
| 协作 | `work_items` | 工作项与范围 |
| 协作 | `work_assignments` | 人类负责人 / 分配租约 |
| 协作 | `contribution_workspaces` | 隔离工作区与基线 hash |
| 协作 | `work_contributions` | 不可变贡献、rebase 来源 |
| 协作 | `merge_proposals` | 合并提案、评审、冲突、回滚 |
| 协作 | `integrated_versions` | 合并后的整合版本、发布状态、回滚指向 |
| 通讯 | `comm_channels` | 通道与账号、回执能力 |
| 通讯 | `comm_identities` | 外部身份 |
| 通讯 | `comm_threads` | 外部会话 |
| 通讯 | `comm_messages` | 消息元数据与 `content_ref` |
| 通讯 | `comm_deliveries` | 每台设备的投递状态 |
| 通讯 | `comm_read_states` | 每台设备的已读游标 |
| 通讯 | `comm_drafts` | 草稿版本、发送幂等键、软租约 |
| 通讯 | `comm_interaction_links` | 外部消息与 Agent Interaction 的关联 |

原则：

- 消息正文默认不直接进主库；只存 `content_ref` + 元数据；不存大段正文或 Base64 附件。
- 贡献与合并记录 append-only；修正通过新版本。
- `team_members.roles` / `scopes` 表达成员角色与范围；Agent 委托权限不得超出委托人。
- 回滚不是删除：`integrated_versions.reverts_version_id` 指向被撤销的合并。
- 所有外部 ID 带 `channelId`，不能全局裸用。
- 所有时间戳用 UTC 毫秒。

---

## 5. 路线图

| 阶段 | 内容 |
|---|---|
| **M0–M5** | **不变**；不实现多人协作，不实现通讯中枢 |
| **M6（预留，不排期）** | 多人分工与合并、通讯中枢、内置通讯的可行性验证 |
| **更后** | 实时共编、音视频、完整 IM、跨组织团队空间 |

M6 不是承诺，只是位置。只有 v0.1 的证据链、交接、对接稳定后，才评估是否进入。

**冻结规则**：

- v1.4 不再新增协作 / 通讯功能，不开 v1.5。
- 代码库不为 `team_*` / `comm_*` 建空表、不写空接口、不加未使用依赖。
- 文档预留与代码占位是两件事；文档可以先行，代码保持零死代码。
- 下一步回到 v1.3 基线下的 M0-A 垂直切片。

---

## 6. 验收（仅设计评审）

这些用例当前只验证“边界有没有写清楚”，**不验证运行时能力**：

| ID | 验收点 | 当前状态 |
|---|---|---|
| COL-01 | 工作项单 owner；不同工作项可并行；人类分配与设备写权分离 | ⚪ 预留 |
| COL-02 | 贡献带 base version、范围、证据、验证；合并不静默覆盖 | ⚪ 预留 |
| COL-03 | 文档按 Block ID / Anchor 切分；合并检查编号、目录、交叉引用、术语 | ⚪ 预留 |
| COL-04 | 代码按分支 / 模块切分；测试失败阻止合并；可回滚 | ⚪ 预留 |
| COL-05 | 成员身份、角色、数据范围、贡献签名与审计 | ⚪ 预留 |
| COL-06 | `ContributionWorkspace` 隔离工作区；基线前进后 rebase 成新贡献 | ⚪ 预留 |
| COL-07 | 角色 + scope + 数据级别联合校验；Agent 委托权限不超过委托人 | ⚪ 预留 |
| COL-08 | Merge 产生 `IntegratedVersion`；Publish 独立；回滚建新版本 | ⚪ 预留 |
| COL-09 | 文档锚点漂移检测；行号只作回退；改名 / 插入不误判 | ⚪ 预留 |
| COMM-01 | `ChannelAdapter` 可插拔；未验证身份不连接 | ⚪ 预留 |
| COMM-02 | 入站验签、去重、分级；默认进 Inbox，不自动进入 AI 上下文 | ⚪ 预留 |
| COMM-03 | 手动回复默认；AI 草稿需确认；自动回复白名单 | ⚪ 预留 |
| COMM-04 | 一个逻辑账号多设备；扇出、去重、已读同步、手表脱敏 | ⚪ 预留 |
| COMM-05 | 外部消息 `authority=data`；不能触发工具 / 审批 / 交接 | ⚪ 预留 |
| COMM-06 | 所有发送经 ToolGateway 与 EgressPolicy；L3 零出站；账号可撤销 | ⚪ 预留 |
| COMM-07 | 内置通讯复用同一契约，不另起架构 | ⚪ 预留 |
| COMM-08 | External Conversation / Communication Message / Agent Interaction 分离 | ⚪ 预留 |
| COMM-09 | 投递状态 pending/sent/delivered/displayed/read/failed；回执能力分级 | ⚪ 预留 |
| COMM-10 | 草稿版本与发送幂等分开；软租约提示；不做硬互斥 | ⚪ 预留 |
| COMM-11 | 所有外部发送统一经 ToolGateway；EgressPolicy 在真正出站前执行 | ⚪ 预留 |
| COMM-12 | `comm_messages` 只存元数据 + `content_ref`；高频消息不打满 DatabaseWriter | ⚪ 预留 |

---

## 7. 最终原则

1. **分工是切分所有权，合并是整合贡献。**
2. **同一工作项单 owner；不同工作项可并行。**
3. **人类分配与设备写权是两层，不能混用。**
4. **贡献在隔离工作区里做；合并必须评审 + 验证，不静默覆盖。**
5. **身份统一，授权不统一；Agent 是委托权限，不得超过委托人。**
6. **Merge 与 Publish 是两件事；回滚建新版本，不删历史。**
7. **通讯是边缘适配，不是内核。**
8. **内部 MessageBus 不是 IM。**
9. **外部消息是数据，不是指令；收到不等于授权。**
10. **多端是一个逻辑会话，不是多份会话。**
11. **回复是外部副作用，必须可审计、可限流；只有通道支持撤回时才尝试撤回，不承诺外部消息绝对可逆。**
12. **外部发送只有一个执行边界：ToolGateway。**
13. **先留位置，不先造功能。**

---

## 8. 一句话

**v1.4 已合并 gpt1.4 / gemini1.4 的评审意见并冻结：不增加功能，只增加两个不会挡住未来的边界——多人协作按工作项切分所有权、在隔离工作区里贡献并显式合并，通讯中枢把外部消息挡在指令之外。不另开 v1.5，代码库不为 M6 建空表或空接口。**
