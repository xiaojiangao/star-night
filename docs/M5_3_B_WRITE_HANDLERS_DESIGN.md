# M5.3-B 写 Handler 设计门禁（v3）

> 日期：2026-11-16
> 状态：**设计已冻结（2026-11-16，签字通过）**。冻结的是设计门禁，不是 B1 实现验收或 M5.3-B 整体功能验收。
> 冻结基线提交：`e45f5e6`（v3 D1–D4）。接口具体签名可在实现阶段确定，但不得改变本文安全语义。
> 依据：`docs/M5_ROADMAP_DECISION_20261116.md` §3.3/§3.4、`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` §4.3/§6.2/§7.3、`docs/M5_BATCH_C3_1_CLOSURE.md`，以及 C1–C3.1 当前源码。
> 本文件只回答“怎么写”，不修改 C3.1 冻结协议，不引入多文件或组审批。

## 0. v2 修订记录

v1 的九项决策已全部评审同意；v2 只补四项必须的设计约束，不扩大范围：

1. **ApprovalGrant 定向绑定**：审批凭证只授权原始待恢复调用，不作为整个 ToolContext/Run 的通用能力。
2. **写工具 callId 状态机**：区分 `proposed / awaiting_approval / approved / executing / completed|failed|unknown`，明确“恢复”不是“重复执行”。
3. **Checkpoint 一致性、内容保留与 Session 生命周期**：Wait 与 Run 状态同事务；模型可见预览与本地证据分离；Session 清理规则明确。
4. **单实例锁与 process_instance_id 清理保护**：单实例不是假设，是启动前置条件；旧 Wait 清理必须有所有权与审计。

同时把 **Kill Switch 统一撤销与并发顺序**写入 B4 验收矩阵。

v3 完成最终门禁 D1–D4：

- **D1**：Approval 接口归属 `ExecutionApprovalService`；签名留实现阶段；API 层不得直接读写审批表。
- **D2**：Checkpoint 在 Wait 终态后最多保留 30 天；未解决 Wait 不受该策略删除；业务证据独立。
- **D3**：`unknown` 与 C3.1 `recovery_required` 分层映射；审批已消费/Intent 前崩溃不得重跑 Handler。
- **D4**：新增 `project_execution_controls`；阻断先持久化；generation 防止旧恢复请求绕过。

### 0.1 冻结记录（2026-11-16）

签字通过，M5.3-B v3 设计进入冻结基线：

1. 六个 Document Handler 的职责与工具契约。
2. Review Acceptance、Apply Approval、Save Approval 三种语义。
3. ApprovalGrant 单次调用定向授权。
4. Wait / AgentRun 状态机及 Checkpoint 一致性。
5. 写调用 callId 状态机及 unknown 恢复规则。
6. Kill Switch 统一撤销机制。
7. C3.1 作为唯一安全文件写入事务链。
8. 单实例、进程身份和 Session 生命周期约束。
9. B1–B4 分阶段实施及对应验收门禁。

冻结边界：

- 本签字只代表设计门禁通过，不代表 B1 实现验收或 M5.3-B 整体功能验收。
- 接口具体签名可在 B1/B2 实现阶段确定，但不得改变上述安全语义。
- 修改冻结语义必须单独评审，不能以“实现方便”为由降低 Approval、证据、身份或恢复要求。
- C3.1、M5.3-A 的既有冻结边界不变；B2/B3/B4 未验收前不得宣称写工具链完成。

## 1. 结论与范围

M5.3-B 只做**单文件写 Handler**：

| 工具 | 类型 | 是否写用户文件 | 授权 |
|---|---|---|---|
| `document.open` | session/read | 否 | 无 |
| `document.propose_edit` | proposal | 否 | 无 |
| `document.get_proposal` | read | 否 | 无 |
| `document.apply_edit` | write（工作副本） | 否 | Review Acceptance + Apply Approval |
| `document.verify_edit` | verification | 否 | 无 |
| `document.save` | write（用户文件） | 是 | Save Approval（独立于 Apply） |

核心原则：

1. **Agent 提出意图，宿主授权，Handler 消费，EditService/DocumentService 执行。**
2. Handler 是 C3.1 安全事务链的**调用者**，不是新的文件写入实现。
3. Apply 与 Save 是两个独立授权动作；Apply Approval 不能用于 Save。
4. 模型参数中不出现 Approval token；token 只经宿主内存传入 Handler，且只能用于原始待恢复调用（ApprovalGrant）。
5. M5.3-B 仍只处理单文件；不引入多文件、组审批、跨重启 AgentRun 恢复。

关键设计选择（建议）：

- 用 **AgentRun wait** 表达 `waiting_approval`，不用 `tool_calls.awaiting_approval` 承载文档写审批；避免与 EditService 自己创建的 tool_call 行重复。
- 新增 **ApprovalGrant**：一次恢复只授权一个 wait/modelCallId/tool/argsHash/kind/identity/device 匹配的原始调用；token 不进入 grant、不进入持久化。
- `document.apply_edit` / `document.save` 的审计所有权标记为 `audit: 'handler'`；ToolRuntime 不重复创建 tool_call。
- 新增宿主注入的 **ApprovalGate** 与 **ResultVerifier**；ToolRuntime 只判断“是否需要审批/结果是否有证据”，不签发审批、不碰文件。
- 新增 `agent_run_waits` 持久化表与 `agent_runs.process_instance_id`；Wait 与 Run 状态同事务；进程退出后等待中的 Run 标为 `expired`，不自动恢复。
- 单实例锁是启动前置条件；只有实例所有者可以清理旧 Wait。
- 写工具的 callId 使用独立状态机；恢复原调用允许，重复执行拒绝，写幂等由 EditService/Transaction/Receipt 决定。
- Kill Switch 先阻断新执行/恢复，再撤销审批，最后处理 Wait/Run；撤销失败不得报成功。

## 2. 事实基线

### 2.1 已具备

| 能力 | 事实 |
|---|---|
| Review Acceptance | `ReviewAcceptanceService.capture/assertCurrent` 记录“用户接受了哪些操作”，绑定 proposal hash/操作 hash/file identity（`src/core/review-acceptance-service.js`） |
| Apply/Save Approval | `ExecutionApprovalService.issueApply/issueSave/consume` 一次性、哈希令牌、绑定 proposal/transaction/version/content/identity/device/callId（`src/core/execution-approval-service.js`） |
| 宿主签发边界 | `createApprovalIssuer()` 是唯一签发入口；`arch-lint` 的 `approval-issuer-boundary` 已禁止 Agent/Runtime 签发 |
| Apply | `EditService.applyWithApproval()` 消费 Apply Approval、创建 transaction/intent、写 `.startnight` 工作副本、写 tool_call（`src/core/edit-service.js:809`） |
| Verify | `EditService.verify()` 独立验证工作副本，写 `edit_verifications`；失败不能 Save（`:1137`） |
| Save | `EditService.saveWithApproval()` 消费 Save Approval、句柄来源备份、rename-away + no-replace link、Version/Receipt、失败恢复（`:1213`） |
| 文档会话 | `DocumentService.open({ relPath, mode:'read' })` 只创建只读会话；`createProposal` 接受 sessionId |
| 写工具定义约束 | Registry 已强制 `sideEffect=write/exec` 必须 `approval=always`、`verification=business-proof`、声明 `proofKind`（`src/core/tool-registry.js:237`） |

