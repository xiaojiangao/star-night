# M5.3-B B4.2 — 实施报告（待阶段评审）

> 日期：2026-11-17
> 状态：**B4.2 实现完成，提交阶段评审；Kill Switch 整体尚不可用。**
> 设计基线：B4 v3（`36b9344`）
> 冻结文档：`docs/M5_3_B_B4_FREEZE.md`
> 前置：B4.1 阶段 PASS
> 范围：Wait / Approval 签发 / Resume / Execution Claim / Handler 入口全链路 generation 门禁

## 1. 交付内容

| 项 | 内容 |
|---|---|
| 迁移 45 | `execution_approvals.control_generation` |
| Approval 服务 | `bindExecutionControl`；签发与 consume 在事务内校验 blocked/generation |
| Wait | 创建时绑定当前 generation；blocked 或旧 generation 拒绝 |
| Resume | `resumeApproved` / `resumeDenied` 在事务内校验 Wait generation |
| Execution Claim | `prepareExecution` 在建立 claim 的同一 `BEGIN IMMEDIATE` 事务内校验 |
| Handler | 写 Handler 最终消费 Approval 时再次校验 generation |
| AgentRuntime | 可选启动门禁：blocked 时不再新建 Run |
| 生产组合根 | `protectedEditServiceFor` 绑定 ExecutionControl |
| 阶段测试 | `tests/b4-execution-gates.test.mjs` 9/9 |
| 脚本 | `npm run test:b4-gates` |

## 2. 全链路 generation

```text
Wait.createPending
  → 读取/校验 execution_control，绑定 wait.control_generation
Approval.issueApply / issueSave
  → 同一事务内校验 blocked + generation，写入 approval.control_generation
Resume.resumeApproved / resumeDenied
  → 同一事务内以 wait.control_generation 校验
Execution.prepareExecution
  → 读取 Wait 后，在同一 IMMEDIATE 事务内校验，再插入 claim
Handler consume
  → 以 approval.control_generation 做最终写前校验
```

错误码保持设计要求：

- `PROJECT_EXECUTION_BLOCKED`
- `STALE_EXECUTION_GENERATION`

## 3. Claim 与 Kill 的事务边界

- Claim 本身使用 `BEGIN IMMEDIATE`。
- Kill 的 blocked/generation/撤销也是 `BEGIN IMMEDIATE`。
- 两者由 SQLite 写锁排序：
  - Kill 先提交 → Claim 读取到 blocked/generation 变化并失败；
  - Claim 先提交 → claim 记录保留，Kill 不删除、不回滚该记录。
- Claim 不等同于 Approval consume。若 Handler 尚未消费 Approval，Kill 仍会撤销该未使用 Approval，Handler 在真正写文件前被拒绝；若 Handler 已消费 Approval，Kill 不会改写已消费 Approval，C3.1 文件事务继续由事务层处理。

## 4. 重复 Kill 规则修订

按阶段评审意见实现：

- 首次 Kill：generation +1，开始清理。
- 重复 Kill：generation 不变；再次扫描并撤销未使用 Approval。
- 清理未完成：保持未完成。
- 已完成但发现新的未使用 Approval 或 failures：清除 `kill_completed_at`，重新进入未完成状态。
- 已完成且无新工作：保持完成。
- 每次调用都写独立审计记录，不覆盖第一次 Kill。

## 5. 测试证据

```text
npm run test:b4-gates
9/9 pass

npm test
574/574 pass
```

| ID | 证据 |
|---|---|
| B4-06 | B4.2-04：Kill 后 Resume 被拒绝；解除后旧 Wait 仍为 STALE |
| B4-07 | B4.2-01 / B4.2-03：Kill 后 Wait 创建、Approval 签发被拒绝 |
| B4-13 | B4.1 已有独立连接 consume 竞态；B4.2-07b 增加 Claim 竞态 |
| B4-14 | B4.2-05：Resume 成功、Kill 先于 Claim → Claim 拒绝，无执行记录 |
| B4-15 | B4.2-05 / B4.2-06：Claim 前后 Kill 明确区分 |
| B4-16（执行部分） | B4.2-02 / B4.2-07：旧 generation 的 Wait、Approval、Claim 全部拒绝 |
| Handler 入口 | B4.2-08：Kill 后直接调用 `document.apply_edit` 失败，无 EditTransaction |
| 事务排序 | B4.2-07b：Kill 事务未提交时独立连接 Claim 被写锁拒绝；提交后 Claim 被阻断 |

`arch:lint` 与全量回归见阶段提交记录。

## 6. 明确未完成（B4.3～B4.4）

- 尚未取消 pending/approved Wait 与 waiting_approval Run（B4-02/B4-03）。
- 未实现 Session 生命周期、deferred-close、关闭失败重试。
- 未实现启动清理、Kill 未完成跨重启恢复、非单实例所有者拒绝。
- 未提供宿主 Kill/Unblock 路由；当前为内部服务 API。
- 没有 UI、CLI、HTTP Kill 入口。

因此 B4.2 只证明后续执行入口已被 generation 门禁覆盖，**不得宣称 Kill Switch 已整体可用**。

## 7. 待评审问题

1. ~~Claim 先提交但 Approval 尚未消费时，Kill 撤销 Approval 并阻止 Handler 是否符合 B4-15“已进入 executing 不被强制中断”的边界解释。~~
   - 阶段评审已确认，正式边界见 `docs/M5_3_B_B4_2_CLAIM_BOUNDARY.md`。
2. Wait/Run 取消是否应在 B4.2 补入，还是按当前计划留到 B4.3/B4.4 的清理与恢复阶段。
3. `AgentRunApprovalService` 目前通过 Wait 的 generation 透传签发；是否需要额外的宿主 API 层参数校验。

## 8. 阶段评审后的正式边界

Execution Claim 不构成 Approval 的预留或不可撤销承诺；Approval 消费仍是独立授权边界。完整表述冻结在 `docs/M5_3_B_B4_2_CLAIM_BOUNDARY.md`。

该解释不修改 B2/B3 冻结契约。未来若要求 Claim 成功后保证 Handler 执行，必须单独评审 Approval 预留语义，不能在 B4.3 顺手修改。

建议阶段评审通过后再进入 B4.3。
