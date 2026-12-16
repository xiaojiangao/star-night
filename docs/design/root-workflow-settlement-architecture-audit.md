# Root Workflow Settlement：生命周期盘点与最小改造边界

> 状态：Phase A–C implementation complete; integration validation pending  
> 盘点基线：`fix/runtime-workflow-integrity` @ `4d4244b65d036019ee0a922dfbcf3fd2b1c96db3`  
> 目标分支：`feat/root-workflow-settlement`  
> 本文记录代码盘点与当前实施边界；尚未代表完整的 Workflow Learning Package 学习链路已交付。

## 1. 结论

当前经验学习的触发边界确实过早，且学习输入与结算边界不一致：

- `EpisodeRecorder.recordFromRun()` 为每个已结束的 `agent_runs` 生成不可变 Episode。
- `AgentRuntime` 在单次 Agent Run 完成、写入 Work Verification 后，立即记录 Episode 并调用 `_scheduleExperienceLearning()`。
- `AgentToolService` 的审批恢复路径也会在子 Agent Run 结束后记录 Episode 并调用学习调度器。
- `scheduleExperienceLearning()` 只检查 Episode 快照中的 `workflow.learningEligible`，随后按 Episode ID 创建 `experience.learn` Job。
- `ExperienceLearning.learn({ episodeId })` 只读取一个 Episode 的事件和证据映射。其证据映射可以补查该 Run 的迟到验收/验证记录，但不会自动聚合同一用户工作流中其他 Agent Run 的 Episode。

因此，PR #5 解决的是阶段 Episode 的学习资格，不是根工作流的结算时机；PR #4 的 Job 与学习接口仍然以单 Episode 为单位。

**目标边界：一个 Root Workflow 是一次完整用户工作的身份、结算与学习边界；Episode 仍是不可变的阶段事实。**

## 2. 当前真实调用链

### 2.1 普通 Agent Runtime

1. `AgentRuntime.run()` 创建 `agent_runs` 行。
2. 工具循环完成后，`verifyWork()` 计算本次 Run 的技术验证和当前验收结果。
3. Runtime 更新 `agent_runs.status/outcome/verification/technical_verification/finished_at`。
4. Runtime 调用 `EpisodeRecorder.recordFromRun({ agentRunId })`。
5. Runtime 调用 `_scheduleExperienceLearning({ episode, agentRunId, ... })`。
6. 调度器创建以 `episodeId` 为输入和幂等维度的 `experience.learn` Job。

这条路径没有显式的工作流完成事件。单次 Agent Run 的终态实际上被当作完整用户工作结束。

### 2.2 Agent Tool / Apply、Verify、Save 等阶段

1. `AgentToolService.startRun()` 创建 `agent_tool_runs` 行，并保存可选的 `origin_run_id`、`proposal_id`、`transaction_id`。
2. 后台执行时创建 `AgentRuntime`；PR #5 已将当前 `agentToolRunId` 和 `workflowParentRunId` 在执行前传入 Runtime，避免投影尚未回写 `agent_run_id` 时丢失父级关系。
3. Episode 快照保存 `workflow.parentRunId`、`workflow.stage`、`workflow.learningEligible`。
4. `scheduleExperienceLearning()` 跳过 `learningEligible=false` 或存在 `parentRunId` 的子阶段 Episode。
5. 根阶段 Episode 仍会立即创建 Job；当前机制并不知道后续 Verify、Save、用户验收是否还会发生。

PR #5 的 `origin_run_id` 是父级 AgentToolRun 关联，不是独立、稳定、贯穿整条工作流的 Root Workflow ID。阶段身份目前由工具调用名称推断（proposal/apply/verify/save/task），不是完整工作流身份。

### 2.3 验收与验证证据

现有证据并非缺失，主要是尚未汇总到统一工作流输入：

- `agent_runs.verification`、`technical_verification`：单次 Run 的验证投影。
- `agent_run_acceptances`：追加式用户验收事实，按 `agent_run_id` 关联。
- `edit_verifications`：编辑事务的验证事实。
- `document_save_receipts`：保存回执。
- `edit_transactions`：Apply / Verify / Save 的事务状态与关联工具调用。
- `edit_review_acceptances`：提案操作审阅接受事实，和任务最终验收不是同一概念。
- `experience_episodes`：阶段快照，具有不可变触发器和 `snapshot_hash`。
- `experienceEvidenceMap()`：将一个 Episode 快照及该 Run 的晚到 DB 证据映射为 Claim 可引用的证据集合。

需要特别避免把 `edit_review_acceptances`（编辑操作审阅）误当作整个用户任务的最终接受，也不能把某个阶段的 `agent_runs.outcome` 当成根工作流最终结果。

