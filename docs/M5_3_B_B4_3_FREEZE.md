# M5.3-B B4.3 — 正式验收签字与冻结

> 日期：2026-11-17
> 状态：**PASS — 正式验收通过并冻结**
> 设计基线：B4 v3（`36b9344`）
> 实施提交：`76f4cfa`、`3a3cc9e`
> 前置：B4.1、B4.2 已 PASS

## 1. 签字结论

M5.3-B B4.3 Session 生命周期治理通过阶段验收，允许冻结并进入 B4.4。

| 验收项 | 结论 |
|---|---|
| Session 与 Run 关联 | 通过 |
| Run 终态 / Wait 取消过期 / Kill 清理登记 | 通过 |
| deferred-close / failed / retry / 幂等 | 通过 |
| Proposal 终态触发清理 | 通过 |
| applied / verified 人工处置上下文保留 | 通过 |
| 活动事务 / Recovery / Execution Claim 保护 | 通过 |
| generation 门禁不被 Session 保留绕过 | 通过 |
| B4.3-11～B4.3-16 | 通过 |

测试基线：

```text
test:b4-sessions   16/16
npm test           590/590
test:docs          21/21
arch:lint          PASS
```

## 2. 三个评审问题的冻结口径

1. **applied / verified 默认 deferred。** 不允许因 Kill 或旧 generation 失效而丢弃人工审核、确认或后续保存所需上下文。
2. **Proposal 终态触发清理检查。** Review rejected / Save saved 后由 EditService 发请求；SessionLifecycleService 检查同一 Run/Session 的未决 Proposal、活动事务、Execution Claim 后决定关闭或 deferred。Proposal 服务不直接操作 Session。
3. **deferred 重试归宿主触发。** `processPending()` 默认包含 deferred；事务/Recovery/Claim 终态变化后由宿主调用。B4.4 只补启动扫描与跨重启恢复，不作为唯一入口。

## 3. 冻结边界

本阶段只冻结 Session 生命周期治理：

- 不包含 Wait/Run 用户取消入口。
- 不包含启动恢复、跨重启 Kill 清理、单实例拒绝。
- 不包含宿主 Kill/Unblock API 路由。
- 不包含 UI、真实 Provider、发布级审计。
- 不修改 C3.1、B2、B3 冻结协议。

## 4. 明确不等于

B4.3 完成 **不等于 Kill Switch 整体可用**。

## 5. 后续授权

- 允许启动 B4.4 设计评审：启动恢复、单实例、跨重启 Kill、生产组合根、宿主内部路由。
- B4.4 设计评审通过并冻结前不写 B4.4 代码。

## 6. 一句话

**B4.3 让 Session 的关闭从“业务顺带清理”变成有持久化任务、可延迟、可重试、可审计的生命周期；它仍然不拥有文件事务恢复。**
