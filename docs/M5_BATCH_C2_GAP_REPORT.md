# M5 Batch C2 差异报告（幂等与 Unknown Recovery）

> 日期：2026-11-16  
> 状态：**差异报告已评审；C2.1 Schema 与 C2.2 Apply Intent 已实现；C2.3–C2.4 未实现**。  
> 基线：C1 双授权与事务边界已冻结（`bca3545`）；本报告回答 C2 接入前必须核实的 10 个问题。  
> 关联：`docs/M5_BATCH_C_GAP_REPORT.md`、`docs/M5_AGENT_TOOL_RUNTIME_DESIGN.md`、`docs/ACCEPTANCE_TESTS.md` §2.20。

### C2 评审修订（2026-11-16）

本修订在 C2 方向通过后补齐三个必须实现的设计点：

1. **Approval 消费与执行意图同事务**
   - Apply：`ToolCall executing` + Approval 消费 + `edit_transactions(preparing)` + `apply_approval_id/tool_call_id` 在同一事务提交。
   - Save：`ToolCall executing` + Approval 消费 + `saving` + Save Intent + `save_approval_id/tool_call_id` 在同一事务提交。
   - 文件写入在事务提交之后进行，不能把文件系统与 SQLite 假造成一个原子事务。
2. **Save Intent 复用现有字段**
   - `transactionId=id`、`proposalId=proposal_id`、`expectedVersionId=base_version_id`、`baseContentHash=base_content_hash`、`targetContentHash=working_content_hash`、`workingPath=working_snapshot_path`。
   - 新增 `target_path`、`save_intent_created_at`、`save_tool_call_id`；Apply 使用 `created_at` 作为意图时间，新增 `apply_tool_call_id`。
3. **Recovery 证据收紧**
   - transaction + version + receipt 三者一致才可确认成功；
   - 文件 hash 匹配不能单独证明保存成功；
   - 不自动创建缺失的 Version/Receipt；
   - 不确定一律 `recovery_required`。

**C2 拆分：**

| 批次 | 内容 |
|---|---|
| C2.1 | Schema/状态/Receipt 关联，不接 Handler |
| C2.2 | Apply Intent、Approval 消费关联、孤儿恢复 |
| C2.3 | Save Intent、Receipt 唯一性、重复请求语义 |
| C2.4 | `recoverPending()`、启动接入、子进程强杀测试 |

---

## 1. 结论

C2 的核心不是“再写一个 Save Handler”，而是建立一条可证明的恢复链：

```text
授权事实（C1）
  → 执行意图（C2）
  → 文件替换
  → 版本 / Receipt 记录
  → 业务事务状态
  → 重启对账
```

当前代码能完成正常路径，但**没有把执行意图和跨文件/数据库状态串联起来**。C2 必须先补齐以下边界，再接触真实 Apply/Save：

1. `edit_transactions.idempotency_key` 只服务 Apply，不覆盖 Save。
2. Apply 工作副本先落盘、后写事务，存在 orphan 窗口。
3. `document_save_receipts` 没有 `transaction_id`，没有成功唯一约束。
4. `EditService.recover()` 未接入启动/项目打开，且不检查 Receipt。
5. Approval 已消费与业务操作成功是两件事；当前没有执行意图把两者关联。
6. `tool_calls` 的 `unknown` 不能表达“文件已写、DB 未提交”；必须由 EditTransaction + Receipt 对账。
7. `DocumentService.save()` 的文件替换与 SQLite 事务之间不是跨系统原子事务。
8. `EditService.save()` 没有持久化 Save 幂等键。
9. 多文件仍是多个独立事务；任务级 PARTIAL 只有编排层可表达，尚无持久化 Work Package。
10. C2 不应新增 tool_calls 状态；未知结果用现有 `unknown` + 业务表/文件/Receipt 对账。

---

## 2. `edit_transactions.idempotency_key` 的现有语义

核实结果：

- 字段存在，`TEXT UNIQUE`。
- `EditService.apply(proposalId, { idempotencyKey })` 使用它。
- `_existingTransaction(proposalId, idempotencyKey)`：
  - 先按 `idempotency_key` 查；
  - 再按 `proposal_id` 查；
  - 如果同 key 用于其他 proposal → `IDEMPOTENCY_CONFLICT`。
- `EditService.save(transactionId, { sessionId })` **没有** idempotencyKey 参数。
- `DocumentService.save()` 也没有 idempotency key。