### 2.2 缺口

| 缺口 | 影响 |
|---|---|
| ToolRuntime 只读 | `execute()` 拒绝 `sideEffect !== 'read'`，且不允许 `business-proof`（`src/core/tool-runtime.js:195`） |
| 无写 Handler | `src/core/tool-handlers/` 没有 `document.js`；`document.open/propose/get/apply/verify/save` 未接 |
| 无 waiting_approval | `agent_run` 只允许 `running → done/partial/failed/canceled`（`src/core/state-machine.js:15`） |
| 无等待持久化 | 没有 AgentRun wait 表/checkpoint；进程退出后无法解释等待中的 Run |
| 无 ApprovalGate | ToolRuntime 不知道“这次调用需要哪种审批”，也不会在缺 token 时暂停 |
| 无结果业务核验 | ToolRuntime 只校验 outputSchema；Handler 自报成功不能作为写成功证据（M5-22） |
| 无恢复入口 | 没有 resume 端点/服务；审批通过后无法继续原执行上下文 |

## 3. 调用链与职责

```text
AgentToolLoop
  → ToolRuntime（参数/权限/暴露集合/审批门槛/结果业务核验）
    → document handler（只调用 EditService / DocumentService）
      → EditService.applyWithApproval / saveWithApproval / verify
        → C3.1 事务、备份、安全替换、Version/Receipt、恢复
  ← ToolResult（data，不可信指令）

宿主 UI / API
  → Review Acceptance + issueApplyApproval / issueSaveApproval
  → resume AgentRun（approvalId + token 只在宿主层）
  → AgentRuntime 继续循环
```

边界：

- Provider 只提出 ToolCall，不执行、不签发、不持有 token。
- ToolRuntime 不签发 Approval，不直接写文件，不直接读写 EditService 内部表。
- Handler 不签发 Approval，不直接 `fs.write`，不调用 `applyUnapproved`/`saveUnapproved`。
- 宿主是唯一审批签发者；模型看不到 token。

## 4. 工具契约

### 4.1 定义元数据

| 工具 | sideEffect | approval | verification | proofKind | audit | 角色/能力 |
|---|---|---|---|---|---|---|
| `document.open` | `session` | `never` | `schema-only` | — | runtime | operator；`document.read` |
| `document.propose_edit` | `proposal` | `never` | `business-proof` | `proposal-hash` | runtime | operator；`document.propose` |
| `document.get_proposal` | `read` | `never` | `schema-only` | — | runtime | operator；`document.read` |
| `document.apply_edit` | `write` | `always` | `business-proof` | `working-hash` | handler | operator；`document.apply` |
| `document.verify_edit` | `none` | `never` | `business-proof` | `verification-record` | runtime | operator；`document.verify` |
| `document.save` | `write` | `always` | `business-proof` | `version-record` | handler | operator；`document.save` |

补充：

- 其余 Registry 字段沿用 M5.1 基线；建议 `apply/save` 为 `risk='medium'`、`reversibility='reversible'`（Save 依赖 C3.1 displaced/backup，不承诺断电），`verify` 为 `risk='low'`、`reversibility='read-only'`。
- `document.open` 是 `propose_edit` 的前置只读会话工具；虽然用户列出的五项未包含它，但现有契约 §4.3 需要 `documentId/sessionId/baseVersionId`，建议纳入。
- `document.apply_edit` 写的是 `.startnight` 工作副本，不是用户文件；仍按 `write` 定义，必须审批。
- `document.verify_edit` 写验证记录但不写用户文件；`sideEffect:'none'`，`approval:'never'`，但结果必须业务核验。
- 所有工具 `additionalProperties:false`；Approval token/approvalId/reviewAcceptanceId 不在模型参数中。

### 4.2 输入/输出

以 `docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md` §4.3 为基线，M5.3-B 采用以下解析规则：

- `document.open`
  - 输入 `{path, mode:'read'}`；只允许项目内相对路径、非敏感文件、文本格式。
  - 输出 `documentId/sessionId/versionId/versionNumber/contentHash/format/formatSupportsEdit`；`agentCanWrite:false`。
  - 会话由宿主在 Run 结束/等待过期/取消时关闭，避免泄漏。

- `document.propose_edit`
  - 输入 `{documentId, sessionId, baseVersionId, rationale, selection?, edits:[{find,replace}]}`。
  - 服务端重新读取 session/base version；`baseVersionId` 必须匹配当前会话。
  - `find` 必须在选区/基础文本中唯一匹配；不接受模型 offset；找不到/多匹配拒绝整次调用。
  - 复用 M4 的 find→operation 定位逻辑；生成 `replace_text`/`delete_text`，不信任模型提供的 start/end。
  - 输出 proposalId/proposalHash/status/baseVersionId/operations/reviewStatus；不写用户文件。

- `document.get_proposal`
  - 输入 `{proposalId}`。
  - 输出 proposal 投影 + 当前 Review Acceptance 的 `acceptedOperationIds/reviewAcceptanceId`；只读。
  - Agent 不能用返回值伪造 accepted；`apply_edit` 仍由服务重新校验。

- `document.apply_edit`
  - 输入 `{proposalId, proposalHash, acceptedOperationIds, idempotencyKey?}`。
  - `proposalHash`/`acceptedOperationIds` 是模型**待核对声明**，不是授权；Handler 先与当前 proposal/Review Acceptance 比对，不一致时在消费 Approval 前返回 `DECLARATION_MISMATCH`，避免烧掉有效 token。
  - Approval 来自匹配的 `ApprovalGrant`（kind=apply）+ 宿主内存 token；Handler 不读取模型参数中的 approvalId。
  - Handler 调用 `applyWithApproval(proposalId, {approvalId, token, identity, deviceId, idempotencyKey, appliedBy: identity, runId, traceId, toolVersion})`。
  - 输出 transactionId/status=applied/workingHash/documentId/reviewAcceptanceId/approvalId。
  - 只写工作副本；用户文件不动。

- `document.verify_edit`
  - 输入 `{transactionId}`。
  - Handler 调用 `verify(transactionId, {verifiedBy:'verifier'})`；`verifiedBy` 由宿主/系统固定，不从模型参数读取。
  - 输出 ok/verificationRecordId/checks/evidenceRefs；失败返回失败，不进入 Save。

- `document.save`
  - 输入 `{transactionId, expectedVersionId, contentHash, idempotencyKey?}`。
  - 声明值必须与服务端 transaction/working hash 一致；Handler 先比对，不一致在消费 Save Approval 前返回 `DECLARATION_MISMATCH`。
  - Approval 来自匹配的 `ApprovalGrant`（kind=save）+ 宿主内存 token。
  - Handler 调用 `saveWithApproval(transactionId, {approvalId, token, identity, deviceId, sessionId?, idempotencyKey, runId, traceId, toolVersion})`。
  - 输出 versionId/versionNumber/contentHash/savedAt/saveReceiptId/approvalId。
  - 用户文件写入只经 DocumentService 的 C3.1 路径。

