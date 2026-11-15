# M5 Batch C2.2 Apply Intent 报告

> 日期：2026-11-16  
> 状态：**C2.2 Apply Intent 已完成；C2.3 Save、C2.4 recoverPending 未实现**。  
> 基线：C1 `1a0833f` / C1 事务边界 `bca3545` / C2.1 `8ffbfd6`。  
> 边界：未实现 Save Handler，未修改 DocumentService，未写 Save Receipt，未进入 C3/C4/M5.3。

---

## 1. Apply 执行顺序

```text
BEGIN IMMEDIATE
  → ToolGateway.beginCall(document.apply_edit)  // tool_calls=executing
  → ExecutionApprovalService.consume             // 校验 Acceptance/绑定/一次性消费
  → EditService._applyPlan                        // 校验 Proposal/base/accepted
  → INSERT edit_transactions(status=preparing)
       apply_approval_id
       apply_tool_call_id
       target_path
       working_content_hash / working_snapshot_path
COMMIT
  → 写 working.bin
  → UPDATE edit_transactions SET status='applied'
  → ToolCall = succeeded
```

关键点：

- Approval 消费、ToolCall 创建、`preparing` 插入同属一个 SQLite 事务。
- 文件写入只在事务提交后发生。
- 文件系统与 SQLite 不是跨系统原子事务；崩溃时由持久化 Intent 对账。
- `preparing` 表示“已持久化的 Apply 执行意图”，不表示 Apply 已完成。

---

## 2. 新旧事务状态兼容

- 新 Apply 事务从 `preparing` 开始。
- 历史事务可保留 `applied`/`saved` 等状态。
- C2.2 服务层不再用新 Apply 直接 INSERT `applied`。
- 迁移 35 的初始触发器仍允许历史/导入路径的 `applied`；数据库层的最终收紧留给后续迁移评审。
- `apply()` 兼容旧调用方，但内部改为 `preparing → applied`。
- `applyWithApproval()` 是 C2.2 的受保护 Apply 路径。

---

## 3. 幂等语义

### Apply

- 幂等主体：`proposal + idempotencyKey`。
- 相同 key + 相同 proposal：
  - 已存在 Transaction → 返回 `idempotent: true`；
  - 状态 `preparing` → 返回 `inProgress: true`，不重新消费 Approval。
- 相同 key + 不同 proposal → `IDEMPOTENCY_CONFLICT`。
- 已消费 Approval 不会被重复消费。

### Save

- C2.2 未实现 Save 幂等。
- Save 的主体仍是 `transactionId`；C2.3 处理 Receipt/重复请求。

---

## 4. 故障点与恢复

| 故障点 | 事实 | C2.2 结果 |
|---|---|---|
| Approval 消费后、transaction 创建前异常 | 事务回滚 | Approval、ToolCall、Transaction 都不存在 |
| transaction COMMIT 后、working.bin 写入前进程终止 | `preparing` + ToolCall executing | 工作副本缺失；`recoverApply` 标记 `failed` |
| working.bin 写入中/后被强杀 | 可能 `preparing`，工作副本可能缺失/不完整 | 缺失或 hash 不匹配 → `failed`/`recovery_required` |
| working.bin 完成、状态更新前崩溃 | `preparing` + 工作副本 hash 匹配 | `recoverApply` 标记 `applied` |
| 状态更新后、ToolCall 完成前崩溃 | Transaction applied，ToolCall executing | C2.4 需对账 ToolCall；不重放 Apply |
| proposal 已被其他事务处理 | 现有事务/唯一约束/状态校验 | 冲突，不自动覆盖 |
| 旧 Acceptance 失效 | Approval stale | 拒绝 Apply |

`recoverApply()` 只处理 `preparing`：

- 工作副本不存在 → `failed`，不假设成功；
- 工作副本 hash 与 Intent 不一致 → `recovery_required`；
- hash 匹配 → `applied`；
- 不创建新的 Transaction，不自动创建版本/Receipt。

---

## 5. 真实子进程证据

`C2.2-05`：

1. 父进程创建 Proposal / Review Acceptance / Apply Approval。
2. 子进程打开同一真实 SQLite 项目和文件系统。
3. 子进程调用 `applyWithApproval`，在 Intent COMMIT 后、`working.bin` 写入前执行 `SIGKILL`。
4. 父进程重新查询数据库：
   - `edit_transactions.status = preparing`
   - `apply_approval_id` 已写入
   - `apply_tool_call_id` 已写入
   - `working.bin` 不存在
   - Approval `used_at` 已置位
   - ToolCall 仍为 `executing`
5. `recoverApply()` → `failed`，不重复 Apply、不创建成功记录。

这是真实进程终止，不是同进程抛异常。

---

## 6. 测试证据

- `npm run test:apply-intent`：**5/5 PASS**
  - 正常 Apply 与 ToolCall/Approval 关联
  - 规划失败时 Approval/ToolCall/Transaction 全部回滚
  - 相同 key 幂等 + 跨 Proposal 冲突
  - preparing 工作副本缺失/Hash 不一致恢复
  - 真实子进程 SIGKILL + 数据库重开对账
- `npm test`：**333/333 PASS**
- `npm run test:docs`：**21/21 PASS**
- `npm run arch:lint`：**PASS**

---

## 7. 未完成与风险

未实现：

- C2.3 Save Intent、Save Approval 与 `saving` 原子关联
- DocumentService `transactionId` / Save Receipt 写入
- Save 幂等、重复请求、已保存事务返回
- C2.4 `recoverPending()`、启动/项目打开接入、ToolCall 对账
- C3 文件身份/TOCTOU/业务证据
- M5.3 Provider Tool Calling

风险：

- `apply()` 旧调用方仍不要求 Approval；C2.2 的受保护路径是 `applyWithApproval()`。生产 M4 API 尚未强制接入 Approval，不能宣称写操作已完全受保护。
- 数据库初始触发器仍允许直接 INSERT `applied`；服务层新 Apply 已不这样做，但数据库最终收紧需迁移评审。
- 相同 idempotencyKey 的跨连接并发只在服务层顺序测试；SQLite 写锁竞争/超时留给 C2.4 故障注入。
- `recoverApply()` 不重新授权；C2.4 的恢复必须检查 Approval/版本/Receipt 证据。
- ToolCall 在崩溃后仍可能是 `executing`；C2.4 必须对账，不能把 ToolCall unknown/executing 当作 Apply 成功。
- 成功 Receipt 唯一索引不参与 C2.2，Save 仍未接入。
