# M5.3-B B4.4 — 启动恢复、单实例与宿主执行控制设计（v2 评审稿）

> 日期：2026-11-17
> 状态：**v2 最终评审稿已冻结（`b981ab5`）；实施见 B4.4 报告。**
> 前置：B4.1、B4.2、B4.3 已 PASS；B4 设计、B2、B3 已冻结。
> 范围：单实例启动门禁、启动恢复状态机、跨重启 Kill 恢复、Session 遗留清理、生产组合根、宿主内部 Kill/Unblock 路由。
> 不包含：C4、UI、真实 Provider、发布级审计、Wait/Run 用户取消入口、C3.1 协议修改。

## 0. v2 已收口的评审决策

| # | 决策 |
|---|---|
| 1 | Boot 恢复失败后继续运行，但进入受限诊断模式；持久化门禁 + 进程内启动门禁双重关闭执行 |
| 2 | Kill 恢复时 pending/approved Wait 与关联 Run 统一 `canceled`，非 Kill 退出统一 `expired` |
| 3 | 健康检查完全不打开项目数据库，不做只读例外 |
| 4 | 保留 `/api/kill` 的进程级应急语义；新增独立 `/api/execution-control/kill` 项目级路由 |
| 5 | 旧 Claim 不得一律改为 unknown，必须复用 B2/B3 的 Claim 与 C3.1 Recovery 判定 |
| 6 | 先读取 Kill 状态再决定 Wait/Run 清理原因，禁止先统一 expired 再判断 Kill |
| 7 | 迁移失败或 boot 状态无法持久化时，进程内执行门禁保持关闭 |
| 8 | `claimed` 未 started 的旧 Claim 保留证据；无 Intent/Receipt 时转 `unknown`，原因 `PROCESS_EXITED_BEFORE_START` |
| 9 | Boot 失败时 HTTP 可以受限监听，只开放健康、Boot 状态、审计与单飞 retry-boot；业务执行 API 全部拒绝 |

本版为最终冻结复核稿；冻结前不编码。

## 1. 目标

B4.4 只解决“进程重启后如何在不重新激活旧任务的前提下，把 B4.1～B4.3 的状态收干净”：

- 未取得单实例所有权的进程不得清理任何旧状态；
- 新进程启动时识别并继续未完成的 Kill；
- 旧 Wait/Run/Session 有明确归宿；
- Kill 恢复失败时进入可审计的阻断状态，不带着不确定状态放行新执行；
- 统一生产组合根，并提供宿主内部 Kill/Unblock 路由。

## 2. 不变量

1. **先所有权，后写入。** 未取得单实例锁的进程不得打开可写项目库、迁移、恢复或清理。
2. **双重门禁。** 进程内执行门禁默认 CLOSED；只有持久化 boot=ok 且当前启动恢复明确成功后才 OPEN。数据库无法持久化失败状态时，进程内门禁仍保持 CLOSED。
3. **Fail closed。** 启动恢复无法完成时，项目进入 `boot_recovery_status=failed`，所有执行入口拒绝；诊断可继续，执行不能放行。
4. **恢复不等于重新激活。** 旧 generation 的 Wait、Approval、Resume、Claim 永远不能因恢复流程重新获得执行资格。
5. **Kill 恢复可重入。** 每次启动都可以重复扫描；成功不重复产生副作用，失败保留证据。
6. **Session 清理不等于文件事务清理。** 不中断 C3.1 事务，不删除工作副本或恢复证据。
7. **显式 Kill → canceled；进程退出 → expired。** 先读取 Kill 状态，再决定恢复原因，不混用。
8. **Claim 语义不重定义。** 旧 Claim 复用 B2/B3 分类与 C3.1 Recovery 判定。
9. **宿主内部 API。** B4.4 不做 UI；健康检查不打开项目数据库；路由只供本地宿主/诊断使用。

## 3. 当前缺口