### 4.3 ToolContext 与 ApprovalGrant

审批凭证不是整个 Run 的通用能力；它是**一次性、定向**的授权上下文，只附加到原始待恢复调用。

```ts
interface ApprovalGrant {
  waitId: string;
  modelCallId: string;        // 原始模型 callId
  tool: string;
  argsHash: string;
  approvalId: string;
  approvalKind: 'apply' | 'save';
  identity: string;
  deviceId: string | null;
}

interface ToolContext {
  // 现有字段
  projectId: string;
  runId: string;
  traceId: string;
  agentRole: string;
  capabilities: string[];
  scopes: Array<{ type: string; id: string }>;
  identity: string;
  deviceId: string | null;
  signal: AbortSignal;
  idempotencyKey: string | null;

  // M5.3-B 新增：仅宿主注入，模型不可见
  approvalGrant?: ApprovalGrant;
  approvalToken?: string;     // 仅宿主内存；不进入 grant/checkpoint/日志
  toolVersion?: string;
  waitId?: string;
}
```

强制要求：

- **定向**：loop 为每个工具调用创建独立 context；只有 `waitId + modelCallId + tool + argsHash` 全部匹配的原始调用才获得 `approvalGrant` 与 token。其他调用（包括同一恢复循环中的 read/get/save）不得看到 token。
- **一次性**：Grant 在执行成功或失败后立即失效；不得缓存到下一次调用。
- **不可持久化 token**：Checkpoint/Wait 只保存 Grant 元数据与 approvalId，不保存 token；token 只在宿主内存与 resume 请求内存在。
- **匹配七元组**：Run、Wait、modelCallId、tool、argsHash、approvalKind、identity/device 同时匹配；任一不匹配 → `APPROVAL_GRANT_MISMATCH`，不执行。
- Handler 只从 `context` 读取；schema 不接收这些字段；输出 schema 也不包含 token。
- ToolRuntime 对 `approvalToken` 做脱敏；任何结果/审计/错误消息不得回显。
- resume 入口必须调用 `ExecutionApprovalService` 的校验接口（建议新增非消费的 `assertUsable/assertBinding`）验证审批绑定；API 层不得直接查询或修改 `execution_approvals`。

## 5. 审批模型

### 5.1 三种事实不能混用

| 事实 | 含义 | 谁签发/记录 | 能否执行 |
|---|---|---|---|
| Review Acceptance | 用户接受了哪些操作 | `ReviewAcceptanceService.capture` | 不能单独执行 |
| Apply Approval | 允许把已接受操作应用到工作副本 | `issueApplyApproval`，绑定 proposal/hash/accepted ops/version/identity/device | 只用于 Apply |
| Save Approval | 允许把已验证工作副本写入用户文件 | `issueSaveApproval`，绑定 transaction/version/content hash/identity/device | 只用于 Save |

- Review Acceptance 不是执行授权。
- Apply Approval 不继承给 Save。
- Save 必须在 transaction `verified` 后签发。
- 审批一次性消费；kind/proposal/transaction/hash/identity/device 任一不匹配拒绝。

### 5.2 宿主签发流程

Apply：

1. Agent 调用 `document.propose_edit`，得到 proposal。
2. Agent 或 UI 触发审阅；用户逐项接受。
3. 宿主调用现有 review/apply-approval 端点：
   - `reviews.capture({proposalId, reviewerIdentity, deviceId})`
   - `approvals.issueApplyApproval({proposalId, acceptanceId, identity, deviceId})`
4. 宿主拿到 `approvalId + token`，调用 resume；token 只在宿主/HTTP 请求内存中存在。

Save：

1. Agent 调用 `document.verify_edit`，得到 verified transaction。
2. 宿主调用 `issueSaveApproval({transactionId, identity, deviceId, expectedVersionId, contentHash})`。
3. 宿主拿到 `approvalId + token`，调用 resume。

UI 必须展示：

- Apply：proposal diff、被接受操作、目标文件/版本/hash、身份/设备。
- Save：工作副本 diff、验证结果、目标版本/hash、备份/替换影响。

禁止：

- 按模型文本自动批准。
- 复用 Apply token 做 Save。
- 把 token 写进 AgentRun/日志/模型上下文。

### 5.3 Agent 不能签发、伪造、复用

- 签发：`approval-issuer-boundary` 已禁止 Agent/Runtime/Handler 调用 `issueApply/issueSave`；新增 lint 规则继续禁止 `tool-handlers/document.js` 引用 `approval-issuer.js`。
- 伪造：token 哈希 + 一次性消费 + 绑定 proposal/transaction/hash/identity/device；Handler 不信任模型参数中的 approvalId/hash/acceptedOps。
- 复用：`execution_approvals` 的 `used_at` 唯一消费；Apply/Save kind 分离；Handler 不缓存 token。
- 重复审批请求：同一 Run 内被拒绝的 `(tool, argsHash)` 不再触发新的 wait；直接返回 `APPROVAL_DENIED_REPEAT`。
- 写工具的重复 callId：**不复用** M5.3-A 的只读结果缓存；返回 `CALL_ID_REUSE_WRITE`，写幂等由 EditService/Receipt 负责。
- ID 职责分离：审批的 `used_call_id` 记录 EditService 创建的审计 tool_call ID；模型 callId 只用于 wire 与 AgentRun wait 关联，不用于审批绑定，也不作为写成功证据。

### 5.4 拒绝、过期、取消

| 事件 | 宿主动作 | AgentRun/Wait |
|---|---|---|
| 用户拒绝 | resume 时带 `decision:'denied'` | wait resolved denied；loop 注入 denied ToolResult，模型可继续；重复调用被阻断 |
| 用户取消 | cancel 端点 | wait canceled；Run canceled；不执行工具；已签发未使用的 Approval 必须撤销 |
| 审批 token 过期 | resume 时 Handler 抛 APPROVAL_EXPIRED | wait 已 resolved approved；ToolResult failed；同一 `(tool,argsHash)` 不再自动创建 wait |
| wait 超时 | sweeper/懒检查 | wait expired；Run expired；不执行工具；已签发未使用的 Approval 撤销 |
| 进程退出 | 启动 sweeper | wait expired；Run expired；不自动恢复；未使用 Approval 保留到过期或 kill switch |
| Kill switch | 宿主 kill switch | 必须撤销所有未使用 `execution_approvals`，取消/过期 pending wait 与 waiting_approval Run；现有 `ToolGateway.revokeApprovals()` 只覆盖 `tool_calls`，需要在 M5.3-B 补齐。撤销必须经 `ExecutionApprovalService`（新增 `revokeAllForProject()`），不得由 server 直接 UPDATE 审批表 |

### 5.5 写工具调用状态机

审批等待后的恢复**不是重复执行**；必须用独立状态机区分。

