# M5.3-B B4 — Kill Switch 与 Session 生命周期设计（评审稿）

> 日期：2026-11-17
> 状态：**设计评审稿，未实施。**
> 前置：B2、B3 已签字冻结。
> 范围：Kill Switch 统一撤销、执行控制、单实例/进程身份、Session 生命周期、验收映射。
> 不包含：C4、UI、真实 Provider、C3.1 协议修改。

## 1. 目标

B4 解决“如何安全地停止后续写操作，同时不破坏正在进行的文件事务”：

- 一个入口撤销所有未使用 Approval；
- 取消/过期 pending/approved Wait 与 waiting_approval Run；
- 不强行中断已经在执行的 C3.1 文件事务；
- 阻止 Kill Switch 之后的 resume、新 Wait、新执行；
- 跨重启保持 blocked；
- Session 在等待、取消、完成、进程退出时都有明确归宿。

## 2. 执行控制模型

`project_execution_controls`（迁移 42 已有 schema）：

```text
project_id PRIMARY KEY
blocked INTEGER NOT NULL
generation INTEGER NOT NULL
updated_at INTEGER NOT NULL
updated_by TEXT
reason TEXT
kill_started_at INTEGER
kill_completed_at INTEGER
```

规则：

- `blocked=1` 时：不得创建新 Wait、不得 resume、不得开始新的写执行。
- `generation` 单调递增；所有 Wait/Approval 绑定 generation。
- Kill Switch 先在同一事务内：`blocked=1`、`generation+1`、`kill_started_at=now`、`kill_completed_at=NULL`。
- 清理完成后 `kill_completed_at=now`。
- 启动时若发现 `blocked=1 AND kill_completed_at IS NULL` → 继续执行清理，完成后才允许启动任务。

## 3. Kill Switch 顺序

```text
BEGIN IMMEDIATE
  project_execution_controls:
    blocked = 1
    generation = generation + 1
    kill_started_at = now
    kill_completed_at = NULL
  revokeAllForProject()   // 只撤销 used_at/revoed_at 为空的 Approval
COMMIT

取消/过期 Wait/Run：
  pending/approved Wait → canceled
  waiting_approval Run → canceled
  （进程退出 sweeper 使用 expired；显式 Kill Switch 使用 canceled）

关闭 Session：
  从 Wait/Checkpoint 记录中读取 session ids
  关闭不再需要的 Document Session
  失败写审计，不静默

project_execution_controls.kill_completed_at = now
```

硬边界：

- 已经在 `executing` 的写操作不强行中断；由 C3.1 Intent/Recovery 判定。
- Approval 一旦已消费，不回滚、不伪造未消费。
- Kill Switch 只阻止**后续** resume/执行，不撤销已发生的文件副作用。
- 重复执行 Kill Switch 幂等：返回实际撤销/取消数量，不报假成功。

## 4. 并发与竞态

| 竞态 | 设计 |
|---|---|
| revoke vs consume | 两者都用条件 UPDATE（`used_at IS NULL` / `revoked_at IS NULL`）；只有一个成功 |
| resume vs kill | resume 在同一事务检查 `blocked` 与 `wait.control_generation`；Kill 先递增 generation 则 resume 拒绝 |
| 新 Wait vs kill | `createPending` 在同一事务检查 blocked/generation；blocked 后拒绝创建 |
| Handler 执行中 vs kill | 不中断；Execution Claim 记录保持；Kill 只阻止后续 |
| 重复 kill | 幂等；不重复消费 Approval，不重复取消 |
| kill 中途崩溃 | `kill_started_at` 未完成 → 启动继续清理，完成后才允许任务 |
| 旧 generation 请求 | 一律拒绝 |

## 5. Session 生命周期

| 事件 | Session 处理 |
|---|---|
| Wait 取消/过期 | 关闭 Checkpoint 记录的 Session |
| Run 正常完成 | 关闭不再使用的 Session |
| Kill Switch | 关闭可关闭的 Session；执行中的留给 C3.1 |
| 进程崩溃 | 下次启动清理旧 process_instance 遗留 Session；失败审计 |
| Session 已被外部关闭 | 视为已关闭，不重复报错 |

约束：

- Session 关闭失败不得静默；至少写审计并保持事务状态可解释。
- Session 不获得写权限；写仍走 Approval + C3.1。
- 不新增第二套 Session 恢复或文件写入路径。

## 6. 单实例与进程身份

- Electron 主进程必须在打开项目 DB、清理旧 Wait 前取得单实例锁。
- 未取得所有权的第二实例：退出或只读诊断；不得清理 Wait、不得修改 agent_runs。
- 只有实例所有者生成 `process_instance_id`。
- B2 的 `expireStaleProcess` 仅在单实例所有权确认后调用；B4 负责把这一约束写进启动门禁与测试。

## 7. 验收矩阵（B4-01 .. B4-12）

| ID | 场景 | 期望 |
|---|---|---|
| B4-01 | Kill Switch 撤销未使用 Approval | used_at 为空、未 revoked 的全部撤销；已消费的保持不变 |
| B4-02 | pending/approved Wait | 取消；Run waiting_approval → canceled |
| B4-03 | waiting_approval Run | canceled；不执行 Handler |
| B4-04 | 已在 executing 的写事务 | 不强行中断；由 C3.1 恢复判定 |
| B4-05 | 重复 Kill Switch | 幂等；返回实际数量，不报假成功 |
| B4-06 | kill 后 resume | 拒绝 |
| B4-07 | kill 后创建新 Wait | 拒绝 |
| B4-08 | revoke vs consume 并发 | 只有一个成功；失败方有明确错误 |
| B4-09 | kill 中途崩溃 + 重启 | 启动继续清理，完成后才允许任务 |
| B4-10 | blocked 跨重启 | 保持 blocked，直到显式解除 |
| B4-11 | Session 清理 | 取消/过期/完成/进程退出后关闭；失败审计 |
| B4-12 | Token 不泄漏 | Wait/Ticket/ToolResult/DB/审计/日志无 token |

## 8. 开放问题（需评审确认）

1. Kill Switch 作用域：项目级（本设计）还是工作区级？
2. 显式 kill 的 Wait 用 `canceled`，进程退出用 `expired`——是否接受这两种语义？
3. 解除 blocked 是否必须显式用户操作 + 新 generation？
4. Session 关闭失败时：仅审计，还是同时阻断后续任务？
5. 是否需要在 B4 增加最小 Kill Switch API/CLI，还是只做服务与测试？
6. `revokeAllForProject()` 的事务边界：与 generation 同事务，还是先 generation 后撤销？

## 9. 范围外

- C4 多文件、组审批。
- UI 与产品化审批界面。
- 真实 Provider 验证。
- C3.1 冻结协议修改。
- Handler 级独立 SIGKILL 专项（B3 已签字接受的边界）。

## 10. 下一步

先评审本设计，确认 §8 六个问题后再进入 B4 实施。
