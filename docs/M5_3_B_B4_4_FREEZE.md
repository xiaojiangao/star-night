# M5.3-B B4.4 — 设计门禁签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 设计通过并冻结，允许实施**
> 设计版本：B4.4 v2 最终评审稿
> 设计提交：`b981ab5`
> 前置：B4.3 已 PASS

## 1. 签字结论

B4.4 设计评审通过，允许进入编码实施。

| 评审项 | 结论 |
|---|---|
| 所有权先于任何写入 | 通过 |
| 双重启动门禁与 fail closed | 通过 |
| Kill 跨重启恢复状态机 | 通过 |
| approved Wait / Run 取消 | 通过 |
| 旧 Claim 复用 B2/B3 分类 | 通过 |
| 受限诊断监听 | 通过 |
| retry-boot 单飞 | 通过 |
| 健康检查不打开项目库 | 通过 |
| `/api/kill` 与项目级 Kill 分离 | 通过 |
| B4.4-01～21 验收矩阵 | 通过 |

## 2. 冻结口径

- 进程内执行门禁默认 CLOSED，只有启动恢复明确成功才 OPEN。
- 数据库迁移失败或 boot 状态无法持久化“failed”时，进程内门禁仍保持 CLOSED。
- Kill 恢复：先读取 Kill 状态，再决定 Wait/Run 为 canceled 或 expired。
- approved Wait 与关联 Run 在同一事务内取消。
- 旧 Claim 证据优先：Receipt → 已结算；Intent → recovery_required；无证据 → unknown。
- `claimed` 未 started 无 Intent/Receipt → `unknown/PROCESS_EXITED_BEFORE_START`。
- Boot 失败时 HTTP 可受限监听，只开放健康、Boot 状态、审计、单飞 retry-boot。
- 健康检查进程不取得所有权、不打开项目数据库。
- 保留 `/api/kill` 进程级语义；项目级 Kill 使用独立路由。

## 3. 不修改

- C3.1 文件事务协议。
- B2/B3 状态机与结算语义。
- B4.1～B4.3 已冻结服务职责。

## 4. 后续

编码完成后必须依据 B4.4-01～21 提供真实 SQLite、文件系统、SIGKILL、双进程与并发恢复证据，再进行实现验收。

设计冻结不等于 B4.4 编码完成，也不等于 Kill Switch 整体可用。

## 5. 一句话

**B4.4 冻结的是“重启后如何在不重新激活旧任务的前提下收干净状态”；它不是新执行路径。**