| 状态 | 含义 | 持久化位置 |
|---|---|---|
| `proposed` | 模型提出调用，尚未执行 | 模型消息 / Run checkpoint |
| `awaiting_approval` | 等待宿主授权，不得调用 Handler | `agent_run_waits.status='pending'` |
| `approved` | 审批通过，Grant 与原始调用绑定 | `agent_run_waits.status='approved'` + 内存 Grant |
| `executing` | Handler 已开始执行 | EditService 创建的 `tool_calls` / `edit_transactions` |
| `completed` | 有业务证据的成功 | transaction/version/receipt/verification |
| `failed` | 有明确失败证据 | tool_call/transaction/verification |
| `unknown` | 已开始但结果不确定 | tool_call `unknown` + C3.1 recovery |

规则：

1. **恢复允许**：原始调用从 `awaiting_approval` → `approved` → `executing`；同一 callId + 同一参数是合法恢复，不得按“重复调用”拒绝。
2. **重复执行拒绝**：同一 callId + 同一参数已经进入 `completed/failed` 后再次出现，不再调用 Handler；返回 `CALL_ID_ALREADY_SETTLED`，由上层决定是否复用已有证据。
3. **参数不一致**：同一 callId + 不同参数 → `CALL_ID_REUSE_WRITE`，不执行、不消费新审批。
4. **unknown 不盲目重试**：`executing` 后进程退出/超时进入 `unknown`；不得直接再次调用 Handler，必须按 C3.1.4 证据恢复或标记 `recovery_required`。
5. **审批消费 ≠ 执行成功**：`approval.used_at` 只证明授权被消费；是否写入成功必须由 transaction/version/receipt/文件身份证据决定。
6. **崩溃窗口**：审批已消费但 Handler 未完成时，进程退出后不得重新消费同一 Approval，也不得假定文件未改变；进入 C3.1.4 的恢复/终结语义。
7. **写幂等归属**：M5.3-A 的重复 callId 结果缓存对写工具关闭；是否复用结果由 EditService/Transaction/Receipt 决定。

#### 5.5.1 unknown 与 C3.1 recovery_required 的分层（D3）

`unknown` 与 `recovery_required` 不是同一个概念，不能互相替代：

| 层次 | 含义 | 谁能判定 |
|---|---|---|
| ToolCall / AgentRun `unknown` | 执行结果无法可靠判定（进程崩溃、超时、调用中断），但**不能证明是否产生副作用** | ToolRuntime / AgentRun 恢复逻辑 |
| C3.1 `recovery_required` | 文件事务层已有 Intent/备份/替换证据，但无法自动安全收敛 | EditService.recoverFile / RecoveryService |

映射规则：

| 崩溃位置 | 处理 |
|---|---|
| Approval 已消费，但尚无可证明的事务 Intent | 检查持久化证据；**不得重新消费原 Approval，不得直接重跑 Handler**；证据不足则保持 unknown/人工处置 |
| 已有 C3.1 Intent，文件操作结果不确定 | 交由 C3.1 Recovery 状态机判定（`recoverApply`/`recoverFile`） |
| C3.1 已有明确完成证据及 Receipt | 根据业务证据结算原调用（`completed/reconciled`） |
| 证据不足，无法判断是否产生副作用 | 保持 `unknown`，进入人工处置或明确恢复流程；不得自动重试 |

强制要求：

- `unknown` 不能由普通业务代码随意设置；Handler 返回错误是 `failed`，不是 `unknown`。只有进程崩溃、超时、调用中断等“结果无法判定”路径可以进入 `unknown`。
- 进入 `unknown` 后，只能由恢复证据或人工处置终结；不得重新走普通 Handler 执行路径。
- B2 必须验收：**Approval 已消费、Intent 尚未创建时崩溃**；恢复后不重复执行，并能根据持久化证据给出可解释终态或人工处置状态。
- 不能出现“审批已消费 → 进程崩溃 → 没看到成功 → 重新调用 Handler”的路径；这会把一次不确定执行变成可能重复写入。

### 5.6 Kill Switch 统一撤销

当前 `ToolGateway.revokeApprovals()` 只覆盖 `tool_calls`，不覆盖 `execution_approvals`。M5.3-B 必须升级为统一撤销，并按固定顺序执行：

1. **先阻断**：设置项目级 kill-switch 状态；拒绝新的写工具执行、新的审批签发、以及所有 resume 请求。阻断标记必须**先持久化成功**，再进行撤销和 Wait 清理。
2. **再撤销审批**：`ExecutionApprovalService.revokeAllForProject()` 原子撤销所有 `used_at IS NULL AND revoked_at IS NULL` 的 `execution_approvals`。
3. **处理 Wait/Run**：pending/approved Wait → `canceled`；`waiting_approval` Run → `canceled`（或 `expired`，按宿主语义）；关闭 Session。已经在 `executing` 的写操作不强行中断文件事务，交由 C3.1 的 Intent/Recovery 判定；Kill switch 只阻止后续 resume/执行。
4. **审计结果**：每项目记录撤销数量、失败原因；`revoke` 失败不得返回成功。

并发要求：

- 撤销与 `consume` 必须原子竞争：要么 `consume` 先成功（该 Approval 记为已用），要么 `revoke` 先成功（`consume` 返回 `APPROVAL_REVOKED`）；不得两者都成功，也不得都静默失败。
- 撤销使用条件 UPDATE/同一事务，不依赖 API 层直接写表；失败必须抛错并记录审计。
- Kill switch 可重复执行；重复执行返回实际撤销数量，不报假成功。
- 阻断标记必须在撤销前生效；否则撤销过程中并发 resume 可能重新执行 pending Run。

**D4：专用执行控制表**

不使用普通 settings 或内存变量，新增项目级安全状态表：

```sql
CREATE TABLE project_execution_controls (
  project_id   TEXT PRIMARY KEY,
  blocked      INTEGER NOT NULL DEFAULT 0,
  reason       TEXT,
  generation   INTEGER NOT NULL DEFAULT 0,
  changed_at   INTEGER NOT NULL,
  changed_by   TEXT NOT NULL
);
```

语义：

- `blocked=1` 时：拒绝新的写工具执行、新的审批签发、所有 resume；已 `executing` 的 C3.1 事务不强行中断。
- `generation` 每次 block/unblock 递增；`agent_run_waits` 增加 `control_generation`，resume/consume 必须与当前 generation 一致，防止旧请求绕过新状态。
- **阻断持久化成功后才执行撤销与 Wait/Run 清理**；顺序不能反。
- 审批签发、审批消费、Run resume、ToolRuntime 写执行入口都必须检查该状态；不能只在 API 层检查一次。
- 检查与真正执行之间必须建立事务或互斥关系（例如在 consume/resume 的事务内再次校验 `blocked=0` 且 generation 未变）。
- 只有专用执行控制服务/Kill Switch 组合根可以写该表；`arch-lint` 增加 `write-authority-project-execution-controls`。
- 应用重启后 `blocked` 仍生效，直到用户显式解除；解除也要递增 generation 并审计。

### 5.7 审批接口归属与冻结边界（D1）

三个接口统一归属 `ExecutionApprovalService`，具体参数、返回类型、异常码留到 B1/B2 实现设计确定，不在本稿锁死签名：

