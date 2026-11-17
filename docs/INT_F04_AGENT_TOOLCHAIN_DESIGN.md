# INT-F04 — Agent 工具链生产接线设计（v2.1 复审稿）

> 日期：2026-11-17
> 状态：**v2.1 设计冻结；实施见 `docs/INT_F04_FREEZE.md`。**
> 前置：M5.3-B 已按方案 A 冻结（`0d4b19e`、tag `m5.3-b-frozen`）
> 范围：生产 UI 的 Agent 工具执行路径接入 B2/B3
> 不包含：C4、UI Kill 面板、真实 Provider、发布级 Token 审计、修改 B1～B4.4 冻结契约

## 0. v2 已确认决策

| # | 决策 |
|---|---|
| 1 | Agent 编辑是**新增独立动作**，保留旧直连路径 |
| 2 | 复用 Review 展示能力，新增 Agent Wait 审批上下文，不混用授权路径 |
| 3 | Save 是**独立用户动作、独立 Save Wait/Approval**；不在同一 Run 内强拼 |
| 4 | 旧直连路径保留为手动编辑快捷路径 |
| 5 | Mock Provider 足够作为本阶段 HTTP 接线验收；真实 Provider 不作为门禁 |

以下 D1～D6 修订已纳入本版，v1 的五个待评审问题不再是开放项。

v2.1 只修订四个门禁问题，不重新打开 D1～D6：

1. INT-F04-01 改为异步两阶段验收。
2. 幂等键改为客户端稳定提供，明确唯一性规范。
3. approve/deny 的进行中重复请求与并发竞争语义。
4. Agent Run 持久化状态与正常/异常退出映射。
5. 补充执行结果与 Session 清理结果分开记录。
6. 明确 INT-F04-13 是生产 UI + HTTP + B2/B3 端到端验收。

## 1. 目标

把已经通过库级验证的 Agent 工具链接入生产组合根与 HTTP：

```text
AgentRuntime
  → Wait
  → Approval
  → Resume
  → Execution Claim
  → B3 Handler
  → ResultVerifier
  → settle
```

要求：

- 与生产 UI 直连路径共享同一数据库、Approval、ExecutionControl、SessionLifecycle；
- 不产生两套审批账本、两套 generation 或两套 Session；
- Kill、Boot Recovery、Session 清理在 Agent 路径上同样有效；
- 真实 HTTP 路由测试证明没有绕过 B2/B3。

## 2. 当前基线

生产 UI 直连：

```text
Proposal → Review → Apply Approval → EditService.applyWithApproval
→ Verify → Save Approval → EditService.saveWithApproval
```

Agent 路径：

```text
库级组合根 + 测试
```

两者共享 C1/C2/C3.1、Approval ledger、ExecutionControl、SessionLifecycle，但生产 UI 只走直连路径。

## 3. 组合根设计（D1）

新增 `ProjectExecutionServicesRegistry`（名称可调整，语义固定）：

```text
ProjectExecutionServices
  DocumentService
  EditService
  ReviewAcceptanceService
  ApprovalIssuer / ExecutionApprovalService
  ExecutionControlService
  SessionLifecycleService
  ToolGateway
  DocumentToolRuntime
  ResultVerifier
  AgentRunWaitService
  AgentRunApprovalService
  AgentRunResumeService
  AgentRunExecutionService
  AgentRuntime（按请求创建，依赖上述共享服务）
```

### 3.1 单例粒度

- 每个**规范化项目根目录 + 当前进程**一个服务集。
- 不是全局单例；不同项目必须隔离。
- 同一项目的 HTTP 路由、AgentRuntime、直连 EditService 必须引用同一服务集中的实例。
- 不同项目隔离数据库、Approval、ExecutionControl、SessionLifecycle、AgentRun 状态。

### 3.2 生命周期

| 事件 | 规则 |
|---|---|
| 首次打开项目 | 创建服务集 |
| 并发请求 | 同一 root 只允许一个创建者；后来者等待/复用 |
| 创建失败 | 不缓存半初始化实例；后续请求重新尝试 |
| 项目关闭 | 释放服务集与附属资源 |
| 进程重启 | 服务集从持久化状态重建，不继承内存身份 |

