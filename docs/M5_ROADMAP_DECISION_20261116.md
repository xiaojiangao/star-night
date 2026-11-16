# M5 路线图决策（2026-11-16）

> 状态：**已批准**。决策来源：用户于 2026-11-16 批准四项决策并补充实施约束。
> 评审依据：`docs/HANDOFF_M5_C3_1_20261116.md`、`docs/M5_ROADMAP_STATUS.md`、`docs/M5_BATCH_C3_1_CLOSURE.md`、`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`（§5/§9.4/§10）、`docs/M5_BATCH_C_GAP_REPORT.md`、`docs/M5_BATCH_C2_GAP_REPORT.md`，以及当前源码事实。
> **本决策批准路线和范围，不代表 M5.3 已实现或验收通过。**

## 1. 决策结果

| # | 决策 | 结果 | 理由 |
|---|---|---|---|
| 1 | C4 与 M5.3 的先后 | **M5.3 先，C4 后** | 先建立真实 Agent 执行能力，再根据真实执行证据设计多文件编排；没有真实循环，不提前设计工作包执行模型。 |
| 2 | M5.3 是否包含单文件写 Handler | **包含** | 只读工具只能证明 Agent 能查询；必须覆盖单文件提案、审批、应用、验证和保存。 |
| 3 | C4 的授权粒度 | **逐文件独立审批** | 包级聚合状态不能自动获得修改其他文件的授权；组审批需要新的授权范围设计，不能借 C4 引入。 |
| 4 | C4 的工作包持久化 | **首版不承诺跨重启持久化，不新增 `work_packages` 表** | 使用现有 `work_package_id` 聚合逐文件事务状态；进程重启后的工作包恢复不作为首版承诺。 |

## 2. 阶段顺序

| 顺序 | 阶段 | 内容 | 状态 |
|---|---|---|---|
| 1 | **M5.3-A** | Provider Tool Calling + 多轮 AgentRuntime 循环 + 只读工具 | ✅ 已验收冻结（2026-11-16） |
| 2 | **M5.3-B** | 单文件写 Handler + 宿主审批 + `waiting_approval` | ✅ 设计已冻结（2026-11-16）；✅ B1 已验收冻结；🟡 B2 端到端验收已执行，待签字；B3 未启动 |
| 3 | **C4 六问设计门禁** | 用真实执行记录回答六问并冻结设计 | 待 M5.3 完成 |
| 4 | **C4 薄编排实现** | 每文件独立事务，包级聚合状态 | 待设计冻结 |
| 5 | **M5.5** | Java 迁移真实任务 | 后续复核，顺序在 C4 设计完成后重新评估 |

不并行实施 M5.3 与 C4；C4 设计门禁在 M5.3 完成后再启动。

## 3. M5.3 实施约束

### 3.1 职责边界

```text
用户请求
   ↓
AgentRuntime
   ↓
Provider（只做协议适配，不执行工具）
   ↓
返回 tool_calls
   ↓
ToolRuntime（执行工具、校验、审计、结果标准化）
   ↓
工具结果回传 Provider
   ↓
继续推理
   ↓
最终回答 / partial / waiting_approval
```

必须明确区分：

- 模型提出工具调用；
- 宿主授权并执行工具；
- 工具返回结果；
- 模型根据结果继续推理。

Provider 不能直接执行工具，也不能自行授予权限。宿主负责 Approval 签发、用户交互和授权决策。

### 3.2 M5.3-A：多轮工具调用

范围：

- Provider tool-call 请求与响应适配；
- 工具调用结果回传模型；
- 多轮循环；
- 最大轮数、超时、取消、错误处理；
- 工具调用 ID 与结果关联；
- 只读工具：`workspace.list`、`file.stat`、`file.read`、`file.search`、`knowledge.search`、`project.status`；
- Mock Provider 和确定性测试。

核心行为：模型提出调用 → ToolRuntime 执行只读工具 → 结果以 `ToolResult` 回传 → 模型继续推理；预算/步数/工具调用上限耗尽时返回 `partial`，不得静默继续。

明确不做：

- 不接写工具；
- 不修改 C3.1 已冻结的文件身份、备份、安全替换、崩溃恢复协议；
- 不新增第二套检索/回答管线；
- 不把普通文本当作工具结果执行。

完成门禁：

- Mock Provider 的确定性多轮测试通过；
- 工具调用 ID 与结果一一关联；
- 预算、超时、取消、无进展终止语义可验证；
- 真实 Provider 最小循环作为验证项；缺少凭据时必须明确记录“未验证”，不得声称已支持真实模型；
- `arch:lint` 通过。

### 3.3 M5.3-B：单文件写 Handler

工具集合：

| Handler | 职责 | 权限 |
|---|---|---|
| `document.propose_edit` | 创建单文件编辑提案 | 受限 |
| `document.get_proposal` | 查询提案与差异 | 只读 |
| `document.apply_edit` | 调用 `applyWithApproval` | 需要审批 |
| `document.verify_edit` | 独立验证修改结果 | 受限 |
| `document.save` | 调用 `saveWithApproval` | 需要审批 |

必须冻结的规则：

1. Agent 可以提出修改，但不能自行生成 Approval。
2. Approval 必须由宿主交互层签发，并绑定具体文件、提案、操作和内容。
3. 工具执行必须沿用现有 ToolCall、Approval、Receipt、Recovery 路径，不允许另建一条 AI 专用写文件通道。
4. Apply 与 Save 是两个独立授权动作；已有 Apply 授权不默认获得 Save 权限。
5. 单文件写 Handler 必须复用 `applyWithApproval`、`saveWithApproval` 及既有安全链。
6. 不把多文件参数、批量 Apply/Save、组审批夹带进 M5.3-B。

