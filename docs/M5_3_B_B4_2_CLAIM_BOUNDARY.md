# M5.3-B B4.2 — Claim 与 Approval 撤销边界（正式记录）

> 日期：2026-11-17
> 状态：**B4.2 阶段 PASS 时确认的正式设计解释**
> 适用：B4.2 及后续阶段
> 不修改：B2 / B3 冻结契约

## 1. 正式表述

**Execution Claim 不构成 Approval 的预留或不可撤销承诺。Approval 的消费仍是独立授权边界。Kill 可以撤销已 Claim 但尚未消费的 Approval；执行器必须在真正写入前重新消费并验证 Approval。Claim 成功不保证 Handler 一定执行。**

## 2. 三个状态

| 状态 | Kill 的处理 |
|---|---|
| 已 Claim，Approval 未消费 | 保留 Claim；撤销未消费 Approval |
| Approval 已消费，尚未完成文件事务 | 不撤销 Approval；交给 C3.1 事务边界处理 |
| C3.1 已进入事务恢复状态 | 不强行中断；按 C3.1 Recovery 处理 |

## 3. 执行顺序

```text
Claim 成功
  → Approval 尚未消费
  → Kill 提交
  → 未消费 Approval 被撤销
  → Handler 写前 consume 失败
  → 不执行文件写入
```

Claim 的成功只表示执行资格已经被领取，不能被 Kill 删除或伪造；它不表示文件写入权已经不可撤销。

## 4. 禁止的误解

- 不得表述为“Claim 成功后 Handler 一定会执行”。
- 不得在 B4.3 或后续阶段顺手修改 B2/B3 的 Approval 消费语义。
- 若未来产品要求 Claim 成功后保证 Handler 继续执行，必须重新设计 Approval 预留/消费语义，单独进行架构评审。

## 5. 对应实现

- `AgentRunExecutionService.prepareExecution()` 在 `BEGIN IMMEDIATE` 内建立 claim。
- `ExecutionApprovalService.consume()` 在 Handler 真正写入前校验并消费 Approval。
- `ExecutionControlService.block()` 只撤销 `used_at IS NULL AND revoked_at IS NULL` 的 Approval。
- 已消费 Approval 不会被 Kill 改写。

## 6. 一句话

**Claim 是执行资格，Approval 消费才是写入授权；两者不能合并。**