结论：

```text
idempotency_key = Apply 级幂等键，不是 Save 级幂等键。
```

C2 不应重复造一套 Apply 幂等键；应保留当前字段语义，新增 Save 幂等语义时必须明确：

- 是绑定 `transactionId + expectedVersionId + contentHash`？
- 还是绑定 `sessionId + contentHash`？
- 是否单独建表/加列？

建议：Save 的幂等键由 `transactionId` 本身承担主语义，另加持久化 `save_attempt` 或 receipt 查询；不要直接把 `idempotency_key` 改成同时覆盖 Apply/Save，否则两种操作的冲突域会混在一起。

---

## 3. Apply Intent 持久化与崩溃恢复

当前 `EditService.apply()` 顺序：

```text
_existingTransaction
_assertBaseCurrent
计算 accepted / working text / hash
atomicWrite(working.bin)
INSERT edit_transactions(status=applied)
UPDATE edit_proposals(status=applied)
```

崩溃窗口：

```text
working.bin 已写
edit_transactions 未插入
→ 孤儿工作副本，无事务记录
```

当前没有 `preparing` 状态、没有 Apply Intent 表、没有 apply recovery。

C2 需要定义：

1. 先写持久化 Intent（建议在 `edit_transactions` 插入 `preparing`，带 working path/hash）。
2. 再写工作副本，成功后更新 `applied`。
3. 恢复扫描 `preparing`：
   - 工作副本存在且 hash 匹配 → 补 `applied` 或标记 recovery；
   - 不存在/不匹配 → `failed` / `recovery_required`；
   - proposal 已被其他事务处理 → 冲突。
4. 不允许为“看起来像工作副本”的文件自动创建事务。

需要评审：`preparing` 是否作为现有 `edit_transactions.status` 的合法值；是否需要 `apply_recovery` 审计事件。

---

## 4. `document_save_receipts` 增加 `transaction_id`

当前实际表（迁移 32）：

```text
id, session_id, document_id, version_id, content_hash, bytes, status, created_at
```

没有 `transaction_id`，没有业务唯一约束。

C1 已批准 C2 增加：

```text
transaction_id
```

C2 需要明确：

- Receipt 由 `DocumentService.save()` 在 DB 事务内插入；需要把 transactionId 传入 `DocumentService.save`，或由 EditService 在事务内补写。
- `EditService.save()` 调用 `DocumentService.save()` 时，必须把 `transactionId` 作为保存凭证的一部分。
- 成功 Receipt 每个 transaction 最多一条；失败/恢复尝试不能伪装成成功 Receipt。

建议：

```sql
-- 概念约束
UNIQUE(transaction_id) WHERE status = 'saved'
```

SQLite 支持部分唯一索引；具体是否用部分索引，需要根据 Receipt 的 status 语义和现有数据评审。

---

## 5. Save Receipt 成功唯一约束

当前 Receipt 没有业务唯一约束。可能的风险：

- 同一 transaction 被重复保存；
- 崩溃后恢复补写产生第二个成功 Receipt；
- 同一 content hash 的多次保存无法区分“同一事务重试”和“新的保存”。

C2 目标：

```text
一个 edit_transaction 最多一个 status='saved' 的 Receipt
```

建议：

- 增加 `transaction_id`；
- 用部分唯一索引保证成功 Receipt 唯一；
- 失败尝试可另存审计记录，不冒充成功凭证；
- 恢复过程只更新原 transaction/Receipt，不创建第二个成功凭证。

仍需评审：是否允许失败 Receipt 多条；是否需要 `attempt_id`；是否影响已有数据库升级。

---

## 6. Save 幂等与重复调用

当前 `EditService.save()`：

- `row.status === 'saved'` → 返回 `idempotent: true`；
- `row.status === 'verified'` → 置 `saving`，调用 DocumentService；
- 其他状态 → `TRANSACTION_NOT_VERIFIED` / `TRANSACTION_STATE`；
- 没有 Save idempotencyKey；
- 同一 transaction 在 `saving` 状态重复调用会报状态错误，而不是返回进行中/已有结果；
- 进程崩溃后，重复请求必须经过 `recover`，不能直接重试。

C2 需要定义重复请求语义：