| 接口 | 责任 |
|---|---|
| `assertBinding()` | 校验 Approval 与原始 Wait、模型调用、工具、参数摘要、身份/设备绑定关系 |
| `assertUsable()` | 校验 Approval 当前有效、未消费、未撤销、未过期 |
| `revokeAllForProject()` | 撤销指定项目所有未消费的 Execution Approval |

必须冻结的两条：

1. **API 层不得直接读写 `execution_approvals`**；只能调用 `ExecutionApprovalService`。
2. **Approval 的校验、消费、撤销必须由 `ExecutionApprovalService` 统一负责**；Handler/ToolRuntime 不得绕过，也不得自行实现一套校验。

## 6. waiting_approval AgentRun 生命周期

### 6.1 状态机

建议扩展：

```text
running
  ├── done
  ├── partial
  ├── failed
  ├── canceled
  └── waiting_approval
          ├── running      （审批通过/拒绝后恢复）
          ├── failed       （宿主选择终结）
          ├── canceled     （用户取消）
          └── expired      （超时/进程退出，终态）
```

- 不新增 `created`；现有 `agent_runs` 插入即 `running`。
- `waiting_approval` 不是失败；CLI/UI 必须区分。
- `expired` 是终态；不得永久留在 `waiting_approval`。

### 6.2 持久化（建议迁移 42）

新增 `agent_run_waits`：

```sql
CREATE TABLE agent_run_waits (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL,
  run_id             TEXT NOT NULL,
  status             TEXT NOT NULL, -- pending|approved|denied|canceled|expired
  tool               TEXT NOT NULL,
  tool_version       TEXT,
  model_call_id      TEXT NOT NULL,
  args_hash          TEXT NOT NULL,
  approval_kind      TEXT NOT NULL, -- apply|save
  proposal_id        TEXT,
  transaction_id     TEXT,
  review_acceptance_id TEXT,
  approval_id        TEXT,
  identity           TEXT NOT NULL,
  device_id          TEXT,
  conversation_json  TEXT NOT NULL,
  counters_json      TEXT NOT NULL,
  control_generation INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  resolved_at        INTEGER,
  resolution         TEXT,
  resolved_by        TEXT,
  error              TEXT,
  process_instance_id TEXT NOT NULL
);
CREATE UNIQUE INDEX ... ON agent_run_waits(run_id) WHERE status = 'pending';
```

同时给 `agent_runs` 增加 `process_instance_id TEXT`，并新增 `project_execution_controls`（均迁移 42）。

`conversation_json` 至少包含：

- normalized messages（含 assistant toolCalls 与已执行 ToolResults）
- system rules、role/budget
- `steps/toolCallCount/toolFailureCount/usage`
- `pendingCallIndex` 与 `remainingCalls`
- `deniedCalls`（tool + argsHash）
- 打开过的 document session IDs（用于结束/过期时关闭）

约束：

- 大小上限（建议 1MB）；超出拒绝进入等待，返回 `WAIT_CHECKPOINT_TOO_LARGE`。
- 不保存 approvalToken；只保存 approvalId/kind/identity/device/绑定元数据。
- 会话/结果中的敏感内容沿用现有脱敏与截断策略。
- cancel/expire 时若已记录 approvalId 且未消费，使用 wait 的 identity/device 调用 `ExecutionApprovalService.revoke`；revoke 失败不得静默，Run 至少标为 expired/failed。

#### 6.2.1 Checkpoint 一致性与数据生命周期

| 问题 | 约束 |
|---|---|
| Checkpoint 写入 | 必须与 `agent_runs.status='waiting_approval'`、`agent_run_waits` 插入在**同一 DB 事务**内完成 |
| Wait 创建失败 | 事务回滚；Run 不得进入 `waiting_approval`，也不得执行 Handler |
| Checkpoint 大小 | 1MB 上限；超出直接失败 `WAIT_CHECKPOINT_TOO_LARGE`，不进入等待 |
| Token | 永不持久化；Grant 只存 approvalId/绑定元数据 |
| 模型可见内容 | 沿用 M5.3-A 64KB 截断；Checkpoint 只保留继续推理所需内容 |
| 完整执行证据 | 不塞进 `conversation_json`；由 transaction/version/receipt/tool_call/verification 等既有业务记录或专门证据存储承担 |
| 取消/过期 | 关闭 Checkpoint 中记录的 Document Session |
| 正常完成 | 关闭不再使用的 Session |
| 进程崩溃 | 下次启动清理旧 `process_instance_id` 遗留的 Session；清理失败必须审计 |
| 文档内容 | Checkpoint 可能含文件片段：仅本地项目 DB，不得导出/同步到外部；尽量只保留继续执行所需的最小上下文 |

注意：`conversation_json` 是“可继续推理的现场”，不是完整审计证据。两者不能共用一个无限增长的 JSON 字段。

**D2：Checkpoint 保留与删除规则**

1. **计时起点**：Wait 最终进入 `completed / failed / canceled / expired` 等终态时开始计时。
2. **保留上限**：终态后最多保留 30 天；到期自动清理 Checkpoint 中的对话内容与恢复数据。
3. **未解决 Wait 不受 30 天策略删除**：仍由 Wait TTL、状态机、Kill Switch 与人工处置治理。
4. **业务证据独立**：`edit_transactions`、`document_versions`、`document_save_receipts`、`edit_verifications`、`tool_calls` 按各自生命周期管理；删除 Checkpoint 不得误删 C3.1 事务证据。
5. **不进入普通日志**：Checkpoint 内容不写普通日志、不上传云端、不同步到非授权位置。
6. **最小化正文**：恢复所需上下文与完整业务证据分离；不把完整文档正文长期塞入 Checkpoint。

### 6.3 暂停流程

1. ToolRuntime 校验参数/权限/暴露集合。
2. 工具 `approval='always'` 且**没有与当前调用匹配的 ApprovalGrant/token**：
   - 调用宿主注入的 `ApprovalGate.describe({tool,args,context})`。
   - Gate 返回 `{kind:'apply', proposalId, reviewRequired?}` 或 `{kind:'save', transactionId, verified:true}`。
   - ToolRuntime 返回 `status:'awaiting_approval'` 的 ToolResult（不调用 Handler）。
3. Loop 收到 awaiting_approval：
   - 不把它计入 `toolFailures`。
   - 返回 `{status:'waiting_approval', wait: descriptor, checkpoint}`。
4. AgentRuntime（**同一 DB 事务**）：
   - 插入 `agent_run_waits`，`agent_runs.status='waiting_approval'`，同时写入当前 `used`（steps/toolCalls/toolFailures）与 `process_instance_id`。
   - 任一写入失败 → 全部回滚，Run 不得停在 `waiting_approval`。
   - 记录审计事件 `agent.run.waiting_approval`。
   - 返回给宿主：`agentRunId/waitId/wait`。

### 6.4 恢复流程