建议复用 `project-store` 的项目缓存；服务集与 project handle 同生命周期。

### 3.3 依赖约束

- 所有服务使用同一 SQLite 连接（project store 的 db）。
- Approval service 绑定 ExecutionControl。
- DocumentToolRuntime 使用 `enableWriteTools=true`，注入同一 EditService/Approval/Control/Lifecycle。
- `processInstanceId` 来自 server 启动身份，不由 HTTP body 提供。
- 路由不得临时创建第二套 Approval/Control/Session 服务。

## 4. HTTP 设计（D2 / D3）

### 4.1 创建与查询分离

`POST /api/agent-tools/run` 只**创建** Agent Run，不等待完整工具循环完成：

- 客户端必须提供稳定的 `idempotencyKey`；服务端不得以“自己生成键”作为幂等保证；
- 校验 boot/blocked；
- 创建 Run，返回 `runId`、`status` 与查询地址；
- 后台推进 AgentRuntime，控制器登记到项目运行注册表；
- 进入 Wait 时写 Wait 并更新 Run 状态；
- 客户端通过查询接口获取结果；
- 进程正常关闭时 abort 当前运行；进程异常退出时由 B4.4 启动恢复分类，不自动重跑 Handler。

`GET /api/agent-tools/run?root=&runId=`：

- 返回 Run 状态、步骤摘要、waitId、错误；
- 不重新执行；
- 仅返回当前项目/身份可访问的 Run。

`GET /api/agent-tools/wait?root=&waitId=`：

- 返回 Wait 状态、runId、proposalId、approvalKind、过期时间；
- 不返回 token；
- 严格限定当前项目与 Run。

#### 4.1.1 Agent Run 持久化状态

新增 `agent_tool_runs` 投影表（INT-F04 自己的异步运行索引，不是第二套 B2 状态机；计划迁移 48，不修改迁移 42～47）：

```text
id                    TEXT PRIMARY KEY
project_id            TEXT NOT NULL
agent_run_id          TEXT
status                TEXT NOT NULL
result_json           TEXT
cleanup_json          TEXT
error                 TEXT
created_at            INTEGER NOT NULL
updated_at            INTEGER NOT NULL
```

状态：

| 状态 | 含义 |
|---|---|
| `queued` | Run 已创建，后台尚未开始 AgentRuntime |
| `running` | AgentRuntime 正在运行 |
| `waiting_approval` | 已进入 B2 Wait，等待审批 |
| `done` / `partial` / `failed` | Agent 执行终态 |
| `denied` | 审批拒绝 |
| `canceled` | 正常关闭/显式中止 |
| `expired` | 进程退出时尚未开始或 Wait 过期 |
| `unknown` | 执行结果无法确定，交 B2/B3 证据对账 |
| `recovery_required` | 已存在 C3.1 Intent/Receipt 冲突，交 Recovery |

映射规则：

- `agent_tool_run.status` 是查询投影；B2 Wait/Claim 和 C3.1 事务仍是权威来源。
- `agent_run_id` 在 AgentRuntime 创建 `agent_runs` 后写回。
- `result_json` 只表示 Agent 执行结果；`cleanup_json` 单独记录 Session 清理结果。
- Session deferred/failed 不覆盖 `result_json`，Run 成功也不掩盖清理失败。

进程退出与底层证据映射：

**底层执行证据是权威；`agent_tool_runs` 只是投影，不得覆盖或降低 B2/B3/B4.4/C3.1 的不确定性。**

| 底层情况 | AgentRun 投影 |
|---|---|
| `queued`，尚未启动，进程退出 | `expired` |
| 正常关闭，尚未启动 | `canceled` |
| `started`，无可确认结果证据 | `unknown` |
| `claimed`，未 `started` | `unknown`（B4.4 `PROCESS_EXITED_BEFORE_START`） |
| Receipt 已结算且 ResultVerifier 通过 | `done` |
| C3.1 Intent 需要恢复 | `recovery_required` |
| 已有明确失败证据 | `failed` |
| Kill 已确认取消且未进入执行 | `canceled` |
| Wait 到期 | `expired` |
| 正常关闭 abort，尚未建立 Execution Claim，且无 started/C3.1 Intent/Receipt 证据 | `canceled` |
| 正常关闭 abort，Handler 已执行/证据不明 | `unknown` 或 `recovery_required`，不得改写为成功/失败 |