| 请求时机 | 期望 |
|---|---|
| 已 saved | 返回已有 version/Receipt，不写盘 |
| saving 且本进程仍在执行 | 拒绝或返回 in-flight（需评审） |
| saving 但进程崩溃 | 先 recover，再返回 saved/recovery_required |
| verified 但未开始 | 可以开始一次新的 save（需幂等键/审批） |
| save_failed | 需重新确认/审批后重试 |

注意：审批消耗（C1）与 Save 执行是两件事；不能因为 token 已消费就认为 Save 已成功。

---

## 7. Save 成功后进程崩溃的恢复

当前关键顺序：

```text
EditService.save:
  transaction.status = saving
  DocumentService.save:
    atomicReplace(file)
    DB transaction:
      document_versions
      document_session_history
      document_sessions
      document_save_receipts
  EditService:
    transaction.status = saved
```

崩溃点：

| 崩溃点 | 文件 | DB | 当前 `recover` |
|---|---|---|---|
| A：saving 前 | base | saving 未写 | 无事务状态 |
| B：文件替换后、DB 提交前 | working | 无 version/receipt | 磁盘 working、无 version → `recovery_required` |
| C：DB 提交后、EditService 更新前 | working | version/receipt 有 | 按 hash 找 version → `mark_saved` |
| D：EditService 更新后 | working | saved | 直接返回 saved |

缺口：

- `recover` 未使用 `document_save_receipts`；
- `recover` 未接入启动/项目打开；
- `recover` 未处理 `preparing` Apply；
- 版本 hash 可能对应旧版本/重复内容，必须结合 Receipt/transaction 证明；
- 若 Receipt 有但 EditTransaction 未 saved，应能 mark_saved；
- 若文件 working、Version 无、Receipt 无，应明确 `recovery_required`，不得自动造版本。

---

## 8. DocumentService 文件替换成功、DB 提交失败的恢复路径

当前 `DocumentService.save()`：

```text
atomicReplace(file)
try DB transaction
catch:
  atomicReplace(file, oldBuffer, newHash)  // 尝试恢复旧文件
  throw SAVE_FAILED
```

已覆盖：

- DB 事务抛错（非进程崩溃） → 尝试恢复旧文件；
- 恢复失败 → `SAVE_RECOVERY_FAILED`。

未覆盖：

- 进程在 `atomicReplace` 后、DB 事务前崩溃 → 新文件、旧 DB；
- 进程在 DB 事务中崩溃 → SQLite 回滚，文件仍是新内容；
- 文件替换与 DB 事务之间没有持久化意图；
- 没有文件身份校验（C3）；
- 没有 Receipt/transaction 关联（C2）。

C2 不应修改 DocumentService 的写入顺序；如果必须修改，需单独提案。

---

## 9. Approval 消费与业务操作的崩溃窗口

C1 只定义了：

```text
Approval consumed = 用户授权被使用
```

它**不代表**：

- Apply 已成功；
- Save 已成功；
- 文件已写入；
- DB 事务已提交。

C2 需要区分：

```text
Approval issued
  → Approval consumed（授权事实）
  → ToolCall executing
  → Apply/Save operation
  → business result（succeeded/failed/unknown）
  → Recovery
```

崩溃窗口：

- token 已消费，但 Apply/Save 未开始；
- token 已消费，业务操作执行中崩溃；
- 业务操作成功，但事务状态未更新；
- 业务操作失败，但 token 已消费。

C2 必须用 `used_call_id`、transactionId、version/receipt 对账；不能因为 token used 就重放操作，也不能因为文件看起来新就宣称成功。

---

## 10. Unknown Recovery 的状态判定与证据来源

当前可用事实：

- `tool_calls.status`：awaiting_approval/approved/executing/succeeded/failed/unknown；
- `edit_transactions.status`：applied/verified/saving/saved/save_failed/recovery_required（实际值由代码写入）；
- `edit_verifications`；
- `document_versions`；
- `document_save_receipts`；
- 文件真实 hash（当前无文件身份）。

建议判定：

| 证据 | 结论 |
|---|---|
| transaction saved + version + receipt | Confirmed Success |
| transaction saving + disk=working + version/receipt | Confirmed Success（reconciled） |
| transaction saving + disk=working + no version/receipt | RECOVERY_REQUIRED |
| transaction saving + disk=base | safe retry / re-verify，不是 success |
| transaction applying/preparing + working hash mismatch | RECOVERY_REQUIRED/FAILED |
| tool_call unknown + no business evidence | Unknown，禁止重放 |
| external file change / identity change | RECOVERY_REQUIRED |