### 3.4 `waiting_approval` 独立设计

现有 `agent_run` 状态机只有 `running → done/partial/failed/canceled`，没有 `waiting_approval`。不能把等待审批当成普通工具执行失败。

建议至少形成以下语义：

```text
created
   ↓
running
   ├── completed
   ├── failed
   ├── cancelled
   └── waiting_approval
             ↓
       running / rejected / cancelled
```

必须明确：

- `waiting_approval` 是等待宿主授权，不是 Agent 自主挂起后无限等待；
- 审批通过后恢复原执行上下文；
- 审批拒绝后，Agent 可以得到拒绝结果，但不能自动绕过审批再次执行；
- 超时、取消和进程中断需要明确状态语义；
- 不承诺跨重启恢复时，必须明确进程退出后等待中的 Agent Run 如何终结或标记为不可恢复；
- AgentRuntime 不持有审批权，只负责表达等待状态。

`waiting_approval` 的 Run 状态与持久化属于 M5.3-B 的独立设计点，需先评审再实现。

## 4. C4 前置门禁

M5.3 完成后，重新审查并用真实执行记录回答：

1. 多文件工作包的所有权单位；
2. 部分成功及失败的表达；
3. displaced/temp 证据隔离；
4. 单文档事务模型的复用边界；
5. 逐文件审批与授权粒度；
6. 崩溃恢复与部分完成的表达。

上述问题完成设计评审并冻结后，才允许启动 C4 实现。

### 4.1 默认方向：薄编排

```text
Work Package（只负责聚合、展示、统计）
  Document A → 独立 Proposal → 独立 Approval → 独立 Transaction → 独立 Receipt
  Document B → 独立 Proposal → 独立 Approval → 独立 Transaction → 独立 Receipt
  包级状态 = 各文件真实事务状态的聚合
```

包级状态**不代表跨文件原子提交**；每个文件独立成功/失败。

必须坚持：

- 每个文件独立事务；
- 每个文件独立审批；
- 某文件失败不回滚其他已完成文件；
- 明确表达 `partial_success`；
- 工作包状态由文件状态聚合；
- 不引入跨文件 ACID；
- 不修改 C3.1 冻结的单文件协议。

### 4.2 `work_package_id` 的边界

`edit_proposals.work_package_id` 字段已存在，但这不代表其生命周期、唯一性和并发语义已经完整。C4 设计门禁必须确认：

- 同一工作包内同一文件出现多个提案时，哪个提案有效（取代、拒绝还是并列）；
- 同一工作包内 proposal 的唯一/有效规则，以及重复提案如何选取；
- 工作包与 Run/Task 的关联方式；
- 包级状态如何从文件状态重算；
- 同一文件 Apply/Verify/Save 严格串行、不同文件受控并发的边界；
- 无跨重启持久化时，重启后如何表达“部分完成”。

## 5. 阶段边界

- **C3.1 保持冻结**：不修改文件身份、句柄来源备份、rename-away + no-replace link、`recoverFile`、Version/Receipt 幂等语义、迁移 37–41。
- **M5.3 不扩大威胁模型**，不放宽 no-replace、身份校验或证据要求。
- **C4 不引入跨文件 ACID、不默认支持组审批、不提前承诺跨重启工作包恢复。**
- **M5.5 的 Java 迁移顺序**在 C4 设计完成后重新评估。
- 浏览器、邮件、视频等能力模块不进入 M5.3/C4 范围，另行立项。

## 6. 评审依据摘要

| 事实 | 依据 |
|---|---|
| 单文件保存链已冻结 | `docs/M5_BATCH_C3_1_CLOSURE.md`；C3.1.1–1.5，迁移 37–41 |
| 写操作服务层已具备 | `EditService.applyWithApproval()` / `saveWithApproval()`（`src/core/edit-service.js:809`、`:1213`） |
| 单文件事务模型 | `edit_transactions` 一行对应一个 proposal/document，`UNIQUE(proposal_id)`（`src/core/db.js:940`） |
| 工作包字段已存在，但无工作包编排/聚合状态语义 | `edit_proposals.work_package_id`（`src/core/db.js:905`；`createProposal` 已可写入，`src/core/edit-service.js:536`） |
| 工具循环未实现 | `AgentRuntime.run()` 仍为一次 `ask()`，`used.toolCalls = 0`（`src/core/agent-runtime.js:134`） |
| 无 `waiting_approval` | `agent_run` 状态机（`src/core/state-machine.js:15`） |
| Provider 无 tool use | `src/core/providers/anthropic.js`、`openai.js` 只构造单轮 `system + user` |
| 写 Handler 未接 | `src/core/tool-catalog.js` 仅六个只读工具；`src/core/tool-handlers/` 无 `document.js` |
| 写 Runtime 边界 | `createReadOnlyToolRuntime()`（`src/core/tool-runtime.js:666`）；`scripts/arch-lint.mjs:47` |
| 无多文件编排 | 无工作包表/服务/聚合状态；M4 UI 单标签 Apply/Save |
| 不承诺 C4 跨重启 | `docs/M5_BATCH_C2_GAP_REPORT.md:366` |

## 7. 一句话

**先用 M5.3 证明 Agent 能在受控 ToolRuntime 上完成真实单文件工作，再用真实执行记录冻结 C4 的薄编排模型；C4 不新增跨文件事务，也不提前锁死工作包持久化。**