重要区分：

- 没有执行证据，不等于执行失败。
- 没有 Handler 结果，不等于 Handler 没有执行。
- `agent_tool_runs` 不写入第二套执行事实；只引用 B2 Claim、C3.1 Intent/Receipt、ResultVerifier 证据。
- 已 Claim 或已执行 Handler 的 Run 永远不能通过后台重新调度再次执行。

#### 4.1.2 审批操作持久化与崩溃恢复

迁移 48 同时新增 `agent_tool_operations`（或等价持久化结构）：

```text
id / request_id
project_id
operation        agent-tool-run | agent-tool-approve | agent-tool-deny
run_id
wait_id
params_hash
status           in_progress | settled | failed | unknown | recovery_required
result_json
error
created_at
updated_at
UNIQUE(project_id, request_id)
```

要求：

1. `in_progress` 在签发 Approval 前持久化；它不是执行成功证明。
2. 进程恢复后，按 Wait、Approval、Resume、Claim、Handler、ResultVerifier 既有证据 reconciliation。
3. 能恢复既有结果的，返回既有结果。
4. 证据不完整的，返回 `unknown` 或 `recovery_required`。
5. 不允许仅因幂等记录仍是 `in_progress` 就重新签发 Approval、重新 Claim 或重新调用 Handler。
6. reconciliation 必须幂等；重复扫描不产生第二次副作用。
7. 启动恢复阶段扫描 `in_progress` 操作，但复用 B2/B4.4/C3.1 证据，不新增状态机。

reconciliation 结果：

| 证据 | 操作结果 |
|---|---|
| Claim settled + ResultVerifier verified | `settled`，返回既有结果 |
| C3.1 Intent / 冲突证据 | `recovery_required` |
| 有 Approval/Claim 但无确定结果 | `unknown` |
| 尚无 Approval/Claim，且 Wait 仍 pending | `failed` / 未执行；不自动重签，需新用户操作 |
| 无法读取/证据缺失 | `unknown`，保留审计 |

### 4.2 请求幂等

- `POST /api/agent-tools/run`、approve、deny 必须由**客户端提供稳定 `idempotencyKey`**。
- 服务端可以拒绝缺失键，但不能以“服务端生成键”作为响应丢失后的幂等保证。
- 同一 key 重复提交返回同一逻辑操作结果；不同参数复用同一 key 拒绝。
- 使用 `agent_tool_operations` 作为唯一持久化幂等记录；不得再并行使用 `write_requests` 形成第二套操作账本。
- 客户端断开不会取消 Run；重连通过 runId 查询。
- HTTP 响应丢失不等于执行失败；客户端用原 `request_id` 重试或通过 runId 查询既有结果。

#### 4.2.1 幂等协议

最终唯一性规范：**`(project_id, request_id)` 唯一**。`operation`、`waitId`、`runId` 和参数 Hash 是同一记录内的绑定内容，不另建第二套唯一索引。

| 操作 | 唯一键 | 绑定内容 | 重复请求 |
|---|---|---|---|
| `agent-tool-run` | `project_id + request_id` | `questionHash + role + provider + model + toolBudgetHash + rootHash` | 同参数 → 返回既有 `{runId,status}`；参数不同 → 409 `IDEMPOTENCY_CONFLICT` |
| `agent-tool-approve` | `project_id + request_id` | `waitId + runId + approvalKind + decisionsHash + acceptanceId` | 进行中 → 返回操作状态；已结算 → 返回既有结果；参数不同 → 409 `IDEMPOTENCY_CONFLICT` |
| `agent-tool-deny` | `project_id + request_id` | `waitId + runId + reasonHash` | 进行中 → 返回操作状态；已结算 → 返回既有 deny 结果；参数不同 → 409 `IDEMPOTENCY_CONFLICT` |

规则：

