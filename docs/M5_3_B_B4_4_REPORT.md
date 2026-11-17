# M5.3-B B4.4 — 实施报告（待阶段验收）

> 日期：2026-11-17
> 状态：**B4.4 实现完成，提交阶段验收；Kill Switch 整体尚不可用。**
> 设计基线：B4.4 v2 最终评审稿（`b981ab5`）
> 设计冻结：`docs/M5_3_B_B4_4_FREEZE.md`
> 前置：B4.3 已 PASS

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 47 | `boot_recovery_status / started_at / finished_at / process_id / failures` |
| 启动恢复 | 单实例所有权前置检查、默认项目监听前恢复、Kill/非 Kill 分支 |
| 双重门禁 | 进程内 boot gate + 持久化 boot 状态 |
| Kill 恢复 | 撤销 Approval、取消 Wait/Run、按 B2/B3 分类旧 Claim、Session 清理 |
| Wait/Run | pending/approved Wait 与关联 Run 同事务 canceled/expired |
| Claim | 证据优先分类；不重跑 Handler |
| Session | 启动处理 pending/failed/deferred |
| 生产组合根 | ExecutionControl + SessionLifecycle + Wait 统一注入 |
| 宿主路由 | GET 状态、POST kill/unblock/retry-boot |
| 健康检查 | 不取得所有权、不打开项目数据库 |
| 测试 | `B4.4` 12/12；全量 602/602 |

## 2. 启动恢复

```text
所有权检查（打开 DB 前）
  → 打开/迁移
  → 进程内 gate = CLOSED
  → boot = running + process_instance_id
  → 读取 blocked
  → Kill 分支：撤销 Approval、Wait/Run canceled、Claim 分类、Session
  → 非 Kill 分支：Wait/Run expired/failed、Claim 分类、Session
  → 全部成功：boot=ok，gate=OPEN
  → 失败：boot=failed，gate 保持 CLOSED
```

失败时数据库不可写也不影响进程内 gate 关闭。

## 3. Claim 恢复

| 情况 | 结果 |
|---|---|
| Receipt / 完成证据 | 保持 settled |
| C3.1 Intent | recovery_required |
| `started` 无 Intent/Receipt | unknown / PROCESS_EXITED |
| `claimed` 未 started 无 Intent/Receipt | unknown / PROCESS_EXITED_BEFORE_START |
| 已有 unknown / recovery_required / canceled / settled | 保持原状态 |

Handler 不重跑；不复制 B2/B3 分类器，直接调用既有 `AgentRunExecutionService` 证据分类。

### 3.1 启动原因必须区分

| 启动恢复原因 | approved Wait | 关联 Run |
|---|---|---|
| Kill 中断后的恢复 | `canceled` | `canceled` |
| 非 Kill 进程异常退出 | `expired` | 按非 Kill 退出规则处理（通常 `failed`） |

“approved Wait 会 expired”只适用于非 Kill 进程退出，不能写成所有启动恢复的统一规则。

## 4. 单实例与健康检查

- `openProject` 在打开数据库、迁移、恢复之前检查所有权。
- `startServer` 在创建 project store 前拒绝未授权身份。
- 非所有者不执行 Kill、清理、恢复。
- 健康检查模式不传 `processInstanceId`，不 warm 默认项目，不打开 `.startnight`。
- 生产启动在监听端口前完成默认项目启动恢复。

## 5. 宿主路由

| 方法 | 路径 |
|---|---|
| GET | `/api/execution-control` |
| POST | `/api/execution-control/kill` |
| POST | `/api/execution-control/unblock` |
| POST | `/api/execution-control/retry-boot` |

- Boot 失败时业务接口返回 503 `PROJECT_BOOT_RECOVERY_FAILED`。
- 受限模式只允许健康、Boot 状态、审计、retry-boot。
- retry-boot 单实例所有者、项目级单飞；并发冲突为 `PROJECT_BOOT_RECOVERY_CONFLICT`。
- 旧 `/api/kill` 保留进程级语义，不改变项目级 blocked/generation。

## 6. 测试证据

```text
npm run test:b4-startup   12/12
npm test                 602/602
npm run test:docs         21/21
npm run arch:lint         PASS
```

| ID | 证据 |
|---|---|
| B4-09 | E16-01～04 真实子进程 SIGKILL；B4.4-02 Kill 中途恢复 |
| B4-10 | B4.4-03 跨两次重启保持 blocked |
| B4-19 | B4.4-03 重复启动幂等；E16-09 不可恢复 schema 启动失败关闭 |
| B4-20 | B4.4-01 无所有权时不创建 `.startnight` |
| B4.4-01 | B4.4-01 |
| B4.4-02 | B4.4-02 Approval 撤销、Wait/Run canceled |
| B4.4-03 | B4.4-03 kill_completed 保持，未自动 unblock |
| B4.4-04 | B4.4-07/09/17 执行入口返回 `PROJECT_BOOT_RECOVERY_FAILED` |
| B4.4-05 | B4.4-05 非 Kill Wait/Run expired |
| B4.4-06 | E16-04/05/06/07 旧 Claim 分类；B4.4 启动自动恢复 |
| B4.4-07 | B4.4-07 Session failed 重试后 boot ok |
| B4.4-08 | B4.4-08 deferred Session 不阻止 boot ok |
| B4.4-09 | B4.4-07 boot failed 时 unblock 拒绝 |
| B4.4-10 | B4.4-10 三路由与状态查询 |
| B4.4-11 | B4.4-11 健康检查根目录无 `.startnight` |
| B4.4-12 | B4.4-11 所有者监听前创建默认项目数据库 |
| B4.4-13 | E16-06 有 Intent → recovery_required |
| B4.4-14 | E16-07 有 Receipt → settled |
| B4.4-15 | B4.4-03 重复启动不重复取消/执行 |
| B4.4-16 | E16-04 claimed 未 started → unknown/PROCESS_EXITED_BEFORE_START |
| B4.4-17 | B4.4-17 `/api/health` 可用、`/api/jobs` 503 |
| B4.4-18 | B4.4-18 单飞锁；B4.4-17 并发 retry-boot |
| B4.4-19 | E16-09 不可恢复 schema 启动失败关闭 |
| B4.4-20 | B4.4-20 approved Wait 与 Run 一起 canceled |
| B4.4-21 | B4.4-10 旧 `/api/kill` 不改变项目级 generation/blocked |
| M5.3-B-INT-01 | 生产 Review rejected 触发 Session 清理；手动保存被 Kill 门禁拒绝 |

说明：E16-03/04/05/06/07 已按 B4.4 启动恢复语义调整断言：残留 approved Wait 会 expired；旧 Claim 在启动时直接分类，而不是等下一次 prepare 探针。

## 7. 明确未完成

- 用户级 Wait/Run 主动取消 API 未实现；当前只有 Kill/启动恢复取消。
- 没有 UI Kill 面板或产品化审批界面。
- 真实 Provider 未验证。
- 发布级 Token 日志审计未做。
- C4 多文件、组审批未启动。
- C3.1 文件事务 Recovery 本体重写不在范围内。

因此只能宣称：**B4.4 的启动恢复、单实例门禁、Kill 跨重启恢复和宿主内部路由已实现**；不能宣称 Kill Switch 整体可用。
