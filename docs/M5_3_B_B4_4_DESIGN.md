# M5.3-B B4.4 — 启动恢复、单实例与宿主执行控制设计（v1 评审稿）

> 日期：2026-11-17
> 状态：**设计评审稿，未实施。**
> 前置：B4.1、B4.2、B4.3 已 PASS；B4 设计、B2、B3 已冻结。
> 范围：单实例启动门禁、启动恢复状态机、跨重启 Kill 恢复、Session 遗留清理、生产组合根、宿主内部 Kill/Unblock 路由。
> 不包含：C4、UI、真实 Provider、发布级审计、Wait/Run 用户取消入口、C3.1 协议修改。

## 1. 目标

B4.4 只解决“进程重启后如何在不重新激活旧任务的前提下，把 B4.1～B4.3 的状态收干净”：

- 未取得单实例所有权的进程不得清理任何旧状态；
- 新进程启动时识别并继续未完成的 Kill；
- 旧 Wait/Run/Session 有明确归宿；
- Kill 恢复失败时进入可审计的阻断状态，不带着不确定状态放行新执行；
- 统一生产组合根，并提供宿主内部 Kill/Unblock 路由。

## 2. 不变量

1. **先所有权，后写入。** 未取得单实例锁的进程不得打开可写项目库、迁移、恢复或清理。
2. **Fail closed。** 启动恢复无法完成时，项目进入 `boot_recovery_status=failed`，所有执行入口拒绝。
3. **恢复不等于重新激活。** 旧 generation 的 Wait、Approval、Resume、Claim 永远不能因恢复流程重新获得执行资格。
4. **Kill 恢复可重入。** 每次启动都可以重复扫描；成功不重复产生副作用，失败保留证据。
5. **Session 清理不等于文件事务清理。** 不中断 C3.1 事务，不删除工作副本或恢复证据。
6. **显式 Kill → canceled；进程退出 → expired。** 恢复流程按触发原因选择，不混用。
7. **宿主内部 API。** B4.4 不做 UI；路由只供本地宿主/诊断使用。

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
  │ 未取得 → 退出 / 只读诊断；不得打开可写项目库
  ▼
生成 process_instance_id（仅所有者）
  ▼
startServer({ processInstanceId, singleInstanceOwned:true })
  ▼
openProject(root, { processInstanceId, singleInstanceOwned:true, startupRecovery:true })
  ▼
1. 所有权前置检查（在打开 DB 前）
2. 迁移
3. boot_recovery_status = running
4. recoverInterruptedState()
5. 旧 Wait/Run 分类处理
6. Kill 恢复（若 blocked=1）
7. Session 遗留任务处理
8. 成功 → boot_recovery_status = ok
   失败 → boot_recovery_status = failed + failures 审计
  ▼
服务器只对 boot=ok 的项目放行执行
```

`openProject()` 的所有权前置检查必须在 `new DatabaseSync()`、迁移和任何恢复写入之前。违规返回 `SINGLE_INSTANCE_REQUIRED`。

### 4.3 Boot 失败策略

- 不静默放行，不自动解除 blocked，不自动 unblock。
- `boot_recovery_status='failed'` 时：
  - 读操作、审计查看、诊断仍可用；
  - 新建 Wait、签发 Approval、Resume、Claim、Handler、AgentRuntime 全部拒绝；
  - 错误码：`PROJECT_BOOT_RECOVERY_FAILED`；
  - 宿主 Kill/Unblock 路由只允许查询状态，不允许解除 blocked。
- 下次启动或宿主显式“重试启动恢复”时重新执行；成功后才变为 `ok`。
- 每次失败写 `project.boot.recovery.failed` 审计，payload 包含阶段、错误码、对象 ID，不包含 token。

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
| `UNBLOCKED` | 处理遗留 Session cleanup 任务 | boot=ok | boot=failed，执行阻断 |
| `KILL_IN_PROGRESS` | 撤销未消费 Approval；取消旧 Wait/Run；清理 Session；重试 pending cleanup | `KILL_COMPLETE`，boot=ok，仍 blocked | 保持 `KILL_IN_PROGRESS`，boot=failed |
| `KILL_COMPLETE` | 重试 pending/failed cleanup；确认无新未消费 Approval | 保持 `KILL_COMPLETE`，boot=ok | 清除 `kill_completed_at`，回到 `KILL_IN_PROGRESS`，boot=failed |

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

- 旧进程的 `claimed` / `started` claim 不删除、不重跑。
- 启动恢复将旧进程 claim 标记为 `unknown`，原因 `PROCESS_EXITED`；已有 `recovery_required` 保持。
- Handler 不会因恢复被重新调用；C3.1 事务按既有 Recovery 语义处理。
- 新 generation 的 Claim 必须重新走 Wait/Approval/Resume，不能复用旧 claim。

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
- 只验证端口/进程存活，不迁移、不清理、不 Kill；
- 健康检查进程不得打开可写项目库；如必须读，使用只读诊断路径。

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
- 现有 `/api/kill`（进程级应急）保留；B4.4 先对每个项目调用项目级 Kill，再执行现有 abort/indexer 取消。
- 路由不把 token、Approval 明文、文件内容写入日志或响应。

## 10. 失败矩阵

| 失败点 | 项目状态 | 新执行 | 审计 |
|---|---|---|---|
| 单实例锁未取得 | 不打开可写库 | 全部拒绝 | `execution.owner.denied` |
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
| B4.4-06 | 旧 Claim | unknown；Handler 不重跑 |
| B4.4-07 | Session failed 启动重试 | 成功则 boot=ok；失败则 boot=failed |
| B4.4-08 | deferred Session | 不阻止 Kill 完成；保留任务 |
| B4.4-09 | boot failed 时 unblock | 拒绝 |
| B4.4-10 | Kill/Unblock 路由 | 结果分项、审计完整、无 token |
| B4.4-11 | 健康检查模式 | 不取得所有权、不迁移、不清理 |
| B4.4-12 | 默认项目启动顺序 | 端口监听前完成默认项目恢复 |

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

## 14. 待评审决策

1. boot 恢复失败时：应用继续运行但执行全拒绝，还是直接启动失败退出？本设计选择前者（保留诊断与审计）。
2. approved Wait 在 Kill 恢复中是否统一转为 `canceled`，同时 Run 置 `canceled`。
3. 健康检查模式是否允许只读打开项目库，还是完全不打开项目库。
4. 现有 `/api/kill` 是否在 B4.4 改造为“先项目级 Kill，再进程 abort”，还是保留旧语义并新增独立路由。

设计评审通过并冻结后，再开始 B4.4 编码。