- `agent_tool_operations` 的唯一性由 `(project_id, request_id)` 保证；同一 `request_id` 不得用于不同 operation。
- 若客户端不提供键，接口返回 400 `IDEMPOTENCY_KEY_REQUIRED`；不得悄悄生成一个客户端无法复用的键。
- 若产品需要允许服务端生成键，必须另定义客户端在响应丢失后如何找回该键；本设计不采用该模式。
- Run 创建与幂等记录必须在同一数据库事务中提交；事务失败不得留下可复用的 `runId`。
- approve 的幂等记录必须与 Wait 结算、Approval 签发/Resume、Claim 建立同一事务或同一可恢复边界；不得先返回成功再异步补写。
- deny 的幂等记录必须与 Wait/Run 结算同事务。
- 幂等只防重复请求；Approval 一次性消费仍由 B2/B3 条件更新保证，两者不能互相替代。
- 幂等键不设短 TTL；至少保留到项目审计保留期。
- 客户端重试不得生成新的 `modelCallId`；Run 内原始 callId、argsHash 必须从 Checkpoint 恢复。

### 4.3 审批

`POST /api/agent-tools/wait/approve`：

1. 校验项目、Wait、Run、身份、设备、进程、过期。
2. 若 Proposal 尚未审阅，可携带 decisions 触发 Review + Acceptance；已审阅则要求 acceptanceId。
3. 签发 **Wait 绑定** Apply Approval。
4. Resume。
5. Claim。
6. B3 Handler。
7. ResultVerifier。
8. settle。
9. 返回结果与证据；不返回 token。

`POST /api/agent-tools/wait/deny`：

- Resume denied；
- 不执行 Handler，不消费 Approval；
- 重复 deny 返回既有终态或幂等结果。

approve/deny 必须幂等：

- 重复 approve 不得重新签发或重新执行；
- 已结算返回既有结果；
- 冲突请求返回明确状态码/错误码。

#### 4.3.1 进行中重复请求

| 第一次操作状态 | 相同 request_id 再次请求 |
|---|---|
| 尚未开始 | 创建并执行一次 |
| 正在执行 | 返回进行中状态（202 `OPERATION_IN_PROGRESS`），不重复签发/Resume/Claim/Handler |
| 已结算 | 返回既有结果 |
| 参数 Hash 不同 | 409 `IDEMPOTENCY_CONFLICT` |

并发竞争：

- approve 与 deny 使用不同 request_id 时，仍以 B2 Wait 状态条件更新为唯一结算依据。
- 只有一个操作可以成功结算 Wait；另一个返回 `RESUME_ALREADY_RESOLVED` 或对应状态冲突。
- Wait 不得同时进入 approved 与 denied。
- 不得因 HTTP 并发产生第二次 Handler 执行。
- approve 进行中时，deny 不得抢先产生新的 Approval；deny 也应通过 Wait 条件更新竞争。

#### 4.3.2 in_progress 崩溃恢复

`in_progress` 是持久化操作状态，不是执行成功证明。进程 SIGKILL 后：

1. 启动恢复扫描 `agent_tool_operations.status='in_progress'`。
2. 按 Wait、Approval、Resume、Claim、Handler、ResultVerifier 证据 reconciliation。
3. 能恢复结果的返回既有结果。
4. 证据不完整返回 `unknown` 或 `recovery_required`。
5. 不得仅凭 `in_progress` 重新签发 Approval、重新 Claim 或重新调用 Handler。
6. reconciliation 本身幂等，重复扫描不增加副作用。
7. 客户端用原 request_id 重试时返回 reconciliation 后的状态，而不是永久 202。

### 4.4 Wait 过期、Kill、Boot

| 场景 | 返回 |
|---|---|
| Wait 过期 | 409 `APPROVAL_WAIT_EXPIRED` |
| Kill blocked | 409 `PROJECT_EXECUTION_BLOCKED` |
| Boot failed | 503 `PROJECT_BOOT_RECOVERY_FAILED` |
| Wait 已被其他请求结算 | 409 `RESUME_ALREADY_RESOLVED` |
| 相同幂等键仍在执行 | 202 `OPERATION_IN_PROGRESS` |
| 缺少幂等键 | 400 `IDEMPOTENCY_KEY_REQUIRED` |
| 同键不同参数 | 409 `IDEMPOTENCY_CONFLICT` |
| 跨项目/伪造身份 Wait | 403/404，不能泄露其他项目状态 |

### 4.5 身份与项目信任