| 缺口 | 现状 |
|---|---|
| 所有权检查时机 | `openProject()` 在检查 `singleInstanceOwned` 前已打开数据库、迁移、执行 `recoverInterruptedState()` |
| 旧 Wait 清理 | 只处理 `waiting_approval` 的 pending Wait，统一 `expired` |
| 跨重启 Kill | 无；`blocked=1` 时没有“继续撤销/取消/清理”的恢复流程 |
| 启动阻断状态 | 无持久化 boot 状态；失败只能抛错或静默 |
| Session 遗留任务 | B4.3 有 `session_cleanup_tasks`，但启动不扫描 |
| 健康检查模式 | 绕过单实例锁，却仍传入 `processInstanceId` 并声称拥有所有权 |
| 宿主 Kill/Unblock | `/api/kill` 仍是旧的进程级 abort + `tool_calls` 撤销，未接 ExecutionControl |
| 生产组合根 | ExecutionControl、SessionLifecycle 分散创建，未统一注入 |

## 4. 启动状态机

### 4.1 持久化状态

迁移 47 在 `project_execution_controls` 增加：

```text
boot_recovery_status      TEXT NOT NULL DEFAULT 'idle'
                          CHECK(boot_recovery_status IN ('idle','running','ok','failed'))
boot_recovery_started_at  INTEGER
boot_recovery_finished_at INTEGER
boot_recovery_process_id  TEXT
boot_recovery_failures    TEXT
```

状态含义：

| 状态 | 含义 |
|---|---|
| `idle` | 从未执行 B4.4 启动恢复 |
| `running` | 启动恢复进行中；若进程崩溃，下次启动视为未完成并重跑 |
| `ok` | 当前启动恢复完成，允许执行 |
| `failed` | 恢复失败；所有执行入口必须拒绝，直到后续启动成功 |

### 4.2 启动顺序

```text
Electron requestSingleInstanceLock()
  │ 未取得 → 退出 / 宿主级错误；不得打开可写项目库
  ▼
生成 process_instance_id（仅所有者）
  ▼
进程内执行门禁默认 CLOSED
  ▼
startServer({ processInstanceId, singleInstanceOwned:true })
  ▼
openProject(root, { processInstanceId, singleInstanceOwned:true, startupRecovery:true })
  ▼
1. 所有权前置检查（在打开 DB 前）
2. 迁移
3. boot_recovery_status = running,
   boot_recovery_process_id = 当前 process_instance_id
4. 读取持久化 Kill 状态（必须先于 Wait/Run 清理）
5. Kill 状态分支：
   - KILL_IN_PROGRESS / KILL_COMPLETE → 按 Kill 恢复处理
   - UNBLOCKED → 按普通进程退出处理
6. 旧 Wait/Run/Claim 分类处理
7. Session 遗留任务处理
8. 成功 → boot_recovery_status = ok
   失败 → boot_recovery_status = failed + failures 审计
  ▼
只有 boot=ok 才打开进程内执行门禁
```

`openProject()` 的所有权前置检查必须在 `new DatabaseSync()`、迁移和任何恢复写入之前。违规返回 `SINGLE_INSTANCE_REQUIRED`。

如果迁移失败，数据库中可能没有 `boot_recovery_status`。此时：

- 不写入任何伪造的 `failed` 记录；
- 进程内执行门禁保持 CLOSED；
- 宿主只返回数据库/迁移错误，不开放项目级诊断写入；
- 不尝试执行任何恢复或清理。

### 4.3 Boot 失败策略与双重门禁

**持久化门禁：**

- `boot_recovery_status='failed'` 时：
  - 读操作、审计查看、诊断仍可用；
  - 新建 Wait、签发 Approval、Resume、Claim、Handler、AgentRuntime 全部拒绝；
  - 错误码：`PROJECT_BOOT_RECOVERY_FAILED`；
  - 宿主 Kill/Unblock 路由只允许查询状态，不允许解除 blocked；
  - 不允许通过普通业务读写接口间接触发迁移、恢复或其他写入。

**进程内启动门禁：**

- 进程启动后，默认 CLOSED；
- 只有当前项目的全部恢复步骤明确成功后才 OPEN；
- 即使数据库无法写入 `failed`，进程内门禁仍保持 CLOSED；
- 门禁状态不能只依赖数据库字段。

**项目级范围：**

