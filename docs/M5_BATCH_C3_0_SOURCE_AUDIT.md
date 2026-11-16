# M5 Batch C3.0 — 源码独立核查（SRC-01 .. SRC-48）

> 日期：2026-11-16
> 范围：只核查 C3.0 跨进程恢复实现与审计一致性。
> 不涉及 FileIdentity、TOCTOU、安全替换，不扩展 C3.0 开发范围。
> 结论：**SRC-48/48 PASS**；审计过程中发现并修复 4 处缺口。
> C3.0 仍不构成正式签字：CI 压力观察尚未完成。

## 1. 审计方法

- 按恢复调用链检查：`RecoveryService.recover()` → `EditService.recover/recoverApply()` → `ToolGateway.reconcileByEvidence/markUnknown` → `AuditLog`。
- 对每个写入点确认：guard 与写入是否在同一 SQLite 事务；失败是否回滚；旧 owner 是否可能提交。
- 新增 8 个针对性用例，覆盖原先只有代码推断、没有测试证据的边界。
- 全量测试在修改后运行。

## 2. 审计中发现并修复的缺口

| 编号 | 缺口 | 修复 |
|---|---|---|
| SRC-19 | `claimTransaction` 只检查事务 claim，不校验项目租约；项目租约失效后仍可能认领事务 | 在同一 SQLite 事务内先 `_assertProjectLease(lease)`，再 upsert claim |
| SRC-33 | 无事务证据的孤儿 ToolCall 被直接判 `failed` | 改为 `executing → unknown`，`unknown` 保持；记录 `recovery.toolcall.deferred` |
| SRC-34 | `verified` 事务的 Apply ToolCall 也被判 `failed`；`saved` 只凭事务状态判成功 | 区分 apply/save 角色；`verified` 的 apply 判 succeeded；`saved` 必须有 transaction-bound Receipt，否则 deferred |
| SRC-39 | `AuditLog.append` 的 SELECT+INSERT 不在事务内，跨进程可能封同一个 `prev_hash` | `append` 包进 `runInTransaction`；新增两进程并发审计测试 |
| SRC-40 | 审计写入失败会让整轮恢复抛错或留下未解释的状态 | 记录 `auditErrors` / `auditDegraded`；工具状态与审计同事务，事务级审计失败显式降级 |

## 3. 核查结果

### P0 恢复状态写入覆盖率

| ID | 结果 | 证据 |
|---|---|---|
| SRC-01 全局恢复 UPDATE | PASS | `edit-service.js` 的 recovery 写入全部经 `_recoveryTx(guard)`；`recovery-service.js` 不直接 UPDATE `edit_transactions` |
| SRC-02 恢复 INSERT | PASS | claim/lease 用条件 UPSERT；`edit_verifications` 插入在 guarded 事务内；ToolCall/审计经 ToolGateway/AuditLog |
| SRC-03 恢复 DELETE | PASS | 唯一 DELETE 是 `releaseProject`，条件 `project_id + owner_id + fencing_token`；无 claim 删除路径 |
| SRC-04 异常分支 | PASS | catch 中仅记录 `owner-lost` 或 `auditErrors`，不写恢复状态；finally 只做条件 release |
| SRC-05 失败收敛函数 | PASS | `_markApplyFailure` / `_markSaveFailure` 对 `RECOVERY_*` 重新抛出，不再吞掉 |
| SRC-06 状态迁移入口 | PASS | 编辑事务状态只经 EditService；ToolCall 只经 ToolGateway；arch-lint 限制 `UPDATE tool_calls` |

### P1 Guard 与事务原子性

| ID | 结果 | 证据 |
|---|---|---|
| SRC-07 guard 位置 | PASS | `_recoveryTx` 在同一回调内先 `guard()` 再执行写入 |
| SRC-08 事务边界 | PASS | guard 与 UPDATE 同处 `runInTransaction`（默认 `BEGIN IMMEDIATE`），中间无 COMMIT/释放 |
| SRC-09 owner 校验 | PASS | `_guardFor` 同时检查项目租约 owner 与事务 claim owner |
| SRC-10 token 校验 | PASS | 两层 fencing token 均比较 |
| SRC-11 TTL 校验 | PASS | guard 检查 `expires_at > now`；claim 创建同样校验 |
| SRC-12 失败回滚 | PASS | 任一校验失败抛错，`runInTransaction` ROLLBACK；用例 `C3.0-03` |