```text
宿主 approve + issue token
  → POST /api/agent-runs/:runId/resume
    → 校验 run/wait 状态、process_instance_id、expires_at
    → 校验 project_execution_controls.blocked=0 且 wait.control_generation 未变化
    → ExecutionApprovalService.assertUsable(token, kind, proposal/transaction, identity/device)
    → 构造 ApprovalGrant{waitId, modelCallId, tool, argsHash, approvalId, kind, identity, device}
    → agent_runs: waiting_approval → running
    → wait: pending → approved
    → AgentRuntime.resume(checkpoint, grant, token)
    → 只为 pendingCallIndex 的原始调用注入 grant/token
    → loop 执行原调用；成功/失败后 Grant 立即失效
```

- **非消费校验**：resume 入口通过 `ExecutionApprovalService.assertUsable/assertBinding` 校验 token 哈希、kind、binding、expiry、unused；真正的消费仍由 Handler 在 `applyWithApproval/saveWithApproval` 内原子完成。API 层不得直接 SQL 查询/修改 `execution_approvals`。
- **执行控制校验**：resume 必须在同一事务内检查 `project_execution_controls.blocked=0` 且 `wait.control_generation` 等于当前 generation；Kill Switch 之后或旧 generation 的请求一律拒绝。
- **七元组匹配**：Grant 的 waitId/modelCallId/tool/argsHash/kind/identity/device 必须与原始调用一致；不匹配 → `APPROVAL_GRANT_MISMATCH`，不执行、不消费。
- **定向注入**：loop 只为 `pendingCallIndex` 对应的调用附加 grant/token；同一恢复循环中的其他调用拿不到。
- 审批拒绝：`decision:'denied'`；wait → denied；loop 注入 `ToolResult status=denied, code=APPROVAL_DENIED`；不调用 Handler；继续模型回合。
- 恢复幂等：同一 wait 重复 resume 返回 `WAIT_ALREADY_RESOLVED` 或最终 Run 结果，不重复执行。
- wait 状态、`agent_run` 状态、approvalId 记录在同一 DB 事务内更新；工具执行在事务外进行。执行中断时不得回滚已消费的 Approval，也不得伪造 Run 成功；由 C3.1 recovery 与后续 Run 生命周期治理处理。
- 恢复后若再次遇到审批工具：执行剩余 calls；若还有第二个审批调用，按 §6.7 规则处理。

### 6.5 进程退出 / stale / 单实例保护

- M5.3-B **不承诺跨重启恢复 AgentRun**。
- **单实例是启动前置条件，不是假设**：
  - Electron 主进程必须在打开项目 DB/执行旧 Wait 清理前取得单实例锁（`app.requestSingleInstanceLock()` 或等价机制）。
  - 未取得所有权的第二实例不得清理 Wait、不得修改 `agent_runs`，只能退出或进入只读诊断模式。
  - 只有实例所有者生成新的 `process_instance_id`。
- 启动清理：
  - 只处理 `waiting_approval` 且 `process_instance_id != current` 的 Run/Wait。
  - Wait 的 `process_instance_id` 必须与所属 Run 一致；不一致视为损坏事实，记录审计并拒绝自动清理。
  - Run 标为 `expired` 与 Wait 标为 `expired` 在**同一 DB 事务**内完成。
  - 清理失败（DB 锁、写入失败）必须返回错误并写审计；不得静默跳过，也不得开始新任务。
- 未使用的 Approval 保留到过期或被 kill switch 撤销；不自动绑定新 Run。
- 进程崩溃时正在 `running` 的 AgentRun 仍属于后续 Run 生命周期治理；B 不解决，但不得把等待中的 Run 永久留在 `waiting_approval`。
- 多实例共享 DB 明确不支持；单实例锁是防止误清理的第一道保护。

### 6.6 超时

- wait TTL（建议 10 分钟）：超时由 sweeper 或 resume 时懒检查标记 `expired`。
- approval TTL（现有默认 5 分钟，最大 24 小时）：token 过期后 Handler 返回 `APPROVAL_EXPIRED`。
- 两者独立；宿主必须在两者都有效时 resume。
- 不自动重新签发；用户需要重新发起审批或新 Run。

### 6.7 每轮审批调用限制

建议 M5.3-B 限制：

- 一个模型回合最多一个 approval-required call。
- 若同一回合出现多个，loop 不执行任何审批调用，返回 `ONE_APPROVAL_PER_TURN`，让模型逐次请求。
- 同回合的只读调用可以在审批调用之前执行并保留结果；审批调用之后的剩余调用写入 checkpoint，resume 后继续。
- 该限制避免多文件/多审批的隐式批量语义，符合 C4 前边界。

### 6.8 拒绝重复

- 每个 Run 维护 `deniedCalls`：`tool + argsHash`。
- 被拒绝后模型再次调用同一 `(tool,argsHash)`：直接返回 denied，不创建新 wait。
- 审批过期/消费失败后的同一 `(tool,argsHash)` 也进入 `deniedCalls`，不再自动创建 wait；需要宿主显式重置或新 Run。
- 连续重复达到阈值 → loop `partial`，不得无限弹审批。

## 7. ToolRuntime 变更

### 7.1 写执行模式

- 保留 `createReadOnlyToolRuntime()` 不变。
- 新增 `createToolRuntime({ ..., allowWrite: false })` 或等价策略对象；默认仍只读。
- 只读模式继续拒绝 `sideEffect !== 'read'` / `business-proof`。
- 写模式允许 `sideEffect in ['none','read','proposal','session','write']`，但：
  - `write/exec` 必须 `approval='always'`、`verification='business-proof'`、`proofKind`（Registry 已强制）。
  - 角色/capability/scope 仍逐次校验。
  - 未暴露给模型的工具仍拒绝并审计。

### 7.2 审批门槛

ToolRuntime 不签发审批，只做门槛：

```ts
interface ApprovalGate {
  describe({ tool, args, context }): {
    kind: 'apply' | 'save';
    proposalId?: string;
    transactionId?: string;
    reviewRequired?: boolean;
    verified?: boolean;
    expectedVersionId?: string;
    contentHash?: string;
    expiresAt?: number;
  } | { error: { code: string; message: string } };
}
```

- 无匹配 Grant/token 且 `approval='always'` → `awaiting_approval` ToolResult（不调用 Handler）。
- 有 token → Runtime 先检查 `ApprovalGrant` 七元组（waitId/modelCallId/tool/argsHash/kind/identity/device）与当前调用一致；通过后才把 token 交给 Handler。真正的 token 哈希/绑定/一次性消费由 Handler/Service 完成。
- Gate 由宿主组合根注入，可查询 ReviewAcceptance/EditService；Runtime 不直接 import 写服务。
- Gate 返回 error（例如 save 未 verify）→ 普通 failed/denied，不进入 wait。

### 7.3 审计所有权

- 定义 `audit: 'runtime' | 'handler'`（Registry 新增字段）。
- `apply_edit`/`save` 用 `audit:'handler'`：
  - ToolRuntime 不调用 `gateway.beginCall/finishCall`。
  - `EditService.applyWithApproval/saveWithApproval` 自己创建 tool_call，保证唯一一行、tool 名/runId/traceId/审批消费一致。
