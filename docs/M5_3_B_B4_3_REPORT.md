# M5.3-B B4.3 — 实施报告（待阶段评审）

> 日期：2026-11-17
> 状态：**B4.3 修订完成（applied/verified 边界、Proposal 终态钩子、宿主重试），提交阶段评审；Kill Switch 整体尚不可用。**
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
| applied / verified | 默认 deferred，不因 Kill 丢弃人工处置上下文 |
| Proposal 终态钩子 | Review rejected / Save saved 后由 EditService 向 SessionLifecycle 发请求 |
| 宿主重试 | `processPending()` 默认重试 deferred；事务/Claim 终态由宿主触发 |
| 阶段测试 | `tests/b4-session-lifecycle.test.mjs` 16/16 |
| 脚本 | `npm run test:b4-sessions` |

## 2. 清理流程

```text
1. 在同一数据库事务内登记 session_cleanup_tasks
2. Kill / Wait / Run 事务提交
3. processPending() 逐条处理，独立事务
4. 重新检查 C3.1 事务、Execution Claim、未决 Proposal
5. 安全 → DocumentService.close()
6. deferred → 保留 Session，等待事务/提案终态
7. 失败 → status=failed + detail + 审计，可重试
```

Proposal 终态清理：

```text
Review rejected / Save saved
  → EditService 向 SessionLifecycle 发出请求
  → 检查同一 Run / Session 是否还有未决 Proposal
  → 检查活动事务与 Execution Claim
  → 登记清理任务
  → processPending()
  → 关闭或 deferred
```

Session 关闭是数据库操作，不触碰用户文件，不中断 C3.1 文件事务。Proposal 服务不直接操作 Session。

## 3. 判定规则

| 条件 | 处理 |
|---|---|
| 无活动写事务 / 无活动执行 claim | 关闭 |
| `edit_transactions.status` 为 `preparing` / `saving` / `save_failed` / `recovery_required` | deferred |
| `edit_transactions.status` 为 `applied` / `verified` | deferred，等待提案终态或人工处置 |
| `agent_run_executions.status` 为 `claimed` / `started` / `unknown` / `recovery_required` | deferred |
| Session 关联 `proposed` / `reviewing` / `applied` Proposal（提案触发清理时） | deferred |
| Session 已被外部关闭 | 幂等标记 closed |
| 关闭抛错 | failed，记录 code/message/attempts/审计 |
| Run 已结束但存在 `proposed` / `reviewing` / `applied` 提案 | 不关闭 |

`applied` / `verified` 的延迟保留不放松 generation 门禁：Kill 后仍拒绝新的执行请求，人工保留的只是上下文，不是自动执行资格。

## 4. 测试证据

```text
npm run test:b4-sessions
16/16 pass

npm test
590/590 pass
```

| ID | 证据 |
|---|---|
| B4-11 | B4.3-01/03/04：Run 完成、Wait 取消/过期、Kill 均登记并关闭安全 Session |
| B4-17 | B4.3-06/08：关闭失败记录 failed、审计、重试成功；Kill 不误报完成 |
| B4-18 | B4.3-05/11/12/15：`preparing`/`applied`/`verified`/`saving` deferred，`saved` 后关闭 |
| B4.3-11 | applied 事务关联 Session 遇 Kill 保留；generation 门禁仍拒绝执行 |
| B4.3-12 | verified 事务关联 Session 不因验证通过提前关闭 |
| B4.3-13 | Review rejected 触发清理检查并关闭 Session |
| B4.3-14 | 同一 Run 仍有未决 Proposal 时不关闭；全部终态后统一清理 |
| B4.3-15 | 事务终态变化后宿主 `processPending()` 即可重试，无需重启 |
| B4.3-16 | 重复触发清理幂等，不重复关闭、不重复审计 |
| 外部关闭 | B4.3-07：外部关闭后任务幂等完成，`detail=externally_closed` |
| Run 边界 | B4.3-02：仍有待审提案时不关闭；提案 rejected 后可清理 |
| Run 集成 | B4.3-09：AgentRuntime 终态调用 `closeForRun` |
| runId 持久化 | B4.3-10：`document.open` 写入 Session runId |

全量回归与 `arch:lint` 见阶段提交记录。

## 5. 明确未完成

- **未实现 Wait/Run 取消入口**：只处理已发生的 canceled/expired。
- 未实现启动恢复、Kill 中断后的重启清理、非单实例所有者拒绝。
- 未提供宿主 Kill/Unblock 路由或 UI。
- `protectedEditServiceFor` 已注入 SessionLifecycle；B4.4 仍需补启动扫描与跨重启恢复。
- 没有产品级 Session 空闲回收策略。

因此当前只能宣称：**Session 生命周期服务可登记、延后、关闭、失败重试与审计**；不能宣称 Kill Switch 整体可用。

## 6. 三个待评审问题的处理口径

1. **applied / verified**：已改为默认 `deferred`。`saved` / `failed` 等事务终态后才允许关闭；Kill 不丢弃人工处置上下文，也不放松 generation 门禁。
2. **Proposal 终态**：Review rejected 与 Save saved 后，由 `EditService` 向 `SessionLifecycleService.requestForProposal()` 发请求；由生命周期服务检查同一 Run/Session 的未决提案、活动事务与 Execution Claim，再决定关闭或 deferred。Proposal 服务不直接操作 Session。
3. **deferred 主动重试**：`processPending()` 默认包含 deferred；事务、Recovery 或 Execution Claim 终态由宿主组合根触发。B4.4 只补充启动扫描与跨重启恢复，不作为唯一重试入口。
