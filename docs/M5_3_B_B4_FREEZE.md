# M5.3-B B4 — 设计门禁签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 设计通过并冻结**
> 设计版本：B4 v3
> 设计提交：`36b9344`
> 前置：B2、B3 已签字冻结

## 1. 签字结论

B4 设计门禁通过，允许按 B4-01～B4-20 分阶段实施。

| 评审项 | 结论 |
|---|---|
| Approval consume / revoke 互斥 | 通过 |
| Kill 部分撤销结果表达 | 通过 |
| Execution Claim 与 Kill 事务排序 | 通过 |
| 已进入 executing 的事务保护 | 通过 |
| Kill 后阻断新执行 | 通过 |
| B4-01～B4-20 验收覆盖 | 通过 |

## 2. 冻结的设计边界

- Kill Switch 为**项目级**。
- 显式 Kill → `canceled`；进程退出/启动清理 → `expired`；审计保留触发原因。
- 解除 blocked 必须显式用户操作 + 新 generation；不自动恢复旧执行现场。
- Session 关闭失败 → 保持 blocked，Kill 不标记完成。
- 宿主内部服务 API；B4 不做 UI、不要求 CLI。
- generation 更新与 Approval 撤销必须同一数据库事务。
- 同一 Approval 的 consume 与 revoke 以数据库事务提交顺序线性化。
- Execution Claim 成功是进入 `executing` 的边界；Claim 与 Kill 按事务排序。
- Kill 结果分项报告，不用单一 success 掩盖部分撤销/失败。

## 3. 不修改的冻结契约

- C3.1 身份、备份、替换、恢复、迁移 37–41。
- B2 Wait/Grant/Resume/Execution Claim 语义。
- B3 Apply/Verify/Save Handler 与 ResultVerifier 边界。

## 4. 不包含

- C4 多文件、组审批。
- UI 与产品化审批界面。
- 真实 Provider 验证。
- 发布级 Token 日志审计。
- Handler 级独立 SIGKILL 专项。

## 5. 实施顺序

| 阶段 | 内容 | 门禁 |
|---|---|---|
| B4.1 | 执行控制、generation、Approval 原子撤销 | Kill/consume 并发通过 |
| B4.2 | Wait/Resume/Claim 全链路阻断 | Kill/Resume/Claim 竞态通过 |
| B4.3 | Session 生命周期、deferred-close、失败重试 | Session 清理验收通过 |
| B4.4 | 启动恢复、重复 Kill、解除 blocked | 崩溃/重启验收通过 |
| B4.5 | B4-01～B4-20 整体验收 | 全量回归、冻结报告 |

每阶段独立提交并评审；不因 B4.1 完成就宣称 Kill Switch 整体可用。

## 6. 一句话

**B4 冻结的是“如何可靠地停止后续执行，同时不破坏已经在进行的 C3.1 文件事务”；它不是新的写路径。**