- `open/propose/get/verify` 用 `audit:'runtime'`，由 ToolRuntime 记录 tool_call。
- `audit:'handler'` 的失败若发生在 EditService `beginCall` 之前（例如 token 缺失/绑定错误），ToolRuntime 仍要写一条 denial/failed tool_call 或明确审计事件，不得静默；若 EditService 已创建/结束 call，则以它为准，ToolRuntime 不重复写。
- 文档写审批不写入 `tool_calls.awaiting_approval`；等待事实由 `agent_run_waits` + `execution_approvals` 记录。ToolGateway 现有 `awaiting_approval` 仅保留给旧 `file.write`，不混用。
- 这样避免一个写操作产生两条 tool_call，或 Runtime 与 EditService 各写一半。

### 7.4 结果业务核验

ToolRuntime 增加宿主注入的 `resultVerifiers`：

```ts
verifyResult({ tool, args, context, content, result }): {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
  evidenceRefs?: string[];
}
```

建议核验：

| 工具 | 证据 |
|---|---|
| propose | proposal 行存在、proposal_hash 匹配、base version/identity 匹配、无用户文件写入 |
| apply | transaction status=applied、working_content_hash 匹配、apply_tool_call 成功、apply_approval_id 已消费 |
| verify | edit_verifications 行、transaction status=verified、proposal/transaction 绑定 |
| save | transaction status=saved、document_versions 行、成功 save_receipt 唯一、result identity/content hash、backup evidence |

- 核验失败 → ToolResult `failed`，不得把 Handler 自报成功当成功。
- 业务核验只读证据表，不写文件、不签发审批。

### 7.5 边界

- `tool-handlers/document.js` 可以 import `edit-service.js` / `document-service.js`；`tool-runtime.js` 不可以。
- 只有 `tool-handlers/document.js` 可以调用 `applyWithApproval`/`saveWithApproval`/`verify`。
- 禁止 `applyUnapproved`/`saveUnapproved`（仅保留 legacy/test）。
- Handler 内禁止 `node:fs` 写操作、禁止直接 SQL 改事务状态、禁止 import `approval-issuer.js`。
- `arch-lint` 增加对应规则；保留 `provider-tool-turn-entry`。

建议新增/收紧的 lint 规则：

| 规则 | 允许 |
|---|---|
| `write-authority-execution-approvals` | 只有 `execution-approval-service.js` INSERT/UPDATE `execution_approvals` |
| `approval-read-boundary` | 只有 `execution-approval-service.js` SELECT `execution_approvals`；API/Runtime/Handler 必须经服务接口 |
| `write-authority-review-acceptances` | 只有 `review-acceptance-service.js` INSERT `edit_review_acceptances` |
| `write-authority-agent-run-waits` | 只有 `agent-runtime.js` 或新的 `agent-run-wait-service.js` |
| `write-authority-project-execution-controls` | 只有专用执行控制服务/Kill Switch 组合根 |
| `document-handler-boundary` | 只有 `tool-handlers/document.js` 可 import `edit-service.js`/`document-service.js` |
| `no-unapproved-write` | 只有 `edit-service.js`/测试可调用 `applyUnapproved`/`saveUnapproved` |
| `approval-issuer-boundary` | 保持：只有 `approval-issuer.js` 可签发 |
| `provider-tool-turn-entry` | 保持：只有 adapter/provider 定义可调 `generateToolTurn` |

## 8. Handler → C3.1 映射

| Tool | Handler 调用 | C3.1 / 既有能力 | 用户文件 |
|---|---|---|---|
| `document.open` | `DocumentService.open({relPath, mode:'read'})` | 只读会话/版本 | 不写 |
| `document.propose_edit` | `DocumentService.read` + `EditService.createProposal` | base version/hash、file identity、proposal hash | 不写 |
| `document.get_proposal` | `EditService.getProposal` + `ReviewAcceptanceService.getCurrent` | 审阅投影 | 不写 |
| `document.apply_edit` | `EditService.applyWithApproval` | Apply Approval 消费、transaction/intent、working.bin、tool_call | 不写（仅工作副本） |
| `document.verify_edit` | `EditService.verify` | `edit_verifications`、独立验证 | 不写 |
| `document.save` | `EditService.saveWithApproval` | 备份、rename-away + no-replace link、Version/Receipt、恢复 | 写入，仅此路径 |

明确的“不新建”：

- 不新建第二套文件写入函数。
- 不新建第二套审批表。
- 不复制 C3.1 的备份/替换/恢复逻辑到 Handler。
- 不在 Handler 里直接操作 `edit_transactions`/`document_versions`。

需要的最小接口变更（均需评审）：

1. `ToolContext` 增加 `ApprovalGrant`/token/waitId；Grant 定向绑定，token 不持久化。
2. ToolDefinition 增加 `audit` 字段（Registry allowedKeys）。
3. ToolRuntime 增加写模式、ApprovalGate、ResultVerifier。
4. `agent_run` 状态机增加 `waiting_approval`/`expired`。
5. 迁移 42 增加 `agent_run_waits`、`agent_runs.process_instance_id`、`project_execution_controls`。
6. 宿主 API 增加 resume/cancel/get wait。
7. `ExecutionApprovalService` 增加非消费的 `assertUsable/assertBinding` 与批量 `revokeAllForProject()`。
8. Electron 主进程单实例锁与启动清理入口。

**不修改**：`EditService.applyWithApproval`/`saveWithApproval`/`verify`/`recoverFile` 的签名与语义；C3.1 冻结协议、迁移 37–41。

## 9. 宿主 API/UI 最小契约

新增：

- `POST /api/agent-runs`：启动带工具的 Run（或扩展现有 chat 端点，显式 `useTools:true`）。
- `GET /api/agent-runs/:runId`：返回 `agentStatus`、`wait`、`used`、`error`。
- `POST /api/agent-runs/:runId/resume`：`{waitId, decision:'approved'|'denied', approvalId?, approvalToken?}`。
- `POST /api/agent-runs/:runId/cancel`。

复用：

- `/api/documents/proposals/apply-approval`：review + issue apply。
- `/api/documents/edit-transactions/save-approval`：issue save（要求 verified）。

Wait descriptor（给宿主，不给模型）：

```json
{
  "waitId": "wait_…",
  "tool": "document.apply_edit",
  "approvalKind": "apply",
  "proposalId": "prop_…",
  "transactionId": null,
  "reviewRequired": true,
  "expiresAt": 0,
  "requiredIdentity": "local-user"
}
```

CLI：

- `ask --tools` 遇到审批时输出 `waiting_approval` 与 wait 信息，退出码 3；**不自动批准**。
- 审批必须由宿主 UI/API 完成；CLI 仅用于只读/非等待路径或测试。

## 10. 验收与测试矩阵