- `root` 由宿主解析并校验，不得作为唯一身份凭据。
- 用户/设备/进程身份由本地宿主上下文注入，不能由 body 任意覆盖。
- 进程身份来自 server 启动身份。
- Wait/Run 查询必须同时匹配 projectId 与可信身份。

### 4.6 Save 路径

- 独立 `Save Wait` 与独立 Save Approval；
- 绑定目标身份、预期版本、内容 Hash、原始 Run/Proposal/Transaction 关联；
- 不复用 Apply Approval；
- 若现有 B2 Run 生命周期不支持终态后同 Run 恢复，允许新 Agent Run + 可信关联，不修改 B2。

## 5. 授权边界与执行职责（D3 / D4）

必须验证：

1. 直连路径签发的 Approval 不能驱动 Agent Wait；反之亦然。
2. Agent Wait Approval 必须绑定 waitId、runId、callId、argsHash、generation。
3. 同一 Approval 只能消费一次；失败/拒绝不消耗。
4. UI 审批与 Agent 审批不双绑、不重复消费。
5. Token 不进入响应、日志、Checkpoint、Memory。
6. `argsHash` 与原始 pendingCall 一致；不同参数复用 callId 拒绝。

### 5.1 失败窗口

| 故障窗口 | 必须保证 |
|---|---|
| Review 完成，Approval 未签发 | 不产生可执行写授权 |
| Approval 签发，Resume 未完成 | 不重复签发或错误恢复 |
| Resume 成功，Claim 失败 | 不执行 Handler |
| Claim 成功，Kill 发生 | 遵守 B4.2；Claim 保留，Approval 未消费则 Handler 不执行 |
| Approval 已消费，进程退出 | 复用 B2/B3/C3.1 恢复分类 |
| Handler 已执行，HTTP 响应丢失 | 查询既有执行结果，不重新执行 |
| ResultVerifier 不完整 | 不得报告成功，不得进入 Save |

### 5.2 职责分界

| 层 | 职责 |
|---|---|
| HTTP Controller | 身份/项目/参数校验、响应转换、幂等键 |
| AgentRun 服务 | Wait/Approval/Resume/Claim 状态机 |
| DocumentToolRuntime | 工具分派、Grant 注入 |
| B3 Handler | 调用既有 Apply/Verify/Save 能力 |
| ResultVerifier | 独立核验事务、Receipt、Version、文件 |
| Execution Claim | 既有 B2 服务 |
| SessionLifecycle | 既有宿主生命周期服务 |

Controller 不得直接调用 `EditService.applyWithApproval` 代替 B3 Handler，也不得自行消费 Approval。

### 5.3 Handler 结果的权威恢复

HTTP 响应丢失、客户端重连或重复 approve 时，结果必须从持久化证据恢复：

```text
runId + modelCallId
  → agent_run_executions
  → wait / approval
  → edit_transactions / document_versions / document_save_receipts
  → ResultVerifier
```

| 证据状态 | 返回 |
|---|---|
| Claim `settled` + 证据 verified | 返回既有成功结果，不重新执行 |
| Claim `unknown` | 返回 `unknown`，不重跑 Handler |
| Claim `recovery_required` | 返回 `recovery_required`，交既有 Recovery |
| Claim `claimed`/`started` 且旧进程已退出 | 按 B4.4 分类，不重跑 |
| 无 Claim 或证据不完整 | 返回 `EXECUTION_RESULT_INCOMPLETE` / `recovery_required`，不得报成功 |

要求：

- 结果来源是数据库与 ResultVerifier 证据，不是客户端重试参数。
- HTTP 响应丢失不触发第二次 `executeResumedToolCall`。
- 证据不完整时返回不确定/恢复状态，禁止进入 Save。

## 6. Kill / Boot / Session（D5）

- `/api/agent-tools/run` 启动前检查 boot/blocked。
- Wait 创建复用现有 generation 门禁。
- Kill 路由取消当前项目 Wait/Run；Agent 路径必须响应。
- Boot 失败时新路由返回 `PROJECT_BOOT_RECOVERY_FAILED`。
- 重启恢复对 Agent Wait/Claim 走既有 B4.4 分类，不自动重跑 Handler。

执行中状态：

