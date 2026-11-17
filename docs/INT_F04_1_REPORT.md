# INT-F04.1 — 实施报告（待阶段验收）

> 日期：2026-11-17
> 状态：**PASS — INT-F04.1 阶段验收通过并冻结（见 `INT_F04_1_FREEZE.md`）；INT-F04.2/.3 未启动。**
> 设计基线：INT-F04 v2.1（`dd75eb4`）
> 范围：生产服务集、异步 Run、Wait 审批、Apply/Verify B3 Handler、ResultVerifier、in_progress reconciliation
> 不包含：Save、生产 UI、C4、真实 Provider、修改 B1～B4.4/C3.1

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 48 | `agent_tool_runs`、`agent_tool_operations`；不修改 42～47 |
| 服务集 | `ProjectExecutionServicesRegistry`，每项目每进程一个实例 |
| 生产组合根 | 同一 DB、Approval、ExecutionControl、SessionLifecycle、Wait/Resume/Claim |
| HTTP | `POST /api/agent-tools/run`、`GET run`、`GET wait`、`approve`、`deny` |
| 异步 Run | POST 立即返回；后台推进；查询 Wait/结果 |
| 幂等 | 客户端 request_id；`(project_id, request_id)` 唯一；同键异参 409 |
| 操作恢复 | `agent_tool_operations` in_progress 持久化 + 启动 reconciliation |
| B3 | Apply/Verify Handler；Save 工具未启用 |
| ResultVerifier | ToolRuntime 内独立验证 |
| Kill/Boot | Agent 路由复用既有执行门禁；Kill 取消 Wait 并更新投影 |
| 测试 | INT-F04.1 12/12；全量 614/614 |

## 2. 生产执行路径

```text
POST /api/agent-tools/run
  → AgentRuntime
  → Wait
GET /api/agent-tools/wait
  → approve
  → AgentRunApprovalService
  → Resume
  → Execution Claim
  → B3 Handler
  → ResultVerifier
  → settle
```

`AgentToolService` 不调用 `EditService.applyWithApproval` 或 `saveWithApproval`；静态测试验证。

## 3. 测试证据

```text
npm run test:int-f04-1   12/12
npm test                 614/614
npm run test:docs        21/21
npm run arch:lint        PASS
```

| 验收项 | 证据 |
|---|---|
| INT-F04-01 | POST 返回 runId/queued；GET Run 到 Wait 后返回 waitId/proposalId |
| INT-F04-02 | Agent Wait Approval 绑定 Wait；响应无 approvalToken |
| INT-F04-03 | Claim 记录 settled；tool_calls 只一条 succeeded |
| INT-F04-04 | Apply 与独立 Verify Agent Run 均经过 B3 Handler/ResultVerifier |
| INT-F04-05 | 直连 Apply Approval 与 Agent Wait Approval ID 不同；直连 Approval 未消费 |
| INT-F04-06 | Kill during Wait：Wait canceled，Approve 拒绝，无 Handler |
| INT-F04-08 | 启动 reconciliation 按 B4.4 证据投影，不重跑 |
| INT-F04-10 | 实际 document.open Session 在 Run 完成后 closed，cleanup task closed；execution/cleanup 分开保存 |
| INT-F04-11 | 同一项目服务集实例相同 |
| INT-F04-17 | HTTP 响应结束后 slow Provider Run 继续推进，重新 GET 返回 done |
| INT-F04-14 | 同一项目重复 get 返回同一服务集（串行并发语义） |
| INT-F04-15 | 两个项目 DB/Control/Docs 实例隔离 |
| INT-F04-16 | 缺键 400；同键同参返回同一 runId；异参 409；in_progress 202 |
| INT-F04-18 | 重复 approve 返回既有结果，不重复 Handler |
| INT-F04-19 | 真实子进程 SIGKILL 三窗口：Claim 前、Claim 未 started、Handler started + Intent；不重签/重 Claim/重跑 Handler |
| INT-F04-26 | 伪造身份访问 Run/Wait 403；跨项目 Wait 查询 404，不泄露 |
| INT-F04-25 | AgentToolService 静态无直接 EditService 写调用 |
| INT-F04-27 | Run/Wait/Approve 响应不含 approvalToken |

复用既有证据（归档时保留具体测试）：

- INT-F04-07 / 20：`b4-execution-gates` 的 B4.2-05/06/07b。
- INT-F04-21：`b4-execution-gates` B4.2-06、`b4-session-lifecycle` B4.3-05/11/12、C3.1 `recovery-file`。
- INT-F04-09：`b4-startup-recovery` B4.4-07/09/17；Agent 路由复用同一 `projects.acquire` Boot 门禁。

全部补测完成：

- INT-F04-10：真实 Session 创建、关闭、cleanup task closed，execution/cleanup 分离。
- INT-F04-17：HTTP 响应结束后后台 Run 继续，重连查询完成。
- INT-F04-19：真实子进程 SIGKILL，覆盖 Claim 前、Claim 未 started、Handler started + Intent；不重签 Approval、不重复 Claim、tool_calls 为 0、分类符合 B4.4/C3.1。
- INT-F04-26：伪造身份与跨项目访问拒绝。
- 正常关闭投影：未 Claim → canceled；Claim → unknown；已有 recovery_required → recovery_required，不由投影覆盖。
- 生产 UI 仍属 INT-F04.3。

## 4. 设计实现说明

- `agent_tool_runs` 是查询投影；B2 Claim/C3.1 证据是权威。
- `agent_tool_operations` 是唯一幂等记录，不使用 `write_requests` 双账本。
- Save 工具通过 `enableSaveTool=false` 在 INT-F04.1 生产服务集中禁用。
- 测试使用 `agentToolProviderFactory` 注入 MockToolProvider；生产默认 ModelRouter。
- 正常关闭会 abort Agent Run 控制器；异常退出由 B4.4 + reconciliation 处理。

## 5. 未完成 / 不建议宣称

- 未实现 INT-F04.2 Save Agent 路径。
- 未接入生产 UI Agent 编辑入口（INT-F04.3）。
- 当前只能宣称 Agent Apply/Verify 工具链已接入生产 HTTP；不能宣称 Save 闭环或生产 UI Agent 编辑链已上线。
- 未修改 B1～B4.4、C3.1。
- 未启动 C4、真实 Provider、发布级 Token 审计。

## 6. 阶段建议

建议阶段评审：

- 若接受以上证据与复用边界，可签署 INT-F04.1 PASS，并授权 INT-F04.2。
- 若要求补齐 INT-F04-10/17/19-SIGKILL/26 的生产专项证据，应先补测，再签字。
- 在 INT-F04.3 完成前，不得表述为“生产 UI Agent 编辑链已上线”。
