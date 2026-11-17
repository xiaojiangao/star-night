# M5.3-B B4 — Kill Switch 与 Session 生命周期设计（v3 最终评审稿）

> 日期：2026-11-17
> 状态：**v3 最终评审稿，未实施。**
> 前置：B2、B3 已签字冻结；B4 六项决策已确认。
> 范围：Kill Switch 统一撤销、执行控制、单实例/进程身份、Session 生命周期、验收映射。
> 不包含：C4、UI、真实 Provider、C3.1 协议修改。

## 0. 已确认的六项决策

| # | 决策 |
|---|---|
| 1 | Kill Switch **项目级**；与 `project_execution_controls`、`revokeAllForProject()` 一致 |
| 2 | 显式 Kill → `canceled`；进程退出/启动清理 → `expired`；审计保留触发原因 |
| 3 | 解除 blocked 必须显式用户操作并递增 generation；不自动恢复旧现场 |
| 4 | Session 关闭失败 → 审计并阻断后续任务；Kill 不标记完成 |
| 5 | 提供宿主内部服务 API；B4 不做 UI，也不要求 CLI |
| 6 | generation 更新与 Approval 撤销必须同一数据库事务 |

## 1. 目标

B4 解决“如何安全地停止后续写操作，同时不破坏正在进行的文件事务”：

- 一个入口撤销所有未使用 Approval；
- 取消/过期 pending/approved Wait 与 waiting_approval Run；
- 不强行中断已经在执行的 C3.1 文件事务；
- 阻止 Kill Switch 之后的 resume、新 Wait、新执行；
- 跨重启保持 blocked；
- Session 在等待、取消、完成、进程退出时都有明确归宿。

## 2. 执行控制模型

`project_execution_controls`：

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

- `blocked=1` 时：不得创建新 Wait、不得签发新 Approval、不得 Resume、不得 Claim、不得进入 Handler 写执行。
- `generation` 单调递增；所有 Wait/Approval 绑定 generation。
- 启动时若 `blocked=1 AND kill_completed_at IS NULL` → 继续清理，完成后才允许任务。
- `kill_completed_at` 只表示“新执行已被阻断、未消费 Approval 已撤销、可取消 Wait/Run 已处理、可安全关闭的 Session 已处理”，**不代表正在执行的 C3.1 事务已结束**。

## 3. Kill Switch 事务边界（具体调用链）

```text
BEGIN IMMEDIATE
  1. project_execution_controls:
       blocked = 1
       generation = generation + 1
       kill_started_at = now
       kill_completed_at = NULL
       updated_by / reason
  2. ExecutionApprovalService.revokeAllForProject(tx, projectId)
       只撤销 used_at IS NULL AND revoked_at IS NULL 的 Approval
  3. COMMIT
```

要求：

- `revokeAllForProject()` 必须支持加入调用方的同一事务，不能内部另开事务。
- 若现有接口不支持，应调整服务组合，不得由 API 层直接 UPDATE 审批表。
- 不允许 `generation` 已递增但 Approval 仍可消费，或 Approval 已撤销但控制状态未持久化。

并发结果：

| 顺序 | 结果 |
|---|---|
| consume 先成功 | Approval 已消费；Kill 不得伪装撤销成功；执行归入已开始边界 |
| Kill 先成功 | Approval 撤销；后续 consume 必须失败 |
| 不允许 | 同一 Approval 同时产生有效 consume 和 revoke 结果 |

### 3.1 consume 与 revoke 的线性化语义

互斥对象是**同一张 Approval 的 consume 与 revoke**，不是“consume 成功”与“Kill 整体成功”。Kill 可以先阻断项目后续执行，同时如实报告某张 Approval 已消费、未撤销。

线性化依据只有：数据库条件更新 + 事务提交顺序。

**consume 先提交：**

- Approval 保持已消费状态；
- Kill 不得把它计入撤销数量；
- 已进入 executing 的操作按 C3.1 事务边界处理，不强行中断；
- Kill 仍可成功阻断项目后续执行。

**Kill 先提交：**

- Approval 已撤销；
- 后续 consume 必须失败；
- 不得进入 Handler。

**同一 Approval：**

- 不允许同时产生有效 consume 和 revoke 结果；
- 不存在“Approval 已撤销但仍能执行”。

Kill 的整体结果应分别报告：

- `blocked` 是否成功；
- `revokedApprovals` 实际撤销数量；
- `alreadyConsumed` 已消费数量；
- `canceledWaits` / `canceledRuns`；
- `deferredSessions`；
- `failures`。

不得用单一 `success` 掩盖“部分 Approval 已被消费”的事实。

## 4. generation 全链路校验

generation 是宿主可信字段，模型不可修改。以下入口都必须与当前项目 generation 比较：

1. 创建 Wait（`createPending`）；
2. 签发 Apply/Save Approval；
3. Resume（`resumeApproved` / `resumeDenied`）；
4. Execution Claim（`prepareExecution`）；
5. 真正进入 Handler 写执行前。

旧 generation 一律拒绝；错误码稳定且可审计：

- `PROJECT_EXECUTION_BLOCKED`
- `STALE_EXECUTION_GENERATION`

覆盖场景：