## 3. 现有模型与职责边界

| 现有对象 | 当前职责 | 保留方式 |
|---|---|---|
| `agent_tool_runs` | 异步 Tool Run、父级来源、阶段运行投影 | 增加显式 Root Workflow 关联，不替代现有父子关系 |
| `agent_runs` | 一次 Agent 执行事实及本次技术验证/验收投影 | 增加所属 Root Workflow ID |
| `experience_episodes` | 不可变的单次 Run 快照 | 继续保留，不合并、不覆盖 |
| `agent_run_acceptances` | 单次 Agent Run 的追加式用户验收 | 作为结算证据来源 |
| `edit_transactions` / `edit_verifications` / `document_save_receipts` | 文档交付事实 | 作为结算证据来源 |
| `jobs` / `JobService` | 持久异步任务、幂等、重试 | 继续复用 |
| `ExperienceLearning` | Claim 提议与证据归属验证 | 将输入从 Episode 扩展为 Workflow Learning Package |
| `ExperienceStore` / lifecycle | 经验版本和生命周期 | 继续复用 |

## 4. 目标最小模型

不新增第二套 Episode、Verification、Acceptance 或 Job 系统。新增的概念只限于：

1. **Root Workflow**：完整用户工作的稳定身份及当前生命周期投影。
2. **Workflow Settlement**：每次结算的不可变版本、最终结果、证据视图与学习就绪判定。
3. **Workflow Learning Package**：结算版本内的不可变学习输入快照；作为 Settlement 的内容，不另建可独立修改的平行事实库。

### 4.1 Root Workflow 身份

每个完整用户工作必须有稳定的 `workflowId`，并在所有阶段显式传递：

- 普通 Ask / 单次 Agent Run：由 Runtime 为根 Run 建立 Workflow，通常可用新 Workflow ID；不能依赖是否存在 Save。
- Agent Tool 根执行：创建根 AgentToolRun 时建立 Workflow ID。
- Apply / Verify / Save 等子阶段：继承同一 Workflow ID，同时保留 `origin_run_id` 表达直接父级。
- Episode：将 `workflowId` 和阶段身份写入快照；历史 Episode 不回写。

`learningEligible` 继续表达 Episode 是否属于可参与根工作流学习的阶段证据；它不表达结算是否完成。

### 4.2 两层持久化

建议新增两张表，而不是将结算状态塞进可变 Episode：

- `root_workflows`：当前生命周期投影（workflow ID、类型、状态、根 Run、创建/更新时间、必要的策略元数据）。
- `workflow_settlements`：追加式结算版本（workflow ID、version、trigger、outcome、learning_ready、reason codes、evidence view、learning package、package hash、created_at），对既有版本禁止 UPDATE / DELETE。

Root Workflow 投影可以更新；Settlement 及其中的 Learning Package 不可变。每次迟到验收、补充验证、用户纠错或后续推翻，重新结算并追加版本。

### 4.3 Learning Package

Package 至少包含：

- `workflowId`、Settlement ID / version、workflow type。
- 根任务意图与最终交付摘要。
- 全部可参与学习的 Episode ID、snapshot hash、阶段及其结果。
- 汇总证据引用：工具结果、观察、文件/事务变化、独立验证、保存回执、用户验收。
- 每个引用的来源类型、来源 ID、Hash（可获得时）、归属 Episode / Run。
- 最终 Outcome、证据完整性、缺失项、策略判定原因。

Package 不复制可变业务对象作为权威事实；它保存稳定引用与 Hash。Claim 仍必须引用具体 Episode / Evidence，且校验范围应从单 Episode 扩展到 Package 允许的证据集合。

## 5. 结算与学习策略

### 5.1 结算触发

结算由工作流生命周期事件驱动，不由 Apply / Verify / Save 某个工具阶段驱动：

- Runtime 根任务进入终态：可触发一次初始结算。
- 宿主明确结束/放弃/取消工作流：触发结算。
- 用户接受或拒绝结果：追加证据并触发新结算。
- 晚到的独立验证、保存回执或其他必要证据：触发新结算。
- 后续纠错/推翻：触发新结算，保留历史版本并评估已生成经验的影响。

没有 Save 的只读/分析任务，仍可在根 Run 终态结算；不要求人为制造 Save 阶段。

### 5.2 Outcome 与 Learning Readiness 分离

Outcome 至少统一为：

- `success`
- `partial_success`
- `failed`
- `blocked`
- `unverified`
- `overturned`

`learningReady` 必须是策略判定结果，并带有原因/缺失证据，而不是仅由 Outcome 或 Save 状态推导。

建议默认策略：

