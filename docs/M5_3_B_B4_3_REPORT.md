# M5.3-B B4.3 — 实施报告（待阶段评审）

> 日期：2026-11-17
> 状态：**B4.3 实现完成，提交阶段评审；Kill Switch 整体尚不可用。**
> 设计基线：B4 v3（`36b9344`）
> 冻结文档：`docs/M5_3_B_B4_FREEZE.md`
> 前置：B4.2 阶段 PASS
> 范围：Session 生命周期治理，不包含启动恢复、单实例拒绝、宿主 Kill 路由

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 46 | `document_sessions.run_id`；`session_cleanup_tasks` 持久化清理任务 |
| `SessionLifecycleService` | Run/Wait/Kill 清理、deferred-close、失败记录、重试、审计 |
| Wait 集成 | canceled/expired 在结算事务内登记 Session 清理 |
| Kill 集成 | `ExecutionControlService` 在 Kill 事务提交后清理 Session；失败进入 Kill 结果 |
| Run 集成 | `AgentRuntime` 终态调用 `closeForRun`；有未决提案时视为仍需要 |
| `document.open` | 持久化 `runId`，支持按 Run 定位 Session |
| 阶段测试 | `tests/b4-session-lifecycle.test.mjs` 10/10 |
| 脚本 | `npm run test:b4-sessions` |

## 2. 清理流程

```text
1. 在同一数据库事务内登记 session_cleanup_tasks
2. Kill / Wait / Run 事务提交
3. processPending() 逐条处理，独立事务
4. 重新检查 C3.1 事务与 Execution Claim
5. 安全 → DocumentService.close()
6. deferred → 保留 Session，等待事务结束
7. 失败 → status=failed + detail + 审计，可重试
```

Session 关闭是数据库操作，不触碰用户文件，不中断 C3.1 文件事务。

## 3. 判定规则

| 条件 | 处理 |
|---|---|
| 无活动写事务 / 无活动执行 claim | 关闭 |
| `edit_transactions.status` 为 `preparing` / `saving` / `save_failed` / `recovery_required` | deferred |
| `agent_run_executions.status` 为 `claimed` / `started` / `unknown` / `recovery_required` | deferred |
| Session 已被外部关闭 | 幂等标记 closed |
| 关闭抛错 | failed，记录 code/message/attempts/审计 |
| Run 已结束但存在 `proposed` / `reviewing` / `applied` 提案 | 不关闭 |

## 4. 测试证据

```text
npm run test:b4-sessions
10/10 pass

npm test
584/584 pass
```

| ID | 证据 |
|---|---|
| B4-11 | B4.3-01/03/04：Run 完成、Wait 取消/过期、Kill 均登记并关闭安全 Session |
| B4-17 | B4.3-06/08：关闭失败记录 failed、审计、重试成功；Kill 不误报完成 |
| B4-18 | B4.3-05：`preparing` 事务关联 Session deferred；事务结束后重试关闭 |
| 外部关闭 | B4.3-07：外部关闭后任务幂等完成，`detail=externally_closed` |
| Run 边界 | B4.3-02：仍有待审提案时不关闭；提案 rejected 后可清理 |
| Run 集成 | B4.3-09：AgentRuntime 终态调用 `closeForRun` |
| runId 持久化 | B4.3-10：`document.open` 写入 Session runId |

全量回归与 `arch:lint` 见阶段提交记录。

## 5. 明确未完成

- **未实现 Wait/Run 取消入口**：只处理已发生的 canceled/expired。
- 未实现启动恢复、Kill 中断后的重启清理、非单实例所有者拒绝。
- 未提供宿主 Kill/Unblock 路由或 UI。
- 生产组合根尚未统一注入 SessionLifecycle；B4.4 接入启动/恢复流程时统一处理。
- 没有产品级 Session 空闲回收策略。

因此当前只能宣称：**Session 生命周期服务可登记、延后、关闭、失败重试与审计**；不能宣称 Kill Switch 整体可用。

## 6. 待评审问题

1. `applied` / `verified` 事务关联 Session 被 Kill 关闭，是否影响后续人工恢复/保存流程；当前依据是 Kill 后旧 generation 不得继续执行。
2. Run 结束后带未决提案的 Session 保留，是否需要后续“提案终态时”的自动清理钩子。
3. deferred Session 的主动重试入口应放在宿主组合根还是 B4.4 启动恢复流程。