### P2 租约获取、续期、接管、释放

| ID | 结果 | 证据 |
|---|---|---|
| SRC-13 首次获取 | PASS | `claimProject` 在事务内读旧值、递增 token、UPSERT |
| SRC-14 竞争获取 | PASS | 未过期其他 owner 抛 `RECOVERY_LEASE_HELD`；用例 `C3.0-01` |
| SRC-15 过期接管 | PASS | token = 旧值 + 1；用例 `C3.0-02` |
| SRC-16 续租 | PASS | `_touchProject` 条件 UPDATE `owner_id + fencing_token` |
| SRC-17 续租失败 | PASS | `changes !== 1` 抛 `RECOVERY_LEASE_LOST`，循环 break |
| SRC-18 释放租约 | PASS | 条件 DELETE，不会删新 owner 的租约；用例 `C3.0-03` |
| SRC-19 事务 claim | PASS（修复） | `claimTransaction` 在同一事务内校验项目租约；用例 `C3.0-SRC-19` |
| SRC-20 claim 释放 | PASS（N/A） | 没有 claim 释放 API；旧 claim 只能自然过期，不会被旧 owner 主动释放 |

### P3 旧进程恢复运行后的隔离

| ID | 结果 | 证据 |
|---|---|---|
| SRC-21 旧项目 token | PASS | `_assertProjectLease` 比较 token/owner/expiry |
| SRC-22 旧事务 token | PASS | `_guardFor` 比较 claim token |
| SRC-23 异常补偿 | PASS | 异常分支只写审计，不改状态；guard 失败先于状态写入 |
| SRC-24 finally | PASS | `releaseProject` 条件删除；无 claim 删除 |
| SRC-25 旧进程审计 | PASS | 旧 owner 只能写 `recovery.owner-lost` / `recovery.run.owner-lost`，语义明确，不伪装成功 |
| SRC-26 旧进程返回 | PASS | `leaseLost` 进入 summary；不会把丢失所有权后的动作报告为有效结果；用例 `C3.0-03` |

### P4 ToolCall 对账边界

| ID | 结果 | 证据 |
|---|---|---|
| SRC-27 孤儿扫描 | PASS | 查询覆盖 `executing` 与 `unknown` |
| SRC-28 事务关联 | PASS | 只按 `apply_tool_call_id` / `save_tool_call_id` 关联，`LIMIT 1` |
| SRC-29 证据来源 | PASS | 依据事务状态、working hash、Receipt；不采信模块自报 |
| SRC-30 状态机 | PASS | `reconcileByEvidence` / `markUnknown` 使用 `assertTransition` |
| SRC-31 写入权 | PASS | `tool_calls` 只由 ToolGateway 写入；arch-lint 规则 |
| SRC-32 重复对账 | PASS | 事务内先查状态，再用 `WHERE status = ...` 条件更新；用例 `C3.0-04` |
| SRC-33 证据不足 | PASS（修复） | 无事务证据 → `unknown`，不强行判定；用例 `C3.0-SRC-33` |
| SRC-34 证据冲突 | PASS（修复） | apply/save 角色区分；`verified` 的 apply 判成功、save 判失败；`saved` 必须有 Receipt；用例 `C3.0-SRC-34` / `-34b` |

### P5 审计一致性

| ID | 结果 | 证据 |
|---|---|---|
| SRC-35 开始审计 | PASS | `recovery.run` 含 ownerId、fencingToken、scanned/actions/toolCalls |
| SRC-36 成功审计 | PASS | `recovery.transaction` 只在状态提交后写；工具审计与 ToolCall 状态同事务 |
| SRC-37 失败审计 | PASS | `recovery.transaction.error`、`recovery.owner-lost`、`recovery.run.owner-lost` 区分 |
| SRC-38 重复恢复审计 | PASS | 已终态事务不再扫描；deferred 记录明确标注，不写成功 |
| SRC-39 Hash Chain | PASS（修复） | `AuditLog.append` 串行化；两进程各 40 条并发写入后 `verify().valid === true` |
| SRC-40 审计一致性 | PASS（修复） | 事务级审计失败记入 `auditErrors` / `auditDegraded`；工具状态与审计同事务，失败一起回滚；用例 `C3.0-SRC-40` |