| 用例 | 必须证明 |
|---|---|
| M5-07 propose/get | 不写用户文件、不创建写事务；get 不能伪造 accepted；find 歧义拒绝 |
| M5-08 apply | 缺 Review Acceptance / 缺 Apply Approval / 错 token / 过期 / 已用 / identity/device 不匹配全部拒绝；只写工作副本 |
| M5-09 verify | 独立验证；失败不能 save；证据可查 |
| M5-10 save | 无 Save Approval 拒绝；Apply token 不能复用；版本/内容不匹配拒绝；外部变化拒绝；成功有 Version/Receipt |
| M5-16 TOCTOU | 审批等待后文件身份/版本变化拒绝；路径/symlink 拒绝 |
| M5-17 数据分级 | L3 零出站；token 不进入模型/日志；工具结果 authority=data |
| M5-22 结果可信度 | Handler 自报成功但证据不符 → failed；apply/verify/save 都查业务证据 |
| waiting_approval | 暂停/批准恢复/拒绝恢复/取消/超时/进程退出；重复拒绝不弹窗；token 不在 checkpoint；Grant 七元组不匹配拒绝 |
| waiting_approval 一致性 | Wait 与 Run 同事务；Wait 创建失败不进入 waiting_approval；Checkpoint 超限拒绝；Session 关闭 |
| 写调用恢复幂等 | 原调用恢复允许；同一 callId 同参已完成不再执行；同 callId 异参 `CALL_ID_REUSE_WRITE`；unknown 不盲目重试 |
| Kill switch | 撤销所有未使用 `execution_approvals`；pending wait 取消/过期；waiting_approval Run 取消/过期；不得只依赖 `ToolGateway.revokeApprovals()` |
| Kill switch 并发 | 撤销 vs `consume` 原子竞争；撤销 vs resume 顺序；重复执行不报假成功；失败有审计 |
| 写幂等 | 重复 callId 不复用只读缓存；重复 save 返回已有版本；approval 一次性 |
| 崩溃窗口 | Approval 已消费后进程退出；Handler 执行中进程退出；恢复/终结不重复消费、不伪造成功 |
| B2 崩溃门禁 | **Approval 已消费、Intent 创建前崩溃**：恢复后不重复执行，能给出可解释终态或人工处置；unknown 不经普通 Handler 重试 |
| unknown / recovery_required | 两者分层映射：无 Intent → unknown/人工；有 Intent → C3.1 Recovery；有 Receipt → 证据结算；证据不足不自动重试 |
| Approval 接口边界 | API/Handler/ToolRuntime 不直接读写 `execution_approvals`；校验/消费/撤销只经 `ExecutionApprovalService` |
| Checkpoint 保留 | 终态后最多 30 天清理；未解决 Wait 不因 30 天删除；业务证据不受影响；Checkpoint 不写普通日志/不上云 |
| 执行控制持久化 | Kill Switch 阻断写入 DB 后重启仍生效；generation 递增；旧 resume/consume 被拒绝；解除后新请求允许 |
| 单实例清理 | 旧 `process_instance_id` Wait/Run 同事务过期；清理失败审计；第二实例不清理 |
| 回归 | 只读 Runtime 与 M5.3-A 436 项不退化；`arch:lint` PASS |

测试数据：

- 临时项目 + 文本文件 + 真实临时 DB。
- MockToolProvider 驱动 propose/apply/verify/save 多轮。
- 真实 EditService/DocumentService/BackupService；不 mock C3.1 安全链。
- 故障注入：审批等待期间外部修改、进程退出、kill switch、token 过期、重复 resume。

## 11. 实施批次（设计通过后）

| 批次 | 内容 | 门禁 |
|---|---|---|
| B1 | ToolDefinition `audit`、ToolRuntime 写模式/ApprovalGate、`document.open/propose/get` | 不写用户文件；proposal 证据核验；只读回归 |
| B2 | `agent_run_waits`、状态机、resume/cancel API、`document.apply_edit` | 双授权、暂停/恢复/拒绝/取消；**恢复后的写调用只执行一次**；**Approval 已消费/Intent 前崩溃不重复执行**；apply 工作副本证据 |
| B3 | `document.verify_edit`、`document.save`、Save Approval 独立、ResultVerifier | verify/save 证据、备份/替换/Version/Receipt/恢复；Business proof 失败不得成功 |
| B4 | Kill Switch 统一撤销、`project_execution_controls`、单实例锁、进程退出/超时 sweeper、arch-lint、验收映射、报告 | 并发撤销/消费、Wait 创建/取消、重复 resume、已消费后进程退出、Handler 执行中退出、旧 process_instance 清理、Session 异常清理、阻断持久化/generation、无 token 泄漏、无第二写通道 |

不并行 C4；不启动 M5.5；真实 Provider 验证仍可在首次配置凭据时单独完成。

## 12. 决策状态

v1 九项决策已全部评审同意：

1. `document.open` 纳入 M5.3-B。
2. 独立 `agent_run_waits` 表。
3. 不承诺跨重启恢复，旧 Wait 过期。
4. 拒绝后恢复模型并注入 denied 结果。
5. 每回合最多一个 approval-required call。
6. Apply/Save 由 Handler 独占 `tool_call` 审计。
7. M5.3-B 一并实现 ResultVerifier。
8. 接受单实例假设（v2 进一步落实为单实例锁）。
9. 按 §9 最小 API/UI，CLI 不自动批准。

v2 四项架构修订已评审原则通过：

1. `ApprovalGrant` 定向绑定（§4.3、§6.4）。
2. 写工具 callId 状态机（§5.5）。
3. Checkpoint 一致性、内容保留与 Session 生命周期（§6.2.1）。
4. 单实例锁与 `process_instance_id` 清理保护（§6.5）。

D1–D4 最后修订已写入本稿：

| 编号 | 修订 | 位置 |
|---|---|---|
| D1 | 三个 Approval 接口归属 `ExecutionApprovalService`；签名留给实现阶段；API 层不得直接读写审批表 | §5.7 |
| D2 | Checkpoint 在 Wait 终态后最多保留 30 天；未解决 Wait 不受 30 天策略删除；业务证据独立 | §6.2.1 |
| D3 | `unknown` 与 C3.1 `recovery_required` 分层映射；审批已消费/Intent 前崩溃不得重跑 Handler | §5.5.1 |
| D4 | 专用 `project_execution_controls` 表；阻断先持久化；generation 防止旧恢复请求绕过 | §5.6 |

**当前状态：设计稿 v3（D1–D4 完成），待最终签字；不启动实现。**

实现阶段再确定、不影响架构冻结的内容：三个 Approval 接口的具体参数/返回类型/异常码。

## 13. 产品原则：执行能力 ≠ 授权能力

M5.3-B 形成的原则应沿用到后续能力模块（Browser、Office、Communication 等）：

- 模型可以读取、分析、提出修改、生成方案、请求 Apply、请求 Save。
- 模型不能自已接受自己的修改、自己签发 Approval、把 Apply 升级为 Save、伪造执行成功或绕过宿主写用户文件。
- 模块提供能力，Kernel 负责调度，宿主负责授权，执行结果必须有可核验证据。
- 能力模块不直接获得写权限；所有写操作仍经统一 ToolRuntime + 宿主授权 + 证据核验。

## 14. 一句话

**M5.3-B 让 Agent 能“提出单文件修改”，但 Apply/Save 仍必须由宿主逐次授权；Handler 只调用 C3.1 已有事务链，AgentRun 只负责安全地暂停、等待和恢复，不获得任何自行写入或自行批准的能力。**
