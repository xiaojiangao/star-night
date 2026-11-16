# M5 Batch C3.0 — 跨进程并发恢复

> 日期：2026-11-16
> 前置：C3 设计评审（有条件通过，先做 C3.0）
> 范围：只解决跨进程恢复互斥与 ToolCall 对账。不包含 FileIdentity、TOCTOU、安全替换。

## 1. 结论

C3.0 已实现：

- 项目级恢复租约（`recovery_leases`）与事务级恢复声明（`recovery_claims`）。
- 单调递增的 fencing token；旧所有者在接管后无法提交过期结果。
- 恢复写入的 guard 与状态变更在同一个 SQLite 事务内执行。
- 两进程并发恢复时，只有一个取得有效恢复权；另一个返回 `skipped`。
- 持锁进程被强杀后，租约过期可被安全接管。
- 孤儿 `executing` / `unknown` ToolCall 按事务证据对账，不重复收敛。
- SQLite 写锁竞争映射为明确的 `RECOVERY_BUSY`。
- 恢复过程写入 hash-chain 审计。

## 2. 互斥设计

### 2.1 两层所有权

```text
recovery_leases(project_id PRIMARY KEY)
  owner_id, fencing_token, acquired_at, expires_at

recovery_claims(transaction_id PRIMARY KEY)
  owner_id, fencing_token, expires_at
```

- 项目租约：同一项目同一时间只允许一个进程执行恢复。
- 事务声明：每个待恢复事务单独认领，防止接管后旧所有者继续处理。
- fencing token 单调递增；旧 token 的写入一律失败。

### 2.2 认领

```text
BEGIN IMMEDIATE
  SELECT current lease/claim
  if 未过期且属于其他 owner → 拒绝（LEASE_HELD / claim held）
  fencing_token = current + 1
  UPSERT
COMMIT
```

`BEGIN IMMEDIATE` 提供跨进程写事务互斥；认领与 token 递增在同一事务内完成。

### 2.3 过期执行者隔离

- 每次状态变更前，`guard()` 在同一 SQLite 事务内检查：
  - 项目租约的 owner / token / expires_at；
  - 事务声明的 owner / token / expires_at。
- 任一不一致 → 抛 `RECOVERY_LEASE_LOST` / `RECOVERY_CLAIM_LOST`，事务回滚。
- `_markApplyFailure` / `_markSaveFailure` 不再吞掉这类错误。
- 进程被暂停、租约过期、另一进程接管后，旧进程恢复运行也无法提交。

### 2.4 边界

- 恢复不执行 Apply / Save，不写用户文件，只做状态核对与 ToolCall 收敛。
- 因此 guard 事务很短，不需要把文件操作包进数据库事务。
- 数据库认领、恢复执行、最终提交之间的边界是明确的：每个状态变更单独加 guard。
- 长耗时恢复通过 `_touchProject` 续租；续租失败立即停止。

## 3. ToolCall 对账

C3.0 发现一个既有交互：项目打开时，启动恢复会把遗留 `executing` 统一标为 `unknown`（M0-B 行为）。因此只处理 `executing` 会漏掉真实场景。

C3.0 调整：

- 孤儿扫描覆盖 `executing` 与 `unknown`。
- ToolGateway 新增 `reconcileByEvidence(callId, {status, resultHash, error})`：
  - `executing` → 走 `finishCall`；
  - `unknown` → 按状态机允许的 `unknown → succeeded/failed` 收敛；
  - 仍由 ToolGateway 独占 `tool_calls` 写入，不修改状态机。
- 对账依据只能是事务、版本、回执与文件证据，不能是工具自报。

## 4. 测试

```text
npm run test:recovery-cross   5/5
npm run test:recovery         4/4（C2.4 回归）
```

| 用例 | 场景 | 结果 |
|---|---|---|
| C3.0-01 | 两进程同时恢复，A 持租约，B 尝试 | A 执行，B `skipped: lease-held`；审计各 1 条 |
| C3.0-02 | A 持租约后被 SIGKILL，租约过期 | B 接管并把事务恢复到 `verified` |
| C3.0-03 | A 过期后继续运行 | A 得到 `RECOVERY_LEASE_LOST` / `leaseLost`，无法提交；状态由 B 决定 |
| C3.0-04 | 两进程处理同一孤儿 ToolCall | 只收敛一次；`recovery.toolcall` 审计 1 条 |
| C3.0-05 | 另一进程持有 SQLite 写事务 | 返回 `RECOVERY_BUSY`，有明确重试语义 |

全部使用真实子进程、真实 SQLite 文件与真实文件系统；没有用单进程调度模拟互斥。

## 5. 迁移

- 新增迁移 **36**：`recovery_leases`、`recovery_claims`。
- 未修改迁移 35。
- C3 设计稿里原计划的“身份字段迁移 36”在第二阶段修订时改为 **37**，避免与本次恢复表冲突。

## 6. 已知风险

1. **租约 TTL 与机器时钟**：依赖本机时钟；跨机器共享数据库不在当前范围。
2. **测试依赖时序**：并发用例使用 marker 与短 TTL，已在本地稳定通过，但 CI 慢机器上需要观察。
3. **`unknown` 状态对账**：只覆盖编辑事务关联的两个工具；其他工具的 unknown 仍走既有 `reconcile()`。
4. **没有后台周期恢复**：仍是项目打开 + 手动触发；不阻塞。
5. **单项目单库**：没有验证多项目同时恢复的相互影响；租约按 project_id 隔离。

## 7. 明确未开始

- FileIdentity 采集与绑定。
- TOCTOU 协议修订与原子交换可行性验证。
- 备份与安全替换。
- C3.1 及之后阶段。
- C4 多文件。

## 8. 评审保留条件

C3.0 在报告层面通过，但在正式签字前保留两项：

1. **源码独立核查**：已完成，见 `docs/M5_BATCH_C3_0_SOURCE_AUDIT.md`（SRC-48/48 PASS，审计中修复 4 处缺口）。
2. **CI 长时压力观察**：长时运行、多次 TTL 暂停、反复接管、旧进程恢复；本轮暂不做，保留为未完成验收项。

状态：源码核查通过；**C3.0 整体不开签**；CI 长时压力观察完成前不进入 C3.1。

## 9. 工程纪律

- 独立提交。
- 未修改 C2.4 历史提交。
- 未把“单进程串行”当作跨进程互斥。
- 未因测试通过而声称文件身份问题已解决。
