# M5.3-B B4.1 — 实施报告（待阶段评审）

> 日期：2026-11-17
> 状态：**B4.1 实现完成，提交阶段评审；Kill Switch 整体尚不可用。**
> 设计基线：B4 v3（`36b9344`）
> 冻结文档：`docs/M5_3_B_B4_FREEZE.md`
> 范围：项目执行控制、generation、Approval 原子撤销

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 44 | `project_execution_controls` 增加 `kill_started_at`、`kill_completed_at` |
| `ExecutionControlService` | `block` / `completeKill` / `unblock` / `assertExecutionAllowed` / `get` |
| `ExecutionApprovalService.revokeAllForProject` | 批量撤销未使用、未撤销 Approval，支持加入调用方事务 |
| 阶段测试 | `tests/b4-execution-control.test.mjs` 9/9 |
| 脚本 | `npm run test:b4-control` |

`project_execution_controls` 写入只由 `ExecutionControlService` 负责；`execution_approvals` 撤销仍由 `ExecutionApprovalService` 负责，没有 API 层直接 UPDATE 审批表。

## 2. Kill 事务边界

```text
BEGIN IMMEDIATE（block 或调用方外层事务）
  1. project_execution_controls:
       blocked = 1
       generation = generation + 1        // 仅 blocked 0 → 1 的首次 Kill
       kill_started_at = now
       kill_completed_at = NULL
  2. ExecutionApprovalService.revokeAllForProject()
       used_at IS NULL AND revoked_at IS NULL → revoked_at = now
  3. audit
COMMIT
```

- `revokeAllForProject()` 通过 `runInTransaction()` 加入调用方事务；任一审计/撤销失败会连同 generation 一起回滚。
- 已消费 Approval 保持 `used_at`，不计入撤销数量，结果单独报告 `alreadyConsumed`。
- 已撤销 Approval 不重复改写。
- 过期但未使用的 Approval 仍属于“未使用、未撤销”，会被撤销。
- 重复 Kill 不重复递增 generation；若出现新的未使用 Approval，会继续撤销。这与 B4-05“幂等并返回实际数量”一致。
- 首次 Kill 后 `blocked=1`；重复 Kill 只返回实际撤销数量，不伪造成功。

## 3. 测试证据

```text
npm run test:b4-control
9/9 pass

npm test
564/564 pass (B3 基线 555 + B4.1 9)
```

| ID | 证据 |
|---|---|
| B4-01 | B4-01：未使用全部撤销；已消费、已撤销保持不变；审计无 token |
| B4-05 | B4-05：重复 Kill 幂等；继续撤销新增未使用 Approval；generation 不重复递增 |
| B4-08 | B4-08：consume 先提交；Kill 报告 `alreadyConsumed=1`、`revoked=0`；后续 consume 为 `APPROVAL_USED` |
| B4-13 | B4-13：Kill 事务未提交时，独立连接的 consume 被 SQLite 写锁拒绝；提交后只能得到 `APPROVAL_REVOKED` |
| B4-16（部分） | B4-16：清理未完成拒绝 unblock；完成时 generation+1；旧 generation 为 `STALE_EXECUTION_GENERATION` |
| B4.1-01 | 撤销失败时 generation、blocked、撤销事实同事务回滚 |
| B4.1-02 | `revokeAllForProject` 加入外层事务；外层回滚后无撤销、无审计 |
| B4.1-03 | blocked 时 `PROJECT_EXECUTION_BLOCKED`；解除后旧 generation 仍拒绝 |
| B4.1-04 | 迁移 44 的 kill 时间字段存在 |

`arch:lint` PASS；`test:docs` 21/21；迁移与 Approval 回归通过。

## 4. 明确未完成（B4.2～B4.4）

- Wait 创建、Approval 签发、Resume、Execution Claim、Handler 入口**尚未接入** `assertExecutionAllowed`。
- 未接入 pending/approved Wait 取消、waiting_approval Run 取消。
- 未实现 Session 登记、deferred-close、关闭失败重试。
- 未实现启动清理、Kill 未完成跨重启恢复、非单实例所有者拒绝。
- `completeKill` 的 failures 仅返回并审计，尚未持久化为可重试清理队列。
- 没有 UI、CLI、HTTP 路由。

因此 B4.1 只建立执行控制与审批撤销的原子底座，**不得宣称 Kill Switch 已可用**。

## 5. 待评审问题

1. 重复 Kill 不重复递增 generation，是否符合 B4-05 的幂等定义。
2. `unblock` 保留历史 `kill_started_at/kill_completed_at`，是否改为清空以简化可读状态。
3. 批量撤销审计记录一次包含全部 Approval ID；若 Approval 数量很大，是否改为批次摘要 + 明细审计。

建议阶段评审通过后再进入 B4.2；在 Wait/Resume/Claim 接入前不开放任何 Kill 入口。