1. Kill 发生在 Handler 正在执行时，不强行中断 C3.1 文件事务。
2. Kill 发生在 Claim 成功但 Approval 尚未消费时，Handler 不执行。
3. Kill 发生在 Approval 已消费、C3.1 Intent 已建立后，交既有 Recovery。
4. AgentRun 的 Document Session 通过既有 runId 关联，不新建 Session 归属体系。
5. deferred Session 不因 AgentRun 结束而强制关闭。
6. Boot 恢复不得自动重新执行 Agent Handler。

不新增第二套 Kill/Recovery 状态机。

### 6.1 Run 终态与 Session 终态

- Session 的唯一所有者仍是 `SessionLifecycleService`；Agent Run 不直接关闭 Session。
- Run 终态只能触发 `closeForRun` 请求；是否关闭由 SessionLifecycle 根据 Proposal、事务、Claim 判定。
- `deferred` Session 在 Run 结束后仍由既有任务保留，等事务/提案终态或人工处置后重试。
- Agent Run 产生的 Session 使用既有 `document_sessions.run_id` 关联，不建立第二套归属。
- Kill/Boot 失败时 Session 保持既有 blocked/deferred 语义，不为 Run 收尾破例。
- 关闭失败保留 `failed` 任务与审计，不标记 Run 成功来掩盖 Session 失败。

### 6.2 执行结果与清理结果分离

`GET /api/agent-tools/run` 返回两个独立结果：

```json
{
  "execution": { "status": "done", "result": { "...": "..." } },
  "cleanup": { "status": "deferred", "sessions": ["..."] }
}
```

- Agent 执行成功、Session deferred → execution 仍为成功，cleanup 显示 deferred。
- Agent 执行成功、Session failed → execution 不被改写，但响应包含 cleanup 失败。
- Agent 执行失败 → 不因 cleanup 成功而改成成功。
- cleanup 状态来自 `session_cleanup_tasks` 与 `SessionLifecycleService`，不另建生命周期。

## 7. 生产 UI 接入

已确认：

- Agent 编辑是**新增独立动作**；
- 保留旧直连路径；
- 复用 Proposal Review 展示能力，但增加 Agent Wait 审批上下文；
- Save 是独立用户动作（INT-F04.2）；
- Mock Provider 足够作为本阶段验收。

不得：

- 把 Agent 路径伪装成现有直连 Apply 按钮；
- 在 UI 层自行拼接 token 或调用 Handler；
- 让两条路径对同一 Proposal 同时签发 Approval；
- 由客户端提交伪造 root/identity 替代可信宿主上下文。

### 7.1 Save 硬门禁（D6）

- Apply Approval 不得用于 Save。
- Save 必须建立新的 Save Wait 与独立 Approval。
- Save Approval 绑定目标身份、预期版本、内容 Hash、Run/Proposal/Transaction 关联。
- Verify 未达到 `verified` 时禁止 Save。
- ResultVerifier 独立验证 Version、Receipt、文件身份与 Hash。
- Save 执行不确定时不得重新调用 Handler。
- 不把 Apply 与 Save 合并成单一授权以缩短 UI 流程。

## 8. 验收矩阵

