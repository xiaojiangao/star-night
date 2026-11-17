# INT-F04.1 — 实施报告（待阶段验收）

> 日期：2026-11-17
> 状态：**INT-F04.1 实现完成，提交阶段验收；INT-F04.2/.3 未启动。**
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
| 测试 | INT-F04.1 7/7；全量 609/609 |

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
npm run test:int-f04-1   7/7
npm test                 609/609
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
| INT-F04-11 | 同一项目服务集实例相同 |
| INT-F04-14 | 同一项目重复 get 返回同一服务集（串行并发语义） |
| INT-F04-15 | 两个项目 DB/Control/Docs 实例隔离 |
| INT-F04-16 | 缺键 400；同键同参返回同一 runId；异参 409；in_progress 202 |
| INT-F04-18 | 重复 approve 返回既有结果，不重复 Handler |
| INT-F04-19 | in_progress 持久化 + reconciliation；不重签/重 Claim |
| INT-F04-25 | AgentToolService 静态无直接 EditService 写调用 |
| INT-F04-27 | Run/Wait/Approve 响应不含 approvalToken |

复用既有证据：

- INT-F04-07 / 20：B4.2 Resume→Claim→Kill 竞态测试。
- INT-F04-21：B4.2/B4.3/C3.1 Kill/事务恢复测试。
- INT-F04-09：B4.4 Boot failed business gate；Agent 路由复用同一 acquire 门禁。

尚未独立覆盖：

- INT-F04-10：Agent Session 清理仅有同一 lifecycle 注入，无专门断言。
- INT-F04-17：HTTP 客户端断开后的查询，当前异步 POST 设计天然不取消，但无专项测试。
- INT-F04-19 的真实 SIGKILL 子进程场景；当前为持久化 in_progress + reconciliation 单元证据。
- INT-F04-26：伪造身份访问 Wait 的独立 HTTP 测试。
- 生产 UI（INT-F04.3）。

## 4. 设计实现说明

- `agent_tool_runs` 是查询投影；B2 Claim/C3.1 证据是权威。
- `agent_tool_operations` 是唯一幂等记录，不使用 `write_requests` 双账本。
- Save 工具通过 `enableSaveTool=false` 在 INT-F04.1 生产服务集中禁用。
- 测试使用 `agentToolProviderFactory` 注入 MockToolProvider；生产默认 ModelRouter。
- 正常关闭会 abort Agent Run 控制器；异常退出由 B4.4 + reconciliation 处理。

## 5. 未完成 / 不建议宣称

- 未实现 INT-F04.2 Save Agent 路径。
- 未接入生产 UI Agent 编辑入口（INT-F04.3）。
- 未修改 B1～B4.4、C3.1。
- 未启动 C4、真实 Provider、发布级 Token 审计。

## 6. 阶段建议

建议阶段评审：

- 若接受以上证据与复用边界，可签署 INT-F04.1 PASS，并授权 INT-F04.2。
- 若要求补齐 INT-F04-10/17/19-SIGKILL/26 的生产专项证据，应先补测，再签字。
- 在 INT-F04.3 完成前，不得表述为“生产 UI Agent 编辑链已上线”。
