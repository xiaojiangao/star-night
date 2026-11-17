# INT-F04 — Agent 工具链生产接线设计（v1 评审稿）

> 日期：2026-11-17
> 状态：**设计评审稿，未实施。**
> 前置：M5.3-B 已按方案 A 冻结（`0d4b19e`、tag `m5.3-b-frozen`）
> 范围：生产 UI 的 Agent 工具执行路径接入 B2/B3
> 不包含：C4、UI Kill 面板、真实 Provider、发布级 Token 审计、修改 B1～B4.4 冻结契约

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

## 3. 组合根设计

新增项目级执行服务工厂（生产）：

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
  AgentRuntime（按请求创建，依赖上述单例服务）
```

约束：

- 同一项目同一进程只创建一个服务集；路由不得临时 new 一套审批/控制服务。
- 所有服务使用同一 SQLite 连接（project store 的 db）。
- Approval service 绑定 ExecutionControl。
- DocumentToolRuntime 使用 enableWriteTools=true 并注入同一 EditService/Approval/Control/Lifecycle。
- processInstanceId 来自 server 启动身份。

## 4. HTTP 设计

### 4.1 启动 Agent 工具运行

`POST /api/agent-tools/run`

请求：

```json
{
  "root": "...",
  "question": "...",
  "provider": "mock",
  "model": "mock",
  "role": "query",
  "useTools": true,
  "toolBudget": { "maxSteps": 12, "maxToolCalls": 20 }
}
```

行为：

1. `ExecutionControl.assertExecutionAllowed({ action: 'agent.run' })`
2. 创建 AgentRuntime（toolRuntime + waitService + executionControl + sessionLifecycle + processInstanceId）
3. 运行工具循环
4. 若进入 waiting_approval，返回 waitId、proposalId、runId；Token 不返回
5. 若完成，返回结果与 sessionCleanup

### 4.2 查询 Wait

`GET /api/agent-tools/wait?root=&waitId=`

返回 Wait 状态、proposalId、approvalKind、Run/身份/进程、过期时间；不返回 token。

### 4.3 审批并执行

`POST /api/agent-tools/wait/approve`

请求：

```json
{
  "root": "...",
  "waitId": "...",
  "runId": "...",
  "decisions": [{ "operationId": "...", "decision": "accept" }]
}
```

行为（同一宿主组合根内）：

1. 校验 Wait/Run/进程/身份/过期。
2. 若 Proposal 未审阅，则 Review + Acceptance（与 UI 同一服务）。
3. `AgentRunApprovalService.issueApply` 签发 Wait 绑定 Approval。
4. `resumeApproved` 得到 ticket；Approval token 只在服务端内存。
5. `prepareExecution` 建立 Claim。
6. `executeResumedToolCall` 调用 B3 Handler。
7. ResultVerifier 验证；settle。
8. 返回执行结果、Claim、证据；不返回 token。

### 4.4 拒绝

`POST /api/agent-tools/wait/deny`

- 使用 `resumeDenied`。
- 不执行 Handler，不消费 Approval。

### 4.5 Save 路径

分阶段：

- INT-F04.1：Apply/Verify Agent 路径。
- INT-F04.2：Save Wait + B3 Save Handler + ResultVerifier。

Save 仍使用独立 Save Approval，不复用 Apply token；UI 手动保存路径继续保留。

## 5. 授权边界

必须验证：

1. 直连路径签发的 Approval 不能驱动 Agent Wait；反之亦然。
2. Agent Wait Approval 必须绑定 waitId、runId、callId、argsHash、generation。
3. 同一 Approval 只能消费一次；失败/拒绝不消耗。
4. UI 审批与 Agent 审批不双绑、不重复消费。
5. Token 不进入响应、日志、Checkpoint、Memory。
6. `argsHash` 与原始 pendingCall 一致；不同参数复用 callId 拒绝。

## 6. Kill / Boot / Session

- `/api/agent-tools/run` 启动前检查 boot/blocked。
- Wait 创建复用现有 generation 门禁。
- Kill 路由取消当前项目 Wait/Run；Agent 路径必须响应。
- Boot 失败时新路由返回 `PROJECT_BOOT_RECOVERY_FAILED`。
- 重启恢复对 Agent Wait/Claim 走既有 B4.4 分类，不自动重跑 Handler。
- Agent 路径产生的 Document Session 进入同一 SessionLifecycle。

## 7. 生产 UI 接入

建议：

- 保留手动编辑/保存路径；
- 新增“Agent 编辑”动作，调用 `/api/agent-tools/run`；
- Wait 卡片显示 Proposal 与审批；
- 审批后显示 Apply/Verify 结果；
- Save 作为独立显式动作（INT-F04.2）。

不得：

- 把 Agent 路径伪装成现有直连 Apply 按钮；
- 在 UI 层自行拼接 token 或调用 Handler；
- 让两条路径对同一 Proposal 同时签发 Approval。

## 8. 验收矩阵

| ID | 场景 | 期望 |
|---|---|---|
| INT-F04-01 | 生产路由启动 Agent 工具循环 | 创建真实 Wait，返回 waitId |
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
| INT-F04-13 | 真实 HTTP 测试 | 无绕过 B2/B3 |

## 9. 非目标

- 修改 B1～B4.4 冻结契约。
- 修改 C3.1 文件事务协议。
- C4 多文件/组审批。
- 用户级 Wait/Run 取消 API。
- UI Kill 面板。
- 真实 Provider 验证。
- 发布级 Token 日志审计。

## 10. 实施分期

| 阶段 | 内容 |
|---|---|
| INT-F04.1 | 生产组合根 + Agent Run/Wait/Approve/Deny + Apply/Verify Handler |
| INT-F04.2 | Save Wait + B3 Save Handler + Save 审批 |
| INT-F04.3 | 生产 UI 接入与真实 HTTP 全链路验收 |

每阶段独立报告和测试证据；未冻结前不写代码。

## 11. 待评审问题

1. 生产 UI 的“Agent 编辑”是新增动作，还是替换现有 AI 提案应用按钮？
2. Wait 审批是否复用现有 Proposal Review 页面，还是新增审批卡片？
3. Save 是否必须在同一 Agent Run 内完成，还是保持独立用户动作？
4. 直连路径是否在 INT-F04 完成后保留为手动编辑快捷路径？
5. 生产 Mock Provider 是否足以验收 HTTP 链路，还是需要真实 Provider 门禁？