| ID | 场景 | 期望 |
|---|---|---|
| INT-F04-01 | 生产路由异步启动 Agent 工具循环 | POST 立即返回 runId/初始状态/查询地址；后台到 Wait 后 GET Run 返回 waitId/proposalId/Wait 状态 |
| INT-F04-02 | 审批绑定 Wait | Approval 绑定 wait/run/call/generation；无明文 token 响应 |
| INT-F04-03 | Resume + Claim | 进入 claimed；Handler 只执行一次 |
| INT-F04-04 | B3 Handler + ResultVerifier | Apply/Verify 证据通过 |
| INT-F04-05 | 直接路径 token 混用 | 拒绝，不执行 |
| INT-F04-06 | Kill during Wait | Wait/Run canceled，Handler 不执行 |
| INT-F04-07 | Kill after Resume before Claim | Claim 拒绝 |
| INT-F04-08 | 重启恢复 | Wait/Claim 按 B4.4 分类，不重跑 |
| INT-F04-09 | Boot failed | Agent 路由 503 |
| INT-F04-10 | Session 清理 | Agent Session 纳入同一 lifecycle |
| INT-F04-11 | 同一服务实例 | 路由复用项目服务集，不产生第二套审批账本 |
| INT-F04-12 | Save Agent 路径（INT-F04.2） | 独立 Save Approval + B3 Save Handler |
| INT-F04-13 | 生产 UI + HTTP + B2/B3 端到端验收 | UI 真实调用新路径，无绕过 B2/B3，不是路由单元测试 |
| INT-F04-14 | 同项目并发获取服务集 | 只有一个项目服务集；创建失败不缓存半初始化实例 |
| INT-F04-15 | 跨项目服务隔离 | DB、Approval、Session、Run 不串用 |
| INT-F04-16 | Run POST 幂等 | 缺键 400；同键同参返回同一 Run；同键不同参 409；进行中返回 202 |
| INT-F04-17 | HTTP 客户端断开 | 不丢执行状态，不重复执行 |
| INT-F04-18 | Handler 已执行但响应丢失 | 从 Claim/事务/Receipt/ResultVerifier 恢复；不重新执行；证据不全不得成功 |
| INT-F04-19 | Approval/Resume 故障窗口与并发 | 同键进行中不重复；approve/deny 竞争只有一方结算；SIGKILL 后 in_progress 按证据 reconciliation，不重签/重 Claim |
| INT-F04-20 | Claim 后 Kill、Approval 消费前 | Handler 不执行 |
| INT-F04-21 | Handler 执行中 Kill | 不破坏 C3.1 事务与 Recovery |
| INT-F04-22 | ResultVerifier incomplete | 不返回成功，不进入 Save |
| INT-F04-23 | Session deferred 与结果分离 | 由 SessionLifecycle 保留并重试；execution 与 cleanup 分开返回 |
| INT-F04-24 | Apply Approval 驱动 Save | 拒绝 |
| INT-F04-25 | HTTP 路由绕过 B3 Handler | 架构测试拒绝 |
| INT-F04-26 | 未授权项目/伪造身份访问 Wait | 拒绝，不泄露其他项目 |
| INT-F04-27 | Token 响应与日志检查 | 不暴露 Approval token |

## 9. 非目标

- 修改 B1～B4.4 冻结契约。
- 修改 C3.1 文件事务协议。
- C4 多文件/组审批。
- 用户级 Wait/Run 取消 API。
- UI Kill 面板。
- 真实 Provider 验证。
- 发布级 Token 日志审计。

## 10. 实施分期与门禁

| 阶段 | 内容 | 退出条件 |
|---|---|---|
| INT-F04.1 | 项目级服务集、Agent Run/Wait/Approve/Deny、Apply/Verify Handler、ResultVerifier | INT-F04-01～11、14～21、25～27 通过；不接 Save |
| INT-F04.2 | 独立 Save Wait/Approval、B3 Save Handler、Save 证据链 | INT-F04-12、22、24 通过；不改 C3.1 |
| INT-F04.3 | 生产 UI Agent 编辑入口、Review 衔接、两条路径隔离 | INT-F04-13、23 及全链路 HTTP 验收 |

规则：

- 每阶段独立报告、独立测试、独立验收。
- 前一阶段未通过，不进入下一阶段。
- 阶段之间契约必须冻结在报告中，不允许编码时自行扩展。
- 冻结前不写代码。

## 11. 已确认决策

1. Agent 编辑是新增独立动作，不替换旧直连路径。
2. 复用 Review 展示能力，新增 Agent Wait 审批上下文。
3. Save 是独立用户动作与独立 Save Wait/Approval；若 B2 不支持同 Run 恢复，则新 Agent Run + 可信关联。
4. 旧直连路径保留为手动编辑快捷路径。
5. Mock Provider 足够作为本阶段 HTTP 接线验收；真实 Provider 不作为门禁。

## 12. 冻结不可突破约束

- 不修改 B1～B4.4 冻结签名、状态机、迁移与语义。
- 不复制或重写 C3.1 事务/备份/替换/恢复。
- 不创建第二套 Approval ledger、ExecutionControl generation、SessionLifecycle。
- HTTP Controller 不直接执行 B3 Handler。
- UI 不接触 Approval token。
- 客户端重试不得导致 Handler 重复执行。
- 直连路径 Approval 不得转给 Agent 路径使用。
- 库级测试通过不得表述为生产接线已通过。