- Success：按 Workflow Type 检查必要证据后，可形成正向经验。
- Partial Success：默认不自动形成正向经验；允许提炼已被证据支持的局部成功、失败、限制和恢复经验。
- Failed / Blocked：不形成正向成功经验；允许提炼失败原因、风险和恢复经验，但必须有足够证据。
- Unverified：保留 Episode / Workflow，暂不生成学习 Job；等待迟到验证或验收。
- Overturned：停止将旧结算作为当前有效结果；触发现有 Experience contested / overturned 影响分析。

“允许提炼经验”与“允许形成正向成功经验”必须是两个独立策略判断。

### 5.3 幂等与迟到事件

Learning Job 的幂等维度应从 Episode ID 改为：

`experience.learn:<workflowId>:<settlementVersion>:<packageHash>`

Job payload 绑定 Workflow ID、Settlement ID、version、packageHash。重试同一结算版本不得创建重复 Job；迟到证据形成新结算版本时允许产生新 Job。旧 Job 必须保留其原 Settlement / Package 引用，不能被新版本静默改写。

## 6. 关键实现边界

1. `EpisodeRecorder` 只负责阶段事实采集，不负责决定根工作流何时结算。
2. 新增 `RootWorkflowService`（或等价单一服务）负责身份、阶段关联、事件登记、结算版本和 readiness policy。
3. 结算时重新从权威表读取阶段 Episode、验证、事务、回执和验收事实；不能仅拼接最初 Episode JSON。
4. Learning Package 生成后固定 Hash；模型只能基于该 Package 提出 Claim。
5. `ExperienceLearning` 校验 Claim 的证据引用必须属于 Package，并且每条 Claim 仍指向具体 Episode / Evidence。
6. JobService 继续负责持久化、批处理 Lane、重试和幂等；不另建学习队列。
7. `resumePendingExperienceLearning()` 只能恢复绑定到有效 Settlement / Package 的 Job；旧的单 Episode Job 需要兼容/迁移策略，不能被误当成已结算 Workflow Job。
8. 任何学习失败不得影响已完成的用户工作；任何结算失败都必须留下可诊断状态，不得默认为 ready。

## 7. 实施顺序与验收矩阵

### 阶段 A：身份与结算模型

- 新增 Workflow ID 持久化及父子阶段继承。
- 新增 RootWorkflowService 与两张最小表。
- 定义根工作流终态、取消/放弃、迟到验收/验证和纠错事件。
- 保持现有 Episode 不可变。

### 阶段 B：Evidence View 与 Learning Package

- 从同一 Workflow 下所有 Episode 和权威证据表构建 Package。
- 验证所有引用的项目归属、Episode 归属和 Hash。
- 增加 Package Hash 和不可变约束。

### 阶段 C：学习调度切换

- 移除 Episode capture 后立即创建单 Episode Learning Job 的行为。
- 仅由 Settlement 的 `learningReady` 结果创建 Job。
- 将学习输入和幂等键切换为 Settlement / Package。
- 保留已有 ExperienceStore 和 lifecycle。

### 阶段 D：回归

| 场景 | 预期 |
|---|---|
| 普通 Ask / 只读分析，无 Save | 根 Run 终态可结算；按证据策略判断 ready |
| Apply 后 Verify / Save 尚未完成 | 初始结算不得提前生成完整交付正向经验 |
| Apply → Verify → Save | 三阶段 Episode 归属同一 Workflow；一次最终 Package 汇总全部阶段 |
| 无用户验收要求 | 不因缺少 Acceptance 永久阻塞 |
| 明确要求用户验收 | 验收前不得满足对应的 ready 条件 |
| 用户晚到接受/拒绝 | 新增 Settlement 版本，旧版本保留 |
| Failed / Blocked 且有恢复证据 | 可形成失败/恢复经验，不形成虚假的成功经验 |
| Partial Success | 按策略拆分可学习的 Claim，不整体放行正向经验 |
| Unverified | 不创建学习 Job，保留待结算状态 |
| 重复结算 / 重试 | 同一版本与 Package Hash 只创建一个 Job |
| 已生成经验后被推翻 | 新 Settlement 版本 + 现有 Experience lifecycle 影响分析 |
| 多项目 / 不同身份 | 证据和 Workflow 严格项目隔离，不跨项目拼包 |

## 8. 本次盘点明确的未决实现细节

这些是实现时必须从现有 API / 宿主契约中逐一确认的点，不应由阶段工具名猜测：