- `boot_recovery_status` 是项目级状态。
- 一个项目恢复失败，不得自动把其他已恢复成功的项目置为 failed。
- 默认项目未恢复成功时，服务器不能提前开放该项目的执行能力。

**恢复失败后：**

- 不静默放行，不自动解除 blocked，不自动 unblock。
- 下次启动或宿主显式“重试启动恢复”时重新执行；成功后才变为 `ok`。
- 每次失败尽可能写 `project.boot.recovery.failed` 审计，payload 包含阶段、错误码、对象 ID，不包含 token。
- `boot_recovery_process_id` 用于区分当前启动与遗留的 `running`；只有同一 `process_instance_id` 的启动才拥有当前 boot 恢复。

### 4.4 受限诊断监听模式

Boot 恢复失败后，HTTP 服务可以绑定并监听，但进入受限模式：

| 能力 | 允许 |
|---|---|
| 健康检查 | 是 |
| Boot 状态查询 | 是 |
| 审计/失败原因诊断 | 是 |
| `retry-boot` | 是，仅单实例所有者，同一项目单飞 |
| 业务执行 API（Wait/Approval/Resume/Claim/Handler/AgentRuntime） | 否，全部 `PROJECT_BOOT_RECOVERY_FAILED` |
| 普通业务读写 API | 否；不得间接触发迁移、恢复或其他写入 |
| Kill / Unblock | Kill 需由授权宿主编排；Unblock 拒绝 |

规则：

- `retry-boot` 必须由当前单实例所有者执行。
- 同一项目同一时间只允许一个恢复过程；并发请求只有一个获得执行权，其余返回 `PROJECT_BOOT_RECOVERY_CONFLICT`。
- `retry-boot` 不得绕过 `boot_recovery_process_id` 和数据库条件更新。
- 数据库无法打开时，只能返回宿主级错误；不得伪造项目级 boot 状态或诊断结果。
- 受限模式不创建 AgentRuntime、不创建 Wait、不签发 Approval、不执行 Session 清理之外的新任务。

## 5. Kill 恢复状态机

### 5.1 项目执行控制状态

```text
UNBLOCKED
  blocked=0

KILL_IN_PROGRESS
  blocked=1, kill_completed_at IS NULL

KILL_COMPLETE
  blocked=1, kill_completed_at IS NOT NULL
```

### 5.2 启动迁移

| 启动时状态 | 动作 | 成功 | 失败 |
|---|---|---|---|
| `UNBLOCKED` | 旧 Wait/Run → expired/failed；旧 Claim 按 B2/B3 分类；处理遗留 Session cleanup 任务 | boot=ok | boot=failed，执行阻断 |
| `KILL_IN_PROGRESS` | 撤销未消费 Approval；Wait/Run → canceled；旧 Claim 按 B2/B3 分类；清理 Session；重试 pending cleanup | `KILL_COMPLETE`，boot=ok，仍 blocked | 保持 `KILL_IN_PROGRESS`，boot=failed |
| `KILL_COMPLETE` | 重试 pending/failed cleanup；确认无新未消费 Approval；不重新激活旧任务 | 保持 `KILL_COMPLETE`，boot=ok | 清除 `kill_completed_at`，回到 `KILL_IN_PROGRESS`，boot=failed |

Kill 恢复成功只表示“新执行已阻断、旧授权已撤销、可取消的 Wait/Run 已处理、Session 已处理”，**不表示**正在执行的 C3.1 文件事务已完成，也**不会**自动解除 blocked。

## 6. 旧 Wait / Run / Claim / Session

### 6.1 Wait 与 Run

| 对象 | Kill 恢复（blocked） | 非 Kill 进程退出 |
|---|---|---|
| pending Wait + waiting_approval Run | `canceled` | `expired` |
| approved Wait + 已 Resume Run | `canceled`；Run 进入 `canceled` | `expired`；Run 进入 `expired` |
| running Agent Run | `canceled` | `failed` |
| jobs / runs / tool_calls | 沿用现有 interrupted/unknown 语义 | 沿用现有 interrupted/unknown 语义 |

要求：

- 取消与审计在同一数据库事务。
- 已 approved 但未 Claim 的 Wait 不允许再次 Resume。
- 恢复流程不创建新 Wait、不绑定 Approval、不签发 Grant。