### P6 异常、资源与边界

| ID | 结果 | 证据 |
|---|---|---|
| SRC-41 SQLite BUSY | PASS | `_mapBusy` 映射 `RECOVERY_BUSY`；用例 `C3.0-05` |
| SRC-42 SQLite 超时 | PASS | `busy_timeout = 5000`；无无限重试 |
| SRC-43 进程中断 | PASS | 租约到期可接管；用例 `C3.0-02` |
| SRC-44 续租异常 | PASS | 续租失败立即停止后续写入 |
| SRC-45 多项目隔离 | PASS | 租约按 `project_id`；用例 `C3.0-SRC-45` |
| SRC-46 迁移 36 | PASS | `CREATE TABLE IF NOT EXISTS`；重复打开验证表存在；用例 `C3.0-SRC-46` |
| SRC-47 启动恢复 | PASS | `handleIndex` 调 `runRecovery`，先 claim；被占用则 skipped |
| SRC-48 手动恢复 | PASS | `/api/recovery/run` 与启动恢复共用 `runRecovery` → `recover()` |

## 4. 新增测试

```text
C3.0-SRC-19  项目租约失效后不能继续认领事务
C3.0-SRC-33  无事务证据的孤儿 ToolCall 保持 unknown
C3.0-SRC-34  verified 事务的 Apply ToolCall 判 succeeded
C3.0-SRC-34b saved 事务缺少 Receipt 时不判成功
C3.0-SRC-40  审计写入失败显式 auditDegraded
C3.0-SRC-45  不同项目恢复租约互不影响
C3.0-SRC-46  迁移 36 可重复打开
C3.0-SRC-39  两进程并发写审计后 hash chain 完整
```

## 5. 仍未覆盖 / 保留项

1. **CI 长时压力观察**：长时运行、进程暂停超过多个 TTL、反复接管、旧进程恢复的组合场景。逻辑序列已由 `C3.0-03`（A 暂停 → B 接管 → A 恢复被 fencing 拒绝）覆盖，但短时用例不能替代 CI 长时重复。**本轮暂不做，保留为未完成验收项。**
2. **系统时钟跳变**：租约依赖本机时钟。需要验证回拨（旧租约存活更久）、前跳（有效租约提前过期）与接管后旧进程恢复；fencing 保护的是受控状态写入，不自动保护未来的文件系统副作用。
3. **`auditDegraded` 运维语义**：哪些操作允许在审计降级下继续、哪些必须停止、审计恢复后如何标记缺失记录、是否允许新的 Apply/Save。后续运维设计，不在 C3.0 展开。
4. **跨机器共享数据库**：不在当前范围。

## 6. 签字建议

- SRC-01～48：**全部 PASS**。
- P0–P3 无 FAIL。
- P4/P5 无未解释的状态误判；审计不一致已显式降级。
- P6 无绕过租约的路径。

建议：**源码核查通过**。C3.0 整体不开签；CI 长时压力观察保留为未完成验收项，完成后再决定是否进入 C3.1。

## 7. C3.0 验收状态

| 验收项目 | 当前结果 | 状态 |
|---|---|---|
| 源码独立核查 | 48/48 | 通过 |
| 修复缺口回归测试 | 8 项新增 | 通过 |
| 全量测试 | 359/359 | 通过 |
| arch:lint | PASS | 通过 |
| CI 长时压力观察 | 未完成 | 待验收（本轮暂不做） |
| 时钟跳变测试 | 未完成 | 记录风险 |
| auditDegraded 运维流程 | 未定义 | 后续设计 |
| 跨机器共享数据库 | 不在范围 | 不纳入本轮 |

结论：**C3.0 源码核查通过，C3.0 整体未签字；C3.1 不启动。**