- 哪个宿主操作表示“用户工作已结束”，与某个 Agent Tool 阶段结束严格区分。
- 对没有明确结束事件的普通 Run，Runtime 终态是否直接视为工作流终态（默认是）。
- `origin_run_id` 当前表达直接父级；多层嵌套时如何解析并持久化 Root Workflow ID。
- 用户验收究竟绑定单个 Agent Run，还是需要明确绑定 Root Workflow；不能把某一阶段的验收自动外推到全流程。
- 迟到验证/验收事件通过哪个服务入口统一触发重新结算，保证事件写入与结算调度不会出现丢失窗口。
- 旧的 `experience.learn` Job 如何处理：只允许历史兼容完成，还是在迁移后重新绑定到一个可证明的 Workflow Settlement。不得猜测或补造历史结算。

---

**验收原则：** 只有当学习 Job 的输入是可追溯、不可变、覆盖整个根工作流的 Learning Package 时，Root Workflow Settlement 才算完成。仅仅延迟现有 `learn({ episodeId })` 调用，不算完成。


## 9. 当前实现状态与下一轮测试

### 9.1 已实现

- Schema migration 64：`agent_runs.workflow_id`、`agent_tool_runs.workflow_id`、`root_workflows`、不可变 `workflow_settlements`。
- `RootWorkflowService`：创建/读取 Workflow、结算版本、证据汇总、Package Hash、幂等结算。
- `AgentToolService`：新建根 Tool Run 时创建 Workflow；子阶段通过 `originRunId` 继承同一 ID；阶段结束不再触发旧的单 Episode 学习 Job。
- `AgentRuntime`：将 Workflow ID 写入 Agent Run；Episode 快照保留 Workflow ID；普通自动终态路径可结算，Agent Tool 路径保持显式结算。
- `POST /api/agent-tools/workflow/settle`：宿主明确结束完整工作流时提交最终 Outcome 和验收要求。
- 用户验收晚到：如果已有 Settlement，验收接口会触发新结算版本；历史版本保持不变。
- `ExperienceLearning.learnWorkflow({ settlementId })`：验证 Settlement / Package Hash、Episode Snapshot Hash、Workflow 归属；将所有 Episode 证据合并为模型输入；每条 Claim 的证据仍绑定具体 Episode。
- Learning Job：幂等键改为 `workflowId + settlementVersion + packageHash`；支持 Settlement Job 恢复；未就绪的 Settlement 不创建 Job。
- 失败/阻断工作流可以在有失败证据时进入诊断性提炼；`partial_success` 不会被标记为正向经验。

### 9.2 当前自动化验证

最近一次代码验证 GitHub Actions（commit `c08b122dc7c7a604557d9bf3ef9b245292b8e6a8`）：

- Architecture lint：PASS
- Experience Foundation tests：153 PASS / 0 FAIL / 1 SKIP
- PR #6：Draft，Base `fix/runtime-workflow-integrity`，Head `feat/root-workflow-settlement`。

### 9.3 仍需真实集成验证的边界

1. 宿主/UI 还需要在完整工作结束时调用 Settlement API；不能在 Apply 完成时调用。
2. readiness policy 已支持用户验收、技术验证、Save Receipt 和 requiredEvidence 声明；还需要将不同 Workflow Type 的策略集中配置并由宿主按任务类型选择。
3. 晚到验收会重新结算；晚到的其他验证/回执需要宿主再次调用 Settlement API。
4. 已生成经验被后续推翻时，Settlement 版本与 Experience contested/overturned 的自动影响分析尚未全部串通。
5. 历史 AgentToolRun / Episode 不会被猜测性回填 Workflow ID；本轮先保证新建工作流的身份链路。
6. 真实 DeepSeek Apply → Verify → Save 端到端评测尚未执行；CI 使用确定性测试 Provider，不等于真实模型质量验收。

### 9.4 下一轮真实测试步骤

1. 启动新版本服务，执行一个包含 Apply、Verify、Save 的真实文档交付任务。
2. 检查三个 AgentToolRun、AgentRun 和 Episode 的 `workflowId` 一致；Episode 的阶段资格仍各自保留。
3. Apply / Verify / Save 各阶段完成后，确认没有提前创建 `experience.learn` Job。
4. 宿主调用 `POST /api/agent-tools/workflow/settle`，Outcome=success，并按任务要求设置 `requireAcceptance`。
5. 检查 Settlement Package 覆盖所有阶段 Episode、Snapshot Hash、工具证据、验证/保存/验收证据；Learning Job 只绑定该 Settlement Version 和 Package Hash。
6. 在用户验收晚到场景中，检查产生新 Settlement 版本、新 Package Hash 和新 Job；重复提交同一事件不得重复创建 Job。
7. 另测无 Save 的只读任务、失败恢复、partial_success、未验证阻断和跨项目隔离。

**当前可以进入真实 API / DeepSeek 集成测试，但不能把本轮 CI 绿灯解释为整个工作流生命周期已经通过生产验收。**