### 6.2 Execution Claim

**B4.4 只负责启动恢复，不得重新定义 B2/B3 的执行结算语义。** 旧 Claim 必须复用既有 Claim 证据与 C3.1 Recovery 判定，不得仅凭“进程已退出”统一改成 unknown。

**证据优先于“进程已退出”：** 先检查 Receipt / 完成证据，再检查 C3.1 Intent，最后才使用进程退出原因。

| Claim 状态 | 启动恢复处理 |
|---|---|
| `claimed`，尚未 `started` | 不删除 Claim；不调用 Handler。若有 Receipt/完成证据 → 保持已结算；若有 C3.1 Intent → `recovery_required`；否则 → `unknown`，原因 `PROCESS_EXITED_BEFORE_START` |
| `started`，无 Intent、无 Receipt | `unknown`，原因 `PROCESS_EXITED` |
| `started`，存在 C3.1 Intent | `recovery_required`，交给 C3.1 Recovery |
| 已存在 Receipt / 完成证据 | 保持已结算状态，不重复执行 |
| 已经是 `recovery_required` | 保持 `recovery_required`，不降级覆盖 |
| 已经是 `unknown` | 保持 `unknown`，不重试 Handler |
| 已经是 `canceled` / `settled` | 保持既有终态 |

要求：

- `claimed` 未 started 不等于“未执行可重跑”；它只是没有进入写入阶段，旧进程退出后仍不得重新激活。
- 旧 Claim 不删除、不重跑；已有 `recovery_required` 不被覆盖。
- Handler 不会因恢复被重新调用；C3.1 事务按既有 Recovery 语义处理。
- 新 generation 的 Claim 必须重新走 Wait/Approval/Resume，不能复用旧 claim。
- B4.4 的恢复入口只调用既有分类/证据逻辑；若现有接口不足，只能提炼共享函数，不能复制第二套状态机。

### 6.3 Session

- 启动时调用 `SessionLifecycleService.processPending()`。
- `preparing` / `saving` / `save_failed` / `recovery_required` / `applied` / `verified` 继续 deferred。
- `session_cleanup_tasks.status='failed'` 重试一次；仍失败 → boot failed。
- deferred 不视为失败；Kill 可以标记完成并保留 deferred-close 登记。
- 不触碰 C3.1 工作副本、displaced 文件、Receipt、Version。

## 7. 单实例

### 7.1 应用进程

- Electron 必须先 `requestSingleInstanceLock()`，成功后才生成 `process_instance_id`。
- 未取得锁的第二实例：退出；不得打开可写库、不得 Kill、不得清理。
- `startServer` 在 `processInstanceId` 存在但 `singleInstanceOwned !== true` 时立即拒绝 `SINGLE_INSTANCE_REQUIRED`。
- `openProject` 同样在打开数据库前拒绝。

### 7.2 健康检查模式

当前健康检查绕过锁却声称所有权，B4.4 必须修正：

- 健康检查模式：`processInstanceId=null`、`singleInstanceOwned=false`、`startupRecovery=false`；
- 只验证宿主进程/端口/基础运行状态，不迁移、不清理、不 Kill；
- **完全禁止健康检查进程打开项目数据库**，不设只读例外；
- 项目级执行状态、Boot 状态、Kill 状态只能由真正持有单实例锁的宿主通过诊断 API 提供。

### 7.3 非所有者

- 不得调用 ExecutionControl `block` / `unblock`；
- 不得调用 SessionLifecycle 清理；
- 不得调用 `expireStaleProcess`；
- 只允许只读状态查询；违规审计 `execution.owner.denied`。

## 8. 生产组合根

新增项目级执行服务工厂（名称待定，例如 `createProjectExecutionServices`）：

```text
DocumentService
SessionLifecycleService
ExecutionApprovalService
ExecutionControlService
AgentRunWaitService
AgentRunResumeService
AgentRunExecutionService
AgentRunApprovalService
```

约束：