C2 不应新增 `tool_calls` 状态；`unknown` 保留，`reconciled` 作为审计/结果标记。业务事实优先于调用账本。

---

## 11. 每个文件独立事务与多文件 Partial

当前事实：

- `edit_transactions` 一行为一个 proposal/document；
- `edit_proposals.task_id/work_package_id` 只是可空字段；
- 无 Work Package 表/聚合状态；
- M4 UI 单标签/单事务 Apply/Save；
- 没有任务级 Partial 的持久化事实。

C4 目标（暂不实现）：

- 每个文件独立 proposal/transaction/version；
- 同文件串行；
- 不同文件受控并发；
- 任务级 `succeeded|partial|failed|recovery_required`；
- 成功文件保留，失败文件保留原文件+工作副本。

需要在 C4 前决定：

- 只在响应中聚合，还是持久化 Work Package；
- 若持久化，使用 `jobs` payload/result 还是新增 `work_packages`；
- 重启后是否恢复任务级状态。用户已同意 C4 暂不承诺跨重启恢复。

---

## 12. C2 建议变更（等待评审）

必须有：

1. `document_save_receipts.transaction_id`；
2. 成功 Receipt 的业务唯一性；
3. Apply Intent 持久化（可复用 `edit_transactions`，状态 `preparing`）；
4. Save 幂等/重复请求语义；
5. `recoverPending()` 接入项目打开/服务启动；
6. 对账顺序：transaction → version → receipt → 文件 hash/身份；
7. `recovery_required` 证据与审计；
8. C1 Approval `usedCallId`/transaction 关联；
9. 不修改 DocumentService 写入顺序（除非单独提案）；
10. 不新增 tool_calls 状态。

建议不新增：

- 平行事务表；
- 第二套 Save 幂等键；
- `tool_calls` 的 `reconciled/queued/cancelled` 状态；
- C4 Work Package 表（暂缓）。

### 12.1 C2.1 Schema 设计（已评审）

新增/复用字段：

| 事实 | 字段 |
|---|---|
| Apply 授权 | `edit_transactions.apply_approval_id` |
| Save 授权 | `edit_transactions.save_approval_id` |
| Apply 工具调用 | `edit_transactions.apply_tool_call_id` |
| Save 工具调用 | `edit_transactions.save_tool_call_id` |
| Save 目标 | `edit_transactions.target_path` |
| Save Intent 时间 | `edit_transactions.save_intent_created_at` |
| Save 所属事务 | `document_save_receipts.transaction_id` |

复用：

- `id` = transactionId
- `proposal_id`
- `base_version_id` = expectedVersionId
- `base_content_hash`
- `working_content_hash` = targetContentHash
- `working_snapshot_path`
- `created_at` = Apply Intent 时间

状态：

```text
preparing → applied → verified → saving → saved
    │           │          │         │
    ├→ failed   ├→ failed  ├→ failed ├→ save_failed → recovery_required
    └→ recovery_required   └→ verify_failed
```

允许的额外恢复转移：

- `saving → verified`（磁盘仍为 base，可安全重试）
- `save_failed → verified`（重新核验后重试）
- `saving/save_failed → saved`（Version + Receipt 一致，reconciled）
- `preparing/applied/verified/saving/save_failed → recovery_required`

禁止：

- `preparing → saved` 直接跳级；
- `saved → *` 重新打开；
- 未知状态字符串；
- 没有 Version/Receipt 证据时自动补成功。

Receipt：

```sql
CREATE UNIQUE INDEX idx_save_receipt_transaction_success
ON document_save_receipts(transaction_id)
WHERE transaction_id IS NOT NULL AND status = 'saved';
```

历史 NULL `transaction_id` 保持兼容；失败尝试可多条。

---

## 13. 当前状态

- C2.1/C2.2 已实现；C2.3–C2.4 未实现。
- C1 补充事务边界已实现，C2 报告仅为差异与准备。
- 未修改 DocumentService、Apply/Save Handler、tool_calls 状态机或 M5.3。
- 当前测试基线见 C1 补充报告；C2 崩溃注入必须在真实文件系统 + 子进程终止 + 数据库重开下执行，不能用同进程异常替代。

---

## 14. 一句话

> **C2 的验收不是“保存成功一次”，而是“在任意崩溃点重启后，能够证明保存是否发生，并且不重复写、不造版本、不谎报成功”。**