- Resume 通过后、Claim 前触发 Kill → Claim 拒绝，Handler 不执行。
- Claim 后、Handler 前触发 Kill → 明确区分“尚未执行”与“已进入 executing”。

### 4.1 Claim 与 Kill 的边界

**Execution Claim 成功是进入 `executing` 的明确边界。**

- Claim 与 Kill 通过数据库事务排序，不能只依赖“检查 generation，再调用 Handler”的非原子检查。
- Claim 在 Kill 前提交成功 → 属于已开始执行；Kill 不强行中断，交 C3.1 Intent/Recovery。
- Kill 在 Claim 前提交成功 → Claim 必须失败；Handler 不得执行。
- Claim 成功后、Handler 调用前不得再次做非原子放行；generation 校验必须在 Claim 事务内完成。

## 5. Kill 完成条件与 Session

Session 分三类：

| 类型 | 处理 |
|---|---|
| 可安全关闭 | 进入关闭流程；失败则 Kill 保持未完成 |
| 关联 executing / recovery_required 事务 | 不强行关闭；登记 `deferred-close`，等 C3.1 事务完成/恢复后再清理 |
| 已由外部关闭 | 幂等视为已关闭 |

Session 清理可重试：

1. 数据库先记录待关闭对象、原因、状态；
2. 事务外执行实际关闭；
3. 成功记录完成；
4. 失败保留待重试状态、失败原因与审计；
5. 启动清理、重复 Kill 都可安全重试，不重复产生副作用。

约束：

- Session 关闭失败 → 保持 `blocked=1`、`kill_completed_at=NULL`，不允许后续任务启动。
- 不新增第二套 Session 恢复机制；只把现有 Session 生命周期纳入统一清理流程。
- Kill 不为了关闭 Session 而中断正在执行的 C3.1 文件事务。

## 6. 解除 blocked（独立受控操作）

- 必须显式用户操作；不允许启动清理、恢复流程或普通任务隐式解除。
- 解除前必须确认 Kill 清理已完成（`kill_completed_at` 非空，且无未解决失败）。
- 解除时 `generation+1`；旧 Wait / Approval / Resume / Claim 请求仍然无效。
- 解除后只允许新建任务、新 Wait、新 Approval；**不自动恢复旧现场**。
- 解除审计包含：操作者、时间、旧 generation、新 generation、原因。
- Kill 未完成或存在清理失败 → 拒绝解除。

## 7. 单实例与进程身份

- Electron 主进程必须在打开项目 DB、清理旧 Wait 前取得单实例锁。
- 未取得所有权的第二实例：退出或只读诊断；不得 Kill、不得清理 Wait、不得修改 agent_runs。
- 只有实例所有者生成 `process_instance_id`。
- 非单实例所有者执行 Kill/清理 → 拒绝并审计。

## 8. 验收矩阵（B4-01 .. B4-20）

| ID | 场景 | 期望 |
|---|---|---|
| B4-01 | Kill 撤销未使用 Approval | 未消费、未撤销的全部撤销；已消费保持不变 |
| B4-02 | pending/approved Wait | canceled；waiting_approval Run → canceled |
| B4-03 | waiting_approval Run | canceled；不执行 Handler |
| B4-04 | 已在 executing 的写事务 | 不强行中断；由 C3.1 恢复判定 |
| B4-05 | 重复 Kill | 幂等；返回实际数量，不报假成功 |
| B4-06 | Kill 后 Resume | 拒绝 |
| B4-07 | Kill 后创建新 Wait / 签发 Approval | 拒绝 |
| B4-08 | revoke vs consume 并发 | 只有一个成功；失败方明确错误 |
| B4-09 | Kill 中途崩溃 + 重启 | 启动继续清理，完成后才允许任务 |
| B4-10 | blocked 跨重启 | 保持 blocked，直到显式解除 |
| B4-11 | Session 清理 | 取消/过期/完成/进程退出后关闭；失败审计 |
| B4-12 | Token 不泄漏 | 新增模块路径无 token；发布级日志审计另行门禁 |
| B4-13 | Kill 与 consume 并发 | 事务串行化后只有一个合法结果，不存在撤销后执行 |
| B4-14 | Resume 通过后、Claim 前 Kill | Claim 拒绝，Handler 不执行 |
| B4-15 | Claim 前后 Kill | 明确区分尚未执行与已进入 executing |
| B4-16 | 解除 blocked | 显式授权、新 generation；旧 Wait/Approval 不可复用 |
| B4-17 | Session 关闭失败 | Kill 不误报完成；保持 blocked；重试可恢复 |
| B4-18 | executing Session 延迟关闭 | 不破坏 C3.1 事务；事务结束后完成 Session 清理 |
| B4-19 | 多次崩溃、重复启动清理 | 幂等；不丢失败记录；不提前解除 blocked |
| B4-20 | 非单实例所有者 Kill/清理 | 拒绝修改状态和清理资源 |

## 9. 范围外

- C4 多文件、组审批。
- UI 与产品化审批界面。
- 真实 Provider 验证。
- C3.1 冻结协议修改。
- Handler 级独立 SIGKILL 专项（B3 已签字接受的边界）。

## 10. 下一步

本修订版提交设计门禁评审。通过后才冻结 B4 设计并批准实施；在此之前不写 B4 代码。