- 同一项目只有一个 ExecutionControl / SessionLifecycle 注入实例。
- `startServer` 在监听端口前打开默认项目并完成启动恢复；其他项目在首次 acquire 时恢复。
- `boot_recovery_status='failed'` 的项目不创建可执行任务。
- 不复制 B4.1～B4.3 的判定逻辑，只组合现有服务。

## 9. 宿主内部 API

不做 UI。提供本地宿主路由（LAN 行为沿用现有鉴权）：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/execution-control?root=` | 查询 blocked、generation、Kill 时间、boot 状态、cleanup 统计 |
| POST | `/api/execution-control/kill` | 项目级 Kill：block → 取消 Wait/Run → Session 清理 → complete/fail |
| POST | `/api/execution-control/unblock` | 显式解除 blocked；要求 boot=ok、Kill 已完成、无失败 |
| POST | `/api/execution-control/retry-boot` | 仅重试启动恢复；不解除 blocked |

路由规则：

- 全部拒绝未取得单实例所有权的进程。
- `unblock` 必须记录操作者、原因、旧/新 generation。
- `kill` 返回分项结果：`revokedApprovals`、`alreadyConsumed`、`canceledWaits`、`canceledRuns`、`closedSessions`、`deferredSessions`、`failures`。
- 现有 `/api/kill` 保留旧语义：取消当前进程运行任务、中止进程内可中止工作、沿用 `tool_calls` 撤销逻辑。
- B4.4 **不得**把 `/api/kill` 成功解释为项目级 Kill 已完成；项目级 Kill 只能由 `/api/execution-control/kill` 表达。
- 若未来需要“一键紧急停止”，由宿主上层显式编排两个操作并分别报告结果。
- 路由不把 token、Approval 明文、文件内容写入日志或响应。

## 10. 失败矩阵

| 失败点 | 项目状态 | 新执行 | 审计 |
|---|---|---|---|
| 单实例锁未取得 | 不打开可写库 | 全部拒绝 | `execution.owner.denied` |
| 迁移失败 / boot 无法持久化 | 数据库状态未知；进程内门禁 CLOSED | 全部拒绝 | 宿主级错误 + audit 非可用时仅日志 |
| 同一项目已有其他 boot running | 由 `boot_recovery_process_id` 判定归属 | 全部拒绝 | `project.boot.recovery.conflict` |
| Approval 撤销失败 | Kill 未完成 / boot failed | 拒绝 | `project.boot.recovery.failed` |
| Wait/Run 取消失败 | Kill 未完成 / boot failed | 拒绝 | 同上 |
| Session 清理失败 | Kill 未完成 / boot failed | 拒绝 | `session.cleanup.failed` + boot |
| Session deferred | Kill 可完成 | 仍 blocked | `session.cleanup.deferred` |
| boot failed | boot=failed | 拒绝 | `project.boot.recovery.failed` |
| unblock 时 Kill 未完成 | 保持 blocked | 拒绝 | `execution.unblock.rejected` |

## 11. 验收矩阵

沿用 B4 编号，并补充 B4.4 专项：

| ID | 场景 | 期望 |
|---|---|---|
| B4-09 | Kill 中途崩溃 + 重启 | 启动继续清理；成功后才 boot=ok；仍 blocked |
| B4-10 | blocked 跨重启 | 保持 blocked，直到显式 unblock |
| B4-19 | 多次崩溃/重复启动清理 | 幂等；失败记录不丢；不提前解除 blocked |
| B4-20 | 非单实例所有者 Kill/清理 | 拒绝，且未产生任何写入 |
| B4.4-01 | 所有权检查早于迁移 | 非所有者不触发迁移/恢复 |
| B4.4-02 | Kill in progress 重启 | Approval 撤销、Wait/Run canceled、Session 处理 |
| B4.4-03 | Kill 成功重启 | kill_completed 写入；仍 blocked；不自动 unblock |
| B4.4-04 | Kill 恢复失败 | boot=failed；执行入口返回 `PROJECT_BOOT_RECOVERY_FAILED` |
| B4.4-05 | 非 Kill 进程退出 | Wait/Run expired，不是 canceled |
| B4.4-06 | 旧 Claim 分类 | 复用 B2/B3：Intent→recovery_required；Receipt→settled；unknown/recovery 不降级；Handler 不重跑 |
| B4.4-07 | Session failed 启动重试 | 成功则 boot=ok；失败则 boot=failed |
| B4.4-08 | deferred Session | 不阻止 Kill 完成；保留任务 |
| B4.4-09 | boot failed 时 unblock | 拒绝 |
| B4.4-10 | Kill/Unblock 路由 | 结果分项、审计完整、无 token |
| B4.4-11 | 健康检查模式 | 不取得所有权、不打开项目库、不迁移、不清理 |
| B4.4-12 | 默认项目启动顺序 | 端口监听前完成默认项目恢复 |
| B4.4-13 | 旧 Claim 有 C3.1 Intent | 保持/进入 `recovery_required`，不判为 unknown |
| B4.4-14 | 旧 Claim 有 Receipt | 保持已结算，不重复执行 |
| B4.4-15 | 多次启动恢复 | 不重新激活旧任务，不重复调用 Handler |
| B4.4-16 | `claimed` 未 started | 无 Intent/Receipt → `unknown/PROCESS_EXITED_BEFORE_START`；不重跑 |
| B4.4-17 | Boot failed 受限诊断 | 健康/Boot/审计可用；业务执行 API 全部拒绝 |
| B4.4-18 | 并发 retry-boot | 同一项目只有一个恢复执行权；其余冲突 |
| B4.4-19 | 迁移失败/无法持久化 failed | 进程内执行门禁保持 CLOSED |
| B4.4-20 | approved Wait Kill 恢复 | Wait 与关联 Run 同事务 canceled；不可再 Resume |
| B4.4-21 | 旧 `/api/kill` | 不改变进程级语义，不被解释为项目级 Kill 完成 |

## 12. 测试策略

- 真实临时 SQLite、真实文件系统。
- 真实子进程 + 真实 `SIGKILL` 验证启动恢复（不使用 mock 崩溃）。
- 双进程/独立连接验证单实例前置检查和写锁。
- 严格验证“非所有者零写入”：比较迁移版本、agent_runs、waits、execution controls、cleanup tasks、audit 计数。
- 所有恢复测试先构造 `running` / `blocked` / `kill_completed` / cleanup 状态，再重启 `openProject`。
- 路由测试使用真实本地 HTTP，不使用 UI。

## 13. 范围外

- Wait/Run 的用户级主动取消 API（B4.4 只为 Kill/启动恢复取消）。
- C4 多文件、组审批。
- UI、产品化 Kill 面板。
- 真实 Provider。
- 发布级 Token 日志审计。
- C3.1 事务恢复本身的重写。

## 14. 评审决策归档

B4.4 设计评审已确认：

1. **Boot 恢复失败：** 应用继续运行，进入受限诊断模式；持久化门禁 + 进程内启动门禁双重关闭执行；数据库不可用时进程内门禁仍保持关闭。
2. **approved Wait：** Kill 恢复时 Wait 与关联 Run 同事务转 `canceled`；非 Kill 退出转 `expired`。
3. **健康检查：** 完全不打开项目数据库，不允许只读例外。
4. **`/api/kill`：** 保留进程级应急语义；新增 `/api/execution-control/kill` 表达项目级 Kill；旧接口成功不能解释为项目级 Kill 完成。
5. **旧 Claim：** 不得统一改为 unknown；必须复用 B2/B3 的 Claim 与 C3.1 Recovery 判定。
6. **清理顺序：** 先读取 Kill 状态，再决定 Wait/Run 的 canceled 或 expired，禁止先统一清理再判断。
7. **Boot 写入：** 迁移失败或无法持久化 failed 时，进程内执行门禁保持 CLOSED；`boot_recovery_process_id` 区分当前启动与遗留 running。
8. **claimed 未 started：** 保留 Claim 证据；Receipt → 已结算，Intent → `recovery_required`，否则 `unknown/PROCESS_EXITED_BEFORE_START`；不重跑。
9. **受限诊断：** HTTP 可受限监听，只开放健康、Boot 状态、审计、单飞 retry-boot；业务执行 API 全部拒绝；数据库不可用时只返回宿主级错误。

设计冻结前不开始 B4.4 编码。
